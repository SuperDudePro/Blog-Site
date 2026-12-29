import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {JSDOM} from 'jsdom';
import {tree,work,state,output,check,text,json,save,run,runSource,verifyPin,files,normalize,safePath,canonicalOrigin,pageFile} from './common.mjs';
import {discover} from './adapter.mjs';
import {emitLogin,siteLoginOptions} from '../shared-comments/emit-login.mjs';
import {verifyCommentInventory,verifyArticleCommentMount} from '../shared-comments/verify-article-mounts.mjs';
verifyPin();
execFileSync(process.execPath,['--test','lib/shared-comments/site-runtime/site-runtime.test.mjs','lib/shared-comments/site-runtime/deployment.test.mjs','lib/shared-comments/site-runtime/reader-client.test.mjs'],{cwd:tree,stdio:'inherit'});
const sourceRequire=createRequire(path.join(tree,'package.json'));
for(const name of ['react','react-dom','react-dom/server','react-dom/client'])sourceRequire.resolve(name);
const appPackage=json(path.join(tree,'package.json'));
const sourceScripts=['generate:sitemap','generate:rss','generate:llms','generate:deployment','generate:post-metadata','validate:content','validate:post-contract','generate:section-webps'];
for(const name of sourceScripts)check(appPackage.scripts?.[name],'Required source script missing: '+name);
for(const directory of [state,output]){fs.rmSync(directory,{recursive:true,force:true});fs.mkdirSync(directory,{recursive:true})}
const sourceDist=path.join(tree,'dist');
if(fs.existsSync(sourceDist)){
  const tracked=execFileSync('git',['ls-files','dist'],{cwd:tree,encoding:'utf8'}).trim();
  check(!tracked,'Source dist contains tracked files; cannot use it for isolated validation');
  fs.rmSync(sourceDist,{recursive:true,force:true});
}
const beforePosts=execFileSync('git',['status','--porcelain','--','src/content/posts'],{cwd:tree,encoding:'utf8'});
check(!beforePosts.trim(),'Source posts are not clean');
for(const name of sourceScripts)runSource(name);
verifyPin();
const afterPosts=execFileSync('git',['status','--porcelain','--','src/content/posts'],{cwd:tree,encoding:'utf8'});
check(!afterPosts.trim(),'Source generator changed post files. Stopping.');
const baselineFile=path.join(tree,'public/sitemap.xml');
check(fs.existsSync(baselineFile),'Expected generate:sitemap output public/sitemap.xml; inspect package.json generate:sitemap and its file write destination');
const baselineDom=new JSDOM(text(baselineFile),{contentType:'application/xml'});
const baseline=[...baselineDom.window.document.getElementsByTagNameNS('*','loc')].map(n=>{
  const url=new URL(n.textContent.trim());
  check(url.origin===canonicalOrigin&&!url.search&&!url.hash,'Unexpected canonical sitemap URL '+url.href);
  return safePath(normalize(url.pathname));
});
baselineDom.window.close();
check(baseline.length>0&&new Set(baseline).size===baseline.length,'Baseline sitemap is empty or contains duplicate routes');
save(path.join(state,'baseline.json'),JSON.stringify(baseline.sort(),null,2));
fs.copyFileSync(baselineFile,path.join(state,'source-sitemap.xml'));
const generatedPublic=files(path.join(tree,'public'));
check(generatedPublic.some(f=>/rss|feed/i.test(path.basename(f))&&f.endsWith('.xml')),'No generated RSS XML in public; inspect generate:rss output path');
check(generatedPublic.some(f=>/llms.*\.txt$/i.test(path.basename(f))),'No generated llms text in public; inspect generate:llms output path');
const markerFiles=[...generatedPublic,...files(sourceDist)].filter(f=>/deploy(ment)?[._-]/i.test(path.basename(f)));
check(markerFiles.length>0,'No deployment marker detected. Inspect generate:deployment file destination; candidate must preserve it.');
const sourceDistFiles=files(sourceDist);
for(const file of sourceDistFiles)check(markerFiles.includes(file),'Unexpected source dist output before Astro build: '+file);
const generatedRecords=[...generatedPublic.filter(f=>/rss|feed|llms|deploy|robots/i.test(path.basename(f))),...sourceDistFiles].map(f=>({source:f,destination:path.relative(f.startsWith(sourceDist+path.sep)?sourceDist:path.join(tree,'public'),f)}));
save(path.join(state,'generated-files.json'),JSON.stringify(generatedRecords,null,2));
discover();
const astroPackage=path.join(tree,'node_modules/astro/package.json');
const astroBin=json(astroPackage).bin;
const astro=path.resolve(path.dirname(astroPackage),typeof astroBin==='string'?astroBin:astroBin.astro);
check(fs.existsSync(astro),'Installed Astro CLI entry not found: '+astro);
run(process.execPath,[astro,'build','--config','astro.candidate.config.mjs']);
const catalog=json(path.join(state,'catalog.json'));
check(catalog.origin===canonicalOrigin,'Wrong catalog origin');
check(JSON.stringify([...catalog.paths].sort())===JSON.stringify(baseline),'Final route inventory differs from source sitemap');
if(fs.existsSync(path.join(state,'media')))fs.cpSync(path.join(state,'media'),path.join(output,'ood-media'),{recursive:true});
for(const record of generatedRecords){
  const target=path.join(output,record.destination);
  if(record.source.startsWith(sourceDist+path.sep)){fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(record.source,target)}
  check(fs.existsSync(target)&&fs.readFileSync(target).equals(fs.readFileSync(record.source)),'Generated asset changed or missing: '+record.destination);
}
// Preserve the canonical generator's sitemap bytes and metadata.
fs.copyFileSync(baselineFile,path.join(output,'sitemap.xml'));
function navigation(paths,aliases){
  const canonical=new Set(paths);
  function normalize(p){if(p==='/index.html')return '/';while(p.length>1&&p.endsWith('/'))p=p.slice(0,-1);return p||'/'}
  function known(p){p=normalize(p);return canonical.has(p)?p:Object.prototype.hasOwnProperty.call(aliases,p)?aliases[p]:null}
  function resolveHash(){
    if(!location.hash.startsWith('#/'))return false;
    let url;
    try{url=new URL(location.hash.slice(1),location.origin)}catch{return false}
    if(url.origin!==location.origin)return false;
    const target=known(url.pathname);
    if(target){location.replace(target+url.search+url.hash);return true}
    location.replace('/404.html');return true;
  }
  if(resolveHash())return;
  window.addEventListener('hashchange',event=>{if(resolveHash())event.stopImmediatePropagation()},true);
  document.addEventListener('click',event=>{
    if(event.defaultPrevented||event.button!==0||event.ctrlKey||event.shiftKey||event.altKey||event.metaKey)return;
    const anchor=event.target instanceof Element?event.target.closest('a[href]'):null;
    if(!anchor||anchor.hasAttribute('download')||(anchor.target&&anchor.target!=='_self'))return;
    const raw=anchor.getAttribute('href');
    if(!raw||raw.startsWith('#')&&!raw.startsWith('#/'))return;
    let url;try{url=new URL(anchor.href,location.href)}catch{return}
    if(url.origin!==location.origin)return;
    const target=known(url.pathname);
    if(!target)return;
    if(url.hash&&!url.hash.startsWith('#/')&&normalize(url.pathname)===normalize(location.pathname))return;
    event.preventDefault();event.stopImmediatePropagation();
    location.assign(target+url.search+url.hash);
  },true);
}
save(path.join(output,'ood-navigation.js'),'('+navigation.toString()+')('+JSON.stringify(catalog.paths)+','+JSON.stringify(catalog.aliases)+');\n');
// Aliases are HTTP redirects, not sitemap-indexable HTML documents.
for(const [from,to] of Object.entries(catalog.aliases)){
  safePath(from);safePath(to);if(from==='/index.html')continue;
  check(!catalog.paths.includes(from)&&catalog.paths.includes(to),'Alias is not disjoint from canonical inventory: '+from);
}
save(path.join(state,'redirects.json'),JSON.stringify(Object.entries(catalog.aliases).map(([source,destination])=>({source,destination,permanent:true})),null,2));
fs.copyFileSync(path.join(tree,'public/404.html'),path.join(output,'404.html'));
const alternate404=path.join(output,'404/index.html');
if(!fs.existsSync(path.join(output,'404.html'))&&fs.existsSync(alternate404))fs.copyFileSync(alternate404,path.join(output,'404.html'));
check(fs.existsSync(path.join(output,'404.html')),'Astro did not emit a static 404 document');
emitLogin(siteLoginOptions(tree,output));
const commentEligible=verifyCommentInventory({site:'ood',root:tree,paths:catalog.paths});
const commentsEnabled=process.env.VITE_COMMENTS_ENABLED==='true';
for(const route of [...catalog.paths,'/404']){
  const file=route==='/404'?path.join(output,'404.html'):pageFile(route);
  const dom=new JSDOM(text(file),{url:canonicalOrigin+route});
  try{verifyArticleCommentMount({site:'ood',path:route,doc:dom.window.document,eligible:commentEligible,enabled:commentsEnabled});}
  finally{dom.window.close();}
}
console.log('Comments mounts verified: '+commentEligible.size+' canonical articles, public build '+(commentsEnabled?'enabled':'disabled'));
save(path.join(state,'build-summary.json'),JSON.stringify({pin:execFileSync('git',['rev-parse','HEAD'],{cwd:tree,encoding:'utf8'}).trim(),canonical:catalog.paths.length,articles:catalog.posts.length,aliases:Object.keys(catalog.aliases).length,output},null,2));
console.log(text(path.join(state,'build-summary.json')));
console.log('Candidate only. No deployment performed. Run npm test and npm run validate:existing.');
