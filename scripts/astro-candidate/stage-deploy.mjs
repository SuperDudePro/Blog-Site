import fs from 'node:fs';
import path from 'node:path';
import {output,tree,state,json,run,check} from './common.mjs';
// Retain legacy content-hashed /assets URLs from the existing Vite renderer.
// Do not retain stale pages or old entry bundles as entry pages.
run('npm',['exec','--','vite','build']);
const dist=path.join(tree,'dist');
const legacyAssets=path.join(dist,'assets');
const temp=path.join(state,'legacy-assets');
fs.rmSync(temp,{recursive:true,force:true});
if(fs.existsSync(legacyAssets))fs.cpSync(legacyAssets,temp,{recursive:true});
fs.rmSync(dist,{recursive:true,force:true});
fs.cpSync(output,dist,{recursive:true});
if(fs.existsSync(temp))fs.cpSync(temp,path.join(dist,'assets'),{recursive:true,force:false,errorOnExist:true});
const redirects=json(path.join(state,'redirects.json'));
const recorded=json(path.join(tree,'redirects.json')).redirects.filter(r=>r.note==='Explicit historical slug redirect retained by Astro migration.');
const actual=json(path.join(tree,'vercel.json')).redirects;
for(const entry of recorded){
  check(redirects.some(r=>r.source===entry.source&&r.destination===entry.destination),'Legacy redirect target no longer matches catalog: '+entry.source);
  check(actual.some(r=>r.source===entry.source&&r.destination===entry.destination&&r.permanent===true),'Vercel redirect missing: '+entry.source);
}
console.log('Verified deploy staging:',json(path.join(state,'build-summary.json')).canonical,'canonical routes; preserved legacy assets and actual redirect settings.');
