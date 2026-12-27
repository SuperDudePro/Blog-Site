import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { getProfile, JWKS, ISSUER, OWNER, OWNER_ID, REUSABLE, MAX_BODY, MAX_HEADERS } from './post-announcements-wire.mjs';
import { createProductionHandler, nodeVercel } from './post-announcements-server.mjs';
import { postVerifiedAnnouncement, requestGitHubOIDCToken } from './post-announcements-client.mjs';

const now = Date.parse('2026-03-01T12:00:00Z') / 1000;
const utc = n => new Date(n * 1000).toISOString().replace('.000Z', 'Z');
const H = 'a'.repeat(40), B = 'b'.repeat(40), PIN = 'd'.repeat(40), FLOOR = 'f'.repeat(40);
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const kid = 'synthetic-1';
const jwk = { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' };
const jwks = JSON.stringify({ keys: [jwk] });
const header = { alg: 'RS256', kid, typ: 'JWT' };
const claims = (p = getProfile('OOD')) => ({ iss: ISSUER, aud: p.endpoint, sub: 'repo:' + p.repository + ':ref:refs/heads/main', repository: p.repository, repository_id: p.repositoryId, repository_owner: OWNER, repository_owner_id: OWNER_ID, ref: 'refs/heads/main', ref_type: 'branch', event_name: 'push', run_attempt: '1', runner_environment: 'github-hosted', workflow_ref: p.workflow, job_workflow_ref: REUSABLE + '@' + PIN, job_workflow_sha: PIN, sha: H, run_id: '98765432101', iat: now - 3, nbf: now - 5, exp: now + 100 });
const payload = (p = getProfile('OOD')) => ({ v: 1, repository: p.repository, runId: '98765432101', head: H, before: B, mergeCommit: H, firstParent: B, prNumber: 123, mergedAt: utc(now - 30), slug: 'synthetic-post', sourceDigest: 'c'.repeat(64), title: 'A synthetic post', excerpt: 'A synthetic summary.', image: p.origin + '/images/synthetic.png', canonicalUrl: p.origin + p.route + 'synthetic-post', deployedCommit: H });
function jwt(j = claims(), h = header) {
  const enc = v => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
  const bytes = enc(h) + '.' + enc(j);
  return bytes + '.' + sign('RSA-SHA256', Buffer.from(bytes), privateKey).toString('base64url');
}
function response(url, body, type, status = 200, redirected = false) {
  const r = new Response(body, { status, headers: type ? { 'content-type': type } : {} });
  Object.defineProperties(r, { url: { value: url }, redirected: { value: redirected } });
  return r;
}
const policy = { enabled: true, reusableSha: PIN, floorSha: FLOOR, floor: utc(now - 90), activation: utc(now - 60), stamp: 'synthetic-stamp', kvHost: 'synthetic-123.upstash.io', markerPath: '/.well-known/synthetic-marker', markerType: 'text/plain' };
function fixture({ site = 'OOD', patch = {}, envPatch = {}, simulate = {}, nowFn = () => now } = {}) {
  const p = getProfile(site), e = payload(p), t = jwt(claims(p)), marker = p.origin + policy.markerPath;
  const env = { VERCEL: '1', VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'main', VERCEL_GIT_REPO_OWNER: OWNER, VERCEL_GIT_REPO_SLUG: p.repo, VERCEL_GIT_REPO_ID: p.repositoryId, [p.segmentEnv]: 'synthetic-segment', CONTACT_FROM_EMAIL: 'Test <test@' + p.senderDomain + '>', RESEND_API_KEY: 'synthetic-resend', KV_REST_API_URL: 'https://' + policy.kvHost, KV_REST_API_TOKEN: 'synthetic-kv', ...envPatch };
  const events = [], ledger = new Map();
  let articleCount = 0;
  const fetcher = async (u, init) => {
    assert.equal(init.redirect, 'error'); assert.equal(init.credentials, 'omit');
    assert.equal(init.headers.authorization, undefined);
    if (u === JWKS) {
      events.push('jwks');
      return simulate.jwks ? simulate.jwks(u) : response(u, jwks, 'application/json');
    }
    if (u === marker) {
      events.push('marker');
      return response(u, simulate.marker ?? H, 'text/plain');
    }
    assert.equal(u, e.canonicalUrl);
    articleCount++;
    events.push('article');
    return response(u, '<!doctype html><article>Synthetic</article>', 'text/html', simulate.late404 && articleCount === 2 ? 404 : 200);
  };
  const binding = {
    proof: v => v, info: v => v,
    open: ({ kv, resend, c }) => {
      assert.equal(kv, 'kv'); assert.equal(resend, 'resend'); assert.equal(c.lane, 'production');
      return { d: { kv, resend }, claimNew: async ({ key, who }) => {
        events.push('claim');
        if (ledger.has(key)) return null;
        const raw = JSON.stringify({ who, state: 'initial' });
        ledger.set(key, raw);
        if (simulate.lostClaim) throw new Error('synthetic ambiguous write');
        return raw;
      } };
    },
    sent: r => r === 'sent'
  };
  const handle = createProductionHandler({ site, policy: { ...policy, ...patch }, env, clock: nowFn, fetcher, binding,
    live: { markerCommit: s => s, article: (html, url) => {
      assert.match(html, /^<!doctype html>/);
      return { staticArticle: !simulate.soft404, canonicalUrl: simulate.badCanonical ? p.origin + '/wrong' : url, title: simulate.wrongTitle ? 'Other title' : e.title };
    } },
    base: { sha: s => s === 'synthetic-segment' ? p.segmentHash : 'wrong', sleep: async () => {}, render: (c, slug, info) => ({ from: c.from, segment_id: c.segment, send: false, subject: info.title, html: '<p>Synthetic</p>', text: slug, name: slug, ...(simulate.recipient ? { to: 'none@example.invalid' } : {}) }) },
    ports: { kvPort: (origin, token) => { assert.equal(origin, 'https://' + policy.kvHost); assert.equal(token, 'synthetic-kv'); return 'kv'; }, resendPort: key => { assert.equal(key, 'synthetic-resend'); return 'resend'; } },
    flow: { ledgerKey: (c, slug) => c.site + '/' + slug, identity: (c, v) => { assert.equal(v.sourceDigest, e.sourceDigest); return c.site + '/' + v.runId + '/' + v.head; },
      receipt: (raw, c, who) => { const v = JSON.parse(raw); assert.equal(v.who, who); assert.equal(v.state, 'initial'); return v; },
      providerFlow: async (c, d, key, raw, body, recheck) => {
        assert.equal(raw, ledger.get(key)); assert.equal(body.send, false);
        events.push('provider');
        await recheck();
        events.push('send');
        if (simulate.lostSend) throw new Error('synthetic ambiguous send');
        return 'sent';
      } }
  });
  function req({ auth = 'Bearer ' + t, body = JSON.stringify(e), url = p.endpoint, method = 'POST', extra = {} } = {}) {
    return new Request(url, { method, headers: { authorization: auth, 'content-type': 'application/json', ...extra }, ...(method === 'POST' ? { body, duplex: 'half' } : {}) });
  }
  return { p, e, t, handle, req, events, ledger };
}
async function rejected(f, opts, status) {
  const res = await f.handle(f.req(opts));
  assert.equal(res.status, status);
  assert.equal(await res.text(), '');
  assert.ok(!f.events.includes('claim') && !f.events.includes('provider') && !f.events.includes('send'));
}

for (const site of ['OOD', 'LE']) test(site + ': exact lane, live/recheck ordering, replay denied', async () => {
  const f = fixture({ site });
  assert.equal((await f.handle(f.req())).status, 204);
  assert.deepEqual(f.events, ['jwks', 'marker', 'article', 'marker', 'claim', 'provider', 'marker', 'article', 'marker', 'send']);
  assert.equal((await f.handle(f.req())).status, 409);
  assert.equal(f.events.filter(x => x === 'jwks').length, 1);
  assert.equal(f.events.filter(x => x === 'send').length, 1);
});
for (const [name, change] of Object.entries({
  issuer: { iss: 'https://attacker.invalid' }, audience: { aud: getProfile('LE').endpoint }, audienceArray: { aud: [getProfile('OOD').endpoint] }, subject: { sub: 'repo:SuperDudePro/Blog-Site:pull_request' }, fork: { repository: 'Other/Blog-Site' }, wrongSite: { repository: getProfile('LE').repository }, repoId: { repository_id: '1182154764' }, numericRepoId: { repository_id: 1217708714 }, owner: { repository_owner: 'Other' }, ownerId: { repository_owner_id: '1' }, branch: { ref: 'refs/heads/other' }, tag: { ref_type: 'tag' }, pullRequest: { event_name: 'pull_request' }, pullRequestTarget: { event_name: 'pull_request_target' }, rerun: { run_attempt: '2' }, caller: { workflow_ref: getProfile('OOD').workflow.replace('post-announcements', 'other') }, reusableRef: { job_workflow_ref: REUSABLE + '@refs/heads/main' }, reusableSha: { job_workflow_sha: H }, selfHosted: { runner_environment: 'self-hosted' }, environment: { environment: 'production' }, environmentNode: { environment_node_id: '1' }, expired: { exp: now }, futureIat: { iat: now + 1 }, futureNbf: { nbf: now + 1 }, excessiveTTL: { exp: now + 601 }, beforeActivation: { iat: now - 61 }, invalidSha: { sha: 'x'.repeat(40) }, invalidRunId: { run_id: '001' }
})) test('reject authenticated claim mismatch: ' + name, async () => {
  const f = fixture();
  await rejected(f, { auth: 'Bearer ' + jwt({ ...claims(), ...change }) }, 401);
  assert.deepEqual(f.events, []);
});
for (const [name, h] of Object.entries({ none: { ...header, alg: 'none' }, hmac: { ...header, alg: 'HS256' }, pss: { ...header, alg: 'PS256' }, jku: { ...header, jku: JWKS }, embedded: { ...header, jwk }, critical: { ...header, crit: ['alg'] }, unknownKid: { ...header, kid: 'other' } })) {
  test('reject JOSE header: ' + name, async () => rejected(fixture(), { auth: 'Bearer ' + jwt(claims(), h) }, 401));
}
test('reject signature forgery with otherwise exact signed input', async () => {
  const f = fixture(), parts = f.t.split('.'), sig = Buffer.from(parts[2], 'base64url');
  sig[0] ^= 1; parts[2] = sig.toString('base64url');
  await rejected(f, { auth: 'Bearer ' + parts.join('.') }, 401);
});
test('reject duplicate JWT member and malformed compact token', async () => {
  const dup = JSON.stringify(claims()).slice(0, -1) + ',' + JSON.stringify({ aud: claims().aud }).slice(1);
  for (const t of [jwt(dup), 'a.b.c', 'a=.b.c', 'a.b.c.d']) await rejected(fixture(), { auth: 'Bearer ' + t }, 401);
});
test('reject repeated Authorization value, oversize headers and oversize token', async () => {
  const f = fixture();
  await rejected(f, { auth: 'Bearer ' + f.t + ', Bearer ' + f.t }, 401);
  await rejected(f, { extra: { 'x-oversize': 'x'.repeat(MAX_HEADERS) } }, 400);
  await rejected(f, { auth: 'Bearer ' + 'x'.repeat(12500) }, 401);
});
for (const [name, make] of Object.entries({ redirected: u => response(u, jwks, 'application/json', 200, true), wrongURL: () => response('https://other.invalid/jwks', jwks, 'application/json'), oversized: u => response(u, ' '.repeat(32769), 'application/json'), badStatus: u => response(u, jwks, 'application/json', 503), duplicateKid: u => response(u, JSON.stringify({ keys: [jwk, jwk] }), 'application/json') })) {
  test('JWKS fails closed and cooldown prevents refetch: ' + name, async () => {
    const f = fixture({ simulate: { jwks: make } });
    await rejected(f, {}, 401); await rejected(f, {}, 401);
    assert.deepEqual(f.events, ['jwks']);
  });
}
test('stale JWKS is not used when refresh fails', async () => {
  let clock = now, reads = 0;
  const f = fixture({ nowFn: () => clock, simulate: { jwks: u => ++reads === 1 ? response(u, jwks, 'application/json') : response(u, null, 'application/json', 503) } });
  await rejected(f, { body: '{}' }, 400);
  clock += 301;
  const t = jwt({ ...claims(), iat: clock, nbf: clock, exp: clock + 60 });
  await rejected(f, { auth: 'Bearer ' + t }, 401);
  assert.equal(reads, 2);
});
for (const [name, change] of Object.entries({ version: { v: 2 }, repository: { repository: getProfile('LE').repository }, run: { runId: '42' }, sha: { head: PIN, deployedCommit: PIN, mergeCommit: PIN }, deploy: { deployedCommit: PIN }, parent: { firstParent: PIN }, historical: { mergedAt: utc(now - 61) }, future: { mergedAt: utc(now + 1) }, pr: { prNumber: '123' }, date: { mergedAt: '2026-02-31T12:00:00Z' }, slug: { slug: '../other' }, digest: { sourceDigest: H }, title: { title: 'bad\nsubject' }, image: { image: 'https://else.invalid/img' }, canon: { canonicalUrl: 'https://ourolddad.com/post/synthetic-post?x=1' }, extra: { send: true } })) {
  test('reject envelope: ' + name, async () => {
    const f = fixture();
    await rejected(f, { body: JSON.stringify({ ...f.e, ...change }) }, 400);
    assert.deepEqual(f.events, ['jwks']);
  });
}
test('reject oversize streaming body, duplicate members, invalid UTF-8 and wrong media', async () => {
  const f = fixture();
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(MAX_BODY + 1)); c.close(); } });
  await rejected(f, { body: stream }, 400);
  const duplicate = JSON.stringify(f.e).slice(0, -1) + ',' + JSON.stringify({ v: 1 }).slice(1);
  await rejected(f, { body: duplicate }, 400);
  await rejected(f, { body: Uint8Array.of(255) }, 400);
  await rejected(f, { extra: { 'content-type': 'text/plain' } }, 400);
});
for (const [name, opt] of Object.entries({ noPin: { patch: { reusableSha: undefined } }, branchPin: { patch: { reusableSha: 'main' } }, noActivation: { patch: { activation: undefined } }, disabled: { patch: { enabled: false } }, preview: { envPatch: { VERCEL_ENV: 'preview' } }, branch: { envPatch: { VERCEL_GIT_COMMIT_REF: 'test' } }, otherRepo: { envPatch: { VERCEL_GIT_REPO_SLUG: 'LifeEducationOrg' } }, upstream: { envPatch: { KV_REST_API_URL: 'https://other.upstash.io' } }, deceptiveUpstream: { envPatch: { KV_REST_API_URL: 'https://synthetic-123.upstash.io@other.invalid' } }, sender: { envPatch: { CONTACT_FROM_EMAIL: 'test@other.invalid' } }, segment: { envPatch: { RESEND_OOD_SEGMENT_ID: 'wrong-segment' } } })) {
  test('listener disabled: ' + name, () => assert.equal(fixture(opt).handle, null));
}
test('not yet active, wrong host, unexpected query, and non-POST do no work', async () => {
  await rejected(fixture({ nowFn: () => now - 61 }), {}, 404);
  const f = fixture();
  await rejected(f, { url: getProfile('LE').endpoint }, 404);
  await rejected(f, { url: f.p.endpoint + '?' }, 404);
  const r = await f.handle(f.req({ method: 'GET' }));
  assert.equal(r.status, 405); assert.equal(r.headers.get('allow'), 'POST');
  assert.deepEqual(f.events, []);
});
for (const simulate of [{ marker: B }, { badCanonical: true }, { wrongTitle: true }, { soft404: true }, { recipient: true }]) {
  test('reject bad live/render evidence ' + Object.keys(simulate)[0], async () => rejected(fixture({ simulate }), {}, 503));
}
test('recheck failure leaves permanent claim without send or resume', async () => {
  const f = fixture({ simulate: { late404: true } });
  assert.equal((await f.handle(f.req())).status, 503);
  assert.equal(f.ledger.size, 1); assert.ok(!f.events.includes('send'));
  assert.equal((await f.handle(f.req())).status, 409);
  assert.equal(f.events.filter(x => x === 'provider').length, 1);
});
for (const simulate of [{ lostClaim: true }, { lostSend: true }]) {
  test('ambiguous ' + Object.keys(simulate)[0] + ' does not authorize a second worker', async () => {
    const f = fixture({ simulate });
    assert.equal((await f.handle(f.req())).status, 503);
    assert.equal((await f.handle(f.req())).status, 409);
    assert.equal(f.events.filter(x => x === 'send').length, simulate.lostSend ? 1 : 0);
  });
}
test('concurrent requests share issuer fetch and only one new claim wins', async () => {
  const f = fixture();
  const rs = await Promise.all([f.handle(f.req()), f.handle(f.req())]);
  assert.deepEqual(rs.map(x => x.status).sort(), [204, 409]);
  assert.equal(f.events.filter(x => x === 'jwks').length, 1);
  assert.equal(f.events.filter(x => x === 'send').length, 1);
});
test('Node adapter rejects duplicate singleton headers before converting the stream', async () => {
  const f = fixture();
  const res = { setHeader() {}, end() {} };
  const h = nodeVercel(f.handle, 'OOD', () => assert.fail('must not read body'));
  await h({ url: '/api/post-announcements', method: 'POST', rawHeaders: ['Host', 'ourolddad.com', 'Authorization', 'a', 'authorization', 'b'] }, res);
  assert.equal(res.statusCode, 400); assert.deepEqual(f.events, []);
});
const guid = '11111111-2222-3333-4444-555555555555';
const mint = 'https://pipelinesghubeus1.actions.githubusercontent.com/synthetic/_apis/distributedtask/hubs/Actions/plans/' + guid + '/jobs/' + guid + '/idtoken?api-version=2.0';
function actionEnv(p) { return { ACTIONS_ID_TOKEN_REQUEST_URL: mint, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'synthetic-bearer', GITHUB_REPOSITORY: p.repository, GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'push', GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: payload(p).runId, GITHUB_SHA: H }; }
test('client mints exact site audience and posts once to exact endpoint', async () => {
  const p = getProfile('LE'), e = payload(p), t = jwt(claims(p)), urls = [];
  await postVerifiedAnnouncement(p.site, e, { env: actionEnv(p), fetcher: async (url, init) => {
    urls.push(url); assert.equal(init.redirect, 'error');
    if (init.method === 'GET') {
      assert.deepEqual(new URL(url).searchParams.getAll('audience'), [p.endpoint]);
      assert.equal(init.headers.authorization, 'Bearer synthetic-bearer');
      return response(url, JSON.stringify({ value: t }), 'application/json');
    }
    assert.equal(url, p.endpoint); assert.equal(init.headers.authorization, 'Bearer ' + t);
    assert.deepEqual(JSON.parse(init.body), e);
    return response(url, null, null, 204);
  } });
  assert.equal(urls.length, 2);
});
for (const [name, url] of Object.entries({ http: mint.replace('https:', 'http:'), suffix: mint.replace('.githubusercontent.com', '.githubusercontent.com.other.invalid'), credentials: mint.replace('https://', 'https://user@'), port: mint.replace('.com/', '.com:444/'), wrongOrigin: mint.replace('pipelinesghubeus1.actions.githubusercontent.com','githubusercontent.com') })) {
  test('client rejects token service URL: ' + name, async () => {
    let called = false;
    await assert.rejects(requestGitHubOIDCToken('OOD', { env: { ...actionEnv(getProfile('OOD')), ACTIONS_ID_TOKEN_REQUEST_URL: url }, fetcher: async () => { called = true; } }), /^Error: oidc_request_failed$/);
    assert.equal(called, false);
  });
}
test('client refuses a redirect on mint without making a publication request', async () => {
  const p = getProfile('OOD'); let n = 0;
  await assert.rejects(postVerifiedAnnouncement(p.site, payload(p), { env: actionEnv(p), fetcher: async (u, init) => {
    n++; assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'error');
    return response(u, null, null, 302);
  } }), /publication_not_confirmed_do_not_retry/);
  assert.equal(n, 1);
});
test('client never retries an ambiguous publication', async () => {
  const p = getProfile('OOD'); let posts = 0;
  await assert.rejects(postVerifiedAnnouncement(p.site, payload(p), { env: actionEnv(p), fetcher: async (u, init) => {
    if (init.method === 'GET') return response(u, JSON.stringify({ value: jwt() }), 'application/json');
    posts++; throw new Error('synthetic transport loss after upload');
  } }), /publication_not_confirmed_do_not_retry/);
  assert.equal(posts, 1);
});

test('runner mint accepts opaque hosted service routing and keeps audience exact', async () => {
  const p=getProfile('OOD'), t=jwt(claims(p));
  for(const url of [
    'https://pipelinesghub.actions.githubusercontent.com/tenant/opaque_route/_apis/distributedtask/hubs/Actions/plans/compact-plan/jobs/opaque_job/idtoken?api-version=2.0',
    'https://pipelinesghubeus23.actions.githubusercontent.com/tenant/_apis/distributedtask/hubs/Actions/plans/12345/jobs/ABCDEF/idtoken?api-version=2.0',
    'https://pipelines.actions.githubusercontent.com/opaque/idtoken?api-version=2.0',
    'https://pipelines.actions.githubusercontent.com/opaque:route//service%2Fjob?api-version=2.0'
  ]){
    const result=await requestGitHubOIDCToken('OOD',{env:{...actionEnv(p),ACTIONS_ID_TOKEN_REQUEST_URL:url},fetcher:async(u,i)=>{
      assert.equal(new URL(u).origin,new URL(url).origin);
      assert.deepEqual(new URL(u).searchParams.getAll('audience'),[p.endpoint]);
      assert.equal(i.redirect,'error');
      return response(u,JSON.stringify({value:t}),'application/json');
    }});
    assert.equal(result,t);
  }
});
