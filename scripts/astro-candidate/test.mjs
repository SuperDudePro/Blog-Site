import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {output,state,tree,json,text,normalize,pageFile,canonicalOrigin,verifyPin,files} from './common.mjs';
import {makeServer} from './server.mjs';
import {verifyLogin,siteLoginOptions} from '../shared-comments/emit-login.mjs';
import {live} from '../../publisher/announce/site-binding.mjs';
verifyPin();
const manifest=json(path.join(state,'catalog.json'));
const baseline=json(path.join(state,'baseline.json'));
assert.deepEqual([...manifest.paths].sort(),baseline,'Baseline route inventory');
assert.equal(manifest.origin,canonicalOrigin);
const canonical=new Set(manifest.paths);
const aliases=manifest.aliases;
const posts=new Map(manifest.posts.map(p=>['/post/'+p.slug,p]));
const sitemap=new JSDOM(text(path.join(output,'sitemap.xml')),{contentType:'application/xml'});
const locations=[...sitemap.window.document.getElementsByTagNameNS('*','loc')].map(n=>n.textContent);
assert.deepEqual(locations.sort(),manifest.paths.map(p=>canonicalOrigin+p).sort());
sitemap.window.close();
const linkSets=new Map();
const report={canonical:0,posts:0,legacy:0,localAssets:0,externalLinks:0,structuredData:0,notes:[]};
function inspectAsset(raw,route){
  if(!raw||raw.startsWith('data:')||raw.startsWith('blob:'))return;
  const url=new URL(raw,canonicalOrigin+route);
  if(url.origin!==canonicalOrigin)return;
  const file=path.resolve(output,'.'+decodeURIComponent(url.pathname));
  assert.ok(file.startsWith(output+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile(),route+' missing local asset '+raw);
  report.localAssets++;
}
function hasArticle(data){
  if(!data||typeof data!=='object')return false;
  const t=data['@type'];
  return (Array.isArray(t)?t:[t]).some(v=>['Article','BlogPosting','NewsArticle'].includes(v))||Object.values(data).some(hasArticle);
}
for(const route of manifest.paths){
  const file=pageFile(route);
  assert.ok(fs.existsSync(file),'Missing '+route);
  const source=text(file);
  const dom=new JSDOM(source,{url:canonicalOrigin+route});
  const doc=dom.window.document;
  if(route==='/wilbert'){
    for(const source of files(path.join(tree,'public/wilbert'))){
      const target=path.join(output,'wilbert',path.relative(path.join(tree,'public/wilbert'),source));
      assert.ok(fs.readFileSync(source).equals(fs.readFileSync(target)),'Wilbert public file differs: '+target);
    }
    assert.equal(doc.querySelector('link[rel=canonical]').href,canonicalOrigin+route);
    assert.ok(doc.querySelector('main')?.textContent.trim());
    report.canonical++;dom.window.close();continue;
  }
  const root=doc.getElementById('root');
  assert.ok(root&&root.textContent.trim().length>20,'No readable SSR content '+route);
  assert.equal(doc.querySelectorAll('link[rel=canonical]').length,1,'Canonical count '+route);
  assert.equal(doc.querySelector('link[rel=canonical]').href,canonicalOrigin+route,'Canonical URL '+route);
  assert.equal(doc.querySelectorAll('title').length,1,'Title count '+route);
  assert.ok(doc.title.trim(),'Empty title '+route);
  assert.ok(doc.querySelector('meta[name=description]')?.content.trim(),'Empty description '+route);
  assert.ok(!/noindex/i.test(doc.querySelector('meta[name=robots]')?.content||''),'Published page is noindex '+route);
  assert.equal(doc.querySelector('meta[property="og:url"]')?.content,canonicalOrigin+route);
  const structured=[...doc.querySelectorAll('script[type="application/ld+json"]')].map(n=>JSON.parse(n.textContent));
  assert.ok(structured.length,'Missing JSON-LD '+route);report.structuredData+=structured.length;
  const payload=JSON.parse(doc.getElementById('ood-article')?.textContent||'null');
  if(posts.has(route)){
    const meta=posts.get(route);
    const proof=live.article(source,canonicalOrigin+route);
    assert.equal(proof.title,meta.title,'Existing publisher article title mismatch '+route);
    assert.ok(proof.staticArticle,'Existing production publisher rejected '+route);
    assert.equal(doc.querySelectorAll('article[data-static-post]').length,1);
    assert.equal(payload.slug,meta.slug,'Wrong post payload '+route);
    assert.ok(payload.bodyHtml?.trim(),'Empty body '+route);
    assert.ok(source.includes(payload.bodyHtml),'Original complete body not present '+route);
    const fragment=JSDOM.fragment(payload.bodyHtml);
    const normalized=v=>v.replace(/\s+/g,' ').trim();
    const bodyText=normalized(fragment.textContent);
    if(bodyText)assert.ok(normalized(root.textContent).includes(bodyText),'No-JS article body is incomplete '+route);
    else assert.ok(root.querySelector('img,video,audio,iframe,figure'),'Empty nontext article '+route);
    assert.ok(structured.some(hasArticle),'Missing article JSON-LD '+route);
    if(meta.seoDescription)assert.equal(doc.querySelector('meta[name=description]').content,meta.seoDescription);
    for(const image of ['heroImage','cardImage'])if(payload[image])inspectAsset(payload[image],route);
    report.posts++;
  }else assert.equal(payload,null,'Unexpected article on '+route);
  for(const image of root.querySelectorAll('img')){
    assert.ok(image.hasAttribute('alt'),'Missing image alt at '+route+': '+image.getAttribute('src'));
    inspectAsset(image.getAttribute('src'),route);
  }
  for(const node of doc.querySelectorAll('script[src],link[rel=stylesheet],link[rel=modulepreload],source[src],video[poster]'))inspectAsset(node.getAttribute('src')||node.getAttribute('href')||node.getAttribute('poster'),route);
  const links=new Set();
  for(const a of root.querySelectorAll('a[href]')){
    const href=a.getAttribute('href');
    if(!href||href.startsWith('mailto:')||href.startsWith('tel:'))continue;
    assert.ok(!/^javascript:/i.test(href),'Unexpected script URL '+route);
    const u=new URL(href,canonicalOrigin+route);
    if(u.origin!==canonicalOrigin){report.externalLinks++;continue}
    let destination=normalize(u.pathname);
    if(u.hash.startsWith('#/'))destination=normalize(new URL(u.hash.slice(1),canonicalOrigin).pathname);
    if(Object.prototype.hasOwnProperty.call(aliases,destination))destination=aliases[destination];
    links.add(destination);
    if(destination.startsWith('/post/')||destination.startsWith('/section/'))assert.ok(canonical.has(destination),'Broken internal navigation '+route+' → '+destination);
  }
  linkSets.set(route,links);
  assert.ok(doc.querySelector('script[src="/ood-navigation.js"]'),'Missing navigation bridge '+route);
  report.canonical++;dom.window.close();
}
const requireLink=(from,to)=>assert.ok(linkSets.get(from)?.has(to),from+' does not expose expected link '+to+' in SSR HTML');
for(const p of ['/categories','/archive','/playlists','/about','/contact'])requireLink('/',p);
for(const p of manifest.paths.filter(v=>v.startsWith('/section/')))requireLink('/categories',p);
for(const article of manifest.posts){
  const target='/post/'+article.slug;
  requireLink('/archive',target);
  requireLink('/section/everything',target);
  requireLink('/section/'+article.section,target);
}
for(const article of manifest.posts.filter(p=>p.section==='music-playlists')){
  if(!linkSets.get('/playlists').has('/post/'+article.slug))report.notes.push('Confirm playlist-directory selection rule for '+article.slug+' against the original PlaylistDirectoryPage.');
}
for(const [from,to] of Object.entries(aliases)){
  assert.ok(canonical.has(to),'Unknown alias destination '+to);
  if(from==='/index.html')continue;
  assert.ok(!fs.existsSync(pageFile(from)),'Alias unexpectedly emitted static index: '+from);report.legacy++;
}
verifyLogin(siteLoginOptions(tree,output));
assert.ok(!canonical.has('/comments-login'),'Login is not an editorial route');
const expectedPages=new Set(manifest.paths.map(p=>pageFile(p)));
expectedPages.add(path.join(output,'comments-login/index.html'));

for(const f of files(path.join(tree,'public/wilbert')).filter(f=>f.endsWith('.html')))expectedPages.add(path.join(output,'wilbert',path.relative(path.join(tree,'public/wilbert'),f)));
expectedPages.add(path.join(output,'404.html'));expectedPages.add(path.join(output,'404/index.html'));
for(const file of files(output).filter(f=>f.endsWith('.html')))assert.ok(expectedPages.has(file),'Uncatalogued HTML page: '+file);
const notFound=new JSDOM(text(path.join(output,'404.html')));
assert.ok(fs.readFileSync(path.join(output,'404.html')).equals(fs.readFileSync(path.join(tree,'public/404.html'))),'Existing 404 page must be preserved');
assert.ok(notFound.window.document.querySelector('main h1'));
assert.ok(!notFound.window.document.querySelector('#root'));
assert.match(notFound.window.document.querySelector('meta[name=robots]').content,/noindex/);
notFound.window.close();
for(const record of json(path.join(state,'generated-files.json'))){
  assert.ok(fs.readFileSync(record.source).equals(fs.readFileSync(path.join(output,record.destination))),'Discovery artifact differs: '+record.destination);
}
const server=makeServer();
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try{
  const base='http://127.0.0.1:'+server.address().port;
  const request=p=>fetch(base+p,{redirect:'manual',method:'HEAD'});
  for(const p of manifest.paths){
    assert.equal((await request(p)).status,200,'HTTP '+p);
    if(p!=='/'){
      const slash=await request(p+'/');assert.equal(slash.status,308);assert.equal(slash.headers.get('location'),p);
    }
  }
  for(const [p,to] of Object.entries(aliases)){
    const response=await request(p);assert.equal(response.status,308,'Alias status '+p);assert.equal(response.headers.get('location'),to);
  }
  for(const p of ['/__ood_missing_8cf8','/post/__ood_missing_8cf8','/section/__ood_missing_8cf8','/404.html','/api/subscribe'])assert.equal((await request(p)).status,404,'Unknown path '+p);
}finally{await new Promise(resolve=>server.close(resolve))}
fs.writeFileSync(path.join(state,'test-report.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify(report,null,2));
console.log('Static and localhost QA complete. Browser interaction, accessibility and visual comparison remain separate gates.');
