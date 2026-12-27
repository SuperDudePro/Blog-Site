import fs from 'node:fs';
import path from 'node:path';
import {JSDOM} from 'jsdom';
import {postMetadata} from '../src/content/postMetadata.generated';
import {site,sections} from '../src/data/siteContent';
import {getLegacyPostSlug,__oodLegacyInputs} from '../src/data/legacyRoutes';
import type {BlogPost,PostMetadata} from '../src/content/postTypes';
const modules=import.meta.glob<{default:BlogPost}>('../src/content/posts/*/index.ts',{eager:true});
export const state=path.resolve(process.cwd(),'.ood-astro-state');
export const origin='https://ourolddad.com';
export function ensure(ok:unknown,message:string):asserts ok {if(!ok)throw Error(message)}
export function normalize(p:string){if(p==='/index.html')return '/';while(p.length>1&&p.endsWith('/'))p=p.slice(0,-1);return p||'/'}
export type Entry={path:string,kind:string,key?:string,article?:BlogPost};
function plainPath(p:string){
  ensure(p.startsWith('/')&&!p.startsWith('//')&&!p.includes('..')&&!/[?#%\\]/.test(p),'Unsafe catalog path '+p);
  return normalize(p);
}
function published(post:any,where:string){
  ensure(post&&typeof post==='object',where+' missing BlogPost');
  for(const key of ['slug','title','excerpt','section','publishedAt'])ensure(typeof post[key]==='string'&&post[key].trim(),where+' missing '+key);
  ensure(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(post.slug),where+' unsafe slug '+post.slug);
  ensure(!Number.isNaN(Date.parse(post.publishedAt)),where+' invalid publishedAt');
  ensure(post.status===undefined||post.status==='Featured'||post.status==='Recent',where+' unknown publication status');
  for(const key of ['draft','private','unpublished','hidden'])ensure(!post[key],where+' contains nonpublic flag '+key);
  ensure(post.visibility===undefined||post.visibility==='public',where+' nonpublic visibility');
  ensure(post.format===undefined||post.format==='junk-drawer',where+' unsupported format');
}
function collectLegacy(input:any,values:Set<string>,seen=new Set<any>()){
  if(typeof input==='string'){values.add(input);return}
  if(!input||typeof input!=='object'||seen.has(input))return;
  seen.add(input);
  if(input instanceof Map){for(const [k,v] of input){collectLegacy(k,values,seen);collectLegacy(v,values,seen)}return}
  if(input instanceof Set){for(const v of input)collectLegacy(v,values,seen);return}
  for(const [k,v] of Object.entries(input)){values.add(k);collectLegacy(v,values,seen)}
}
function aliasesFor(entries:Entry[]){
  const known=new Set(entries.map(e=>e.path));
  const aliases:Record<string,string>={'/index.html':'/'};
  const input=new Set<string>();collectLegacy(__oodLegacyInputs,input);
  const matched=new Set<string>();
  for(const raw of input){
    let value=raw.trim();
    if(!value||value.length>1500)continue;
    if(value.startsWith(origin+'/'))value=value.slice(origin.length);
    if(value.startsWith('#/'))value=value.slice(1);
    if(!value.startsWith('/'))value='/'+value;
    if(value.startsWith('//')||/[?#%\\]/.test(value)||value.includes('..'))continue;
    const p=normalize(value);
    for(const possible of [p,p+'/']){
      let slug:string|undefined|null;
      try{slug=getLegacyPostSlug(possible)}catch(error){throw Error('src/data/legacyRoutes.ts: getLegacyPostSlug failed for '+possible+': '+error)}
      if(!slug)continue;
      const destination='/post/'+slug;
      ensure(known.has(destination),'Legacy route '+possible+' targets absent post '+destination);
      if(!known.has(p)&&p!=='/index.html'){
        ensure(!aliases[p]||aliases[p]===destination,'Conflicting alias '+p);
        aliases[p]=destination;matched.add(p);
      }
    }
  }
  const pathLiterals=(__oodLegacyInputs as any).literals.filter((v:string)=>v.length>1&&!v.includes('${'));
  ensure(matched.size>0||pathLiterals.length===0,'src/data/legacyRoutes.ts:1 no legacy mapping could be enumerated. Inspect the exported lookup and define its finite alias inventory explicitly.');
  return Object.fromEntries(Object.entries(aliases).sort(([a],[b])=>a.localeCompare(b)));
}
let cached:{entries:Entry[],aliases:Record<string,string>}|undefined;
export function catalog(){
  if(cached)return cached;
  ensure(String(site.url).replace(/\/$/,'')===origin,'src/data/siteContent.ts: site.url is not the production canonical origin');
  ensure(Array.isArray(postMetadata),'src/content/postMetadata.generated.ts: expected exported postMetadata array');
  ensure(Array.isArray(sections),'src/data/siteContent.ts: expected sections array with key properties');
  const keys=sections.map((s:any)=>s.key);
  const expected=['everything','diary','life-education','music-playlists','slow-travel','advice','junk-drawer'];
  ensure(keys.length===new Set(keys).size&&keys.length===expected.length&&expected.every(key=>keys.includes(key)),'Section keys differ from supplied source contract: '+JSON.stringify(keys));
  const originals=new Map<string,BlogPost>();
  for(const [file,module] of Object.entries(modules)){
    const article=module.default;
    published(article,file);
    ensure(typeof article.bodyHtml==='string'&&article.bodyHtml.trim().length>0,file+' empty bodyHtml');
    ensure(!originals.has(article.slug),'Duplicate source slug '+article.slug);
    originals.set(article.slug,article);
  }
  const metadata=[...postMetadata] as PostMetadata[];
  const seen=new Set<string>();
  const entries:Entry[]=[{path:'/',kind:'home'},{path:'/wilbert',kind:'static'},...['categories','archive','playlists','about','contact'].map(key=>({path:'/'+key,kind:key})),...keys.map((key:string)=>({path:'/section/'+key,kind:'section',key}))];
  metadata.sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt));
  for(const meta of metadata){
    published(meta,'Generated metadata');
    ensure(!seen.has(meta.slug),'Duplicate generated slug '+meta.slug);seen.add(meta.slug);
    const article=originals.get(meta.slug);
    ensure(article,'Generated metadata has no source module: '+meta.slug);
    for(const key of ['slug','title','excerpt','seoTitle','seoDescription','section','format','publishedAt','modifiedAt','displayDate','status','heroAlt','cardAlt'] as const){
      ensure(article[key]===meta[key],'Metadata/source mismatch '+meta.slug+' field '+key);
    }
    ensure(keys.includes(article.section)&&article.section!=='everything' as any,'Invalid section '+article.section);
    for(const key of ['heroImage','cardImage'] as const){
      if(article[key]!==undefined)ensure(typeof article[key]==='string','Non-string image '+meta.slug+' '+key);
    }
    entries.push({path:plainPath('/post/'+article.slug),kind:'post',article});
  }
  ensure(originals.size===seen.size,'Unlisted source modules detected. Refusing to expose them or include their client-side chunks: '+[...originals.keys()].filter(s=>!seen.has(s)).join(', '));
  ensure(entries.length===new Set(entries.map(e=>e.path)).size,'Duplicate canonical route');
  const baseline=JSON.parse(fs.readFileSync(path.join(state,'baseline.json'),'utf8')) as string[];
  const actual=new Set(entries.map(e=>e.path));
  const missing=baseline.filter(p=>!actual.has(p));
  const extra=[...actual].filter(p=>!baseline.includes(p));
  ensure(!missing.length&&!extra.length,'Baseline sitemap/catalog mismatch: '+JSON.stringify({missing,extra}));
  const aliases=aliasesFor(entries);
  const manifest={origin,paths:entries.map(e=>e.path),aliases,posts:entries.filter(e=>e.article).map(e=>({slug:e.article!.slug,publishedAt:e.article!.publishedAt,modifiedAt:e.article!.modifiedAt,section:e.article!.format==='junk-drawer'?'junk-drawer':e.article!.section,title:e.article!.title,seoTitle:e.article!.seoTitle,seoDescription:e.article!.seoDescription}))};
  fs.writeFileSync(path.join(state,'catalog.json'),JSON.stringify(manifest,null,2));
  cached={entries,aliases};return cached;
}
