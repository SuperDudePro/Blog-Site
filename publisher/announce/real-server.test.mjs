import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import * as base from './base.mjs';
import * as flow from './flow.mjs';
import * as ports from './ports.mjs';
import {binding,live,existingServerPolicy} from './site-binding.mjs';
import {createProductionHandler} from './post-announcements-server.mjs';
import {getProfile,JWKS,ISSUER,OWNER,OWNER_ID,REUSABLE} from './post-announcements-wire.mjs';
const now=Date.parse('2026-12-27T21:00:00Z')/1000,utc=n=>new Date(n*1000).toISOString().replace('.000Z','Z');
const H='a'.repeat(40),B='b'.repeat(40),PIN='d'.repeat(40);
const SEG='12345678-1234-4123-8123-123456789012',ID='12345678-1234-4123-8123-123456789013';
const keys=generateKeyPairSync('rsa',{modulusLength:2048}),kid='synthetic-real';
const jwk={...keys.publicKey.export({format:'jwk'}),kid,alg:'RS256',use:'sig'};
function token(p){
 const value={iss:ISSUER,aud:p.endpoint,sub:'repo:'+p.repository+':ref:refs/heads/main',repository:p.repository,repository_id:p.repositoryId,repository_owner:OWNER,repository_owner_id:OWNER_ID,ref:'refs/heads/main',ref_type:'branch',event_name:'push',run_attempt:'1',runner_environment:'github-hosted',workflow_ref:p.workflow,job_workflow_ref:REUSABLE+'@'+PIN,job_workflow_sha:PIN,sha:H,run_id:'42',iat:now-3,nbf:now-5,exp:now+200};
 const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
 const msg=enc({alg:'RS256',kid,typ:'JWT'})+'.'+enc(value);
 return msg+'.'+sign('RSA-SHA256',Buffer.from(msg),keys.privateKey).toString('base64url');
}
function reply(url,body,status=200,type='application/json'){
 const r=new Response(type==='application/json'?JSON.stringify(body):body,{status,headers:{'content-type':type}});
 Object.defineProperty(r,'url',{value:url});
 return r;
}
function fixture(site,{failSend=false,stale=false,ownerCheck=false,wrongOwner=false,expiredOwner=false}={}){
 const p=getProfile(site),env={VERCEL:'1',VERCEL_ENV:'production',VERCEL_GIT_COMMIT_REF:'main',VERCEL_GIT_REPO_OWNER:OWNER,VERCEL_GIT_REPO_SLUG:p.repo,VERCEL_GIT_REPO_ID:p.repositoryId,CONTACT_FROM_EMAIL:'Test <test@'+p.senderDomain+'>',RESEND_API_KEY:'re_synthetic',KV_REST_API_URL:'https://synthetic.upstash.io',KV_REST_API_TOKEN:'synthetic-kv-token',[p.segmentEnv]:SEG};
 const policy=existingServerPolicy(site,PIN,B,utc(now-60),env);
 const testSegment='08576c66-8eb6-4f79-9e41-18cee6668a37',syntheticOwner='owner@synthetic.invalid';
 if(ownerCheck){env.VERCEL_GIT_COMMIT_SHA=H;policy.ownerQualificationUntil=utc(now+(expiredOwner?-1:120));}
 const e={v:1,repository:p.repository,runId:'42',head:H,before:B,mergeCommit:H,firstParent:B,prNumber:12,mergedAt:utc(now-30),slug:'new-post',sourceDigest:'c'.repeat(64),title:'Test & article',excerpt:'New article excerpt',image:null,canonicalUrl:p.origin+p.route+'new-post',deployedCommit:H};
 const doc='<!doctype html><html><head><link rel="canonical" href="'+e.canonicalUrl+'"/></head><body><main data-static-post-shell><article data-static-post><header><h1>Test &amp; article</h1><p>Excerpt</p><p><time>2026-12-27</time></p></header><p>Actual article text</p></article></main></body></html>';
 const ledger=new Map(),events=[];let draft,markers=0;
 const fetcher=async(url,init)=>{
  if(url===JWKS)return reply(url,{keys:[jwk]});
  if(url===p.origin+'/deployment.json'){markers++;return reply(url,{commit:stale&&markers===3?B:H});}
  if(url===e.canonicalUrl)return reply(url,doc,200,'text/html');
  if(url===env.KV_REST_API_URL){
    const a=JSON.parse(init.body),key=a[3];assert.equal(a[0],'EVAL');assert.equal(a[2],'1');
    const old=ledger.get(key);
    if(a[1]===ports.READ)return reply(url,{result:old??null});
    assert.equal(a[1],ports.CAS);
    if(old===undefined?a[4]!=='':old!==a[4])return reply(url,{result:0});
    ledger.set(key,a[5]);events.push(JSON.parse(a[5]).stage);return reply(url,{result:1});
  }
  if(ownerCheck&&url==='https://api.resend.com/contacts?segment_id='+testSegment+'&limit=2')return reply(url,{has_more:false,data:wrongOwner?[{email:'other@synthetic.invalid',unsubscribed:false}]:[{email:syntheticOwner,unsubscribed:false}]});
  if(url==='https://api.resend.com/segments/'+(ownerCheck?testSegment:SEG))return reply(url,{id:ownerCheck?testSegment:SEG});
  if(url==='https://api.resend.com/broadcasts'&&init.method==='POST'){draft=JSON.parse(init.body);assert.equal(draft.segment_id,ownerCheck?testSegment:SEG);assert.equal(draft.send,false);assert.ok(draft.html.includes(ownerCheck?p.origin+'/':e.canonicalUrl));if(ownerCheck)assert.match(draft.subject,/^\[TEST\]/);events.push('create');return reply(url,{id:ID});}
  if(url==='https://api.resend.com/broadcasts/'+ID&&init.method==='GET')return reply(url,{id:ID,...draft,status:'draft',scheduled_at:null,sent_at:null});
  if(url==='https://api.resend.com/broadcasts/'+ID+'/send'&&init.method==='POST'){events.push('send');if(failSend)throw Error('ambiguous provider result');return reply(url,{id:ID});}
  throw Error('unexpected exact route');
 };
 // Only segment hashing is substituted, because the production segment ID is
 // private; the actual receipt, render and port logic is used unchanged.
 const handler=createProductionHandler({site,policy,env,base:{...base,sha:s=>s===SEG?p.segmentHash:s===syntheticOwner?'114f8dfa996b33c040d0919305a24b91d707baeb457c3a39a2fd9acd929a6747':base.sha(s),sleep:async()=>{}},flow,ports:{...ports,resendPort:(k,f)=>ports.resendPort(k,f,async()=>{})},binding,live,fetcher,clock:()=>now});
 const req=(body=e,auth='Bearer '+token(p))=>new Request(p.endpoint,{method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:auth}:{})},body:JSON.stringify(body)});
 return {handler,req,ledger,events,e};
}
for(const site of ['OOD','LE']){
 test(site+' real OIDC verifier, KV CAS, renderer, provider create/read/send and replay',async()=>{
  const f=fixture(site);assert.ok(f.handler);
  assert.equal((await f.handler(f.req({},''))).status,401);
  assert.equal((await f.handler(f.req({}))).status,400);
  assert.equal(f.events.length,0);
  assert.equal((await f.handler(f.req())).status,204);
  assert.deepEqual(f.events,['waiting','creating','create','bound','sending','send','accepted']);
  assert.equal((await f.handler(f.req())).status,409);
  assert.equal(f.events.filter(x=>x==='send').length,1);
  assert.equal(JSON.parse([...f.ledger.values()][0]).stage,'accepted');
 });
 test(site+' live marker change / ambiguous send never replays',async()=>{
  for(const opt of [{stale:true},{failSend:true}]){
    const f=fixture(site,opt);assert.equal((await f.handler(f.req())).status,503);
    const sends=f.events.filter(x=>x==='send').length;
    assert.equal(sends,opt.stale?0:1);
    assert.equal((await f.handler(f.req())).status,409);
    assert.equal(f.events.filter(x=>x==='send').length,sends);
  }
 });
}
test('actual static markup is mandatory, script-only content and duplicate canonicals rejected',()=>{
 const url='https://ourolddad.com/post/new-post',head='<html><head><link rel="canonical" href="'+url+'"/></head>',a='<article data-static-post><header><h1>Title</h1></header><p>Body</p></article>';
 assert.equal(live.article(head+'<body>'+a+'</body></html>',url).title,'Title');
 for(const html of [head+'<body><script>'+a+'</script></body></html>',head+'<body><article data-static-post><header><h1>Title</h1></header></article></body></html>',head.replace('</head>','<link rel="canonical" href="'+url+'"/></head>')+a+'</html>'])assert.throws(()=>live.article(html,url));
});
import { qualifyProductionOIDC } from './post-announcements-client.mjs';
import {nodeVercel} from './post-announcements-server.mjs';
import {Readable} from 'node:stream';
test('main workflow qualification authenticates without creating a receipt or sending',async()=>{
 const p=getProfile('OOD'),f=fixture('OOD');
 const guid='01234567-89ab-cdef-0123-456789abcdef';
 const mint='https://pipelines.actions.githubusercontent.com/synthetic/_apis/distributedtask/hubs/Actions/plans/'+guid+'/jobs/'+guid+'/idtoken?api-version=2.0';
 const env={ACTIONS_ID_TOKEN_REQUEST_URL:mint,ACTIONS_ID_TOKEN_REQUEST_TOKEN:'synthetic-bearer',GITHUB_REPOSITORY:p.repository,GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'push',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:H,GITHUB_RUN_ID:'42'};
 const statuses=[];let markerReads=0,mintCalls=0;
 await qualifyProductionOIDC('OOD',{env,sleep:async()=>{},fetcher:async(url,init)=>{
  if(url.startsWith(mint+'&')){mintCalls++;assert.equal(markerReads,2);return reply(url,{value:token(p)});}
  if(url===p.origin+'/deployment.json'){markerReads++;return reply(url,{commit:markerReads===1?'f'.repeat(40):H});}
  assert.equal(url,p.endpoint);
  const res=await f.handler(new Request(url,{method:init.method,headers:init.headers,body:init.body}));
  statuses.push(res.status);
  Object.defineProperty(res,'url',{value:url});
  return res;
 }});
 assert.deepEqual(statuses,[401,400]);assert.equal(mintCalls,1);assert.equal(f.events.length,0);assert.equal(f.ledger.size,0);
});
test('native Vercel stream adapter performs auth and rejects invalid body without provider work',async()=>{
 const p=getProfile('LE'),f=fixture('LE');
 const handler=nodeVercel(f.handler,'LE',stream=>Readable.toWeb(stream));
 const req=Readable.from([Buffer.from('{}')]);req.url='/api/post-announcements';req.method='POST';
 req.rawHeaders=['Host',new URL(p.origin).host,'Content-Type','application/json','Authorization','Bearer '+token(p)];
 const response={headers:{},setHeader(k,v){this.headers[k]=v},end(){this.ended=true}};
 await handler(req,response);
 assert.equal(response.statusCode,400);assert.equal(response.ended,true);assert.equal(f.events.length,0);
});

for(const site of ['OOD','LE'])test(site+' owner-only live qualification uses exact test segment and one permanent send fence',async()=>{
 const f=fixture(site,{ownerCheck:true}),p=getProfile(site);
 const body={mode:'owner-qualification-v1',repository:p.repository,head:H,runId:'42'};
 assert.equal((await f.handler(f.req(body,''))).status,401);
 assert.equal((await f.handler(f.req({...body,runId:'43'}))).status,503);
 assert.equal((await f.handler(f.req({...body,segment:'arbitrary'}))).status,503);
 assert.equal(f.events.length,0);
 assert.equal((await f.handler(f.req(body))).status,204);
 assert.equal((await f.handler(f.req(body))).status,409);
 assert.equal(f.events.filter(x=>x==='send').length,1);
 assert.ok([...f.ledger.keys()][0].includes(':test:'));
 for(const opts of [{wrongOwner:true},{expiredOwner:true}]){
   const rejected=fixture(site,{ownerCheck:true,...opts});
   assert.equal((await rejected.handler(rejected.req(body))).status,503);
   assert.equal(rejected.events.length,0);
 }
});
