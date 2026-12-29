// Optional existing localhost browser suites only. Never contact Redis, mail, or real sites.
import assert from 'node:assert/strict';
const SLUG=/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
export function commentBrowserProbe({base,site,paths,enabled}){
 const prefix=site==='ood'?'/post/':'/posts/';
 const slugs=new Set(paths.filter(p=>p.startsWith(prefix)).map(p=>p.slice(prefix.length)));
 const calls=[],violations=[];
 const textFor=slug=>'Synthetic comments fixture for '+slug;
 const responseFor=slug=>({ok:true,nextCursor:null,comments:[{id:'1760000000000-'+'a'.repeat(32),parentId:null,author:'Fixture Reader',body:textFor(slug),createdAt:'2025-10-09T08:53:20.000Z'}]});
 const finish=(route,payload)=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(payload)});
 return {
  calls,
  async intercept(route){
   const req=route.request(),url=new URL(req.url());
   if(url.pathname!=='/api/comments')return false;
   if(url.origin!==base||!enabled){violations.push('Unexpected comments request');await route.abort('blockedbyclient');return true}
   if(req.method()==='GET'){
    const slug=url.searchParams.get('post');
    if(SLUG.test(slug||'')&&slugs.has(slug)&&url.searchParams.getAll('post').length===1&&[...url.searchParams.keys()].every(k=>k==='post')){
     calls.push({action:'get',slug});await finish(route,responseFor(slug));return true;
    }
   }else if(req.method()==='POST'&&!url.search){
    try{
     const payload=JSON.parse(req.postData()||'null');
     if(payload&&Object.keys(payload).length===1&&payload.action==='session'){
      calls.push({action:'session'});await finish(route,{ok:true,user:null,csrf:null});return true;
     }
    }catch{}
   }
   violations.push('Unexpected comments operation');await route.abort('blockedbyclient');return true;
  },
  async verify(page,path,before,{allowCached=false}={}){
   const slug=path.startsWith(prefix)?path.slice(prefix.length):null;
   const article=slugs.has(slug),live=enabled&&article;
   if(live){
    const panel=page.locator('.sc-root');
    await panel.getByText(textFor(slug),{exact:true}).waitFor({state:'visible'});
    await panel.getByRole('button',{name:'Sign in to comment',exact:true}).waitFor({state:'visible'});
    assert.equal(await panel.count(),1,'Duplicate comments panel '+path);
    assert.equal(await panel.getAttribute('data-comment-post'),slug,'Stale comments post '+path);
    assert.equal(await page.locator('.post-response').count(),0,'Duplicate legacy composer '+path);
    const read=calls.slice(before).filter(c=>c.action==='get');
    if(!allowCached||read.length)assert.deepEqual(read,[{action:'get',slug}],'Unexpected comment read(s) '+path);
    assert.deepEqual(await panel.locator('.sc-body').allTextContents(),[textFor(slug)],'Stale or duplicate comment body '+path);
   }else{
    assert.equal(await page.locator('.sc-root').count(),0,'Unexpected comments panel '+path);
    assert.equal(await page.locator('.post-response').count(),!enabled&&article&&site==='ood'?1:0,'Unexpected legacy composer '+path);
    assert.equal(calls.length,before,'Unexpected comments request '+path);
   }
   assert.deepEqual(violations,[]);
  },
  assertNoViolations(){assert.deepEqual(violations,[]);if(!enabled)assert.deepEqual(calls,[])}
 };
}
