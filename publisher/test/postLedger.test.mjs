import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { authorizeLedgerComment, resolveMergedPublisherPulls, closePostLedger } from '../lib/postLedgerCloseout.mjs';
import { getSiteProfile } from '../siteProfiles.mjs';
import { upsertLedger, ledgerStatusFromStatuses, mergedManifest, reconcileLedger, verifyLivePost, LEDGER_PATH, ledgerBranchName } from '../lib/postLedger.mjs';
const sha = 'a'.repeat(40), merge = 'b'.repeat(40), deployed = 'c'.repeat(40);
const date = '2026-11-26', mergedAt = date + 'T08:00:00Z';
const tracker = '# Blog Post Tracker\n\nVersion: 1.4\nLast Updated: 2026-11-25\n\n## Inventory Count Checkpoint — 2026-11-25\n\n- prior count\n\n## Our Old Dad Editorial Categories — Site Handoff\n\n- Published Junk Drawer entries: none.\n\n## Current Social-Ready Index\n\n### 001 — Legacy\n- Site: OurOldDad\n- Status: Legacy / unverified\n- Slug: \x60legacy\x60\n\n### 084 — Existing\n- Site: OurOldDad\n- Status: Recent\n- Slug: \x60existing\x60\n- Synopsis: hand-authored synopsis\n- Social angles/hooks: hand-authored hooks\n\n## Placeholder / Not Social-Ready\n\n### Draft\n- Slug: \x60draft\x60\n\n## Change Log\n- old\n';
const make = (kind = 'ood', slug = 'new-post') => {
  const profile = getSiteProfile({ targetSite: kind === 'ood' ? 'Our Old Dad' : 'LifeEducation' });
  const manifest = { targetSite: profile.targetSite, repository: profile.repository, title: 'New title', slug, excerpt: 'Excerpt of the article.', publishedAt: date, status: 'Recent', ...(kind === 'ood' ? { section: 'diary', format: 'junk-drawer' } : { topic: 'Domains', tags: ['LifeEducation'] }), canonicalUrl: profile.canonicalPrefix + slug, destinationPath: 'src/content/posts/' + slug + '/', buildCommand: profile.buildCommand, images: ['card','hero'].map(role => ({ role, file: profile.imageDirectory + role + '-image.webp', alt: role, caption: null, sha256: 'd'.repeat(64) })) };
  const sourceText = Object.entries(manifest).filter(([k,v]) => typeof v === 'string').map(([k,v]) => k + ': ' + JSON.stringify(v) + ',').join('\n') + '\n<h2>What changed</h2><p>This is a sufficiently long paragraph to derive an editorial extract from the published source.</p>';
  const body = '- Site profile: **' + manifest.targetSite + '**\n- Slug: \x60' + slug + '\x60\n- Destination: \x60' + manifest.destinationPath + '\x60\n- Canonical URL: ' + manifest.canonicalUrl + '\n- Handoff method: **Direct GitHub**\n\n## Publisher manifest\n\x60\x60\x60json\n' + JSON.stringify(manifest) + '\n\x60\x60\x60';
  const pull = { number: 12, title: 'Publish ' + manifest.title, body, merged: true, merged_at: mergedAt, merge_commit_sha: merge, base: { ref: 'main', repo: { full_name: profile.repository } }, head: { repo: { full_name: profile.repository }, ref: 'publisher/' + slug, sha }, html_url: 'https://github.com/' + profile.repository + '/pull/12' };
  return { profile, manifest, sourceText, mergeCommit: merge, prNumber: 12, mergedAt, date, pull };
};
test('owner-only exact ledger comment mode and target cannot be forged',()=>{
  const owner={id:268275316,login:'SuperDudePro',type:'User'};
  for(const repository of ['SuperDudePro/Blog-Site','SuperDudePro/LifeEducationOrg']){
    for(const verifyOnly of [true,false]){
      const event={action:'created',repository:{full_name:repository,owner},sender:owner,
        comment:{body:verifyOnly?'/publisher-ledger verify':'/publisher-ledger recover',user:owner,author_association:'OWNER'},
        issue:{number:12,state:'closed',pull_request:{url:'https://api.github.com/example'}}};
      const opts={repository,event,actorId:'268275316',prNumber:'12',verifyOnly};
      assert.deepEqual(authorizeLedgerComment(opts),{prNumber:'12',verifyOnly});
      for(const patch of [
        {sender:{...owner,id:123}},
        {comment:{...event.comment,user:{...owner,id:123}}},
        {comment:{...event.comment,author_association:'MEMBER'}},
        {comment:{...event.comment,body:event.comment.body.toUpperCase()}},
        {comment:{...event.comment,body:event.comment.body+'; arbitrary command'}},
        {action:'edited'},
        {issue:{...event.issue,pull_request:null}},
        {issue:{...event.issue,state:'open'}},
        {repository:{...event.repository,owner:{...owner,type:'Bot'}}},
        {repository:{...event.repository,full_name:'unrelated/repo'}},
      ])assert.throws(()=>authorizeLedgerComment({...opts,event:{...event,...patch}}),/Unauthorized/);
      for(const patch of [{actorId:'123'},{prNumber:'13'},{verifyOnly:!verifyOnly}])
        assert.throws(()=>authorizeLedgerComment({...opts,...patch}),/Unauthorized/);
    }
  }
});
test('appends after last number, preserves placeholders and is idempotent', () => {
  const record = make();
  const first = upsertLedger(tracker, record);
  assert.equal(first.id, 85); assert.equal(first.changed, true);
  assert.match(first.content, /### 085 — New title/);
  assert.match(first.content, /Source-derived extract/);
  assert.match(first.content, /3 numbered tracker entries/);
  assert.match(first.content, /## Placeholder \/ Not Social-Ready\n\n### Draft/);
  const second = upsertLedger(first.content, record);
  assert.equal(second.changed, false); assert.equal(second.content, first.content);
});
test('existing identity retains number and authored editorial data', () => {
  const record = make('ood','existing');
  const result = upsertLedger(tracker, record);
  assert.equal(result.id, 84);
  assert.match(result.content, /### 084 — New title/);
  assert.match(result.content, /Synopsis: hand-authored synopsis/);
  assert.match(result.content, /Social angles\/hooks: hand-authored hooks/);
  assert.doesNotMatch(result.content, /### 085/);
});
test('same slug on different site is separate; authored new fields are used', () => {
  const record = make('life','existing');
  record.manifest.tracker = { synopsis: 'Author synopsis', socialHooks: ['First', 'Second'] };
  const r = upsertLedger(tracker,record);
  assert.equal(r.id,85);
  assert.match(r.content,/Synopsis: Author synopsis/);
  assert.match(r.content,/Social angles\/hooks: First; Second/);
});
test('duplicate identities fail closed; newer verified entry cannot be rolled back', () => {
  assert.throws(() => upsertLedger(tracker.replace('### 084 — Existing','### 001 — Existing'),make()),/Duplicate/);
  const first = upsertLedger(tracker,make('ood','existing'));
  const old = {...make('ood','existing'), mergedAt:'2026-11-25T00:00:00Z'};
  assert.equal(upsertLedger(first.content,old).changed,false);
});
test('only trusted merged publisher PRs are admitted; package and direct are equivalent', () => {
  for (const kind of ['ood','life']) {
    const r = make(kind);
    assert.equal(mergedManifest(r.profile.repository,r.pull).manifest.slug,r.manifest.slug);
    assert.equal(mergedManifest(r.profile.repository,{...r.pull,body:r.pull.body.replace('Direct GitHub','Publisher package')}).manifest.slug,r.manifest.slug);
    assert.throws(() => mergedManifest(r.profile.repository,{...r.pull,merged:false}),/Only a merged/);
    assert.throws(() => mergedManifest(r.profile.repository,{...r.pull,head:{...r.pull.head,repo:{full_name:'Other/fork'}}}),/Only a merged/);
    assert.throws(() => mergedManifest(r.profile.repository,{...r.pull,title:'Publish Wrong'}),/identity/);
  }
});
const file = (text, hash = sha) => ({ type:'file', encoding:'base64', sha:hash, content:Buffer.from(text).toString('base64') });
test('live verifier requires marker, source identity, canonical article, and excludes drafts', async () => {
  for (const kind of ['ood','life']) {
    const r = make(kind), request = async path => path.includes('/compare/') ? {status:'ahead'} : path.includes('index.ts') || path.includes('meta.ts') ? file(r.sourceText) : [{name:'source',type:'file',sha}];
    const fetchText = async url => url.includes('/deployment.json') ? JSON.stringify({commit:deployed}) : '<html><head><title>New title</title><link rel="canonical" href="'+r.manifest.canonicalUrl+'"></head><body><article data-static-post>Article</article></body></html>';
    assert.equal((await verifyLivePost({repository:r.profile.repository,pull:r.pull,request,fetchText,date})).manifest.slug,r.manifest.slug);
    await assert.rejects(verifyLivePost({repository:r.profile.repository,pull:r.pull,request,fetchText:async url=>url.includes('/deployment.json')?JSON.stringify({commit:'invalid'}):'',date}),/not reached/);
    await assert.rejects(verifyLivePost({repository:r.profile.repository,pull:r.pull,request,fetchText:async url=>url.includes('/deployment.json')?JSON.stringify({commit:deployed}):'<html>generic SPA</html>',date}),/identity/);
  }
  const r=make('life');r.pull.body=r.pull.body.replace('"status":"Recent"','"status":"Draft"');
  assert.deepEqual(await verifyLivePost({repository:r.profile.repository,pull:r.pull,request:async()=>{throw Error('no network expected')},fetchText:async()=>{},date}),{skipped:true});
});
test('only verified GitHub Actions ledger status can finish publishing', () => {
  const good={context:'Wilbert post ledger',state:'success',description:'Published-post ledger verified on Wilbert main; entry 085.',creator:{login:'github-actions[bot]',type:'Bot'}};
  assert.equal(ledgerStatusFromStatuses([]).state,'pending');
  assert.equal(ledgerStatusFromStatuses([{...good,creator:{login:'someone'}}]).state,'pending');
  assert.equal(ledgerStatusFromStatuses([good]).state,'success');
  assert.equal(ledgerStatusFromStatuses([{...good,description:''}]).state,'pending');
  assert.equal(ledgerStatusFromStatuses([{...good,state:'pending',description:'Staged on Wilbert publisher-ledger/reconcile-ourolddad-pr-12; entry 085.'}]).code,'LEDGER_STAGED_AWAITING_MERGE');
  assert.equal(ledgerStatusFromStatuses([{...good,state:'failure'}]).state,'failed');
});

test('curated series enrichment survives same-section reconciliation', () => {
  const record = make('ood','existing');
  record.manifest.format = '';
  const input = tracker.replace('- Synopsis: hand-authored synopsis', '- Section/topic: diary / Recurring feature\n- Synopsis: hand-authored synopsis');
  assert.match(upsertLedger(input,record).content,/Section\/topic: diary \/ Recurring feature/);
});

test('missing tracker identity fails closed', () => {
  assert.throws(() => upsertLedger(tracker.replace('- Site: OurOldDad','- Site: unknown'),make()),/identity is incomplete/);
});

const hash = x => createHash('sha1').update(JSON.stringify(x)).digest('hex');
const fail404 = () => { throw Object.assign(new Error('not found'), {status:404}); };
function fakeLedger(initial = tracker) {
  const refs = new Map(), commits = new Map(), trees = new Map(), writes = [], reads = [];
  const blobs = new Map();
  const buildTree = (content, extra = {}, mode = '100644') => {
    const blob = hash(content); blobs.set(blob, content);
    const child = [{path:LEDGER_PATH.split('/')[1], mode,type:'blob',sha:blob}];
    const childSha = hash(child); trees.set(childSha,{sha:childSha,truncated:false,tree:child});
    const root = [{path:LEDGER_PATH.split('/')[0],mode:'040000',type:'tree',sha:childSha},...Object.entries(extra).map(([path,value])=>({path,mode:'100644',type:'blob',sha:hash(value)}))];
    const tree = hash(root); trees.set(tree,{sha:tree,truncated:false,tree:root});
    return {tree,blob,content,extra,mode};
  };
  const commit = (tree, parents) => {
    const id = hash([tree.tree,parents]); commits.set(id,{...tree,sha:id,parents:parents.map(sha=>({sha}))}); return id;
  };
  refs.set('main',commit(buildTree(initial),[]));
  const state = {
    refs, commits, trees, writes, reads,
    hook: null,
    get main(){return refs.get('main');},
    get content(){return commits.get(refs.get('main')).content;},
    advance(content = state.content, extra = commits.get(state.main).extra, mode='100644'){refs.set('main',commit(buildTree(content,extra,mode),[state.main]));},
    makeBranch(branch, content, extra={}, parent=state.main, mode='100644'){refs.set(branch,commit(buildTree(content,extra,mode),[parent]));},
    promote(branch){refs.set('main',refs.get(branch));},
    async request(path, opts={}) {
      if (state.hook) await state.hook(path,opts);
      if (!opts.method || opts.method === 'GET') {
        reads.push(path);
        if(path.startsWith('/git/ref/heads/')) {
          const branch=path.slice('/git/ref/heads/'.length), id=refs.get(branch);
          if (!id) return fail404();
          return {ref:'refs/heads/'+branch,object:{sha:id,type:'commit'}};
        }
        if(path.startsWith('/git/commits/')) {
          const c=commits.get(path.split('/').at(-1)); if(!c)return fail404();
          return {sha:c.sha,tree:{sha:c.tree},parents:c.parents};
        }
        if(path.startsWith('/git/trees/')) return trees.get(path.split('/').at(-1))||fail404();
        if(path.startsWith('/contents/'+LEDGER_PATH+'?ref=')) {
          const c=commits.get(path.split('?ref=')[1]); if(!c)return fail404();return file(c.content,c.blob);
        }
        if(path.startsWith('/compare/')){
          const [base,head]=path.slice(9).split('...'), a=commits.get(base),b=commits.get(head);
          assert.ok(a&&b);
          const files=[];
          if(a.content!==b.content||a.mode!==b.mode)files.push({filename:LEDGER_PATH,status:'modified'});
          for(const k of new Set([...Object.keys(a.extra),...Object.keys(b.extra)]))if(a.extra[k]!==b.extra[k])files.push({filename:k,status:'modified'});
          let cursor=b, distance=0;
          while(cursor && cursor.sha!==base && cursor.parents.length===1){
            cursor=commits.get(cursor.parents[0].sha);distance++;
          }
          if(cursor?.sha!==base)return {status:'diverged',ahead_by:1,behind_by:1,files};
          return {status:distance?'ahead':'identical',ahead_by:distance,behind_by:0,total_commits:distance,files};
        }
        throw new Error('unexpected read '+path);
      }
      writes.push({path,method:opts.method,body:opts.body});
      assert.equal(opts.method,'POST');
      if(path==='/git/trees'){
        const base=[...commits.values()].find(x=>x.tree===opts.body.base_tree);
        assert.ok(base);assert.equal(opts.body.tree.length,1);assert.equal(opts.body.tree[0].path,LEDGER_PATH);
        const entry=opts.body.tree[0];
        assert.equal(entry.mode,'100644');assert.equal(entry.type,'blob');
        return {sha:buildTree(entry.content,base.extra).tree};
      }
      if(path==='/git/commits'){
        const [parent]=opts.body.parents;assert.equal(opts.body.parents.length,1);
        const base=commits.get(parent), root=trees.get(opts.body.tree);
        const child = trees.get(root.tree.find(e=>e.type==='tree').sha);
        const blob=child.tree[0].sha, content=blobs.get(blob);
        return {sha:commit({tree:root.sha,blob,content,extra:base.extra,mode:child.tree[0].mode},[parent])};
      }
      if(path==='/git/refs'){
        assert.match(opts.body.ref,/^refs\/heads\/publisher-ledger\/reconcile-(?:ourolddad|lifeeducation)-pr-[1-9]\d*(?:-base-[0-9a-f]{40})?$/);
        const branch=opts.body.ref.slice('refs/heads/'.length);
        if(refs.has(branch))throw Object.assign(new Error('exists'),{status:422});
        assert.ok(commits.has(opts.body.sha));
        refs.set(branch,opts.body.sha);
        return {ref:opts.body.ref,object:{sha:opts.body.sha,type:'commit'}};
      }
      throw new Error('unexpected write '+path);
    }
  };
  state.request=state.request.bind(state);
  return state;
}

test('new isolated stage, retry tomorrow, then verified canonical main: exactly three staging writes', async () => {
  for (const kind of ['ood','life']) {
    const r=make(kind), git=fakeLedger(), main=git.main;
    const first=await reconcileLedger(r,git.request);
    assert.equal(first.outcome,'STAGED_AWAITING_PR_MERGE');
    assert.equal(first.branch,ledgerBranchName(r));
    assert.equal(git.main,main); assert.equal(git.content,tracker);
    assert.deepEqual(git.writes.map(w=>w.path),['/git/trees','/git/commits','/git/refs']);
    const second=await reconcileLedger({...r,date:'2026-12-20'},git.request);
    assert.equal(second.changed,false);assert.equal(second.commit,first.commit);assert.equal(git.writes.length,3);
    git.promote(first.branch);
    const third=await reconcileLedger(r,git.request,{verifyOnly:true});
    assert.equal(third.outcome,'VERIFIED_ON_MAIN');assert.equal(third.id,85);assert.equal(git.writes.length,3);
  }
});
test('verification-only absent record is zero-write; main receipt with human edits is zero-write',async()=>{
  const r=make(),git=fakeLedger();
  await assert.rejects(reconcileLedger(r,git.request,{verifyOnly:true}),{code:'LEDGER_MAIN_NOT_VERIFIED'});
  assert.equal(git.writes.length,0);
  const canonical=upsertLedger(tracker,r).content.replace('Source-derived extract:','Owner-edited synopsis:');
  const existing=fakeLedger(canonical);
  assert.equal((await reconcileLedger(r,existing.request)).outcome,'VERIFIED_ON_MAIN');
  assert.equal(existing.writes.length,0);
});
test('newer verified canonical receipt is not rolled back; same-date conflicting receipt fails closed',async()=>{
  const r=make(),latest={...r,prNumber:13,mergedAt:'2026-11-27T00:00:00Z',mergeCommit:deployed,date:'2026-11-27'};
  const newer=fakeLedger(upsertLedger(tracker,latest).content);
  assert.equal((await reconcileLedger(r,newer.request)).outcome,'VERIFIED_ON_MAIN');assert.equal(newer.writes.length,0);
  const conflict=fakeLedger(upsertLedger(tracker,{...r,mergeCommit:deployed}).content);
  await assert.rejects(reconcileLedger(r,conflict.request),{code:'LEDGER_MAIN_VERIFY_FAILED'});
  assert.equal(conflict.writes.length,0);
});
test('genuine stale stage is safely restaged; foreign stages remain fail closed',async()=>{
  const r=make(),branch=ledgerBranchName(r),git=fakeLedger();
  await reconcileLedger(r,git.request);
  const staged=git.refs.get(branch);
  git.advance(git.content,{other:'human edit'});
  const result=await reconcileLedger(r,git.request);
  assert.equal(result.branch,branch+'-base-'+git.main);
  assert.equal(result.id,85); assert.equal(git.refs.get(branch),staged);
  assert.equal(git.writes.length,6);
  assert.deepEqual(git.commits.get(result.commit).extra,{other:'human edit'});
  const retry=await reconcileLedger(r,git.request);
  assert.equal(retry.commit,result.commit);assert.equal(git.writes.length,6);
  git.promote(result.branch);
  assert.equal((await reconcileLedger(r,git.request,{verifyOnly:true})).id,85);
  const foreign=fakeLedger();
  foreign.makeBranch(branch,upsertLedger(tracker,r).content,{other:'foreign change'});
  const foreignTip=foreign.refs.get(branch);
  await assert.rejects(reconcileLedger(r,foreign.request),{code:'LEDGER_BRANCH_CONFLICT'});
  assert.equal(foreign.refs.get(branch),foreignTip);assert.equal(foreign.writes.length,0);
  const tampered=fakeLedger();
  tampered.makeBranch(branch,upsertLedger(tracker,r).content+'\nforeign edit\n');
  await assert.rejects(reconcileLedger(r,tampered.request),{code:'LEDGER_BRANCH_CONFLICT'});
  assert.equal(tampered.writes.length,0);
});
test('concurrent main advance before ref creation rebuilds from new main, preserves human edit',async()=>{
  const r=make(),git=fakeLedger();
  let advanced=false;
  git.hook=(path,opts)=>{if(!advanced&&path==='/git/commits'&&opts.method==='POST'){advanced=true;git.advance(git.content.replace('- old','- owner edit'));}};
  const result=await reconcileLedger(r,git.request);
  assert.equal(result.baseCommit,git.main);assert.equal(git.writes.filter(w=>w.path==='/git/refs').length,1);
  assert.match(git.commits.get(result.commit).content,/- owner edit/);
});
test('ref race with foreign stage never updates or deletes it',async()=>{
  const r=make(),git=fakeLedger(),branch=ledgerBranchName(r);
  let raced=false;
  git.hook=(path,opts)=>{if(!raced&&path==='/git/refs'&&opts.method==='POST'){raced=true;git.makeBranch(branch,tracker+'\nforeign\n');}};
  await assert.rejects(reconcileLedger(r,git.request),{code:'LEDGER_BRANCH_CONFLICT'});
  assert.match(git.commits.get(git.refs.get(branch)).content,/foreign/);
  assert.equal(git.writes.every(w=>w.method==='POST'),true);
});
test('main advances after stage creation recovers within retry budget',async()=>{
  const r=make(),git=fakeLedger();
  let advanced=false;
  git.hook=(path,opts)=>{if(!advanced&&path==='/git/ref/heads/'+ledgerBranchName(r)&&git.refs.has(ledgerBranchName(r))){advanced=true;git.advance(git.content+'\nowner\n');}};
  const result=await reconcileLedger(r,git.request);
  assert.equal(result.branch,ledgerBranchName(r)+'-base-'+git.main);
  assert.equal(result.id,85);
  assert.equal(git.writes.filter(w=>w.path==='/git/refs').length,2);
});
test('two simultaneous sites retain winner and allocate one unique canonical ID to loser',async()=>{
  const a=make('ood'),b=make('life'),git=fakeLedger();
  const first=await reconcileLedger(a,git.request),second=await reconcileLedger(b,git.request);
  assert.equal(first.id,second.id);
  git.promote(first.branch);
  const result=await reconcileLedger(b,git.request);
  assert.equal(result.id,86); assert.equal(result.branch,second.branch+'-base-'+git.main);
  assert.equal(git.refs.get(second.branch),second.commit);
  git.promote(result.branch);
  assert.equal((await reconcileLedger(a,git.request,{verifyOnly:true})).id,85);
  assert.equal((await reconcileLedger(b,git.request,{verifyOnly:true})).id,86);
});
test('stale stage cannot override a changed publication identity or foreign recovery ref',async()=>{
  const r=make('ood','existing'),git=fakeLedger();
  const initial=await reconcileLedger(r,git.request);
  git.advance(git.content.replace('hand-authored synopsis','new owner edit'));
  await assert.rejects(reconcileLedger(r,git.request),{code:'LEDGER_BRANCH_CONFLICT'});
  assert.equal(git.writes.length,3);
  assert.equal(git.refs.get(initial.branch),initial.commit);
  const fresh=fakeLedger();
  const original=await reconcileLedger(make(),fresh.request);
  fresh.advance(fresh.content,{other:'new'});
  const branch=original.branch+'-base-'+fresh.main;
  fresh.makeBranch(branch,fresh.content+'\nforeign\n',{other:'new'});
  await assert.rejects(reconcileLedger(make(),fresh.request),{code:'LEDGER_BRANCH_CONFLICT'});
  assert.equal(fresh.writes.length,3);
});
test('non-regular canonical ledger file fails closed before Git object writes',async()=>{
  const r=make(),git=fakeLedger();
  git.advance(git.content,{},'120000');
  await assert.rejects(reconcileLedger(r,git.request),{code:'LEDGER_TREE_INVALID'});
  assert.equal(git.writes.length,0);
});
const before='1'.repeat(40), after='2'.repeat(40);
function fakeSite(records, {seen=[merge],associated=records.map(r=>({number:r.pull.number})),comparison={}, main=after}={}) {
  const statuses=[];
  async function request(path,opts={}){
    if(path.startsWith('/statuses/')){assert.equal(opts.method,'POST');statuses.push({commit:path.slice(10),...opts.body});return {};}
    if(path==='/git/ref/heads/main')return {ref:'refs/heads/main',object:{sha:main,type:'commit'}};
    if(path==='/compare/'+before+'...'+after)return {status:'ahead',behind_by:0,ahead_by:seen.length,total_commits:seen.length,commits:seen.map(sha=>({sha})),files:[],...comparison};
    if(path.startsWith('/compare/'))return {status:'ahead',ahead_by:1,behind_by:0};
    if(path.startsWith('/commits/'))return associated;
    if(path.startsWith('/pulls/'))return records.find(r=>r.pull.number===Number(path.split('/').at(-1)))?.pull;
    const r=records.find(r=>path.includes(r.manifest.destinationPath.replace(/\/$/,'')));
    if(r&&path.startsWith('/contents/'))return /(?:index\.ts|meta\.ts)/.test(path)?file(r.sourceText):[{name:'source',type:'file',sha}];
    throw new Error('unexpected site request '+path);
  }
  const fetchText=async url=>url.includes('/deployment.json')?JSON.stringify({commit:deployed}):'<html><head><title>New title</title><link rel="canonical" href="'+(records.find(r=>url.startsWith(r.manifest.canonicalUrl+'?'))||records[0]).manifest.canonicalUrl+'"></head><body><article data-static-post>Article</article></body></html>';
  return {request,fetchText,statuses};
}
test('push resolver selects exact merged PRs; ignores unrelated merge and unrelated push',async()=>{
  const r=make(),other=make('ood','other');other.pull={...other.pull,number:13,merge_commit_sha:sha,head:{...other.pull.head,ref:'feature/other'}};
  const site=fakeSite([r,other],{seen:[merge,after]});
  const params={repository:r.profile.repository,request:site.request,pushBefore:before,pushAfter:after};
  assert.deepEqual((await resolveMergedPublisherPulls(params)).map(p=>p.number),[12]);
  assert.deepEqual(await resolveMergedPublisherPulls({...params,request:fakeSite([r],{seen:[after]}).request}),[]);
  assert.equal((await resolveMergedPublisherPulls({repository:r.profile.repository,request:site.request,prNumber:'12'}))[0].number,12);
});
test('push resolver fails closed for zero-before, truncated compare, full page and wrong explicit PR',async()=>{
  const r=make(),params={repository:r.profile.repository,pushBefore:before,pushAfter:after};
  for(const request of [
    fakeSite([r],{seen:[merge,after],comparison:{total_commits:3}}).request,
    fakeSite([r],{seen:[merge,after],associated:Array(100).fill({number:12})}).request,
    fakeSite([r],{seen:[merge]}).request,
  ])await assert.rejects(resolveMergedPublisherPulls({...params,request}),/Unproven/);
  await assert.rejects(resolveMergedPublisherPulls({...params,pushBefore:'0'.repeat(40),request:fakeSite([r]).request}),/Unproven/);
  await assert.rejects(resolveMergedPublisherPulls({repository:r.profile.repository,request:fakeSite([r]).request,prNumber:'012'}),/Unproven/);
});
test('multiple distinct eligible merged PRs returned in deterministic order; duplicate identity fails',async()=>{
  const r=make(),other=make('ood','another');other.pull={...other.pull,number:13,merge_commit_sha:after,merged_at:'2026-11-27T00:00:00Z'};
  const params={repository:r.profile.repository,pushBefore:before,pushAfter:after};
  assert.deepEqual((await resolveMergedPublisherPulls({...params,request:fakeSite([other,r],{seen:[merge,after]}).request})).map(p=>p.number),[12,13]);
  const duplicate=make();duplicate.pull={...duplicate.pull,number:13,merge_commit_sha:after};
  await assert.rejects(resolveMergedPublisherPulls({...params,request:fakeSite([r,duplicate],{seen:[merge,after]}).request}),/Unproven/);
});
test('orchestrator pending stage then canonical success, nonpublic and failed-live never use ledger token',async()=>{
  const r=make(),git=fakeLedger(),site=fakeSite([r]);
  const options={repository:r.profile.repository,request:site.request,fetchText:site.fetchText,prNumber:'12',createLedgerRequest:()=>git.request,date,retries:1,sleep:async()=>{},log:()=>{}};
  const res=await closePostLedger(options);
  assert.equal(res.ok,true);assert.deepEqual(site.statuses.map(s=>s.state),['pending','pending']);
  git.promote(res.results[0].branch);
  const final=await closePostLedger({...options,verifyOnly:true});
  assert.equal(final.results[0].outcome,'VERIFIED_ON_MAIN');assert.equal(site.statuses.at(-1).state,'success');assert.equal(git.writes.length,3);
  const noToken=()=>{throw new Error('must not instantiate ledger requester');};
  const failed=await closePostLedger({...options,createLedgerRequest:noToken,fetchText:async()=>'<html>bad</html>'});
  assert.equal(failed.results[0].code,'LIVE_NOT_VERIFIED');assert.equal(site.statuses.at(-1).state,'failure');
  const draft=make('life');draft.pull.body=draft.pull.body.replace('"status":"Recent"','"status":"Draft"');
  const draftSite=fakeSite([draft]);
  const skip=await closePostLedger({...options,repository:draft.profile.repository,request:draftSite.request,fetchText:async()=>{throw Error('not needed')},createLedgerRequest:noToken});
  assert.equal(skip.results[0].outcome,'SKIPPED_NON_PUBLIC');assert.equal(draftSite.statuses.length,1);
});
test('post-bearing pushes retry empty and partially indexed associations, fail closed on unresolved or truncated evidence',async()=>{
  const r=make(),other=make('ood','another');other.pull={...other.pull,number:13,merge_commit_sha:after,merged_at:'2026-11-27T00:00:00Z'};
  const files=[{filename:'src/content/posts/new-post/index.ts'},{filename:'src/content/posts/another/index.ts'}];
  const site=fakeSite([r,other],{seen:[merge,after],comparison:{files}});
  const params={repository:r.profile.repository,pushBefore:before,pushAfter:after,sleep:async()=>{}};
  let calls=0;
  const lagged=async(p,o)=>p==='/commits/'+after+'/pulls?per_page=100'?(++calls===1?[]:[{number:13}]):p==='/commits/'+merge+'/pulls?per_page=100'?[{number:12}]:site.request(p,o);
  assert.deepEqual((await resolveMergedPublisherPulls({...params,request:lagged})).map(p=>p.number),[12,13]);
  assert.equal(calls,2);
  const partial=async(p,o)=>p==='/commits/'+after+'/pulls?per_page=100'?[]:p.startsWith('/commits/')?[{number:12}]:site.request(p,o);
  await assert.rejects(resolveMergedPublisherPulls({...params,request:partial}),/Unproven/);
  const empty=async(p,o)=>p.startsWith('/commits/')?[]:site.request(p,o);
  await assert.rejects(resolveMergedPublisherPulls({...params,request:empty}),/Unproven/);
  const truncated=fakeSite([r,other],{seen:[merge,after],comparison:{files:Array(300).fill(files[0])}});
  await assert.rejects(resolveMergedPublisherPulls({...params,request:truncated.request}),/Unproven/);
  // Ordinary merged editorial PR can explain post changes without becoming a Publisher job.
  const editorial=make();editorial.pull={...editorial.pull,merge_commit_sha:after,head:{...editorial.pull.head,ref:'editorial/fix'}};
  assert.deepEqual(await resolveMergedPublisherPulls({...params,request:fakeSite([editorial],{seen:[after],comparison:{files}}).request}),[]);
});
test('shared deadline bounds retry sleep and all work I/O; later PRs receive failure without ledger writes',async()=>{
  const r=make(),other=make('ood','another');other.pull={...other.pull,number:13,merge_commit_sha:after,merged_at:'2026-11-27T00:00:00Z'};
  const site=fakeSite([r,other],{seen:[merge,after]});let clock=0,attempts=0,ledgerCalls=0;
  const result=await closePostLedger({repository:r.profile.repository,request:site.request,
    fetchText:async(_url,opts)=>{assert.ok(opts.timeoutMs>0&&opts.timeoutMs<=30000);attempts++;clock+=5000;throw Error('delayed');},
    createLedgerRequest:()=>{ledgerCalls++;throw Error('not reached');},pushBefore:before,pushAfter:after,
    retries:24,retryDelayMs:12000,maxElapsedMs:30000,now:()=>clock,sleep:async ms=>{clock+=ms;},log:()=>{}});
  assert.equal(result.ok,false);assert.equal(result.results.length,2);assert.equal(attempts,3);
  assert.equal(ledgerCalls,0);assert.ok(clock<=30000);
  assert.equal(site.statuses.filter(s=>s.state==='failure').length,2);
  assert.equal(result.results[0].code,'LEDGER_BATCH_DEADLINE');
});
test('status errors isolated at pending, final and failure stages; exact emitted status descriptions round-trip',async()=>{
  const r=make(),other=make('ood','another');other.pull={...other.pull,number:13,merge_commit_sha:after,merged_at:'2026-11-27T00:00:00Z'};
  const site=fakeSite([r,other],{seen:[merge,after]}),git=fakeLedger();
  const opts={repository:r.profile.repository,request:site.request,fetchText:site.fetchText,createLedgerRequest:()=>git.request,
    pushBefore:before,pushAfter:after,retries:1,log:()=>{}};
  const bot=s=>[{...s,creator:{login:'github-actions[bot]',type:'Bot'}}];
  const staged=await closePostLedger(opts);
  assert.equal(staged.ok,true);assert.equal(staged.results.length,2);
  for (const p of [merge,after]) {
    const last=site.statuses.filter(s=>s.commit===p).at(-1);
    assert.equal(ledgerStatusFromStatuses(bot(last)).code,'LEDGER_STAGED_AWAITING_MERGE');
  }
  assert.ok(site.statuses.every(s=>s.description.length<=140));
  git.advance(git.content+'\nowner\n');
  const recovered=await closePostLedger(opts);
  assert.equal(recovered.ok,true);
  assert.ok(recovered.results.every(r=>r.branch.endsWith('-base-'+git.main)));
  assert.ok(site.statuses.every(s=>s.description.length<=140));
  // A genuinely foreign ref still fails closed; status reporting failure
  // must not prevent processing the other publication.
  for(const r of recovered.results)git.makeBranch(r.branch,git.content+'\nforeign\n');
  let failed=false;
  const diverged=await closePostLedger({...opts,request:async(p,o)=>{
    if(p==='/statuses/'+merge&&o.body?.state==='failure'){failed=true;throw Error('sensitive upstream body');}return site.request(p,o);
  }});
  assert.equal(failed,true);assert.equal(diverged.ok,false);assert.equal(diverged.results.length,2);
  assert.equal(diverged.results[0].statusRecorded,false);
  assert.equal(ledgerStatusFromStatuses(bot(site.statuses.at(-1))).code,'LEDGER_BRANCH_CONFLICT');
  const pendingFailed=await closePostLedger({...opts,request:async(p,o)=>{
    if(p==='/statuses/'+merge&&o.body?.state==='pending')throw Error('pending fault');return site.request(p,o);
  }});
  assert.equal(pendingFailed.results.length,2);assert.equal(pendingFailed.ok,false);
  // Canonical verification status success must be recognized by the consumer.
  const verifiedSite=fakeSite([r]);const mainGit=fakeLedger(upsertLedger(tracker,r).content);
  const verified=await closePostLedger({...opts,request:verifiedSite.request,fetchText:verifiedSite.fetchText,createLedgerRequest:()=>mainGit.request,pushBefore:'',pushAfter:'',prNumber:'12',verifyOnly:true});
  assert.equal(verified.ok,true);assert.equal(mainGit.writes.length,0);
  assert.equal(ledgerStatusFromStatuses(bot(verifiedSite.statuses.at(-1))).code,'LEDGER_VERIFIED_ON_MAIN');
});
test('malformed tree, non-commit ref and impossible tracker dates fail before ledger writes',async()=>{
  const r=make(),git=fakeLedger();
  await assert.rejects(reconcileLedger(r,async(p,o)=>p==='/git/ref/heads/main'?{ref:'refs/heads/main',object:{type:'tag',sha:git.main}}:git.request(p,o)),{code:'LEDGER_REF_INVALID'});
  await assert.rejects(reconcileLedger(r,async(p,o)=>p.startsWith('/git/trees/')?{...(await git.request(p,o)),truncated:true}:git.request(p,o)),{code:'LEDGER_TREE_INVALID'});
  assert.equal(git.writes.length,0);
  const badDate=fakeLedger(tracker.replace('2026-11-25','2026-02-31'));
  await assert.rejects(reconcileLedger(r,badDate.request),{code:'LEDGER_MAIN_VERIFY_FAILED'});
  assert.equal(badDate.writes.length,0);
});
