import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { proveFirst } from './first.mjs';
import { githubReaders } from './ports.mjs';
import { envelopeFrom, publicSites } from './publisherProof.mjs';
import { sha } from './base.mjs';
const h='a'.repeat(40), i='b'.repeat(40), j='c'.repeat(40);
for(const [repository,p] of Object.entries(publicSites)){
  const c={...p,repository};
  test(repository+' real publisher REST routes',async()=>{
    const paths=['/git/ref/heads/main','/compare/'+h+'...'+i,'/pulls/42','/commits/'+h+'/pulls?per_page=100','/contents/src/content/posts/new-post?ref='+h,...p.sourceFiles.map(file=>'/contents/src/content/posts/new-post/'+file+'?ref='+i)];
    const seen=[];
    const {request}=githubReaders(c,'synthetic',async(url)=>{seen.push(url);return new Response('{}')});
    for(const path of paths)await request(path);
    assert.deepEqual(seen,paths.map(path=>'https://api.github.com/repos/'+repository+path));
    for(const path of ['/issues','/contents/.github/workflows/new.yml?ref='+h,'/contents/src/content/posts/../private?ref='+h,'//evil.test/','/pulls/4?foo=1'])await assert.rejects(request(path));
    assert.equal(seen.length,paths.length);
  });
  test(repository+' real publisher manifest envelope',()=>{
    const source=p.sourceFiles.map((f)=>f+' content').join('\n');
    const proof={slug:'new-post',parent:i,digest:sha(source)};
    const event={head:h,before:i,merge:j,run:'42',pr:'5',mergedMs:Date.parse('2026-12-27T21:00:00Z')};
    const v={repository,profile:{repository,canonicalPrefix:p.origin+p.route.replace('{slug}','')},manifest:{slug:proof.slug,canonicalUrl:p.origin+p.route.replace('{slug}',proof.slug),status:'Recent',title:'Test article',excerpt:'Test excerpt'},sourceText:source,mergeCommit:j,prNumber:5,mergedAt:'2026-12-27T21:00:00Z'};
    assert.equal(envelopeFrom(c,event,proof,v,h).sourceDigest,proof.digest);
    assert.equal(envelopeFrom(c,event,proof,{skipped:true},h),null);
    for(const bad of [{...v,sourceText:source+'changed'},{...v,repository:'wrong'},{...v,manifest:{...v.manifest,status:'Draft'}},{...v,manifest:{...v.manifest,canonicalUrl:'https://evil.test/'}}])assert.throws(()=>envelopeFrom(c,event,proof,bad,h));
  });
  test(repository+' real first-parent proof binds all '+p.sourceFiles.length+' source files',t=>{
    const root=mkdtempSync(join(tmpdir(),'announce-real-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
    const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
    git('init','-b','main');git('config','user.email','test@example.test');git('config','user.name','Synthetic');
    const commit=()=>{git('add','-A');git('commit','-m','test');return git('rev-parse','HEAD')};
    writeFileSync(join(root,'README'),'baseline');const base=commit();
    const folder=join(root,p.folder.replace('{slug}','new-post'));mkdirSync(folder,{recursive:true});
    const source=p.sourceFiles.map((f)=>f+' source\n');
    for(let n=0;n<p.sourceFiles.length;n++)writeFileSync(join(folder,p.sourceFiles[n]),source[n]);
    const merge=commit();
    const proof=proveFirst(root,{...c,baseline:base,floor:base,history:[]},{head:merge,after:merge,before:base,merge});
    assert.equal(proof.digest,sha(source.join('\n')));
  });
}

test('historic flat and migrated paths cannot be sent as a new post',t=>{
 const root=mkdtempSync(join(tmpdir(),'announce-legacy-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git('init','-b','main');git('config','user.email','test@example.test');git('config','user.name','Synthetic');
 const commit=()=>{git('add','-A');git('commit','-m','test');return git('rev-parse','HEAD')};
 mkdirSync(join(root,'old'),{recursive:true});writeFileSync(join(root,'old','new-post.ts'),'old');const base=commit();
 git('rm','-r','old');const before=commit();
 const p=publicSites['SuperDudePro/Blog-Site'];const folder=join(root,p.folder.replace('{slug}','new-post'));mkdirSync(folder,{recursive:true});writeFileSync(join(folder,'index.ts'),'new');
 const merge=commit();
 assert.equal(proveFirst(root,{...p,baseline:base,floor:base},{head:merge,after:merge,before,merge}),null);
});

import { trustedPush, preparePush } from './publisherProof.mjs';
test('trusted push rejects wrong repo, ref, attempt and foreign workflow',()=>{
 const repository='SuperDudePro/Blog-Site';
 const env={GITHUB_REPOSITORY:repository,GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:'push',GITHUB_REF:'refs/heads/main',GITHUB_RUN_ATTEMPT:'1',GITHUB_WORKFLOW_REF:repository+'/.github/workflows/post-announcements.yml@refs/heads/main',GITHUB_SHA:h,GITHUB_RUN_ID:'42'};
 const payload={repository:{full_name:repository,id:1217708714,owner:{id:268275316}},ref:'refs/heads/main',before:i,after:h,forced:false,created:false,deleted:false};
 assert.equal(trustedPush(env,payload).run,'42');
 for(const bad of [{...payload,forced:true},{...payload,repository:{...payload.repository,id:1}},{...payload,ref:'refs/heads/fork'}])assert.throws(()=>trustedPush(env,bad));
 for(const bad of [{...env,GITHUB_RUN_ATTEMPT:'2'},{...env,GITHUB_EVENT_NAME:'pull_request'},{...env,GITHUB_WORKFLOW_REF:repository+'/.github/workflows/other.yml@refs/heads/main'}])assert.throws(()=>trustedPush(bad,payload));
});
test('real data boundary: new Publisher PR must finish stable live verification',async()=>{
 const repository='SuperDudePro/LifeEducationOrg',p=publicSites[repository],c={...p,repository,floor:i};
 const event={repository,head:h,before:i,after:h,run:'42'};
 const mergedAt='2026-12-27T21:00:00Z',slug='new-post',source='meta source\nbody source',canonicalUrl=p.origin+p.route.replace('{slug}',slug);
 const pull={number:5,base:{ref:'main',repo:{full_name:repository}},head:{repo:{full_name:repository}},merged:true,draft:false,merged_at:mergedAt,merge_commit_sha:j};
 const v={repository,profile:{repository,canonicalPrefix:p.origin+p.route.replace('{slug}','')},manifest:{slug,canonicalUrl,status:'Recent',title:'Test article',excerpt:'Test excerpt'},sourceText:source,mergeCommit:j,prNumber:5,mergedAt};
 const d={resolve:async()=>[pull],request:async()=>({}),fetchText:async()=>JSON.stringify({commit:h}),sleep:async()=>{},now:()=>Date.parse(mergedAt),prove:async()=>({slug,parent:i,digest:sha(source)}),verify:async({fetchText})=>{await fetchText(p.origin+'/deployment.json');await fetchText(p.origin+'/deployment.json');return v;}};
 assert.equal((await preparePush(c,d,event))[0].deployedCommit,h);
 assert.deepEqual(await preparePush(c,{...d,prove:async()=>null},event),[]);
 assert.deepEqual(await preparePush(c,{...d,verify:async()=>({skipped:true})},event),[]);
 let reads=0;
 await assert.rejects(preparePush(c,{...d,fetchText:async()=>JSON.stringify({commit:++reads%2?h:j})},event),/live-verification-unavailable/);
 await assert.rejects(preparePush(c,{...d,resolve:async()=>[{...pull,draft:true}]},event),/pull-identity/);
});
