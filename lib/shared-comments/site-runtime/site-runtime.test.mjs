import './qualification-ui-adversarial.test.mjs';
import './qualification.test.mjs';
import './qualification-ui.test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createSiteRuntime} from './site-runtime.mjs';
import {GATE,COMMENTS} from '../reconciled-core/redis-scripts.mjs';
import {QUALIFICATION_POST} from '../reconciled-core/index.mjs';
import {createHmac} from 'node:crypto';
const env={COMMENTS_ENABLED:'true',COMMENTS_SECRET:'a1'.repeat(32),COMMENTS_KV_HOST:'fixture.upstash.io',COMMENTS_KV_URL:'https://fixture.upstash.io',COMMENTS_KV_TOKEN:'synthetic-scoped-kv',KV_REST_API_URL:'https://fixture.upstash.io',KV_REST_API_TOKEN:'synthetic-newsletter-kv',RESEND_API_KEY:'synthetic-mail',CONTACT_FROM_EMAIL:'Our Old Dad <contact@mail.ourolddad.com>'};
const principal=Object.freeze({synthetic:true});
const owner=async x=>x===principal?{site:'ood',verified:true,id:'synthetic-owner'}:null;
function make(options={}){const calls=[],logs=[];const handler=createSiteRuntime({site:'ood',env,posts:['alpha'],verifyOwner:owner,fetchImpl:async(url,init)=>{calls.push({url,init});return {ok:true,json:async()=>({result:JSON.parse(init.body)[1]===GATE?1:JSON.stringify({ok:true,rows:[],after:null})})}},log:x=>logs.push(x),...options});return {handler,calls,logs};}
async function req(handler,{host='ourolddad.com',method='GET',url='/api/comments?post=alpha',body,headers={}}={}){const h={host,'x-vercel-forwarded-for':'192.0.2.5',...headers};if(method==='POST'){h.origin='https://'+host;h['content-type']='application/json';h['content-length']=String(Buffer.byteLength(JSON.stringify(body)))}const res={headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v},status(n){this.code=n;return this},json(x){this.body=x;return this}};await handler({method,url,headers:h,body},res);return res;}
for(const [name,override] of Object.entries({disabled:{env:{...env,COMMENTS_ENABLED:'false'}},missingOwner:{verifyOwner:undefined},emptyManifest:{posts:[]},badManifest:{posts:['../oops']},duplicateManifest:{posts:['alpha','alpha']},wrongSite:{site:'other'},missingDedicatedSecret:{env:{...env,COMMENTS_SECRET:undefined}},wrongHostPin:{env:{...env,COMMENTS_KV_HOST:'another.upstash.io'}},otherHost:{env:{...env,COMMENTS_KV_HOST:'example.test',COMMENTS_KV_URL:'https://example.test'}},missingSender:{env:{...env,CONTACT_FROM_EMAIL:undefined}},missingToken:{env:{...env,COMMENTS_KV_TOKEN:undefined}},missingDedicatedURL:{env:{...env,COMMENTS_KV_URL:undefined}},broadTokenReuse:{env:{...env,COMMENTS_KV_TOKEN:env.KV_REST_API_TOKEN}},wrongSiteSender:{env:{...env,CONTACT_FROM_EMAIL:'contact@mail.lifeeducation.org'}},senderInjection:{env:{...env,CONTACT_FROM_EMAIL:'a@ourolddad.com\r\nBcc: b@example.test'}}}))test(name+' closes without sending any requests',async()=>{const {handler,calls,logs}=make(override);const r=await req(handler);assert.equal(r.code,503);assert.equal(r.body.code,'service_unavailable');assert.match(r.headers['cache-control'],/no-store/);assert.deepEqual(calls,[]);assert.deepEqual(logs,['comments_misconfigured']);assert.equal((await handler.moderate(principal,{action:'pending'})).ok,false)});
test('valid synthetic binding sends only to exact pinned Redis, with site namespace',async()=>{const {handler,calls}=make();const r=await req(handler);assert.equal(r.code,200);assert.equal(calls.length,2);assert.equal(calls[0].url,'https://fixture.upstash.io/');assert.match(calls[0].init.body,/comments:v1:\{ood\}:/);assert.equal(calls[0].init.redirect,'error');assert.equal(calls[0].init.headers.authorization,'Bearer synthetic-scoped-kv')});
test('LE binding has independent host and keys',async()=>{const {handler,calls}=make({site:'le',env:{...env,CONTACT_FROM_EMAIL:'contact@mail.lifeeducation.org'},verifyOwner:async()=>null});const denied=await req(handler);assert.equal(denied.code,403);assert.equal(calls.length,0);const good=await req(handler,{host:'www.lifeeducation.org'});assert.equal(good.code,200);assert.match(calls[0].init.body,/comments:v1:\{le\}:/);assert.doesNotMatch(calls[0].init.body,/comments:v1:\{ood\}:/)});
test('public calls cannot route to owner moderation, even when claim fields are supplied',async()=>{const {handler,calls}=make();const r=await req(handler,{url:'/api/comments',method:'POST',body:{action:'approve',site:'ood',verified:true,id:'synthetic-owner'}});assert.equal(r.code,400);assert.equal(calls.length,1);assert.equal(JSON.parse(calls[0].init.body)[1],GATE);const deny=await handler.moderate({site:'ood',verified:true,id:'synthetic-owner'},{action:'pending'});assert.equal(deny.ok,false);assert.equal(calls.length,1);const done=await handler.moderate(principal,{action:'pending'});assert.equal(done.ok,true);assert.equal(calls.length,2)});

test('public deployment is closed until HQ moderation release gate exists',async()=>{const {handler,calls}=make({publicOnly:true,verifyOwner:undefined});assert.equal((await req(handler)).code,503);assert.equal(calls.length,0)});
test('public deployment cannot accept an owner verifier',async()=>{const {handler,calls}=make({publicOnly:true,env:{...env,COMMENTS_MODERATION_READY:'true'}});assert.equal((await req(handler)).code,503);assert.equal(calls.length,0)});
test('public deployment with readiness gate never authorizes moderation',async()=>{const {handler,calls}=make({publicOnly:true,verifyOwner:undefined,env:{...env,COMMENTS_MODERATION_READY:'true'}});assert.equal((await req(handler)).code,200);assert.equal((await handler.moderate(principal,{action:'pending'})).ok,false);assert.equal(calls.length,2)});

// Wire-level compatibility regression across both production bindings and both modes.
// Redis REST transport is stubbed, but the actual adapter and handler are exercised;
// no real Redis, mail or owner calls are made.
for(const site of ['ood','le'])for(const qualification of [false,true]){
 const host=site==='ood'?'ourolddad.com':'www.lifeeducation.org';
 const testEmail='tester@example.com', key='b2'.repeat(32), post=qualification?QUALIFICATION_POST:'alpha';
 const secret=Buffer.from(env.COMMENTS_SECRET,'hex');
 const domain=qualification?createHmac('sha256',secret).update('comments-qualification-v1').digest():secret;
 const uid=createHmac('sha256',domain).update(JSON.stringify([site,host,'identity',testEmail])).digest('hex');
 const user={id:uid,account:'c'.repeat(64),displayName:'Synthetic'};
 const raw=uid+'.'+'b'.repeat(43), cookie=(qualification?'__Host-comment_qualification_session':'__Host-comment_session')+'='+raw;
 const headers=qualification?{'x-comments-qualification-key':key}:{};
 const id='1760000000000-'+'a'.repeat(32);
 const row={id,post,parentId:null,author:'Synthetic',body:'fixture',createdAt:'2025-10-09T08:53:20.000Z',status:'pending'};
 function wireFixture(){
  const calls=[],logs=[];let value;
  const bound={...env,CONTACT_FROM_EMAIL:'contact@'+(site==='ood'?'ourolddad.com':'lifeeducation.org'),COMMENTS_ENABLED:qualification?'false':'true',
    COMMENTS_MODERATION_READY:qualification?'false':'true',
    ...(qualification?{COMMENTS_QUALIFICATION_ENABLED:'true',COMMENTS_QUALIFICATION_EMAIL:testEmail,COMMENTS_QUALIFICATION_KEY:key}:{})};
  const handler=createSiteRuntime({site,posts:['alpha'],env:bound,publicOnly:true,log:x=>logs.push(x),fetchImpl:async(url,init)=>{
    assert.equal(url,'https://fixture.upstash.io/');const args=JSON.parse(init.body);calls.push(args);
    assert.equal(args[0],'EVAL');assert.match(args[3],new RegExp('comments:v1:\\{'+site+'\\}:'));
    if(args[1]===GATE)return {ok:true,json:async()=>({result:1})};
    assert.equal(args[1],COMMENTS);return {ok:true,json:async()=>({result:value})};
  }});
  function respond(payload){value=JSON.stringify(payload)}
  function call(body=null,signed=false,extra={}){return req(handler,{host,method:body===null?'GET':'POST',url:body===null?'/api/comments?post='+post:'/api/comments',body:body??undefined,headers:{...headers,...(signed?{cookie}:{}),...extra}})}
  return {calls,logs,respond,call,rawResult:v=>{value=v},handler};
 }
 test(site+' '+(qualification?'qualification':'public')+' explicit nullable wire values preserve public schema',async()=>{
  const f=wireFixture();
  for(const nil of [null,false]){
   f.respond({ok:true,user:nil});assert.deepEqual((await f.call({action:'session'})).body,{ok:true,user:null,csrf:null});
   f.respond({ok:true,rows:[],after:nil});assert.deepEqual((await f.call()).body,{ok:true,nextCursor:null,comments:[]});
   f.respond({ok:true,rows:[{...row,parentId:nil}],after:nil});const r=await f.call();assert.equal(r.code,200);assert.equal(r.body.comments[0].parentId,null);assert.equal(r.body.nextCursor,null);
   f.respond({ok:true,user});const session=await f.call({action:'session'},true);assert.equal(session.code,200);assert.equal(typeof session.body.csrf,'string');
   const csrf=session.body.csrf;
   f.respond({ok:true,rows:[{...row,parentId:nil}],after:nil});const own=await f.call({action:'own',csrf,post},true);assert.equal(own.code,200);assert.equal(own.body.comments[0].parentId,null);assert.equal(own.body.nextCursor,null);
   f.respond({ok:true,user,comments:[{...row,parentId:nil}],reports:[]});const exported=await f.call({action:'export',csrf},true);assert.equal(exported.code,200);assert.equal(exported.body.comments[0].parentId,null);
  }
  f.respond({ok:true,rows:[{...row,parentId:id}],after:id});const page=await f.call();assert.equal(page.code,200);assert.equal(page.body.comments[0].parentId,id);assert.match(page.body.nextCursor,new RegExp('^'+id+'\\.[a-f0-9]{64}$'));
  assert.deepEqual(f.logs,[]);
 });
 test(site+' '+(qualification?'qualification':'public')+' malformed wire values fail closed with generic logs only',async()=>{
  const f=wireFixture();const expected={ok:false,code:'service_unavailable',error:'Comments are temporarily unavailable.'};
  async function reject(call){const before=f.calls.length;const r=await call();assert.equal(r.code,503);assert.deepEqual(r.body,expected);assert.equal(f.calls.length,before+2);assert.equal(f.logs.at(-1),'comments_unavailable')}
  for(const v of [{},{user:{}},{user:0},{user:''},{user:true},{user:[]}]){f.respond({ok:true,...v});await reject(()=>f.call({action:'session'}))}
  for(const v of [undefined,{},'',true,0,[id]]){f.respond({ok:true,rows:[],after:v});await reject(()=>f.call());f.respond({ok:true,rows:[{...row,parentId:v}],after:false});await reject(()=>f.call())}
  for(const detail of ['TYPE_RESPONSE_INVALID','TYPE_MISMATCH','TYPE_UNRECOGNIZED','fixture-private-data']){f.respond({ok:false,code:'UNAVAILABLE',detail});await reject(()=>f.call())}
  for(const v of [{ok:true,rows:[],after:false},'fixture-private-data','[]',null]){f.rawResult(v);await reject(()=>f.call())}
  assert.ok(f.logs.every(v=>v==='comments_unavailable'));
 });
}

import { NOTICE_STEP,createModerationNotice } from '../reconciled-core/moderation-notice.mjs';

test('moderation notice fixed mailbox, synthetic body privacy, stable replay, bounded failure',async()=>{
 const token='a'.repeat(32), attempts=['b'.repeat(32),'c'.repeat(32),'d'.repeat(32)];
 const wire=[],calls=[],logs=[];
 let n=1798000000000, failures=1;
 const notice=createModerationNotice({site:'ood',apiKey:'synthetic-mail',from:'contact@mail.ourolddad.com',to:'will@superdudepro.com',
  newAttempt:()=>attempts.shift(),now:()=>n,log:x=>logs.push(x),
  run:async(script,keys,args)=>{assert.equal(script,NOTICE_STEP);assert.deepEqual(keys,['comments:v1:{ood}:moderation-notices','comments:v1:{ood}:pending']);wire.push(args);
   return args[0]==='claim'?token:'accepted';},
  fetchImpl:async(url,opts)=>{calls.push({url,opts});if(failures--)throw Error('synthetic uncertain mail request');return {ok:true,json:async()=>({id:'fixture-receipt'})}}});
 assert.equal(await notice('pending'),'deferred');n+=31000;
 assert.equal(await notice('pending'),'accepted');
 assert.equal(calls.length,2);assert.equal(calls[0].url,'https://api.resend.com/emails');
 assert.deepEqual(calls[0].opts.headers,calls[1].opts.headers);
 assert.equal(calls[0].opts.headers['Idempotency-Key'],'comments/ood/pending/'+token);
 assert.equal(calls[0].opts.body,calls[1].opts.body);
 const body=JSON.parse(calls[0].opts.body);
 assert.deepEqual(body.to,['will@superdudepro.com']);assert.equal(body.subject,'Comments need moderation — Our Old Dad');
 assert.match(body.text,/https:\/\/wilberthq.com\/comments-moderation.html/);
 assert.deepEqual(Object.keys(body).sort(),['from','subject','text','to']);
 assert(!calls[0].opts.body.includes(token));assert.deepEqual(logs,['comments_moderation_notice_deferred']);
 assert.equal(wire.filter(x=>x[0]==='ack').length,1);
 assert.throws(()=>createModerationNotice({site:'ood',to:'unapproved@example.test'}),/Invalid notice binding/);
});

for (const qualification of [false,true]) test((qualification?'qualification':'public')+' mutation notice keeps existing comment receipt even if mail fails',async()=>{
 const site='ood',post=qualification?QUALIFICATION_POST:'alpha',host='ourolddad.com',secret=Buffer.from(env.COMMENTS_SECRET,'hex');
 const domain=qualification?createHmac('sha256',secret).update('comments-qualification-v1').digest():secret;
 const uid=createHmac('sha256',domain).update(JSON.stringify([site,host,'identity','tester@example.com'])).digest('hex'),raw=uid+'.'+'b'.repeat(43);
 const key='c'.repeat(64);
 const calls=[],logs=[];
 const bound={...env,COMMENTS_ENABLED:qualification?'false':'true',COMMENTS_MODERATION_READY:qualification?'false':'true',
  COMMENTS_MODERATION_NOTICE_ENABLED:'true',COMMENTS_MODERATION_NOTICE_TO:'will@superdudepro.com',
  ...(qualification?{COMMENTS_QUALIFICATION_ENABLED:'true',COMMENTS_QUALIFICATION_EMAIL:'tester@example.com',COMMENTS_QUALIFICATION_KEY:key}:{})};
 const handler=createSiteRuntime({site,env:bound,posts:['alpha'],publicOnly:true,log:x=>logs.push(x),
  fetchImpl:async(url,initial)=>{
   if(url==='https://api.resend.com/emails'){calls.push({url,initial});throw Error('Synthetic unavailable');}
   const cmd=JSON.parse(initial.body);calls.push({url,cmd});
   if(cmd[1]===GATE)return {ok:true,json:async()=>({result:1})};
   if(cmd[1]===NOTICE_STEP){assert.equal(cmd[2],2);return {ok:true,json:async()=>({result:'f'.repeat(32)})};}
   assert.equal(cmd[1],COMMENTS);
   const x=JSON.parse(cmd.at(-1));
   if(x.action==='session')return {ok:true,json:async()=>({result:JSON.stringify({ok:true,user:{id:uid,account:'d'.repeat(64),displayName:'Private synthetic reader'}})})};
   assert.equal(x.action,'create');
   assert.equal(x.body,'private synthetic comment');
   assert.equal(cmd[2],qualification?16:17);
   if(qualification)assert.equal(x.notice,undefined);
   else{assert.equal(x.notice,true);assert.equal(cmd.at(-2),'comments:v1:{ood}:moderation-notices');}
   return {ok:true,json:async()=>({result:JSON.stringify({ok:true,id:x.id,status:'pending'})})};
 }});
 const headers={cookie:(qualification?'__Host-comment_qualification_session=':'__Host-comment_session=')+raw,...(qualification?{'x-comments-qualification-key':key}:{})};
 const session=await req(handler,{host,method:'POST',url:'/api/comments',headers,body:{action:'session'}});
 assert.equal(session.code,200);
 const result=await req(handler,{host,method:'POST',url:'/api/comments',headers,body:{action:'create',post,parentId:null,
  body:'private synthetic comment',csrf:session.body.csrf,idempotencyKey:'synthetic-idem-12345'}});
 assert.equal(result.code,200);assert.equal(result.body.ok,true);assert.equal(result.body.status,'pending');
 assert.deepEqual(Object.keys(result.body).sort(),['id','ok','status']);
 const send=calls.filter(x=>x.url==='https://api.resend.com/emails');
 assert.equal(send.length,qualification?0:1);
 if(!qualification){
  assert(!send[0].initial.body.includes('private synthetic'));assert(!send[0].initial.body.includes(uid));assert(!send[0].initial.body.includes(post));
  assert.deepEqual(logs,['comments_moderation_notice_deferred']);
 }else assert.deepEqual(logs,[]);
});
