import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { configure, imageUrl, sha, render, clean, Stop } from './base.mjs';
import { proveFirst } from './first.mjs';
import { run, ledgerKey, inspect, parseIdentity } from './flow.mjs';
import { kvPort, resendPort, githubReaders } from './ports.mjs';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40), D = 'd'.repeat(40);
const id = n => `12345678-1234-4123-8123-${String(n).padStart(12, '0')}`;
const now = Date.parse('2026-06-15T12:00:00Z');
const source = 'Synthetic public article';
const env = {
  RESEND_API_KEY: 're_synthetic_key_only', CONTACT_FROM_EMAIL: 'Updates <news@example.test>',
  RESEND_OOD_SEGMENT_ID: id(1), RESEND_LE_SEGMENT_ID: id(2), RESEND_TEST_SEGMENT_ID: id(3),
  KV_REST_API_URL: 'https://synthetic.upstash.io', KV_REST_API_TOKEN: 'synthetic-kv-token-only'
};
function profiles() {
  const common = {
    baseline: A, floor: A, activation: '2026-06-15T00:00:00Z', enabled: true,
    route: '/articles/{slug}/', folder: 'content/{slug}', file: 'post.md', history: ['old/{slug}'], historyReviewed: true,
    fields: { origin: 'profile.origin', slug: 'manifest.slug', title: 'manifest.title', excerpt: 'manifest.excerpt', image: 'manifest.image', canonical: 'manifest.canonical' },
    keySha256: sha(env.RESEND_API_KEY), fromSha256: sha(env.CONTACT_FROM_EMAIL), kvOriginSha256: sha(env.KV_REST_API_URL)
  };
  return {
    OOD: { ...common, repository: 'sample/ood', origin: 'https://ood.example.test', segmentSha256: sha(id(1)), testSegmentSha256: sha(id(3)) },
    LE: { ...common, repository: 'sample/le', origin: 'https://le.example.test', segmentSha256: sha(id(2)), testSegmentSha256: sha(id(4)) }
  };
}
function fixture(testLane = false) {
  const c = configure(profiles(), 'sample/ood', env, testLane);
  const pull = { number: 17, merged: true, draft: false, base: { ref: 'main', repo: { full_name: c.repository } }, merge_commit_sha: B, merged_at: '2026-06-15T11:55:00Z' };
  const job = { mode: 'push', event: 'push', repository: c.repository, ref: 'refs/heads/main', head: B, after: B, before: A, run: '100', attempt: '1', forced: false, created: false, deleted: false };
  const verified = {
    repository: c.repository, profile: { origin: c.origin }, sourceText: source,
    manifest: { slug: 'first-post', title: 'A & B <news>', excerpt: 'A synthetic excerpt.', image: '/img/cover.png', canonical: c.origin + '/articles/first-post/' },
    mergeCommit: B, prNumber: 17, mergedAt: pull.merged_at, date: '2026-06-15'
  };
  const store = new Map(), calls = [], logs = [], waits = [];
  let broadcast;
  const d = {
    now: () => now, sleep: async ms => { waits.push(ms); }, log: value => logs.push(value),
    request: async () => { throw Error('unexpected'); }, fetchText: async () => { throw Error('unexpected'); },
    resolve: async () => [pull], verify: async () => verified,
    prove: async () => ({ slug: 'first-post', parent: A, digest: sha(source) }),
    kv: {
      async read(k) { return store.get(k) ?? null; },
      async cas(k, old, next) {
        if ((store.get(k) ?? null) !== old) return false;
        store.set(k, next); return true;
      }
    },
    async api(method, path, body) {
      calls.push({ method, path, body });
      if (path === '/segments/' + c.segment) return { id: c.segment };
      if (method === 'POST' && path === '/broadcasts') {
        broadcast = { ...body, id: id(10), status: 'draft' };
        return { id: id(10) };
      }
      if (method === 'GET' && path === '/broadcasts/' + id(10)) return structuredClone(broadcast);
      if (method === 'GET' && path.startsWith('/broadcasts?')) return { data: broadcast ? [broadcast] : [], has_more: false };
      if (method === 'POST' && path === '/broadcasts/' + id(10) + '/send') {
        broadcast.status = 'sent'; return { id: id(10) };
      }
      throw Error('unexpected synthetic route');
    }
  };
  const key = ledgerKey(c, testLane ? 'synthetic-canary-v1' : 'first-post');
  const record = () => JSON.parse(store.get(key));
  const manual = (mode = 'resume') => ({ ...job, event: 'workflow_dispatch', mode, identity: record().who, run: '101' });
  const writes = () => calls.filter(x => x.method === 'POST');
  return { c, d, job, pull, verified, calls, store, logs, waits, key, record, manual, writes };
}
async function blocked(f, j = f.job) { await assert.rejects(run(f.c, f.d, j)); }
function intercept(f, callback) {
  const old = f.d.api;
  f.d.api = async (method, path, body) => callback(method, path, body, () => old(method, path, body));
  return old;
}

test('01 successful create is a segment draft, then exactly one send', async () => {
  const f = fixture(); const result = await run(f.c, f.d, f.job);
  assert.equal(f.record().stage, 'accepted'); assert.equal(f.writes().length, 2);
  const body = f.writes()[0].body;
  assert.equal(body.send, false); assert.equal(body.segment_id, id(1));
  assert.equal(body.to, undefined); assert.equal(body.bcc, undefined);
  assert.equal(result[0].delivery, 'not-proven');
});
test('02 escaped HTML and literal provider unsubscribe in both forms', async () => {
  const f = fixture(); await run(f.c, f.d, f.job); const b = f.writes()[0].body;
  assert.ok(b.html.includes('A &amp; B &lt;news&gt;'));
  assert.ok(!b.html.includes('<news>'));
  for (const x of [b.html, b.text]) assert.equal(x.split('{{{RESEND_UNSUBSCRIBE_URL}}}').length, 2);
  assert.ok(b.html.includes(f.c.origin + '/img/cover.png'));
});
test('03 absent image renders without image markup', async () => {
  const f = fixture(); delete f.verified.manifest.image;
  await run(f.c, f.d, f.job); assert.ok(!f.writes()[0].body.html.includes('<img'));
});
test('04 ordinary push without publisher pull', async () => {
  const f = fixture(); f.d.resolve = async () => [];
  assert.deepEqual(await run(f.c, f.d, f.job), []); assert.equal(f.calls.length, 0);
});
test('05 edited or previously public slug is excluded', async () => {
  const f = fixture(); f.d.prove = async () => null;
  assert.equal((await run(f.c, f.d, f.job))[0].local, 'not-new'); assert.equal(f.store.size, 0);
});
test('06 verifier skip permanently suppresses', async () => {
  const f = fixture(); f.d.verify = async () => ({ skipped: true });
  await run(f.c, f.d, f.job); assert.equal(f.record().stage, 'skipped');
  await blocked(f, f.manual()); assert.equal(f.calls.length, 0);
});
for (const [n, change] of [
  ['07 branch', f => { f.job.ref = 'refs/heads/feature'; }],
  ['08 preview event', f => { f.job.event = 'pull_request'; }],
  ['09 generic dispatch', f => { f.job.event = 'workflow_dispatch'; }],
  ['10 forced update', f => { f.job.forced = true; }],
  ['11 rerun', f => { f.job.attempt = '2'; }],
  ['12 old merge', f => { f.pull.merged_at = '2025-01-01T00:00:00Z'; }],
  ['13 draft pull', f => { f.pull.draft = true; }],
  ['14 wrong repository', f => { f.pull.base.repo.full_name = 'sample/le'; }],
  ['15 inactive rollout', f => { f.c.enabled = false; }],
  ['16 mismatched push head', f => { f.job.after = C; }],
  ['17 unmerged', f => { f.pull.merged = false; }],
  ['18 wrong verified home', f => { f.verified.profile.origin = 'https://le.example.test'; }],
  ['19 wrong verified source', f => { f.verified.sourceText = 'changed'; }],
  ['20 wrong verified slug', f => { f.verified.manifest.slug = 'second'; }],
  ['21 wrong canonical', f => { f.verified.manifest.canonical = 'https://evil.example.test/'; }],
  ['22 subject CRLF injection', f => { f.verified.manifest.title = 'Hello\r\nBcc: nope'; }],
  ['23 template injection', f => { f.verified.manifest.excerpt = '{{{OTHER}}}'; }],
  ['24 invalid image', f => { f.verified.manifest.image = '//evil.example.test/x.png'; }],
  ['25 missing excerpt', f => { delete f.verified.manifest.excerpt; }],
  ['26 wrong merge evidence', f => { f.verified.mergeCommit = C; }],
  ['27 oversized title', f => { f.verified.manifest.title = 'a'.repeat(181); }]
]) test(n, async () => { const f = fixture(); change(f); await blocked(f); assert.equal(f.writes().length, 0); });

test('28 bounded live retry yields durable waiting receipt', async () => {
  const f = fixture(); let calls = 0;
  f.d.verify = async () => { calls++; throw Error('not ready'); };
  await blocked(f); assert.equal(calls, 6); assert.equal(f.waits.length, 5);
  assert.equal(f.record().stage, 'waiting'); assert.equal(f.writes().length, 0);
});
test('29 exact original recovery after deployment becomes live', async () => {
  const f = fixture(); const old = f.d.verify;
  f.d.verify = async () => { throw Error('not ready'); }; await blocked(f);
  f.d.verify = old; await run(f.c, f.d, f.manual());
  assert.equal(f.record().stage, 'accepted'); assert.equal(f.writes().length, 2);
});
test('30 recovery rejects changed original run', async () => {
  const f = fixture(); f.d.verify = async () => { throw Error('not ready'); }; await blocked(f);
  const j = f.manual(); j.identity = j.identity.replace(':100:', ':200:');
  await blocked(f, j); assert.equal(f.writes().length, 0);
});
test('31 recovery requires original durable receipt', async () => {
  const f = fixture(); const j = { ...f.job, event: 'workflow_dispatch', mode: 'resume', identity: `OOD:first-post:100:17:${A}:${B}:${B}:${A}` };
  await blocked(f, j); assert.equal(f.store.size, 0);
});
test('32 recovery re-proves merge parent', async () => {
  const f = fixture(); f.d.verify = async () => { throw Error('not ready'); }; await blocked(f);
  f.d.prove = async () => ({ slug: 'first-post', parent: C, digest: sha(source) });
  await blocked(f, f.manual()); assert.equal(f.writes().length, 0);
});
test('33 racing automatic claims cannot both send', async () => {
  const f = fixture(); const results = await Promise.allSettled([run(f.c, f.d, f.job), run(f.c, f.d, { ...f.job, run: '102' })]);
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(f.writes().length, 2);
});
test('34 second push cannot reuse slug receipt', async () => {
  const f = fixture(); await run(f.c, f.d, f.job);
  await blocked(f, { ...f.job, run: '102' }); assert.equal(f.writes().length, 2);
});
test('35 KV unavailable before reservation', async () => {
  const f = fixture(); f.d.kv.cas = async () => { throw Error('offline'); };
  await blocked(f); assert.equal(f.calls.length, 0);
});
test('36 lost creation response never re-creates; inspect by exact name', async () => {
  const f = fixture(); intercept(f, async (m, p, b, next) => {
    const result = await next(); if (m === 'POST' && p === '/broadcasts') throw Error('lost'); return result;
  });
  await blocked(f); assert.equal(f.record().stage, 'creating');
  await blocked(f, f.manual());
  const x = await run(f.c, f.d, f.manual('inspect'));
  assert.equal(x[0].provider, 'draft'); assert.equal(f.writes().length, 1);
});
test('37 creation response without provider id is quarantined', async () => {
  const f = fixture(); intercept(f, async (m, p, b, next) => m === 'POST' ? {} : next());
  await blocked(f); assert.equal(f.record().stage, 'creating');
});
test('38 crash before binding provider ID blocks send', async () => {
  const f = fixture(); const old = f.d.kv.cas;
  f.d.kv.cas = async (k, a, b) => { if (JSON.parse(b).stage === 'bound') throw Error('offline'); return old(k, a, b); };
  await blocked(f); assert.equal(f.record().stage, 'creating'); assert.equal(f.writes().length, 1);
});
test('39 lost pre-send CAS acknowledgement cannot authorize send', async () => {
  const f = fixture(); const old = f.d.kv.cas;
  f.d.kv.cas = async (k, a, b) => { const ok = await old(k, a, b); if (JSON.parse(b).stage === 'sending') throw Error('lost'); return ok; };
  await blocked(f); assert.equal(f.record().stage, 'sending'); await blocked(f, f.manual()); assert.equal(f.writes().length, 1);
});
test('40 timeout after accepted send is read-only', async () => {
  const f = fixture(); intercept(f, async (m, p, b, next) => {
    const result = await next(); if (p.endsWith('/send')) throw Error('lost'); return result;
  });
  await blocked(f); assert.equal(f.record().stage, 'sending'); await blocked(f, f.manual());
  const state = await run(f.c, f.d, f.manual('inspect'));
  assert.equal(state[0].provider, 'sent'); assert.equal(state[0].delivery, 'not-proven'); assert.equal(f.writes().length, 2);
});
test('41 crash after accepted response leaves sending fence', async () => {
  const f = fixture(); const old = f.d.kv.cas;
  f.d.kv.cas = async (k, a, b) => { if (JSON.parse(b).stage === 'accepted') throw Error('offline'); return old(k, a, b); };
  await blocked(f); await blocked(f, f.manual()); assert.equal(f.record().stage, 'sending'); assert.equal(f.writes().length, 2);
});
for (const [n, patch] of [
  ['42 wrong segment', { segment_id: id(2) }],
  ['43 wrong provider name', { name: 'unrelated' }],
  ['44 wrong provider ID', { id: id(11) }],
  ['45 already sent', { status: 'sent' }],
  ['46 scheduled draft', { scheduled_at: '2026-06-16T00:00:00Z' }],
  ['47 modified draft content', { html: '<p>changed</p>' }],
  ['48 topic-targeted draft', { topic_id: id(12) }],
  ['49 missing segment proof', { segment_id: undefined }]
]) test(n, async () => {
  const f = fixture(); intercept(f, async (m, p, b, next) => {
    const value = await next(); return m === 'GET' && p === '/broadcasts/' + id(10) ? { ...value, ...patch } : value;
  });
  await blocked(f); assert.equal(f.record().stage, 'held'); assert.equal(f.writes().length, 1);
  await blocked(f, f.manual());
});
test('50 delayed draft visibility retries only GET', async () => {
  const f = fixture(); let reads = 0;
  intercept(f, async (m, p, b, next) => m === 'GET' && p.startsWith('/broadcasts/') && ++reads < 3 ? null : next());
  await run(f.c, f.d, f.job); assert.equal(reads, 3); assert.equal(f.writes().length, 2);
});
test('51 invisible draft stays bound; explicit recovery uses same provider ID', async () => {
  const f = fixture(); const old = intercept(f, async (m, p, b, next) => m === 'GET' && p.startsWith('/broadcasts/') ? null : next());
  await blocked(f); assert.equal(f.record().stage, 'bound');
  f.d.api = old; await run(f.c, f.d, f.manual()); assert.equal(f.writes().length, 2);
});
test('52 concurrent recovery of bound draft makes one send attempt', async () => {
  const f = fixture(); const old = intercept(f, async (m, p, b, next) => m === 'GET' && p.startsWith('/broadcasts/') ? null : next());
  await blocked(f); f.d.api = old;
  const j = f.manual(); await Promise.allSettled([run(f.c, f.d, j), run(f.c, f.d, j)]);
  assert.equal(f.writes().filter(x => x.path.endsWith('/send')).length, 1);
});
test('53 segment lookup mismatch prevents creation', async () => {
  const f = fixture(); intercept(f, async () => ({ id: id(2) })); await blocked(f); assert.equal(f.writes().length, 0);
});
test('54 changed verified content before send stops', async () => {
  const f = fixture(); let n = 0;
  f.d.verify = async () => { if (++n === 2) f.verified.manifest.title = 'changed'; return f.verified; };
  await blocked(f); assert.equal(f.record().stage, 'bound'); assert.equal(f.writes().length, 1);
});
test('55 segment configuration cannot cross sites', () => {
  assert.throws(() => configure(profiles(), 'sample/ood', { ...env, RESEND_OOD_SEGMENT_ID: id(2) }));
});
test('56 test and production segments must all differ', () => {
  const p = profiles(); p.OOD.testSegmentSha256 = p.LE.segmentSha256;
  assert.throws(() => configure(p, 'sample/ood', env, true));
});
test('57 wrong API key rejected without network', () => {
  assert.throws(() => configure(profiles(), 'sample/ood', { ...env, RESEND_API_KEY: 're_another_synthetic_key' }));
});
test('58 wrong KV origin rejected without network', () => {
  assert.throws(() => configure(profiles(), 'sample/ood', { ...env, KV_REST_API_URL: 'https://other.upstash.io' }));
});
test('59 isolated canary uses only test segment and test receipt', async () => {
  const f = fixture(true); const j = { ...f.job, mode: 'canary', event: 'workflow_dispatch', identity: 'TEST-OOD-V1' };
  await run(f.c, f.d, j); assert.equal(f.writes()[0].body.segment_id, id(3));
  assert.ok(f.key.includes(':test:')); assert.ok(f.writes()[0].body.subject.startsWith('[TEST]'));
  await blocked(f, j); assert.equal(f.writes().length, 2);
});
test('60 canary not allowed through production configuration', async () => {
  const f = fixture(); await blocked(f, { ...f.job, event: 'workflow_dispatch', mode: 'canary', identity: 'TEST-OOD-V1' });
});
test('61 image path and origin attack matrix', () => {
  for (const x of ['http://ood.example.test/x.png', '//evil.test/a.png', '/a/../x.png', '/%2e%2e/x.png', '/x.svg', '/x.png?url=evil', 'javascript:alert(1)', 'https://ood.example.test@evil.test/x.png', '/x.png#y', '/x.png\n']) {
    assert.throws(() => imageUrl('https://ood.example.test', x));
  }
});
test('62 Unicode bidi controls and unpaired surrogates rejected', () => {
  assert.throws(() => clean('a\u202Eb', 20)); assert.throws(() => clean('bad\uD800', 20));
});
test('63 ambiguous name across cursor pages never authorizes mutation', async () => {
  const f = fixture(); const name = 'post-v1-OOD-production-' + '1'.repeat(32);
  let page = 0;
  f.d.api = async (method, path) => {
    assert.equal(method, 'GET'); page++;
    if (page === 2) assert.ok(path.endsWith('&after=' + id(10)));
    return { data: [{ id: id(page + 9), name }], has_more: page === 1 };
  };
  await assert.rejects(inspect(f.c, f.d, { stage: 'creating', name }), /provider-name-ambiguous/);
});
test('64 absence from list is uncertainty, not permission to recreate', async () => {
  const f = fixture(); f.d.api = async () => ({ data: [], has_more: false });
  const value = await inspect(f.c, f.d, { stage: 'creating', name: 'missing' });
  assert.equal(value.provider, 'not-visible-uncertain');
});
test('65 repeated cursor fails closed', async () => {
  const f = fixture(); f.d.api = async () => ({ data: [{ id: id(10), name: 'other' }], has_more: true });
  await assert.rejects(inspect(f.c, f.d, { stage: 'creating', name: 'missing' }), /provider-list-cursor/);
});
test('66 KV port refuses TTL-marked receipt', async () => {
  const kv = kvPort(env.KV_REST_API_URL, 'synthetic', async () => new Response(JSON.stringify({ result: -1 })));
  await assert.rejects(kv.read('test')); await assert.rejects(kv.cas('test', null, 'next'));
});
test('67 KV port requires affirmative CAS result', async () => {
  let args; const kv = kvPort(env.KV_REST_API_URL, 'synthetic', async (url, init) => {
    args = JSON.parse(init.body); return new Response(JSON.stringify({ result: 0 }));
  });
  assert.equal(await kv.cas('key', null, 'next'), false); assert.equal(args[0], 'EVAL'); assert.ok(!args[1].includes('EXPIRE'));
});
test('68 provider timeout has no automatic POST retry', async () => {
  let count = 0; const api = resendPort('test', async () => { count++; throw Error('secret-body'); }, async () => {});
  await assert.rejects(api('POST', '/broadcasts', {}), error => error instanceof Stop && error.message === 'transport-uncertain');
  assert.equal(count, 1);
});
test('69 provider response details do not leak in errors', async () => {
  const api = resendPort('test', async () => new Response('secret-body', { status: 403 }), async () => {});
  await assert.rejects(api('POST', '/broadcasts', {}), error => !error.message.includes('secret-body'));
});
test('70 GitHub and deployment readers reject cross-origin URLs', async () => {
  const f = fixture(); let count = 0;
  const readers = githubReaders(f.c, 'synthetic', async () => { count++; });
  await assert.rejects(readers.request('https://evil.test/repos/sample/ood/pulls'));
  await assert.rejects(readers.fetchText('https://evil.test/'));
  await assert.rejects(readers.request('POST', '/repos/sample/ood/issues'));
  assert.equal(count, 0);
});
test('71 malformed recovery identity rejected', () => {
  const f = fixture(); assert.throws(() => parseIdentity(f.c, 'OOD:../bad:1:2'));
});
test('72 same slug different site uses different key and broadcast name', () => {
  const f = fixture(); const le = configure(profiles(), 'sample/le', env);
  const make = c => render(c, 'first-post', { title: 'Post', excerpt: 'Text', canonical: c.origin + '/articles/first-post/', image: null });
  assert.notEqual(ledgerKey(f.c, 'first-post'), ledgerKey(le, 'first-post'));
  assert.notEqual(make(f.c).name, make(le).name);
});

function repository(t) {
  const root = mkdtempSync(join(tmpdir(), 'announce-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-b', 'main'); git('config', 'user.email', 'test@example.test'); git('config', 'user.name', 'Synthetic');
  const commit = label => { git('add', '-A'); git('commit', '-m', label); return git('rev-parse', 'HEAD'); };
  const add = (folder = 'content/first-post', text = source) => {
    mkdirSync(join(root, folder), { recursive: true }); writeFileSync(join(root, folder, 'post.md'), text);
  };
  writeFileSync(join(root, 'README'), 'synthetic'); const base = commit('base');
  const c = { ...profiles().OOD, floor: base, baseline: base };
  const prove = (merge, before = base, head = merge, after = merge) => proveFirst(root, c, { head, after, before, merge });
  return { root, git, add, commit, base, c, prove };
}
test('73 real Git: newly added source identified at merge parent', t => {
  const r = repository(t); r.add(); const merge = r.commit('publish');
  assert.deepEqual(r.prove(merge), { slug: 'first-post', parent: r.base, digest: sha(source) });
});
test('74 real Git: edit excluded', t => {
  const r = repository(t); r.add(); const first = r.commit('publish'); r.add(undefined, 'edited');
  assert.equal(r.prove(r.commit('edit'), first), null);
});
test('75 real Git: historical deletion and reintroduction excluded', t => {
  const r = repository(t); r.add(); r.commit('old'); r.git('rm', '-r', 'content'); const before = r.commit('delete');
  r.add(); assert.equal(r.prove(r.commit('restore'), before), null);
});
test('76 real Git: historical route alias excluded', t => {
  const r = repository(t); r.add('old/first-post'); r.commit('old'); r.git('rm', '-r', 'old'); const before = r.commit('delete');
  r.add(); assert.equal(r.prove(r.commit('restore'), before), null);
});
test('77 real Git: later edit prevents historic recovery', t => {
  const r = repository(t); r.add(); const merge = r.commit('publish'); r.add(undefined, 'edited'); const head = r.commit('edit');
  assert.throws(() => r.prove(merge, r.base, head), /article-changed-after-merge/);
});
test('78 real Git: rollout floor excludes earlier push', t => {
  const r = repository(t); r.add(); const merge = r.commit('publish'); r.c.floor = merge;
  assert.throws(() => r.prove(merge), /before-rollout-floor/);
});
test('79 real Git: exact parent, not push-before, determines novelty', t => {
  const r = repository(t); r.add(); r.commit('publish'); r.add(undefined, 'edited'); const merge = r.commit('edit');
  assert.equal(r.prove(merge, r.base), null);
});
test('80 real Git: unrelated first-parent advance permits exact recovery', t => {
  const r = repository(t); r.add(); const merge = r.commit('publish'); writeFileSync(join(r.root, 'README'), 'new'); const head = r.commit('unrelated');
  assert.equal(r.prove(merge, r.base, head).slug, 'first-post');
});
test('81 real Git: multiple new folders are not guessed', t => {
  const r = repository(t); r.add(); r.add('content/second-post');
  assert.throws(() => r.prove(r.commit('two')), /multiple-new-articles/);
});
test('82 real Git: merge from feature branch uses first parent', t => {
  const r = repository(t); r.git('checkout', '-b', 'feature'); r.add(); r.commit('feature article');
  r.git('checkout', 'main'); r.git('merge', '--no-ff', 'feature', '-m', 'reviewed merge');
  const merge = r.git('rev-parse', 'HEAD'); assert.equal(r.prove(merge).parent, r.base);
});
