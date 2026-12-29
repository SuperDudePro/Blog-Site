import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {emitLogin} from '../../../scripts/shared-comments/emit-login.mjs';
const ids=['qualification-panel','qualification-key','qualification-email','login-status','login-form','login-name','login-submit','qualification-signin','qualification-action','qualification-result','qualification-operation','qualification-id','qualification-body'];
async function fixture(){
 const root=mkdtempSync(join(tmpdir(),'qualification-security-'));
 const base=resolve('.');
 emitLogin({outputDir:root,contractSource:join(base,'src/shared/comments/clientContract.ts'),pageSource:join(base,'scripts/shared-comments/login-page.mjs'),qualification:true});
 const {mountQualification}=await import(pathToFileURL(join(root,'comments-login/login-page.mjs')).href);
 const calls=[],queue=[],eventMap={};
 const nodes=Object.fromEntries(ids.map(id=>[id,{value:'',hidden:true,textContent:'',events:{},addEventListener(type,fn){this.events[type]=fn;}}]));
 const doc={getElementById:id=>nodes[id]}, win={location:{pathname:'/comments-login/',search:'',hash:''},history:{state:null,replaceState(){}},addEventListener:(type,fn)=>eventMap[type]=fn};
 let i=0;
 const session={ok:true,user:{id:'a'.repeat(64),displayName:'Synthetic'},csrf:'fixture-csrf'};
 const key='b2'.repeat(32);
 mountQualification({window:win,document:doc,fetchImpl:async(url,opts)=>{calls.push({url,opts,body:opts.body?JSON.parse(opts.body):null});assert(queue.length);const r=queue.shift();if(r.throw)throw Error('fixture network failure');return {ok:r.httpOk!==false,json:async()=>r.body};},newKey:()=>`fixture-429-ident-${++i}`});
 nodes['qualification-key'].value=key;
 async function execute(op,res,b='synthetic',id=''){
  nodes['qualification-operation'].value=op;nodes['qualification-body'].value=b;nodes['qualification-id'].value=id;
  if(op!=='get') queue.push({body:session});
  queue.push(res);
  nodes['qualification-action'].events.submit({preventDefault(){}});
  await new Promise(setImmediate);
  return nodes['qualification-result'].textContent;
 }
 return {nodes,calls,queue,execute,dispose:()=>rmSync(root,{recursive:true,force:true})};
}
const validId='1798530000000-'+'a'.repeat(32);
test('malformed or HTTP failure success cannot qualify a test action or disclose arbitrary objects',async()=>{
 const f=await fixture();try{
   const createMissing=await f.execute('create',{body:{ok:true}});
   assert.doesNotMatch(createMissing,/"state": "confirmed"/);
   const falseHTTP=await f.execute('get',{httpOk:false,body:{ok:true,comments:[],nextCursor:null}});
   assert.doesNotMatch(falseHTTP,/"comments"/);
   const nested=await f.execute('get',{body:{ok:true,comments:[{id:validId,parentId:null,author:{secret:'fixture-private-value'},body:'sample',createdAt:'2026-12-29T00:00:00.000Z'}],nextCursor:null}});
   assert.doesNotMatch(nested,/fixture-private-value/);
 }finally{f.dispose()}
});
test('uncertain create retry sends identical idempotency key; validated success clears key',async()=>{
 const f=await fixture();try{
   await f.execute('create',{throw:true});
   const first=f.calls.filter(x=>x.body?.action==='create').at(-1).body.idempotencyKey;
   await f.execute('create',{body:{ok:true,id:validId,status:'pending'}});
   const second=f.calls.filter(x=>x.body?.action==='create').at(-1).body.idempotencyKey;
   assert.equal(first,second);
   await f.execute('create',{body:{ok:true,id:validId,status:'pending'}});
   const third=f.calls.filter(x=>x.body?.action==='create').at(-1).body.idempotencyKey;
   assert.notEqual(second,third);
 }finally{f.dispose()}
});
