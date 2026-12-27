import React from 'react';
import {renderToString} from 'react-dom/server';
import {JSDOM} from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';
import SiteIsland from './components/SiteIsland';
import {installArticle} from './article';
import {getCurrentRoute} from '../src/routes';
import {installDirectory} from './directory';
import {buildPlaylistDirectory} from '../src/content/playlistDirectory';
import {catalog,origin,ensure,type Entry} from './catalog';
const shell=fs.readFileSync(path.resolve(process.cwd(),'index.html'),'utf8');
function globals(window:any,fn:()=>any){
  const values:Record<string,any>={window,document:window.document,location:window.location,history:window.history,navigator:window.navigator,HTMLElement:window.HTMLElement,HTMLAnchorElement:window.HTMLAnchorElement,Node:window.Node,Event:window.Event,CustomEvent:window.CustomEvent,DOMParser:window.DOMParser};
  const previous=new Map<string,PropertyDescriptor|undefined>();
  try{
    for(const [key,value] of Object.entries(values)){
      previous.set(key,Object.getOwnPropertyDescriptor(globalThis,key));
      Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
    }
    return fn();
  }finally{
    for(const [key,descriptor] of previous){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete (globalThis as any)[key]}
  }
}
function escapeJson(value:any){return JSON.stringify(value).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026').replaceAll(String.fromCharCode(8232),'\\u2028').replaceAll(String.fromCharCode(8233),'\\u2029')}
function upsert(doc:Document,selector:string,tag:string,attributes:Record<string,string>){
  const list=Array.from(doc.head.querySelectorAll(selector));
  const node=list.shift()||doc.createElement(tag);
  for(const other of list)other.remove();
  for(const [k,v] of Object.entries(attributes))node.setAttribute(k,v);
  if(!node.parentNode)doc.head.append(node);
  return node;
}
function standardizeHead(doc:Document,entry:Entry){
  const url=origin+entry.path;
  const article=entry.article;
  const title=doc.title.trim();
  const description=doc.querySelector('meta[name=description]')?.getAttribute('content')?.trim();
  ensure(title,'Empty metadata title at '+entry.path+'; inspect src/App.tsx applyRouteMetadata call');
  ensure(description,'Empty metadata description at '+entry.path);
  if(article){
    const desired=article.seoTitle||article.title;
    ensure(title.toLowerCase().includes(desired.toLowerCase())||title.toLowerCase().includes(article.title.toLowerCase()),'Post metadata did not resolve '+entry.path+': '+title);
    if(article.seoDescription)ensure(description===article.seoDescription,'seoDescription mismatch at '+entry.path);
  }
  upsert(doc,'link[rel=canonical]','link',{rel:'canonical',href:url});
  upsert(doc,'meta[property="og:url"]','meta',{property:'og:url',content:url});
  upsert(doc,'meta[property="og:title"]','meta',{property:'og:title',content:title});
  upsert(doc,'meta[property="og:description"]','meta',{property:'og:description',content:description});
  upsert(doc,'meta[property="og:type"]','meta',{property:'og:type',content:article?'article':'website'});
  if(article?.heroImage){
    const image=new URL(article.heroImage,origin).href;
    upsert(doc,'meta[property="og:image"]','meta',{property:'og:image',content:image});
    if(article.heroAlt)upsert(doc,'meta[property="og:image:alt"]','meta',{property:'og:image:alt',content:article.heroAlt});
  }
  const ld=Array.from(doc.head.querySelectorAll('script[type="application/ld+json"]'));
  const structures=ld.map(node=>JSON.parse(node.textContent||'null'));
  function containsArticle(value:any):boolean{
    if(!value||typeof value!=='object')return false;
    const type=value['@type'];
    if((Array.isArray(type)?type:[type]).some(t=>['Article','BlogPosting','NewsArticle'].includes(t)))return true;
    return Object.values(value).some(containsArticle);
  }
  if(!structures.length||(article&&!structures.some(containsArticle))){
    const data:any={'@context':'https://schema.org','@type':article?'BlogPosting':'WebPage',url,name:title,description,mainEntityOfPage:url};
    if(article){data.headline=article.title;data.datePublished=article.publishedAt;data.dateModified=article.modifiedAt||article.publishedAt;if(article.heroImage)data.image=new URL(article.heroImage,origin).href;}
    const script=doc.createElement('script');script.type='application/ld+json';script.textContent=escapeJson(data);doc.head.append(script);
  }
  if(!article&&entry.path!=='/'){
    const node=doc.head.querySelector('script[type="application/ld+json"]');
    ensure(node,'Missing nonarticle structured data');
    const data=JSON.parse(node.textContent||'null');
    const graph=data['@graph']||[data];
    if(!graph.some((item:any)=>item['@type']==='WebPage'&&item.url===url)){
      graph.push({'@type':'WebPage',url,name:title,description});
      node.textContent=escapeJson({'@context':'https://schema.org','@graph':graph});
    }
  }
  for(const node of Array.from(doc.head.querySelectorAll('script:not([type="application/ld+json"]),link[rel=modulepreload],link[rel=preload][as=script],base'))){
    if(node.tagName==='SCRIPT'&&(node.getAttribute('src')?.startsWith('https://www.googletagmanager.com/gtag/js?')||node.textContent?.includes('function gtag()')))continue;
    node.remove();
  }
  for(const node of Array.from(doc.head.querySelectorAll('script[type="application/ld+json"]')))node.textContent=escapeJson(JSON.parse(node.textContent||'null'));
  return doc.head.innerHTML;
}
export function renderEntry(entry:Entry){
  const dom=new JSDOM(shell,{url:origin+entry.path,pretendToBeVisual:true});
  try{
    return globals(dom.window,()=>{
      const route=getCurrentRoute();
      ensure(route&&typeof route==='object','src/routes.ts getCurrentRoute failed at '+entry.path);
      installArticle(entry.article);
      const directory=entry.path==='/playlists'?buildPlaylistDirectory(
        catalog().entries.flatMap(e=>e.article?.section==='music-playlists'?[e.article]:[]),
        post=>Array.from(new dom.window.DOMParser().parseFromString(post.bodyHtml,'text/html').querySelectorAll('a[href]'),a=>a.getAttribute('href')||'')
      ):undefined;
      installDirectory(directory);
      try{
        const html=renderToString(<SiteIsland/>).replace(/<article data-static-post=""/g,'<article data-static-post');
        ensure(html.length>100,'Empty React SSR at '+entry.path);
        if(entry.article)ensure(html.includes(entry.article.bodyHtml),'PostPage did not render complete original bodyHtml: '+entry.path+'. Inspect the logged PostPage state and loader lines.');
        const doc=dom.window.document;
        const root=doc.getElementById('root');
        ensure(root,'index.html: missing #root application mount');
        const head=standardizeHead(doc,entry);
        return {html,head,language:doc.documentElement.lang||'en',bodyClass:doc.body.className,rootClass:root.className,payload:escapeJson(entry.article||null),directory:escapeJson(directory??null),route:JSON.stringify(route)};
      }finally{installArticle(undefined);installDirectory(undefined)}
    });
  }catch(error){throw Error('SSR '+entry.path+': '+String(error),{cause:error})}
  finally{dom.window.close()}
}
