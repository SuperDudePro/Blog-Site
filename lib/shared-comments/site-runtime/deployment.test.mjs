import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {writeCommentsManifest} from '../../../scripts/comments-manifest.mjs';
test('exact canonical sitemap generates a stable importable site allowlist',async()=>{
 const temp=mkdtempSync(join(tmpdir(),'comments-map-'));
 try{
 const xml='<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://ourolddad.com/</loc></url><url><loc>https://ourolddad.com/post/alpha</loc></url></urlset>';
 const options={origin:'https://ourolddad.com',prefix:'/post/'};
 assert.deepEqual(writeCommentsManifest(xml,options,temp),['alpha']);
 assert.equal(readFileSync(join(temp,'lib/shared-comments/published.generated.mjs'),'utf8'),'export default ["alpha"];\n');
 assert.deepEqual(JSON.parse(readFileSync(join(temp,'src/shared/comments/published.generated.json'),'utf8')),['alpha']);
 assert.throws(()=>writeCommentsManifest(xml.replace('https://ourolddad.com/post/alpha','https://example.test/post/alpha'),options,temp));
 }finally{rmSync(temp,{recursive:true,force:true})}
});

import {verifyCommentInventory,verifyArticleCommentMount} from '../../../scripts/shared-comments/verify-article-mounts.mjs';
import {writeFileSync} from 'node:fs';
test('all canonical article slugs exactly match both generated comments manifests',()=>{
 const temp=mkdtempSync(join(tmpdir(),'comment-inventory-'));
 try{
  for(const [site,origin,prefix] of [['ood','https://ourolddad.com','/post/'],['le','https://www.lifeeducation.org','/posts/']]){
   const paths=['/',prefix+'alpha',prefix+'beta-2','/about'];
   const xml='<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+paths.map(p=>'<url><loc>'+origin+p+'</loc></url>').join('')+'</urlset>';
   writeCommentsManifest(xml,{origin,prefix},temp);
   assert.deepEqual([...verifyCommentInventory({site,root:temp,paths})],['alpha','beta-2']);
   assert.throws(()=>verifyCommentInventory({site,root:temp,paths:[...paths,prefix+'gamma']}),/Reader manifest differs/);
   assert.throws(()=>verifyCommentInventory({site,root:temp,paths:[...paths,paths[1]]}),/duplicate canonical/);
   assert.throws(()=>verifyCommentInventory({site,root:temp,paths:[...paths,prefix+'a--b']}),/Invalid eligible/);
   writeFileSync(join(temp,'lib/shared-comments/published.generated.mjs'),'export default ["alpha"];\n');
   assert.throws(()=>verifyCommentInventory({site,root:temp,paths}),/Server manifest differs/);
  }
 }finally{rmSync(temp,{recursive:true,force:true})}
});
test('build verifier rejects duplicate, missing, stale or hidden article comment mounts and legacy fallbacks',()=>{
 function panel(slug,heading='Reader Comments',hidden=false){
  return {getAttribute:k=>k==='data-comment-post'?slug:null,querySelectorAll:k=>k==='h2.sc-heading'?[{textContent:heading}]:[],querySelector:()=>({textContent:heading}),closest:()=>hidden?{}:null};
 }
 const old=slug=>({querySelectorAll:k=>k==='form.post-response__form'?[{}]:[],querySelector:()=>({id:'post-response-'+slug})});
 const eligible=new Set(['alpha']);
 const check=(site,path,enabled,panels=[],prompts=[])=>verifyArticleCommentMount({site,path,enabled,eligible,doc:{querySelectorAll:k=>k==='.sc-root'?panels:k==='.post-response'?prompts:[]}});
 for(const [site,prefix] of [['ood','/post/'],['le','/posts/']]){
  const route=prefix+'alpha',good=panel('alpha');
  check(site,route,true,[good]);check(site,route,false,[],site==='ood'?[old('alpha')]:[]);
  check(site,'/about',false);check(site,'/about',true);
  for(const bad of [[],[good,good],[panel('beta')],[panel('alpha','Wrong')],[panel('alpha','Reader Comments',true)]])assert.throws(()=>check(site,route,true,bad));
  assert.throws(()=>check(site,route,true,[good],[old('alpha')]),/legacy response form/);
  assert.throws(()=>check(site,'/about',true,[good]),/comments mount count/);
  assert.throws(()=>check(site,prefix+'beta',true,[good]),/Article not eligible/);
  if(site==='ood'){
   assert.throws(()=>check(site,route,false,[],[]),/legacy response form/);
   assert.throws(()=>check(site,route,false,[],[old('alpha'),old('alpha')]),/legacy response form/);
   assert.throws(()=>check(site,route,false,[],[old('beta')]),/incorrect article/);
  }else assert.throws(()=>check(site,route,false,[],[old('alpha')]),/legacy response form/);
 }
});

import {commentBrowserProbe} from '../../../scripts/shared-comments/browser-comment-probe.mjs';
test('localhost browser mock admits only approved-list and anonymous session reads',async()=>{
 const base='http://127.0.0.1:1234';
 function route(url,method='GET',body=null){
  let decision;
  return {request:()=>({url:()=>url,method:()=>method,postData:()=>body}),fulfill:async x=>{decision=['fulfilled',JSON.parse(x.body)]},abort:async()=>{decision=['aborted']},decision:()=>decision};
 }
 for(const [site,prefix] of [['ood','/post/'],['le','/posts/']]){
  const paths=[prefix+'alpha',prefix+'beta'];
  const probe=commentBrowserProbe({base,site,paths,enabled:true});
  const first=route(base+'/api/comments?post=alpha'),second=route(base+'/api/comments?post=beta');
  const session=route(base+'/api/comments','POST','{"action":"session"}');
  for(const r of [first,second,session])assert.equal(await probe.intercept(r),true);
  assert.equal(first.decision()[1].comments[0].body,'Synthetic comments fixture for alpha');
  assert.equal(second.decision()[1].comments[0].body,'Synthetic comments fixture for beta');
  assert.deepEqual(session.decision()[1],{ok:true,user:null,csrf:null});
  assert.deepEqual(probe.calls,[{action:'get',slug:'alpha'},{action:'get',slug:'beta'},{action:'session'}]);
  assert.equal(await probe.intercept(route(base+'/api/contact')),false);
  probe.assertNoViolations();
  for(const bad of [
   route('https://example.test/api/comments?post=alpha'),
   route(base+'/api/comments?post=unknown'),
   route(base+'/api/comments?post=alpha&post=alpha'),
   route(base+'/api/comments?post=alpha&email=fixture'),
   route(base+'/api/comments','POST','{"action":"signin","email":"fixture@example.invalid"}'),
   route(base+'/api/comments','POST','{"action":"session","extra":true}')
  ]){
   assert.equal(await probe.intercept(bad),true);assert.deepEqual(bad.decision(),['aborted']);
  }
  assert.throws(()=>probe.assertNoViolations());
  const disabled=commentBrowserProbe({base,site,paths,enabled:false});
  const blocked=route(base+'/api/comments?post=alpha');
  assert.equal(await disabled.intercept(blocked),true);assert.deepEqual(blocked.decision(),['aborted']);assert.deepEqual(disabled.calls,[]);
  assert.throws(()=>disabled.assertNoViolations());
 }
});
