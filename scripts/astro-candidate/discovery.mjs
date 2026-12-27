import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {tree,output,check,verifyPin,runSource} from './common.mjs';
verifyPin();
const dist=path.join(tree,'dist');
check(fs.existsSync(path.join(output,'index.html')),'Build the candidate first');
check(!execFileSync('git',['ls-files','dist'],{cwd:tree,encoding:'utf8'}).trim(),'Cannot replace tracked dist');
const backup=path.join(tree,'.ood-dist-before-validation');
check(!fs.existsSync(backup),'Unexpected old validation backup');
if(fs.existsSync(dist))fs.renameSync(dist,backup);
try{
  fs.cpSync(output,dist,{recursive:true});
  for(const name of ['validate:discovery','validate:post-discovery'])runSource(name);
}finally{
  fs.rmSync(dist,{recursive:true,force:true});
  if(fs.existsSync(backup))fs.renameSync(backup,dist);
}
console.log('Existing discovery validators completed against a disposable copy of the Astro output.');
