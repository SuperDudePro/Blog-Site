import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {output,state,json,normalize,pageFile} from './common.mjs';
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.xml':'application/xml; charset=utf-8','.txt':'text/plain; charset=utf-8','.webp':'image/webp','.avif':'image/avif','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.gif':'image/gif','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.pdf':'application/pdf','.mp3':'audio/mpeg','.mp4':'video/mp4','.webmanifest':'application/manifest+json'};
export function makeServer(){
  const catalog=json(path.join(state,'catalog.json'));
  const known=new Set(catalog.paths);
  return http.createServer((req,res)=>{
    const send=(status,file)=>{
      res.writeHead(status,{'content-type':types[path.extname(file).toLowerCase()]||'application/octet-stream','cache-control':'no-store','x-content-type-options':'nosniff'});
      if(req.method==='HEAD')return res.end();
      fs.createReadStream(file).on('error',()=>res.destroy()).pipe(res);
    };
    const missing=()=>send(404,path.join(output,'404.html'));
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405,{Allow:'GET, HEAD'});return res.end()}
    let url;
    try{url=new URL(req.url,'http://127.0.0.1');}catch{return missing()}
    const raw=url.pathname;
    if(raw==='/api'||raw.startsWith('/api/')||raw.includes('\\')||/%2f|%5c|%00/i.test(raw))return missing();
    let decoded;try{decoded=decodeURIComponent(raw)}catch{return missing()}
    if(decoded.split('/').some(part=>part==='..'||part==='.'||part.startsWith('.git')))return missing();
    const route=normalize(decoded);
    const redirect=destination=>{res.writeHead(308,{Location:destination+url.search,'cache-control':'no-store'});res.end()};
    if(raw==='/index.html')return redirect('/');
    if(Object.prototype.hasOwnProperty.call(catalog.aliases,route))return redirect(catalog.aliases[route]);
    if(known.has(route)){
      if(raw!==route)return redirect(route);
      return send(200,pageFile(route));
    }
    if(route==='/comments-login'){
      const login=path.join(output,'comments-login/index.html');
      if(!fs.existsSync(login))return missing();
      if(raw!=='/comments-login/')return redirect('/comments-login/');
      return send(200,login);
    }
    if(route==='/404'||route==='/404.html')return missing();
    const file=path.resolve(output,'.'+decoded);
    if(!file.startsWith(output+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return missing();
    if(file.endsWith('.html')&&!['/wilbert/privacy.html','/wilbert/terms.html'].includes(decoded))return missing();
    return send(200,file);
  });
}
