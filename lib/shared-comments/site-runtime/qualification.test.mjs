import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommentsHandler,QUALIFICATION_POST} from '../reconciled-core/index.mjs';
import {createSiteRuntime} from './site-runtime.mjs';
import {GATE, COMMENTS} from '../reconciled-core/redis-scripts.mjs';
const testEmail='tester@example.com', key='b2'.repeat(32), secret=Buffer.from('a1'.repeat(32),'hex');
const host='ourolddad.com', validKey={'x-comments-qualification-key':key};
const env={COMMENTS_SECRET:secret.toString('hex'),COMMENTS_KV_HOST:'fixture.upstash.io',COMMENTS_KV_URL:'https://fixture.upstash.io',COMMENTS_KV_TOKEN:'scoped',KV_REST_API_TOKEN:'broad',RESEND_API_KEY:'synthetic-mail',CONTACT_FROM_EMAIL:'contact@ourolddad.com',COMMENTS_QUALIFICATION_ENABLED:'true',COMMENTS_QUALIFICATION_EMAIL:testEmail,COMMENTS_QUALIFICATION_KEY:key};
const request=async(handler,{method='POST',url='/api/comments',body={action:'session'},headers={},hostName=host,rawHeaders}={})=>{
 const h={host:hostName,'x-vercel-forwarded-for':'192.0.2.9',...(method==='POST'?{origin:'https://'+hostName,'sec-fetch-site':'same-origin','content-type':'application/json','content-length':String(Buffer.byteLength(JSON.stringify(body)))}:{}),...headers};
 const r={headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v},status(n){this.code=n;return this},json(x){this.body=x;return this}};
 await handler({method,url,headers:h,body,rawHeaders},r); return r;
};
function fixture(){
 const calls=[],mail=[],tokens=new Map(),sessions=new Map(),accounts=new Map();
 const deps={clientIP:r=>r.headers['x-vercel-forwarded-for'],mail:async x=>mail.push(x),eval:async(script,keys,args)=>{
  calls.push({script,keys,args});
  if(script===GATE)return 1;
  assert.equal(script,COMMENTS);
  const x=JSON.parse(args[0]), a=x.action;
  if(a==='signin'){tokens.set(keys[1],x.uid);return JSON.stringify({ok:true,issue:true})}
  if(a==='verify'){
   if(tokens.get(keys[1])!==x.uid)return JSON.stringify({ok:false,code:'INVALID_TOKEN'});
   tokens.delete(keys[1]); const user={id:x.uid,account:x.account,displayName:x.displayName};
   sessions.set(keys[0],user); accounts.set(keys[15],user);return JSON.stringify({ok:true,user});
  }
  if(a==='session'){return JSON.stringify({ok:true,user:sessions.get(keys[0])??null})}
  if(a==='get'||a==='own')return JSON.stringify({ok:true,rows:[],after:null});
  if(a==='erase'){sessions.delete(keys[0]);accounts.delete(keys[15]);return JSON.stringify({ok:true})}
  throw Error(a);
 }};
 const options={site:'ood',host,secret,posts:[QUALIFICATION_POST],qualification:{email:testEmail,key}};
 return {calls,mail,tokens,sessions,accounts,deps,handler:createCommentsHandler(options,deps),normal:createCommentsHandler({...options,posts:['published-post'],qualification:undefined},deps)}
}
test('bad flags and reserved manifest collisions reject before outbound fetch',async()=>{
 for(const override of [{COMMENTS_ENABLED:'true'},{COMMENTS_MODERATION_READY:'true'},{VITE_COMMENTS_ENABLED:'true'},{COMMENTS_QUALIFICATION_UI_ENABLED:'TRUE'},{COMMENTS_QUALIFICATION_ENABLED:'TRUE'},{COMMENTS_QUALIFICATION_KEY:'0'.repeat(64)},{COMMENTS_QUALIFICATION_KEY:secret.toString('hex')},{COMMENTS_QUALIFICATION_EMAIL:'Tester@Example.COM'},{COMMENTS_QUALIFICATION_ENABLED:'false',COMMENTS_ENABLED:'true',COMMENTS_MODERATION_READY:'true'},{COMMENTS_QUALIFICATION_ENABLED:'false',COMMENTS_ENABLED:'true',COMMENTS_MODERATION_READY:'true',COMMENTS_QUALIFICATION_EMAIL:undefined,COMMENTS_QUALIFICATION_KEY:undefined,COMMENTS_QUALIFICATION_UI_ENABLED:'true'}]){
  const calls=[]; const h=createSiteRuntime({site:'ood',posts:['published-post'],env:{...env,...override},publicOnly:true,fetchImpl:async(...x)=>{calls.push(x)}});
  assert.equal((await request(h,{headers:validKey})).code,503); assert.equal(calls.length,0);
 }
 const calls=[]; const h=createSiteRuntime({site:'ood',posts:[QUALIFICATION_POST],env,publicOnly:true,fetchImpl:async(...x)=>{calls.push(x)}});
 assert.equal((await request(h,{headers:validKey})).code,503);assert.equal(calls.length,0)
});
test('missing/malformed/wrong key, cross-origin, wrong slug, arbitrary address, invalid token, forbidden owner action have no network side effect',async()=>{
 const f=fixture();
 const cases=[
  {headers:{}},{headers:{'x-comments-qualification-key':'short'}},{headers:{'x-comments-qualification-key':'c3'.repeat(32)}},
  {headers:validKey,rawHeaders:['x-comments-qualification-key',key,'X-Comments-Qualification-Key',key]},
  {headers:{...validKey,origin:'https://example.com'}},{headers:{...validKey,'sec-fetch-site':'cross-site'}},{headers:validKey,hostName:'preview.vercel.app'},
  {headers:validKey,method:'GET',url:'/api/comments?post=published-post'},
  {headers:{...validKey,origin:'https://example.com'},method:'GET',url:'/api/comments?post='+QUALIFICATION_POST},
  {headers:{...validKey,'sec-fetch-site':'cross-site'},method:'GET',url:'/api/comments?post='+QUALIFICATION_POST},
  {headers:validKey,body:{action:'signin',email:'other@example.com'}},
  {headers:validKey,body:{action:'verify',token:'f1'.repeat(32)+'.'+'a'.repeat(43),displayName:'T'}},
  {headers:validKey,body:{action:'approve',post:QUALIFICATION_POST}},
  {headers:validKey,body:{action:'create',post:'published-post'}},
  {headers:{...validKey,cookie:'__Host-comment_qualification_session='+'f1'.repeat(32)+'.'+'a'.repeat(43)}},
 ];
 for(const c of cases){const r=await request(f.handler,c);assert.ok(r.code>=400,JSON.stringify(r));assert.equal(f.calls.length,0);assert.equal(f.mail.length,0)}
});
test('canary UID, cookie, session/magic keys, csrf isolated in shared Redis; same email normal sign-in unaffected',async()=>{
 const f=fixture();
 let r=await request(f.handler,{headers:validKey,body:{action:'signin',email:testEmail}});
 assert.equal(r.code,200);assert.equal(f.mail.length,1);const canaryToken=f.mail[0].token;const canaryUid=canaryToken.split('.')[0];
 const cSign=f.calls.find(x=>JSON.parse(x.args[0]||'{}')?.action==='signin');
 r=await request(f.handler,{headers:validKey,body:{action:'verify',token:canaryToken,displayName:'Synthetic'}});
 assert.equal(r.code,200);const csrf=r.body.csrf, canaryCookie=r.headers['set-cookie'].split(';')[0];
 assert.match(canaryCookie,/^__Host-comment_qualification_session=/); assert.match(r.headers['set-cookie'],/HttpOnly; Secure; SameSite=Lax/);
 assert.equal((await request(f.handler,{headers:{...validKey,cookie:canaryCookie}})).body.user.displayName,'Synthetic');
 assert.equal((await request(f.normal,{headers:{cookie:canaryCookie}})).body.user,null);
 const forgedName=canaryCookie.replace('__Host-comment_qualification_session','__Host-comment_session');
 assert.equal((await request(f.normal,{headers:{cookie:forgedName}})).body.user,null);
 const replay=await request(f.handler,{headers:validKey,body:{action:'verify',token:canaryToken,displayName:'Again'}});
 assert.notEqual(replay.code,200);
 r=await request(f.normal,{body:{action:'signin',email:testEmail}});assert.equal(r.code,200);
 const publicToken=f.mail[1].token;assert.notEqual(publicToken.split('.')[0],canaryUid);
 assert.ok(f.calls.every(x=>!JSON.stringify({keys:x.keys,args:x.args}).includes(key)));
 r=await request(f.handler,{headers:validKey,body:{action:'verify',token:publicToken,displayName:'Cross'}});
 assert.notEqual(r.code,200);
 r=await request(f.handler,{headers:{...validKey,cookie:canaryCookie},body:{action:'erase',csrf}});
 assert.equal(r.code,200); assert.match(r.headers['set-cookie'],/^__Host-comment_qualification_session=; Path=\/; Max-Age=0/);
 assert.equal((await request(f.handler,{headers:{...validKey,cookie:canaryCookie}})).body.user,null);
 r=await request(f.normal,{body:{action:'verify',token:publicToken,displayName:'Public'}});
 assert.equal(r.code,200);assert.match(r.headers['set-cookie'],/^__Host-comment_session=/);
});
