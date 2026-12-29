// Executes the reviewed COMMENTS Lua against a disposable Redis service.
// The GitHub Actions astro-candidate job provisions a fresh redis:7.2 container.
// No remote endpoint, shared DB scan, FLUSH, production credentials or mail.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import test from 'node:test';
import { COMMENTS } from '../reconciled-core/redis-scripts.mjs';
import { NOTICE_STEP } from '../reconciled-core/moderation-notice.mjs';

function parseReply(buffer) {
  const eol=buffer.indexOf('\r\n');
  if(eol<0)return null;
  const tag=String.fromCharCode(buffer[0]),line=buffer.toString('utf8',1,eol),start=eol+2;
  if(tag==='+')return {value:line,end:start};
  if(tag==='-')throw new Error('Redis error: '+line);
  if(tag===':'){
    assert.match(line,/^-?\d+$/);
    return {value:Number(line),end:start};
  }
  assert.equal(tag,'$','Unsupported RESP reply');
  assert.match(line,/^-?\d+$/);
  const size=Number(line);
  assert(size>=-1&&size<=16_000_000,'Invalid bulk length');
  if(size===-1)return {value:null,end:start};
  if(buffer.length<start+size+2)return null;
  assert.equal(buffer.toString('ascii',start+size,start+size+2),'\r\n');
  return {value:buffer.toString('utf8',start,start+size),end:start+size+2};
}

function redisPort() {
  assert.equal(process.env.COMMENTS_TEST_REDIS_DISPOSABLE,'true','Explicit disposable Redis service marker is required');
  const raw=process.env.COMMENTS_TEST_REDIS_PORT;
  assert.match(raw??'',/^\d{1,5}$/,'A local Redis service port is required');
  const port=Number(raw);
  assert(port>=1024&&port<=65535,'Port outside local test range');
  return port;
}

function command(port,...args) {
  return new Promise((resolve,reject)=>{
    const socket=net.createConnection({host:'127.0.0.1',port});
    let buffer=Buffer.alloc(0),finished=false;
    const done=(error,value)=>{
      if(finished)return;
      finished=true;socket.destroy();
      error?reject(error):resolve(value);
    };
    socket.setTimeout(4000,()=>done(new Error('Disposable Redis request timed out')));
    socket.on('error',done);
    socket.on('close',()=>done(new Error('Disposable Redis closed before reply')));
    socket.on('connect',()=>{
      socket.setNoDelay(true);
      const pieces=args.map(x=>Buffer.from(String(x),'utf8'));
      socket.write(Buffer.concat([Buffer.from('*'+pieces.length+'\r\n'),...pieces.flatMap(p=>[Buffer.from('$'+p.length+'\r\n'),p,Buffer.from('\r\n')])]));
    });
    socket.on('data',chunk=>{
      try {
        buffer=Buffer.concat([buffer,chunk]);
        assert(buffer.length<=16_000_000,'Oversize fixture reply');
        const reply=parseReply(buffer);
        if(reply){assert.equal(reply.end,buffer.length);done(null,reply.value);}
      }catch(error){done(error);}
    });
  });
}

async function fixture() {
  const port=redisPort();
  const ask=(...args)=>command(port,...args);
  assert.equal(await ask('PING'),'PONG');
  // Abort before any writes if someone accidentally points at a nonempty DB.
  // Namespace every key regardless; only individually recorded fixture keys
  // are deleted on close. Never issue KEYS, SCAN, FLUSHDB or FLUSHALL.
  assert.equal(await ask('DBSIZE'),0,'Refusing a nonempty Redis service');
  const prefix='comments-epoch-ci:{'+randomUUID()+'}:';
  const tracked=new Set();
  let serial=0;
  const token=()=> (++serial).toString(16).padStart(32,'0');
  const reportIds=new Map();
  const reportId=(uid,id)=>{
    const slot=uid+':'+id;
    if(!reportIds.has(slot))reportIds.set(slot,token().repeat(2));
    return reportIds.get(slot);
  };
  const post='epoch-fixture';
  const at='2026-12-29T00:00:00.000Z';
  const scoped=name=>{const k=prefix+name;tracked.add(k);return k;};
  const sc=(cmd,k,...args)=>ask(cmd,scoped(k),...args);
  const keys=(uid,a,idem)=>['session:'+uid,'magic:unused','rate:ip:'+uid+':'+a,'rate:site:'+a,
    'rate:actor:'+uid+':'+a,'idem:'+idem,'records','trees','public','pending','reported',
    'own:'+uid,'reports:'+uid,'audit','old:session','account:'+uid].map(scoped);
  const run=async(uid,action,body={})=>{
    const auditId=body.auditId??token();
    const x={...body,action,uid,at,post:body.post??post,auditId,fingerprint:body.fingerprint??auditId,
      actor:'owner',after:body.after??'',limit:25};
    const ks=keys(uid,action,auditId);
    if(body.notice===true)ks.push(scoped('moderation-notices'));
    const reply=await ask('EVAL',COMMENTS,ks.length,...ks,JSON.stringify(x));
    assert.equal(typeof reply,'string','Lua must return JSON string');
    return JSON.parse(reply);
  };
  const noticeStep=(op,kind,now,attempt,expected='')=>ask('EVAL',NOTICE_STEP,2,scoped('moderation-notices'),scoped(kind),op,kind,now,attempt,expected);
  const auth=async uid=>{
    const account='account:'+uid;
    await sc('SET','session:'+uid,JSON.stringify({id:uid,account}));
    await sc('SET','account:'+uid,JSON.stringify({account,displayName:'Fixture '+uid}));
  };
  const ok=r=>{assert.equal(r.ok,true,JSON.stringify(r));return r;};
  const code=(r,expected)=>{assert.equal(r.ok,false,JSON.stringify(r));assert.equal(r.code,expected);};
  const approve=async(id,status)=>ok(await run('owner','approve',{id,expected:status,reason:'fixture approve'}));
  const hide=async id=>ok(await run('owner','hide',{id,expected:'approved',reason:'fixture hide'}));
  const create=async(uid,parentId='')=>{
    await auth(uid);const id='1798000000000-'+token();
    ok(await run(uid,'create',{id,parentId,body:'synthetic fixture'}));await approve(id,'pending');return id;
  };
  const report=async(uid,id,opts={})=>{
    await auth(uid);
    return run(uid,'report',{id,reason:opts.reason??uid+' reason',reportId:reportId(uid,id),auditId:opts.auditId});
  };
  const erase=async uid=>ok(await run(uid,'erase'));
  const lookup=async id=>JSON.parse(await sc('HGET','records',id));
  const store=async row=>sc('HSET','records',row.id,JSON.stringify(row));
  const flags=async(id,expected)=>{
    const f=(await lookup(id)).flags;
    if(expected===0){
      assert.equal(f,undefined);
      assert.equal(await sc('ZSCORE','reported',id),null);
    }else{
      assert.equal(f?.count,expected);
      const details=Array.isArray(f.items)?f.items:Object.values(f.items);
      assert(details.length<=10&&details.length<=f.count);
    }
    return f;
  };
  const own=async(uid,id)=>JSON.parse(await sc('HGET','reports:'+uid,id));
  const writeOwn=async(uid,id,value)=>sc('HSET','reports:'+uid,id,JSON.stringify(value));
  // Read-only snapshots over the explicitly scoped fixture keys. Return a JSON
  // bulk string rather than unsupported RESP arrays, and sort hash fields to
  // eliminate nondeterministic iteration order. Compare all affected shared
  // records/trees, indexes, account/session, own reports and audit, not just
  // the two records directly involved in the rejected erase.
  const eraseSnapshot=async(uid)=>{
    const names=['records','trees','public','pending','reported','own:'+uid,
      'reports:'+uid,'audit','account:'+uid,'session:'+uid];
    const lua=`local out={}
local kinds={'hash','hash','zset','zset','zset','zset','hash','list','string','string'}
for i,k in ipairs(KEYS) do
  local kind=kinds[i]
  if kind=='hash' then
    local fields=redis.call('HKEYS',k)
    table.sort(fields)
    local pairs={}
    for _,field in ipairs(fields) do
      table.insert(pairs,{field,redis.call('HGET',k,field)})
    end
    out[i]=pairs
  elseif kind=='zset' then out[i]=redis.call('ZRANGE',k,0,-1,'WITHSCORES')
  elseif kind=='list' then out[i]=redis.call('LRANGE',k,0,-1)
  else out[i]=redis.call('GET',k) or false end
end
return cjson.encode(out)`;
    const raw=await ask('EVAL',lua,names.length,...names.map(scoped));
    const values=JSON.parse(raw);
    assert.equal(values.length,names.length);
    return Object.fromEntries(names.map((name,i)=>[name,values[i]]));
  };
  const unchangedErase=async(uid,id,target)=>{
    assert.notEqual(await sc('HGET','records',id),null,'Expected owned fixture record');
    assert.notEqual(await sc('HGET','records',target),null,'Expected reported fixture record');
    const before=await eraseSnapshot(uid);
    code(await run(uid,'erase'),'UNAVAILABLE');
    const after=await eraseSnapshot(uid);
    for(const name of Object.keys(before)){
      assert.deepEqual(after[name],before[name],name+' changed on refusal');
    }
  };
  const close=async()=>{
    // All script KEYS and direct-access keys have been recorded.
    // No scan/flush even within the isolated service.
    const names=[...tracked];
    for(let i=0;i<names.length;i+=100)await ask('DEL',...names.slice(i,i+100));
  };
  return {run,auth,ok,code,approve,hide,create,report,erase,lookup,store,flags,own,writeOwn,sc,token,reportId,post,at,unchangedErase,eraseSnapshot,close,noticeStep};
}

// Normal local test discovery skips only when neither variable exists. A
// partially configured or invalid disposable service must fail, never skip.
const redisUnconfigured=process.env.COMMENTS_TEST_REDIS_DISPOSABLE===undefined &&
  process.env.COMMENTS_TEST_REDIS_PORT===undefined;
test('Report epochs, actual Redis 7 Lua', {
  timeout: 120_000,
  skip: redisUnconfigured?'Disposable Redis test service not configured':false,
}, async t=>{
  const f=await fixture();
  const {run,auth,ok,code,approve,hide,create,report,erase,lookup,store,flags,own,writeOwn,sc,token,reportId,post,at,unchangedErase,eraseSnapshot}=f;
  try {
    await t.test('atomic private moderation outbox, queue-wave coalescing and provider-window retry',async()=>{
      const now=1798000000000,uid='notice-author';await auth(uid);
      const make=()=>{const auditId=token();return {id:String(now)+'-'+token(),body:'private synthetic reader text',parentId:'',
        auditId,notice:true,noticeAt:now};};
      const first=make();
      ok(await run(uid,'create',first));
      const raw=await sc('HGET','moderation-notices','pending');
      assert.deepEqual(JSON.parse(raw),{token:first.auditId,at:now,first:0,lease:0,attempt:''});
      assert(!raw.includes(first.body));assert(!raw.includes(uid));assert(!raw.includes(post));
      // Exact same mutation replay cannot queue a second event.
      ok(await run(uid,'create',first));
      assert.equal(await sc('HGET','moderation-notices','pending'),raw);
      const attempt=token(),retry=token();
      assert.equal(await f.noticeStep('claim','pending',now+1,attempt),first.auditId);
      assert.equal(await f.noticeStep('claim','pending',now+2,retry),'busy');
      assert.equal(await f.noticeStep('ack','pending',now+3,retry,first.auditId),'stale');
      // Lease expires: same provider token and no duplicate side effect.
      assert.equal(await f.noticeStep('claim','pending',now+31000,retry),first.auditId);
      assert.equal(await f.noticeStep('ack','pending',now+31001,retry,first.auditId),'accepted');
      assert.equal(await sc('HGET','moderation-notices','pending'),'');
      ok(await run(uid,'create',first));assert.equal(await sc('HGET','moderation-notices','pending'),'');
      const second=make();ok(await run(uid,'create',second));
      assert.equal(await sc('HGET','moderation-notices','pending'),'','One notification per nonempty queue wave');
      for(const r of [first,second])ok(await run('owner','reject',{id:r.id,expected:'pending',reason:'fixture'}));
      const third=make();ok(await run(uid,'create',third));
      assert.equal(JSON.parse(await sc('HGET','moderation-notices','pending')).token,third.auditId);
      const fresh=token();assert.equal(await f.noticeStep('claim','pending',now+32000,fresh),third.auditId);
      assert.equal(await f.noticeStep('claim','pending',now+72032000,token()),'expired');
      // The age threshold blocks any ambiguous resend beyond the safe window.
      ok(await run('owner','reject',{id:third.id,expected:'pending',reason:'fixture'}));
      assert.equal(await f.noticeStep('claim','pending',now+72032001,token()),'cleared');
      const root=await create('notice-target'),reporter='notice-reporter',rid=token();
      await auth(reporter);ok(await run(reporter,'report',{id:root,reason:'private moderator reason',reportId:reportId(reporter,root),
        auditId:rid,notice:true,noticeAt:now}));
      const reported=await sc('HGET','moderation-notices','reported');
      assert.deepEqual(JSON.parse(reported),{token:rid,at:now,first:0,lease:0,attempt:''});
      assert(!reported.includes('private'));await hide(root);
      assert.equal(await f.noticeStep('claim','reported',now+1,token()),'cleared');
    });
    await t.test('provider-compatibility wire null sentinel remains explicit',async()=>{
      const empty=ok(await run('anonymous','session'));
      assert.equal(empty.user,false);
      const root=await create('wire-author');
      const page=ok(await run('anonymous','get'));
      assert.equal(page.after,false);
      assert.equal(page.rows.find(r=>r.id===root)?.parentId,false);
    });

    await t.test('11+ reporters, retained and unsampled erase, repeated signed-out and re-auth erase',async()=>{
      const id=await create('many-author');
      for(let i=1;i<=11;i++)ok(await report('many-reporter'+i,id));
      assert.equal((await flags(id,11)).items.length,10);
      await erase('many-reporter11');await flags(id,10);
      code(await run('many-reporter11','erase'),'AUTH');await flags(id,10);
      await auth('many-reporter11');await erase('many-reporter11');await flags(id,10);
      await erase('many-reporter1');assert.equal((await flags(id,9)).items.length,9);
      assert.equal(await sc('GET','account:many-reporter1'),null);
      assert.notEqual(await sc('GET','account:many-reporter2'),null);
      assert.equal((await lookup(id)).body,'synthetic fixture');
      for(let i=2;i<=10;i++)await erase('many-reporter'+i);
      await flags(id,0);assert.notEqual(await sc('ZSCORE','public',post+':'+id),null);
    });

    await t.test('concurrent distinct and same-identity reports remain atomic',async()=>{
      const id=await create('parallel-target');
      const users=Array.from({length:12},(_,i)=>'parallel-reporter'+(i+1));
      await Promise.all(users.map(auth));
      const results=await Promise.all(users.map(uid=>run(uid,'report',{id,reason:uid+' reason',reportId:reportId(uid,id)})));
      results.forEach(ok);
      const epoch=(await flags(id,12)).epoch;
      for(const user of users)assert.equal((await own(user,id)).epoch,epoch);
      const same='parallel-same';await auth(same);
      const payload={id,reason:'parallel same',reportId:reportId(same,id)};
      const duplicate=await Promise.all([run(same,'report',payload),run(same,'report',payload)]);
      assert.equal(duplicate.filter(r=>r.ok).length,1);
      code(duplicate.find(r=>!r.ok),'CONFLICT');await flags(id,13);
      await Promise.all([...users,same].map(erase));await flags(id,0);
    });

    await t.test('concurrent reader erase/report and owner dismissal/report have valid atomic outcomes',async()=>{
      const id=await create('racing-target'),uid='racing-reader';await auth(uid);
      const payload={id,reason:'racing report',reportId:reportId(uid,id)};
      const [reported,erased]=await Promise.all([run(uid,'report',payload),run(uid,'erase')]);
      ok(erased);if(!reported.ok)code(reported,'AUTH');
      await flags(id,0);assert.equal(await sc('GET','account:'+uid),null);
      ok(await report('racing-old',id));const first=(await flags(id,1)).epoch;
      const newUid='racing-new';await auth(newUid);
      const [r1,r2]=await Promise.all([
        run(newUid,'report',{id,reason:'racing new',reportId:reportId(newUid,id)}),
        run('owner','approve',{id,expected:'approved',reason:'fixture dismiss'})
      ]);
      ok(r1);ok(r2);
      const current=(await lookup(id)).flags;
      if(current){assert.equal(current.count,1);assert.notEqual(current.epoch,first);}
      await erase('racing-old');
      if(current)await flags(id,1);else await flags(id,0);
      await erase(newUid);await flags(id,0);
    });

    await t.test('dismissal epoch, same reporter, idempotent replay and stale erase',async()=>{
      const id=await create('dismiss-author'),oldKey=token();
      ok(await report('dismiss-a',id,{auditId:oldKey}));ok(await report('dismiss-b',id));
      const first=(await flags(id,2)).epoch;
      await approve(id,'approved');await flags(id,0);
      const nextKey=token();
      ok(await report('dismiss-a',id,{auditId:nextKey}));
      const second=(await flags(id,1)).epoch;assert.notEqual(first,second);
      ok(await report('dismiss-a',id,{auditId:nextKey}));await flags(id,1);
      ok(await report('dismiss-a',id,{auditId:oldKey}));await flags(id,1);
      code(await report('dismiss-a',id),'CONFLICT');await flags(id,1);
      await erase('dismiss-b');await flags(id,1);await erase('dismiss-a');await flags(id,0);
    });

    await t.test('hide and reapproval reset root report epoch; stale erasure isolated',async()=>{
      const id=await create('hide-author');
      ok(await report('hide-old',id));const first=(await flags(id,1)).epoch;
      await hide(id);await flags(id,0);await approve(id,'hidden');
      ok(await report('hide-new',id));assert.notEqual(first,(await flags(id,1)).epoch);
      await erase('hide-old');await flags(id,1);await erase('hide-new');await flags(id,0);
    });

    await t.test('hidden ancestor retains child generation and owner queue consistency',async()=>{
      const root=await create('tree-author'),child=await create('tree-child',root);
      ok(await report('tree-reporter1',child));ok(await report('tree-reporter2',child));
      const epoch=(await flags(child,2)).epoch;
      await hide(root);
      assert.equal(await sc('ZSCORE','reported',child),null);
      await erase('tree-reporter1');assert.equal((await lookup(child)).flags.count,1);
      await approve(root,'hidden');assert.equal((await flags(child,1)).epoch,epoch);
      assert.notEqual(await sc('ZSCORE','reported',child),null);
      await erase('tree-reporter2');await flags(child,0);
    });

    await t.test('self report and own author erasure preserve other identity and child ownership',async()=>{
      const root=await create('self-author'),child=await create('other-child',root);
      ok(await report('self-author',root));ok(await report('other-reporter',root));ok(await report('self-author',child));
      await erase('self-author');await flags(root,0);
      const r=await lookup(root),c=await lookup(child);
      assert.equal(r.status,'deleted');assert.equal(r.body,'');assert.equal(r.uid,'');
      assert.equal(c.status,'hidden');assert.equal(c.body,'synthetic fixture');assert.equal(c.uid,'other-child');
      assert.notEqual(await sc('GET','account:other-reporter'),null);
      assert.notEqual(await sc('HGET','reports:other-reporter',root),null);
      await erase('other-reporter');assert.equal((await lookup(child)).body,'synthetic fixture');
    });

    await t.test('legacy active flags without epoch fail closed before erase; resolved legacy history is inert',async()=>{
      const id=await create('legacy-target'),owned=await create('legacy-user');
      ok(await report('legacy-user',id));
      let r=await lookup(id);delete r.flags.epoch;await store(r);
      let rr=await own('legacy-user',id);delete rr.epoch;await writeOwn('legacy-user',id,rr);
      await unchangedErase('legacy-user',owned,id);
      code(await report('legacy-new',id),'UNAVAILABLE');
      assert.equal((await lookup(id)).flags.count,1);
      await approve(id,'approved');await flags(id,0);
      ok(await report('legacy-new',id));await flags(id,1);
      await unchangedErase('legacy-user',owned,id);
      code(await report('legacy-user',id),'UNAVAILABLE');await flags(id,1);
      await erase('legacy-new');await flags(id,0);
      await erase('legacy-user');assert.equal((await lookup(owned)).status,'deleted');await flags(id,0);
    });

    await t.test('legacy cleared history may re-report and replace stale own slot; stale epoch never decrements new flags',async()=>{
      const id=await create('legacy-cleared-target');
      ok(await report('legacy-cleared-user',id));
      await approve(id,'approved');
      const rr=await own('legacy-cleared-user',id);delete rr.epoch;await writeOwn('legacy-cleared-user',id,rr);
      ok(await report('legacy-cleared-user',id));
      assert.equal((await own('legacy-cleared-user',id)).epoch,(await flags(id,1)).epoch);
      await erase('legacy-cleared-user');await flags(id,0);
      // Old active epoch-less flags remain ambiguous even if own record has an epoch.
      const other=await create('legacy-mixed-target'),owned=await create('legacy-mixed-user');
      ok(await report('legacy-mixed-user',other));const row=await lookup(other);delete row.flags.epoch;await store(row);
      await unchangedErase('legacy-mixed-user',owned,other);
      code(await report('legacy-mixed-user',other),'UNAVAILABLE');
      await approve(other,'approved');await erase('legacy-mixed-user');await flags(other,0);
    });

    await t.test('old-writer overlap leaves ambiguous unsampled own row on an active new epoch',async()=>{
      const id=await create('overlap-author'),uid='overlap-legacy',owned=await create(uid);
      for(let i=0;i<10;i++)ok(await report('overlap-sampled-'+i,id));
      ok(await report(uid,id));
      const active=await flags(id,11),history=await own(uid,id);
      assert.equal(active.items.length,10);
      assert(!active.items.some(item=>item.id===history.reportId));
      // Same persisted shape as the immutable old writer appending to a full
      // sample in a new epoch: it preserves flags.epoch but omits own epoch.
      delete history.epoch;await writeOwn(uid,id,history);
      const before=await sc('HGET','reports:'+uid,id);
      const targetBefore=await sc('HGET','records',id);
      code(await report(uid,id),'UNAVAILABLE');
      assert.equal(await sc('HGET','reports:'+uid,id),before);
      assert.equal(await sc('HGET','records',id),targetBefore);
      await unchangedErase(uid,owned,id);
      assert.equal(await sc('HGET','reports:'+uid,id),before);await flags(id,11);
      // An explicit moderation decision clears the ambiguous active generation.
      await approve(id,'approved');await flags(id,0);
      ok(await report(uid,id));await flags(id,1);
      await erase(uid);await flags(id,0);assert.equal((await lookup(owned)).status,'deleted');
    });

    await t.test('malformed sampled reason or own-report structure fails before any account or comment mutation',async()=>{
      const user='corrupt-reporter',id=await create('corrupt-target'),owned=await create(user);
      ok(await report(user,id));
      const row=await lookup(id),history=await own(user,id);
      for(const mutate of [
        r=>{r.flags.items[0]=42;},
        r=>{r.flags.items={'2':r.flags.items[0]};},
        r=>{r.flags.items={1:r.flags.items[0],other:r.flags.items[0]};},
        r=>{r.flags.count=2;r.flags.items.push({...r.flags.items[0]});},
        r=>{r.flags.items[0].id='bad';},
        r=>{r.flags.items[0].reason={bad:true};},
        r=>{r.flags.items[0].createdAt='bad';},
        r=>{r.flags.items[0].reason='mismatched detail';},
      ]){
        const bad=structuredClone(row);mutate(bad);await store(bad);
        await unchangedErase(user,owned,id);
        await sc('DEL','rate:actor:'+user+':report'); // Separate synthetic time windows.
        code(await report(user,id),'UNAVAILABLE');
      }
      await store(row);
      for(const bad of [
        42,{...history,epoch:'bad'},{...history,reportId:'bad'},{...history,id:'bad'},
        {...history,post:'other'},{...history,reason:{}},{...history,createdAt:'bad'},{...history,extra:'bad'}
      ]){
        await writeOwn(user,id,bad);await unchangedErase(user,owned,id);
        await sc('DEL','rate:actor:'+user+':report');code(await report(user,id),'UNAVAILABLE');
      }
      // Invalid JSON, duplicate record under another field, and mismatched
      // field key all refuse before any erasure write.
      await sc('HSET','reports:'+user,id,'{');await unchangedErase(user,owned,id);
      await writeOwn(user,id,history);
      const field='1798000000000-'+token();
      await writeOwn(user,field,history);await unchangedErase(user,owned,id);
      await sc('HDEL','reports:'+user,field);
      await sc('HDEL','reports:'+user,id);await writeOwn(user,field,history);await unchangedErase(user,owned,id);
      await sc('HDEL','reports:'+user,field);await writeOwn(user,id,history);
      await erase(user);await flags(id,0);
    });

    await t.test('report writes cannot create invalid own history from mismatched stored IDs or raw invalid post',async()=>{
      const id=await create('row-id-target'),uid='row-id-reporter';await auth(uid);
      const row=await lookup(id);
      const payload={id,reason:'fixture report',reportId:reportId(uid,id)};
      const badRows=[{...row,id:'1798000000000-'+token()},{...row,id:{bad:true}},false];
      for(const bad of badRows){
        await sc('HSET','records',id,JSON.stringify(bad));
        const before=await eraseSnapshot(uid);
        code(await run(uid,'report',payload),'UNAVAILABLE');
        assert.deepEqual(await eraseSnapshot(uid),before);
      }
      const badPost='a'.repeat(161); // impossible via the normal HTTP adapter
      await store({...row,post:badPost});
      const before=await eraseSnapshot(uid);
      code(await run(uid,'report',{...payload,post:badPost}),'UNAVAILABLE');
      assert.deepEqual(await eraseSnapshot(uid),before);
      await store(row);
      ok(await run(uid,'report',payload));await flags(id,1);await erase(uid);await flags(id,0);
    });

    await t.test('corrupt later descendant or tree refuses erase and approval before any state mutation',async()=>{
      const uid='tree-integrity-owner',root=await create(uid);
      const a=await create('tree-integrity-a',root),b=await create('tree-integrity-b',root);
      const grandchild=await create('tree-integrity-grandchild',a);
      const row=await lookup(b),tree=await sc('HGET','trees',root);
      for(const bad of [
        {...row,id:{bad:true}}, {...row,id:'1798000000000-'+token()}, {...row,parentId:{bad:true}},
        {...row,root:'1798000000000-'+token()}, {...row,depth:2},
        {...row,parentId:'1798000000000-'+token(),depth:2},
      ]){
        await sc('HSET','records',b,JSON.stringify(bad));
        await unchangedErase(uid,root,b);
      }
      await sc('HSET','records',b,'{');await unchangedErase(uid,root,b);
      await store(row);
      for(const invalidTree of [[a,b,b,grandchild],{'1':a,'3':b},[a,b,{bad:true}], [root,a,b,grandchild]]){
        await sc('HSET','trees',root,JSON.stringify(invalidTree));
        await unchangedErase(uid,root,b);
      }
      await sc('HSET','trees',root,tree);
      await hide(root);
      await store({...row,parentId:{bad:true}});
      const before=await eraseSnapshot(uid);
      code(await run('owner','approve',{id:root,expected:'hidden',reason:'fixture corruption'}),'UNAVAILABLE');
      assert.deepEqual(await eraseSnapshot(uid),before);
      await store(row);await approve(root,'hidden');
      await erase('tree-integrity-a');
      assert.equal((await lookup(a)).status,'deleted');
      assert.equal((await lookup(grandchild)).status,'hidden');
      assert.equal((await lookup(b)).status,'approved');
      await erase(uid);assert.equal((await lookup(root)).status,'deleted');
      assert.equal((await lookup(b)).status,'hidden');
    });

    await t.test('orphan sample and mismatched own epoch refuse; UTF-8 stored bound accepts JS-valid reason',async()=>{
      const orphan=await create('orphan-target');ok(await report('orphan-user',orphan));
      await sc('DEL','reports:orphan-user');
      code(await report('orphan-user',orphan),'UNAVAILABLE');await flags(orphan,1);
      const mismatch=await create('mismatch-target'),owned=await create('mismatch-user');
      ok(await report('mismatch-user',mismatch));const rr=await own('mismatch-user',mismatch);rr.epoch=token();
      await writeOwn('mismatch-user',mismatch,rr);
      await unchangedErase('mismatch-user',owned,mismatch);
      code(await report('mismatch-user',mismatch),'UNAVAILABLE');await flags(mismatch,1);
      const unicode=await create('unicode-target'),reason='界'.repeat(300);
      ok(await report('unicode-user',unicode,{reason}));assert.equal((await flags(unicode,1)).items[0].reason,reason);
      await erase('unicode-user');await flags(unicode,0);
    });

    await t.test('128-row own-report cap permits stale slot replacement but not new slot',async()=>{
      const user='capacity-user',id=await create('capacity-target'),extra=await create('capacity-extra');
      ok(await report(user,id));await approve(id,'approved');
      for(let i=0;i<127;i++){
        const other='1798000000000-'+token();
        await writeOwn(user,other,{id:other,post,reason:'stale fixture',createdAt:at,reportId:reportId(user,other),epoch:token()});
      }
      assert.equal(await sc('HLEN','reports:'+user),128);
      ok(await report(user,id));await flags(id,1);
      assert.equal(await sc('HLEN','reports:'+user),128);
      code(await report(user,extra),'CAPACITY');
      assert.equal(await sc('HLEN','reports:'+user),128);await flags(extra,0);
      await erase(user);await flags(id,0);
    });
    await t.test('maximum 128 active report cleanup stays count-correct on real Redis',async()=>{
      const uid='maximum-active-reporter',ids=[];
      await auth(uid);
      // Seed the exact maximum normalized shape. A generator avoids artificial
      // gameplay/rate-limit time shifting; erasure itself runs real Lua once.
      for(let i=0;i<128;i++){
        const id='1798000000000-'+token(),epoch=token(),rid=reportId(uid,id),reason='maximum fixture';
        ids.push(id);
        await store({id,post,uid:'maximum-other-author'+i,author:'Other author',body:'untouched',
          createdAt:at,parentId:'',root:id,depth:0,status:'approved',flags:{epoch,count:1,items:[{id:rid,reason,createdAt:at}]}});
        await sc('ZADD','public',0,post+':'+id);
        await sc('ZADD','reported',0,id);
        await writeOwn(uid,id,{id,post,reason,createdAt:at,reportId:rid,epoch});
      }
      assert.equal(await sc('HLEN','reports:'+uid),128);
      const started=performance.now();
      await erase(uid);
      t.diagnostic('128 active-report erase round-trip on disposable Redis: '+Math.round(performance.now()-started)+' ms (not an Upstash CPU measure)');
      assert.equal(await sc('HLEN','reports:'+uid),0);
      for(const id of ids){
        await flags(id,0);
        assert.equal((await lookup(id)).body,'untouched');
        assert.notEqual(await sc('ZSCORE','public',post+':'+id),null);
      }
    });
  } finally {await f.close();}
});
