import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync,readFileSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const ts=createRequire(resolve('package.json'))('typescript');
test('actual reader adapter preserves validated receipts, fails closed, and never replays erase',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'reader-contract-'));
 const prior=globalThis.fetch;
 const requests=[];
 let queue=[];
 try{
  for(const name of ['clientContract','types','client']){
   const source=readFileSync(resolve('src/shared/comments',name+'.ts'),'utf8');
   const result=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext},reportDiagnostics:true});
   assert(!result.diagnostics?.some(d=>d.category===ts.DiagnosticCategory.Error));
   writeFileSync(join(dir,name+'.mjs'),result.outputText.replace(/from ['"]\.\/(clientContract|types)['"]/g,(_m,b)=>'from "./'+b+'.mjs"'));
  }
  globalThis.fetch=async(url,opts)=>{
   requests.push({url,opts,body:opts.body?JSON.parse(opts.body):null});
   assert(queue.length,'Unexpected request');
   const [status,payload]=queue.shift();
   return {ok:status>=200&&status<300,status,json:async()=>payload};
  };
  const {createCommentsClient}=await import(pathToFileURL(join(dir,'client.mjs')).href);
  assert.throws(()=>createCommentsClient('https://elsewhere.test'));
  const api=createCommentsClient(),user={id:'synthetic',displayName:'Reader'},csrf='opaque-session-key',date='2026-12-01T00:00:00.000Z';
  queue.push([200,{ok:true,user,csrf}]);assert.equal((await api.getSession()).csrf,csrf);
  queue.push([200,{ok:true,comments:[],nextCursor:'next'}],[200,{ok:true,comments:[{id:'x',parentId:null,body:'body',status:'pending',createdAt:date}],nextCursor:null}]);
  assert.equal((await api.listOwn({post:'alpha',csrf})).comments.length,1);
  queue.push([200,{ok:true,user,exportedAt:date,comments:[],reports:[{id:'r',post:'alpha',reason:'synthetic',createdAt:date}]}]);
  assert.equal((await api.exportOwnData({csrf})).exportData.reports.length,1);
  queue.push([200,{ok:true,user,exportedAt:date,comments:[]}]);assert.equal((await api.exportOwnData({csrf})).ok,false);
  queue.push([200,{ok:true,comments:null,nextCursor:null}]);assert.equal((await api.listApproved({post:'alpha'})).ok,false);
  // Anonymous reads and initial email requests cannot have an expired comment session.
  queue.push([401,{}],[403,{ok:false,code:'unauthorized'}],[503,{ok:false,code:'service_unavailable'}],[401,{}]);
  for(let i=0;i<3;i++){const result=await api.listApproved({post:'alpha'});assert.equal(result.code,'service_unavailable');assert(!result.error.includes('session expired'));}
  assert.equal(requests.at(-1).opts.credentials,'omit');
  const initial=await api.requestSignIn({email:'fixture@example.test'});assert.equal(initial.code,'service_unavailable');
  queue.push([401,{ok:false,code:'unauthorized'}]);assert.equal((await api.createComment({csrf,post:'alpha',parentId:null,body:'fixture',idempotencyKey:'fake'})).code,'unauthorized');
  queue.push([200,{ok:true}]);assert.equal((await api.createComment({csrf,post:'alpha',parentId:null,body:'fixture',idempotencyKey:'fake'})).ok,false);
  const before=requests.length;
  assert.equal((await api.eraseOwn(csrf,'not-confirmed')).state,'not_confirmed');assert.equal(requests.length,before);
  queue.push([503,{ok:false,code:'service_unavailable',error:'uncertain'}],[200,{ok:true,user:null,csrf:null}]);
  assert.deepEqual(await api.eraseOwn(csrf,'ERASE'),{state:'unconfirmed',session:'ended'});
  assert.equal(requests.filter(r=>r.body?.action==='erase').length,1);
  assert(requests.every(r=>r.opts.cache==='no-store'&&r.opts.redirect==='error'));
  assert.equal(queue.length,0);
 }finally{globalThis.fetch=prior;rmSync(dir,{recursive:true,force:true});}
});
