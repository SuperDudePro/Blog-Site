import test from 'node:test';
import assert from 'node:assert/strict';
import subscribeHandler from '../api/subscribe.js';
import contactHandler from '../api/contact.js';

function responseMock() {
  return {
    code: 200, body: null, headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.code = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

test('existing contacts retain opt-out status on signup and optional contact subscription', async () => {
  const keys = ['NODE_ENV', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'RESEND_API_KEY', 'RESEND_OOD_SEGMENT_ID', 'CONTACT_TO_EMAIL', 'CONTACT_FROM_EMAIL'];
  const before = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  try {
    process.env.NODE_ENV = 'test';
    process.env.RESEND_API_KEY = 'test-only';
    process.env.RESEND_OOD_SEGMENT_ID = 'test-segment';
    process.env.CONTACT_TO_EMAIL = 'owner@example.invalid';
    process.env.CONTACT_FROM_EMAIL = 'form@example.invalid';
    const calls = [];
    globalThis.fetch = async (url, options) => {
      const pathname = new URL(url).pathname;
      calls.push({ pathname, method: options.method, body: options.body });
      if (pathname === '/contacts') return { ok: false, status: 409 };
      if (pathname.endsWith('/segments/test-segment')) return { ok: true, status: 200 };
      if (pathname === '/emails') return { ok: true, status: 200 };
      throw new Error('Unexpected outbound endpoint ' + pathname);
    };
    const request = body => ({ method: 'POST', headers: { host: 'ourolddad.com', origin: 'https://ourolddad.com' }, body, socket: { remoteAddress: '127.0.0.1' } });
    let response = responseMock();
    await subscribeHandler(request({ email: 'reader@example.invalid' }), response);
    assert.equal(response.code, 200);
    assert.equal(response.body.ok, true);
    response = responseMock();
    await contactHandler(request({ name: 'Reader', email: 'reader@example.invalid', message: 'Hello', subscribe: 'yes' }), response);
    assert.equal(response.code, 200);
    assert.equal(response.body.ok, true);
    assert.equal(calls.filter(call => call.pathname.endsWith('/segments/test-segment')).length, 2);
    assert.equal(calls.filter(call => call.method === 'PATCH').length, 0, 'Existing contacts must never be reactivated');
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of keys) before[key] === undefined ? delete process.env[key] : process.env[key] = before[key];
  }
});


test('production rate limiter rejects malformed provider replies and honors denial before email quota', async () => {
  const keys = ['NODE_ENV', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'RESEND_API_KEY', 'CONTACT_FROM_EMAIL', 'CONTACT_TO_EMAIL'];
  const old = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  const originalFetch = globalThis.fetch;
  const oldError = console.error;
  const calls = [];
  try {
    Object.assign(process.env, { NODE_ENV: 'production', KV_REST_API_URL: 'https://fixture.invalid/redis', KV_REST_API_TOKEN: 'fixture', RESEND_API_KEY: 'fixture', CONTACT_FROM_EMAIL: 'sender@example.invalid', CONTACT_TO_EMAIL: 'owner@example.invalid' });
    console.error = () => {};
    const { durableRateLimit, fetchWithTimeout } = await import('../api/_security.mjs');
    for (const payload of [{result:[null,100]}, {result:[false,100]}, {result:['1',100]}, {result:[0,100]}, {result:[1,-1]}, {result:[1]}, {result:[1,100],error:'fixture'}, {result:[1,1.2]}]) {
      globalThis.fetch = async () => new Response(JSON.stringify(payload));
      const rate = await durableRateLimit('fixture', {limit: 2, windowMs: 1000});
      assert.equal(rate.allowed, false);
      assert.equal(rate.unavailable, true);
    }
    globalThis.fetch = async () => new Response(JSON.stringify({result:[1,100]}));
    assert.equal((await durableRateLimit('fixture', {limit:2,windowMs:1000})).allowed,true);
    globalThis.fetch = async (_url, opts) => {
      assert.equal(opts.redirect, 'error');
      return { signal: opts.signal };
    };
    const early = await fetchWithTimeout('https://fixture.invalid', {}, 15);
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(early.signal.aborted, true, 'deadline remains active after headers');
    globalThis.fetch = async (url, opts) => {
      calls.push({url, body: JSON.parse(opts.body)});
      assert.equal(url, 'https://fixture.invalid/redis');
      return new Response(JSON.stringify({result:[100,1000]}));
    };
    const request = body => ({method:'POST', headers:{host:'fixture.invalid',origin:'https://fixture.invalid'}, body});
    for (const [handler, body] of [[contactHandler, {name:'Visitor',email:'reader@example.invalid',message:'Hello'}], [subscribeHandler,{email:'reader@example.invalid'}]]) {
      calls.length = 0;
      let response = responseMock();
      await handler(request(body), response);
      assert.equal(response.code, 429);
      assert.equal(calls.length, 1);
      assert.match(calls[0].body[3], /:ip:/);
      calls.length = 0;
      response = responseMock();
      await handler(request({...body,email:'invalid'}), response);
      assert.equal(response.code, 400);
      assert.equal(calls.length, 0);
    }
  } finally {
    globalThis.fetch = originalFetch;
    console.error = oldError;
    for (const k of keys) old[k] === undefined ? delete process.env[k] : process.env[k] = old[k];
  }
});
