import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {emitLogin,verifyLogin} from '../../../scripts/shared-comments/emit-login.mjs';

const options=(root,qualification=false,enabled=false)=>({outputDir:root,contractSource:resolve('src/shared/comments/clientContract.ts'),pageSource:resolve('scripts/shared-comments/login-page.mjs'),qualification,enabled});
function withTemp(){
 const dir=mkdtempSync(join(tmpdir(),'qualification-ui-'));
 return {dir,dispose:()=>rmSync(dir,{recursive:true,force:true})};
}
test('only private build flag adds controls; mutual exclusion and exact existing route assets',()=>{
 const {dir,dispose}=withTemp();try{
  for(const [sub,q,e] of [['off',false,false],['live',false,true],['test',true,false]]){
   const root=join(dir,sub);mkdirSync(root);const current=options(root,q,e);
   assert.equal(emitLogin(current).length,5);assert.equal(verifyLogin(current).length,5);
   const html=readFileSync(join(root,'comments-login/index.html'),'utf8');
   const boot=readFileSync(join(root,'comments-login/boot.mjs'),'utf8');
   assert.equal(html.includes('id="qualification-key"'),q);
   assert.match(html,/noindex,nofollow,noarchive/);assert.match(html,/no-referrer/);
   assert.ok(boot.includes('enabled:'+e+',qualification:'+q));
   if(q)assert.match(html,/<input type="password" id="qualification-key" autocomplete="off"/);
  }
  const bad=join(dir,'bad');mkdirSync(bad);assert.throws(()=>emitLogin(options(bad,true,true)));
 }finally{dispose()}
});
function domFixture(token=''){
 const ids=['qualification-panel','qualification-key','qualification-email','login-status','login-form','login-name','login-submit','qualification-signin','qualification-action','qualification-result','qualification-operation','qualification-id','qualification-body'];
 const nodes=Object.fromEntries(ids.map(id=>[id,{value:'',hidden:true,disabled:true,textContent:'',events:{},addEventListener(type,fn){this.events[type]=fn;}}]));
 const document={getElementById:id=>nodes[id]};
 const events={};
 let hash=token?'#comment_verify='+token:'';
 const window={location:{pathname:'/comments-login/',search:'',get hash(){return hash;}},history:{state:null,replaceState(){hash=''}},addEventListener:(type,fn)=>events[type]=fn};
 async function submit(id){nodes[id].events.submit({preventDefault(){}});await new Promise(setImmediate);}
 return {nodes,document,window,events,submit};
}
test('qualification UI does not auto-send; explicit gated operations, no persistence or receipt secrets',async()=>{
 const {dir,dispose}=withTemp();try{
  emitLogin(options(dir,true,false));
  const {mountQualification}=await import(pathToFileURL(join(dir,'comments-login/login-page.mjs')).href);
  const q='b2'.repeat(32),email='fixture@example.test',secret='opaque-csrf',calls=[];
  const postReply={ok:true,user:{id:'fixture',displayName:'Synthetic'},csrf:secret};
  const token='c3'.repeat(32)+'.'+'d'.repeat(43);
  const f=domFixture();let queue=[];
  const fetchImpl=async(url,opts)=>{calls.push({url,opts,body:opts.body?JSON.parse(opts.body):null});assert(queue.length,'Unexpected fetch');const val=queue.shift();return {ok:true,json:async()=>val};};
  mountQualification({window:f.window,document:f.document,fetchImpl,newKey:()=> 'fixture-idempotency'});
  assert.equal(calls.length,0);assert.equal(f.nodes['qualification-panel'].hidden,false);
  f.nodes['qualification-email'].value=email;await f.submit('qualification-signin');
  assert.equal(calls.length,0);assert.match(f.nodes['qualification-result'].textContent,/key/);
  f.nodes['qualification-key'].value=q;queue.push({ok:true});await f.submit('qualification-signin');
  assert.deepEqual(calls[0].body,{action:'signin',email});assert.equal(calls[0].opts.headers['x-comments-qualification-key'],q);
  assert.ok(!f.nodes['qualification-result'].textContent.includes(q));
  // Opening the emailed link on its own sends nothing and strips the fragment.
  const g=domFixture(token);mountQualification({window:g.window,document:g.document,fetchImpl,newKey:()=> 'fixture-idempotency'});
  assert.equal(g.window.location.hash,'');assert.equal(calls.length,1);
  g.nodes['qualification-key'].value=q;g.nodes['login-name'].value='Synthetic';queue.push(postReply);await g.submit('login-form');
  assert.deepEqual(calls.at(-1).body,{action:'verify',token,displayName:'Synthetic'});
  const n=calls.length;await g.submit('login-form');assert.equal(calls.length,n);assert.ok(!g.nodes['login-status'].textContent.includes(secret));
  g.nodes['qualification-operation'].value='create';g.nodes['qualification-body'].value='Synthetic root';queue.push(postReply,{ok:true,id:'1798000000000-'+'a'.repeat(32),status:'pending',csrf:secret,key:q});await g.submit('qualification-action');
  assert.deepEqual(calls.at(-1).body,{action:'create',csrf:secret,post:'wilbert-comments-qualification',parentId:null,body:'Synthetic root',idempotencyKey:'fixture-idempotency'});
  assert.match(g.nodes['qualification-result'].textContent,/pending/);
  assert.ok(!g.nodes['qualification-result'].textContent.includes(secret));assert.ok(!g.nodes['qualification-result'].textContent.includes(q));
  g.nodes['qualification-operation'].value='get';queue.push({ok:true,comments:[],nextCursor:null});await g.submit('qualification-action');
  assert.equal(calls.at(-1).url,'/api/comments?post=wilbert-comments-qualification');assert.equal(calls.at(-1).opts.credentials,'omit');
  g.nodes['qualification-operation'].value='erase';g.nodes['qualification-body'].value='wrong';queue.push(postReply);const prior=calls.length;await g.submit('qualification-action');assert.equal(calls.length,prior+1);
  assert.match(g.nodes['qualification-result'].textContent,/not_confirmed/);
  g.nodes['qualification-body'].value='ERASE';queue.push(postReply,{ok:true},{ok:true,user:null,csrf:null});await g.submit('qualification-action');
  assert.equal(calls.filter(c=>c.body?.action==='erase').length,1);assert.match(g.nodes['qualification-result'].textContent,/erased/);
  g.events.pagehide();assert.equal(g.nodes['qualification-key'].value,'');assert.equal(g.nodes['qualification-result'].textContent,'');
  assert(calls.every(c=>c.opts.headers['x-comments-qualification-key']===q&&c.opts.cache==='no-store'&&c.opts.redirect==='error'));
  assert.equal(queue.length,0);
 }finally{dispose()}
});
