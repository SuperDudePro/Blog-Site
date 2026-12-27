import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
export const work=path.dirname(fileURLToPath(import.meta.url));
export const tree=path.resolve(work,'../..');
export const output=path.join(tree,'.ood-astro-output');
export const state=path.join(tree,'.ood-astro-state');
export const pin='068139dfcf355f6cc599d0ab4a3d065ed5163069';
export const check=(ok,message)=>{if(!ok)throw Error(message)};
export const text=file=>fs.readFileSync(file,'utf8');
export const json=file=>JSON.parse(text(file));
export const save=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,value)};
export const run=(cmd,args,cwd=tree)=>execFileSync(cmd,args,{cwd,stdio:'inherit',env:{...process.env,ASTRO_TELEMETRY_DISABLED:'1',npm_config_offline:'true',npm_config_audit:'false',npm_config_fund:'false'}});
export function verifyPin(){
  const rev=execFileSync('git',['rev-parse','HEAD'],{cwd:tree,encoding:'utf8'}).trim();
  check(/^[a-f0-9]{40}$/.test(rev),'Candidate requires a real Git checkout');
  for(const dir of ['src/content/posts','src/App.tsx','src/routes.ts','src/data/legacyRoutes.ts','src/content/loadPosts.ts','src/content/postTypes.ts','src/data/siteContent.ts','index.html','package.json']){
    check(fs.existsSync(path.join(tree,dir)),'Missing required source path: '+dir);
    if(dir==='src/content/posts')execFileSync('git',['diff','--exit-code','HEAD','--',dir],{cwd:tree,stdio:'inherit'});
  }
}
export function files(dir){
  if(!fs.existsSync(dir))return [];
  return fs.readdirSync(dir,{withFileTypes:true}).flatMap(entry=>{
    const file=path.join(dir,entry.name);
    check(!entry.isSymbolicLink(),'Unexpected symlink: '+file);
    return entry.isDirectory()?files(file):[file];
  }).sort();
}
export const canonicalOrigin='https://ourolddad.com';
export function normalize(value){
  let p=value;
  if(p==='/index.html')return '/';
  while(p.length>1&&p.endsWith('/'))p=p.slice(0,-1);
  return p||'/';
}
export function pageFile(p){return p==='/'?path.join(output,'index.html'):path.join(output,p.slice(1),'index.html')}
export function safePath(p){
  check(typeof p==='string'&&p.startsWith('/')&&!p.startsWith('//'),'Invalid route: '+p);
  check(!p.includes('..')&&!p.includes('\\')&&!p.includes('?')&&!p.includes('#')&&!p.includes('%')&&!p.includes(String.fromCharCode(0)),'Unsafe static output path: '+p);
  return p;
}
export function runSource(name){
  const pkg=json(path.join(tree,'package.json'));
  const script=pkg.scripts?.[name];
  check(typeof script==='string','Missing source npm script: '+name);
  check(!/(deploy\s|vercel\s|curl\s|wget\s|send-email|publish-newsletter|git\s+push)/i.test(script),'Refusing unexpected operation in '+name+': '+script);
  console.log('SOURCE SCRIPT',name,script);
  run('npm',['--ignore-scripts','run',name]);
}
