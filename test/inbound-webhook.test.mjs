import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/resend-inbound.js';

test('oversized inbound webhook is rejected before any outbound request', async () => {
  const before = {
    key: process.env.RESEND_API_KEY,
    secret: process.env.RESEND_WEBHOOK_SECRET,
    forward: process.env.INBOUND_FORWARD_TO,
    fetch: globalThis.fetch,
  };
  process.env.RESEND_API_KEY = 'test-not-real';
  process.env.RESEND_WEBHOOK_SECRET = 'whsec_dGVzdA==';
  process.env.INBOUND_FORWARD_TO = 'audit@example.com';
  let requested = false;
  globalThis.fetch = async () => { requested = true; throw new Error('Network request should not occur'); };
  try {
    const request = {
      method: 'POST',
      headers: {},
      async *[Symbol.asyncIterator]() { yield Buffer.alloc(1_048_577, 'x'); },
    };
    const response = {
      code: 200,
      setHeader() {},
      status(code) { this.code = code; return this; },
      json(body) { this.body = body; return this; },
    };
    await handler(request, response);
    assert.equal(response.code, 413);
    assert.equal(response.body.ok, false);
    assert.equal(requested, false);
  } finally {
    for (const [key, value] of [['RESEND_API_KEY', before.key], ['RESEND_WEBHOOK_SECRET', before.secret], ['INBOUND_FORWARD_TO', before.forward]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    globalThis.fetch = before.fetch;
  }
});


test('signed malformed webhook events are rejected without provider calls', async () => {
  const {createHmac}=await import('node:crypto');
  const keys=['RESEND_API_KEY','RESEND_WEBHOOK_SECRET','INBOUND_FORWARD_TO'];
  const before=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  const oldFetch=globalThis.fetch;
  try {
    Object.assign(process.env,{RESEND_API_KEY:'fixture',RESEND_WEBHOOK_SECRET:'whsec_dGVzdA==',INBOUND_FORWARD_TO:'owner@example.invalid'});
    globalThis.fetch=async()=>{throw Error('Unexpected provider call');};
    for (const value of [null,[],{type:'email.received'},{type:'email.received',data:{email_id:{}}}]) {
      const payload=JSON.stringify(value),timestamp=String(Math.floor(Date.now()/1000)),id='fixture-event';
      const signature=createHmac('sha256',Buffer.from('dGVzdA==','base64')).update(id+'.'+timestamp+'.'+payload).digest('base64');
      const req={method:'POST',headers:{'svix-id':id,'svix-timestamp':timestamp,'svix-signature':'v1,'+signature},async *[Symbol.asyncIterator](){yield Buffer.from(payload);}};
      const res={code:200,setHeader(){},status(c){this.code=c;return this;},json(body){this.body=body;return this;}};
      await handler(req,res);
      assert.equal(res.code,400);
    }
  } finally {
    globalThis.fetch=oldFetch;
    for(const k of keys) before[k]===undefined?delete process.env[k]:process.env[k]=before[k];
  }
});
