import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {makeServer} from './server.mjs';
import {json,state} from './common.mjs';
import {commentBrowserProbe} from '../shared-comments/browser-comment-probe.mjs';
const server=makeServer();
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({ ...(process.env.OOD_CHROMIUM_PATH?{executablePath:process.env.OOD_CHROMIUM_PATH}:{channel:'chrome'}),headless:true,args:['--no-sandbox']});
const routes=json(path.join(state,'catalog.json')).paths;
const errors=[],completed=[];
const commentsEnabled=process.env.VITE_COMMENTS_ENABLED==='true';
const probe=commentBrowserProbe({base,site:'ood',paths:routes,enabled:commentsEnabled});
try{
  const ctx=await browser.newContext({reducedMotion:'reduce',viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await ctx.route('**/*',async r=>{if(await probe.intercept(r))return;return new URL(r.request().url()).origin===base?r.continue():r.abort();});
  const page=await ctx.newPage();let current='';
  page.on('pageerror',e=>errors.push([current,'pageerror',e.message]));
  page.on('console',m=>{if(m.type()==='error'&&/hydration|Minified React|uncaught/i.test(m.text()))errors.push([current,'console',m.text()])});
  for(const p of routes){
    current=p;
    try{
      const before=probe.calls.length;
      const response=await page.goto(base+p,{waitUntil:'load',timeout:25000});
      assert.equal(response.status(),200);
      const info=await page.evaluate(()=>({h1:document.querySelectorAll('main h1').length,main:document.querySelectorAll('main').length,overflow:document.documentElement.scrollWidth>innerWidth+4,images:[...document.querySelectorAll('.post-article img')].every(i=>i.getAttribute('src')&&i.hasAttribute('alt'))}));
      assert.deepEqual(info,{h1:1,main:1,overflow:false,images:true});
      if(p.startsWith('/post/'))assert.ok(await page.locator('article[data-static-post] .post-article').count(),'missing article');
      await probe.verify(page,p,before);
      completed.push(p);
    }catch(e){errors.push([p,'route',e.message]);}
  }
  current='/playlists';
  await page.goto(base+current,{waitUntil:'load'});
  const total=await page.locator('.playlist-directory__card').count();
  assert.ok(total>0,'No playlist cards');
  await page.getByRole('button',{name:/^Year/}).click();
  assert.ok(await page.locator('.playlist-directory__card').count()<total,'Playlist filtering did not update');
  await page.getByRole('button',{name:/^All/}).click();
  assert.equal(await page.locator('.playlist-directory__card').count(),total);
  current=routes.find(p=>p.startsWith('/post/'));
  let before=probe.calls.length;
  await page.goto(base+current,{waitUntil:'load'});
  await page.evaluate(()=>{location.hash='main-content'});
  await page.waitForTimeout(100);
  assert.equal(new URL(page.url()).pathname,current,'Heading hash changed route');
  await probe.verify(page,current,before);
  if(!commentsEnabled){
    await page.getByRole('textbox',{name:'Your response'}).fill('Synthetic no-send draft');
    await page.getByRole('button',{name:'Continue to send'}).click();
    await page.waitForURL(/\/contact\?replyTo=/);
    assert.equal(await page.locator('textarea[name="message"]').inputValue(),'Synthetic no-send draft');
  }else{
    const link=page.locator('a[href^="/post/"]').filter({visible:true});
    const other=await link.evaluateAll((nodes,current)=>nodes.map(n=>n.getAttribute('href')).find(h=>h!==current),current);
    assert(other&&routes.includes(other),'No related article navigation target');
    before=probe.calls.length;
    await page.locator('a[href="'+other+'"]:visible').first().click();
    await page.waitForURL(base+other);
    await probe.verify(page,other,before);
    before=probe.calls.length;
    await page.goBack({waitUntil:'load'});
    await page.waitForURL(u=>u.pathname===current);
    // A browser back/forward cache may restore the previously verified panel without a fetch.
    await probe.verify(page,current,before,{allowCached:true});
  }
  // Only anonymous session reads are mocked; no mail or mutations.
  await page.goto(base+'/#'+current,{waitUntil:'load'});
  await page.waitForURL(base+current);
  assert.equal((await page.goto(base+'/post/__ood_missing_test',{waitUntil:'load'})).status(),404);
  assert.equal((await page.goto(base+'/wilbert/privacy.html',{waitUntil:'load'})).status(),200);
  assert.equal((await page.goto(base+'/wilbert/terms.html',{waitUntil:'load'})).status(),200);
  console.log(JSON.stringify({routes:routes.length,passed:completed.length,playlistCards:total,errors},null,2));
  probe.assertNoViolations();
  assert.deepEqual(errors,[]);
}finally{await browser.close();await new Promise(r=>server.close(r));}
