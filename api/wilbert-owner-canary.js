import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
// Exact GPT API 45A worker modules bundled for a preview-only isolated canary.

export class Stop extends Error {
  constructor(code) { super(code); this.code = code; }
}
export function need(ok, code = 'validation-failed') {
  if (!ok) throw new Stop(code);
}
export function safeCode(error) {
  return error instanceof Stop && /^[a-z0-9-]{1,64}$/.test(error.code)
    ? error.code : 'unexpected-failure';
}
export function sha(value) {
  return createHash('sha256').update(value).digest('hex');
}
export const isSha = x => typeof x === 'string' && /^[0-9a-f]{40}$/.test(x) && !/^0+$/.test(x);
export const isHash = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x) && !/^0+$/.test(x);
export const isId = x => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
export const isSlug = x => typeof x === 'string' && x.length <= 100 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(x);
export const isNumber = x => typeof x === 'string' && /^[1-9][0-9]{0,18}$/.test(x);
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export function object(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}
export function getField(root, path, optional = false) {
  need(typeof path === 'string' && /^(profile|manifest)(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(path), 'field-map');
  let value = root;
  for (const part of path.split('.')) {
    if (!object(value) || !Object.hasOwn(value, part)) {
      if (optional) return undefined;
      throw new Stop('metadata-missing');
    }
    value = value[part];
  }
  return value;
}
export function validOrigin(origin) {
  if (typeof origin !== 'string' || !/^https:\/\/[a-z0-9.-]+$/.test(origin)) return false;
  try {
    const u = new URL(origin);
    return u.origin === origin && u.hostname.includes('.') &&
      u.hostname.split('.').every(x => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(x));
  } catch { return false; }
}
function pathTemplate(value, route) {
  need(typeof value === 'string' && value.split('{slug}').length === 2, 'path-template');
  const sample = value.replace('{slug}', 'article');
  need(sample.startsWith('/') === route && /^[A-Za-z0-9_./-]+$/.test(sample), 'path-template');
  const parts = sample.split('/');
  if (route) parts.shift();
  if (route && parts.at(-1) === '') parts.pop();
  need(parts.length > 0 && parts.every(x => x && x !== '.' && x !== '..'), 'path-template');
}
export function configure(all, repository, env, test = false) {
  need(object(all) && object(all.OOD) && object(all.LE), 'sites-missing');
  const matches = Object.keys(all).filter(k => all[k].repository === repository);
  need(matches.length === 1 && ['OOD', 'LE'].includes(matches[0]), 'repository-not-pinned');
  const site = matches[0];
  const p = all[site];
  need(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository), 'repository-invalid');
  need(validOrigin(p.origin) && validOrigin(all.OOD.origin) && validOrigin(all.LE.origin) && all.OOD.origin !== all.LE.origin, 'origin-not-pinned');
  need(isSha(p.baseline) && isSha(p.floor), 'floor-not-pinned');
  need(typeof p.activation === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(p.activation) && Number.isFinite(Date.parse(p.activation)), 'activation-invalid');
  need(p.historyReviewed === true && Array.isArray(p.history), 'history-unreviewed');
  pathTemplate(p.route, true);
  pathTemplate(p.folder, false);
  for (const item of p.history) pathTemplate(item, false);
  need(typeof p.file === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(p.file), 'article-file');
  need(object(p.fields), 'field-map');
  const pins = [all.OOD.segmentSha256, all.LE.segmentSha256, all.OOD.testSegmentSha256, all.LE.testSegmentSha256];
  need(pins.every(isHash) && new Set(pins).size === pins.length, 'segment-pins');
  const segment = test ? env.RESEND_TEST_SEGMENT_ID : env[`RESEND_${site}_SEGMENT_ID`];
  need(isId(segment) && sha(segment) === (test ? p.testSegmentSha256 : p.segmentSha256), 'segment-config');
  const key = env.RESEND_API_KEY;
  need(typeof key === 'string' && /^re_[A-Za-z0-9_-]{10,}$/.test(key) && sha(key) === p.keySha256, 'resend-key-config');
  const from = env.CONTACT_FROM_EMAIL;
  need(typeof from === 'string' && from.length <= 200 && /^(?:[A-Za-z0-9 .&_-]{1,80} <[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}>|[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})$/.test(from) && sha(from) === p.fromSha256, 'from-config');
  const kv = env.KV_REST_API_URL;
  need(validOrigin(kv) && new URL(kv).hostname.endsWith('.upstash.io') && sha(kv) === p.kvOriginSha256, 'kv-origin-config');
  need(typeof env.KV_REST_API_TOKEN === 'string' && env.KV_REST_API_TOKEN.length >= 16 && !/\s/.test(env.KV_REST_API_TOKEN), 'kv-token-config');
  const lane = test ? 'test' : 'production';
  const stamp = sha(JSON.stringify([1, site, repository, p.origin, p.route, p.folder, p.file, p.history, p.fields, lane, sha(segment), sha(from), sha(kv)]));
  return { ...p, site, repository, segment, from, lane, stamp };
}
export function clean(value, max) {
  need(typeof value === 'string' && value.length > 0 && value.length <= max && value === value.trim(), 'metadata-text');
  need(!/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}{}]/u.test(value), 'metadata-text');
  return value;
}
export function escapeHtml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll(String.fromCharCode(34), '&quot;').replaceAll(String.fromCharCode(39), '&#39;');
}
export function imageUrl(origin, value) {
  if (value === undefined || value === null || value === '') return null;
  clean(value, 1500);
  need(value.startsWith('/') || value.startsWith(origin + '/'), 'image-origin');
  const relative = value.startsWith(origin + '/') ? value.slice(origin.length) : value;
  need(/^\/[A-Za-z0-9_./~-]+$/.test(relative) && !relative.includes('//'), 'image-path');
  need(relative.split('/').slice(1).every(x => x && x !== '.' && x !== '..'), 'image-path');
  need(/\.(?:png|jpe?g|webp|gif|avif)$/i.test(relative), 'image-extension');
  const u = new URL(relative, origin);
  need(u.origin === origin && !u.username && !u.password && u.href === origin + relative, 'image-origin');
  return u.href;
}
export function article(c, event, proof, verified) {
  need(object(verified) && !verified.skipped, 'verification-missing');
  need(verified.repository === c.repository && verified.mergeCommit === event.merge && verified.prNumber === Number(event.pr), 'verification-identity');
  need(typeof verified.mergedAt === 'string' && Date.parse(verified.mergedAt) === event.mergedMs, 'verification-time');
  need(typeof verified.sourceText === 'string' && sha(verified.sourceText) === proof.digest, 'source-mismatch');
  const f = c.fields;
  need(getField(verified, f.origin) === c.origin && getField(verified, f.slug) === event.slug, 'verification-site');
  const canonical = c.origin + c.route.replace('{slug}', event.slug);
  need(new URL(canonical).origin === c.origin, 'canonical-origin');
  if (f.canonical !== null) need(getField(verified, f.canonical) === canonical, 'canonical-mismatch');
  return {
    title: clean(getField(verified, f.title), 180),
    excerpt: clean(getField(verified, f.excerpt), 600),
    image: imageUrl(c.origin, getField(verified, f.image, true)),
    canonical
  };
}
export function render(c, slug, info) {
  const title = clean(info.title, 180);
  const excerpt = clean(info.excerpt, 600);
  const canonical = info.canonical;
  need(canonical === (c.lane === 'test' ? c.origin + '/' : c.origin + c.route.replace('{slug}', slug)), 'canonical-mismatch');
  const image = imageUrl(c.origin, info.image);
  const esc = escapeHtml;
  const unsub = '{{{RESEND_UNSUBSCRIBE_URL}}}';
  const label = new URL(c.origin).hostname;
  const subject = c.lane === 'test' ? `[TEST] ${title}` : `New post: ${title}`;
  const hero = image ? `<tr><td style='padding:0 32px 24px'><img src='${esc(image)}' alt='' width='536' style='display:block;width:100%;height:auto;border-radius:12px'></td></tr>` : '';
  const html = `<!doctype html><html lang='en'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>${esc(subject)}</title></head><body style='margin:0;background:#f4f6f8;color:#172b36;font-family:Arial,sans-serif'><table role='presentation' width='100%' cellspacing='0' cellpadding='0'><tr><td align='center' style='padding:28px 12px'><table role='presentation' width='600' cellspacing='0' cellpadding='0' style='width:100%;max-width:600px;background:#fff;border-radius:16px'><tr><td style='padding:32px'><div style='font-size:13px;color:#31665f;font-weight:bold;letter-spacing:1px'>${esc(label)} · ${c.lane === 'test' ? 'TEST ONLY' : 'NEW ARTICLE'}</div><h1 style='font-size:30px;line-height:1.25;margin:16px 0'>${esc(title)}</h1><p style='font-size:17px;line-height:1.65;margin:0'>${esc(excerpt)}</p></td></tr>${hero}<tr><td style='padding:0 32px 32px'><a href='${esc(canonical)}' style='display:inline-block;background:#18594f;color:#fff;padding:14px 22px;border-radius:8px;text-decoration:none;font-size:16px;font-weight:bold'>Read the article</a><p style='font-size:13px;line-height:1.6;word-break:break-all'><a href='${esc(canonical)}' style='color:#18594f'>${esc(canonical)}</a></p></td></tr><tr><td style='border-top:1px solid #e4e9eb;padding:24px 32px;color:#53636e;font-size:13px;line-height:1.6'>You are receiving updates from ${esc(label)}.<br><a href='${unsub}' style='color:#385b67'>Unsubscribe</a></td></tr></table></td></tr></table></body></html>`;
  const text = [title, '', excerpt, '', `Read the article: ${canonical}`, ...(image ? ['', `Article image: ${image}`] : []), '', `Updates from ${label}.`, `Unsubscribe: ${unsub}`].join('\n');
  const name = `post-v1-${c.site}-${c.lane}-${sha(c.repository + ':' + slug).slice(0, 32)}`;
  return { from: c.from, subject, html, text, name, segment_id: c.segment, send: false };
}


// No redirects, no response-body logging, no automatic application retries.
export async function exchange(fetcher, url, init, max = 2097152) {
  let response;
  try {
    response = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) });
  } catch { throw new Stop('transport-uncertain'); }
  let bytes = 0;
  const chunks = [];
  try {
    if (response.body) {
      for await (const part of response.body) {
        bytes += part.byteLength;
        need(bytes <= max, 'response-too-large');
        chunks.push(Buffer.from(part));
      }
    }
  } catch { throw new Stop('response-uncertain'); }
  return { status: response.status, text: Buffer.concat(chunks).toString('utf8') };
}
function parsed(text) {
  try { return JSON.parse(text); } catch { throw new Stop('invalid-json'); }
}
export function resendPort(key, fetcher = fetch, pause = sleep) {
  let last = 0;
  return async function api(method, path, body) {
    const read = method === 'GET' && (/^\/segments\/[0-9a-f-]+$/.test(path) || /^\/broadcasts\/[0-9a-f-]+$/.test(path) || /^\/broadcasts\?limit=100(?:&after=[0-9a-f-]+)?$/.test(path));
    const write = method === 'POST' && (path === '/broadcasts' || /^\/broadcasts\/[0-9a-f-]+\/send$/.test(path));
    need(read || write, 'provider-route');
    const wait = 650 - (Date.now() - last);
    if (wait > 0) await pause(wait);
    last = Date.now();
    const r = await exchange(fetcher, 'https://api.resend.com' + path, {
      method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'User-Agent': 'post-announcement/1' },
      ...(write ? { body: JSON.stringify(body) } : {})
    });
    if (read && r.status === 404) return null;
    need(r.status >= 200 && r.status < 300, write ? 'provider-write-uncertain' : 'provider-read-failed');
    const value = parsed(r.text);
    need(object(value), 'provider-shape');
    return value;
  };
}

// CAS never sets an expiry. Existing keys with a TTL are invalid ledgers.
export const CAS = `local old=redis.call('GET',KEYS[1])
if old then
  if redis.call('PTTL',KEYS[1])~=-1 then return -1 end
  if ARGV[1]=='' or old~=ARGV[1] then return 0 end
else
  if ARGV[1]~='' then return 0 end
end
redis.call('SET',KEYS[1],ARGV[2])
return 1`;
export const READ = `local old=redis.call('GET',KEYS[1])
if not old then return false end
if redis.call('PTTL',KEYS[1])~=-1 then return -1 end
return old`;
export function kvPort(origin, token, fetcher = fetch) {
  async function command(args) {
    const r = await exchange(fetcher, origin, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(args)
    }, 65536);
    need(r.status === 200, 'kv-transport');
    const value = parsed(r.text);
    need(object(value) && !Object.hasOwn(value, 'error') && Object.hasOwn(value, 'result'), 'kv-response');
    return value.result;
  }
  return {
    async read(key) {
      const value = await command(['EVAL', READ, '1', key]);
      need(value === null || typeof value === 'string', 'kv-expiry-or-shape');
      return value;
    },
    async cas(key, old, next) {
      need(typeof next === 'string' && next.length <= 16000, 'kv-record-size');
      const value = await command(['EVAL', CAS, '1', key, old === null ? '' : old, next]);
      need(value === 0 || value === 1, 'kv-expiry-or-shape');
      return value === 1;
    }
  };
}

// Narrow read-only adapters for the two trusted verifier exports.
// Confirm their callback calling convention in the pinned shared revision.
export function githubReaders(c, token, fetcher = fetch) {
  need(typeof token === 'string' && token.length > 0, 'github-token');
  async function request(first, second) {
    let path = first;
    if (first === 'GET') path = second;
    else if (second !== undefined) need(object(second) && (!second.method || second.method === 'GET') && !second.body, 'github-method');
    need(typeof path === 'string', 'github-path');
    const url = new URL(path, 'https://api.github.com');
    const prefix = '/repos/' + c.repository + '/';
    need(url.origin === 'https://api.github.com' && !url.username && !url.password && url.pathname.startsWith(prefix) && !/%2f|%5c/i.test(url.pathname), 'github-origin');
    const result = await exchange(fetcher, url.href, {
      method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'post-announcement/1' }
    }, 10485760);
    need(result.status === 200, 'github-read-failed');
    return parsed(result.text);
  }
  async function fetchText(value) {
    const url = new URL(value);
    need(url.origin === c.origin && !url.username && !url.password, 'deployment-origin');
    const result = await exchange(fetcher, url.href, { method: 'GET', headers: { Accept: 'text/html,text/plain,application/json', 'Cache-Control': 'no-cache' } }, 5242880);
    need(result.status === 200, 'deployment-not-ready');
    return result.text;
  }
  return { request, fetchText };
}


export const delays = [0, 15000, 30000, 60000, 90000, 120000];
const stages = new Set(['waiting', 'skipped', 'creating', 'bound', 'held', 'sending', 'accepted']);
export function ledgerKey(c, slug) {
  need(isSlug(slug), 'slug-invalid');
  return `blog:announcement:v1:${c.site}:${c.lane}:${slug}`;
}
export function identity(c, e) {
  return [c.site, e.slug, e.run, e.pr, e.before, e.after, e.merge, e.parent].join(':');
}
export function parseIdentity(c, token) {
  need(typeof token === 'string' && token.length <= 350, 'recovery-identity');
  const parts = token.split(':');
  need(parts.length === 8, 'recovery-identity');
  const [site, slug, run, pr, before, after, merge, parent] = parts;
  need(site === c.site && isSlug(slug) && isNumber(run) && isNumber(pr) && Number.isSafeInteger(Number(pr)) && [before, after, merge, parent].every(isSha), 'recovery-identity');
  return { slug, run, pr, before, after, merge, parent };
}
function receipt(raw, c, who) {
  need(typeof raw === 'string' && raw.length <= 16000, 'receipt-required');
  let r;
  try { r = JSON.parse(raw); } catch { throw new Stop('receipt-corrupt'); }
  need(object(r) && r.v === 1 && r.stamp === c.stamp && r.who === who && stages.has(r.stage) && isId(r.rev), 'receipt-mismatch');
  need(Number.isSafeInteger(r.created) && Number.isSafeInteger(r.mergedMs), 'receipt-corrupt');
  if (['creating', 'bound', 'held', 'sending', 'accepted'].includes(r.stage)) {
    need(isHash(r.plan) && typeof r.name === 'string' && /^post-v1-(OOD|LE)-(production|test)-[0-9a-f]{32}$/.test(r.name), 'receipt-corrupt');
  }
  if (['bound', 'held', 'sending', 'accepted'].includes(r.stage)) need(isId(r.id), 'receipt-corrupt');
  return r;
}
async function transition(d, key, raw, value) {
  const next = JSON.stringify({ ...value, rev: randomUUID() });
  need(await d.kv.cas(key, raw, next), 'claim-conflict');
  return next;
}
export async function segmentProof(c, d) {
  const result = await d.api('GET', '/segments/' + c.segment);
  need(object(result) && result.id === c.segment, 'segment-proof');
}
function providerIdentity(c, r, value) {
  need(object(value) && value.id === r.id && value.name === r.name && value.segment_id === c.segment, 'broadcast-identity');
  need(value.topic_id == null && (value.audience_id == null || value.audience_id === c.segment), 'broadcast-target');
  need(typeof value.status === 'string', 'broadcast-status');
}
async function readId(c, d, r) {
  let value;
  for (const ms of [0, 1500, 4000, 9000]) {
    if (ms) await d.sleep(ms);
    value = await d.api('GET', '/broadcasts/' + r.id);
    if (value !== null) {
      providerIdentity(c, r, value);
      return value;
    }
  }
  throw new Stop('provider-not-visible');
}
async function findName(c, d, r) {
  const found = new Map();
  const seen = new Set();
  let cursor = '';
  for (let page = 0; page < 100; page++) {
    const path = '/broadcasts?limit=100' + (cursor ? '&after=' + cursor : '');
    const list = await d.api('GET', path);
    need(object(list) && Array.isArray(list.data) && typeof list.has_more === 'boolean' && list.data.length <= 100, 'provider-list-shape');
    for (const item of list.data) {
      need(object(item) && isId(item.id) && typeof item.name === 'string', 'provider-list-entry');
      if (item.name === r.name) found.set(item.id, item);
    }
    if (!list.has_more) {
      need(found.size <= 1, 'provider-name-ambiguous');
      if (!found.size) return null;
      const id = [...found.keys()][0];
      return readId(c, d, { ...r, id });
    }
    need(list.data.length > 0, 'provider-list-cursor');
    cursor = list.data.at(-1).id;
    need(!seen.has(cursor), 'provider-list-cursor');
    seen.add(cursor);
  }
  throw new Stop('provider-list-incomplete');
}
export async function inspect(c, d, r) {
  if (r.stage === 'waiting' || r.stage === 'skipped') return { local: r.stage, provider: 'not-attempted' };
  const b = r.stage === 'creating' ? await findName(c, d, r) : await readId(c, d, r);
  if (!b) return { local: r.stage, provider: 'not-visible-uncertain' };
  const known = new Set(['draft', 'scheduled', 'queued', 'sending', 'sent', 'failed', 'canceled', 'paused']);
  const status = known.has(b.status) ? b.status : 'unknown';
  return { local: r.stage, provider: status, delivery: 'not-proven' };
}
async function guardedDraft(c, d, r, body) {
  const draft = await readId(c, d, r);
  need(draft.status === 'draft' && draft.scheduled_at == null && draft.sent_at == null, 'not-unsent-draft');
  // The provider must echo these reviewed fields for this deployment to activate.
  // Missing or normalized content is a deliberate fail-closed compatibility gate.
  for (const key of ['from', 'subject', 'html', 'text']) need(draft[key] === body[key], 'draft-content');
}
async function providerFlow(c, d, key, raw, body, recheck) {
  let r = receipt(raw, c, JSON.parse(raw).who);
  need(r.stage === 'waiting' || r.stage === 'bound', 'receipt-not-resumable');
  await segmentProof(c, d);
  const plan = sha(JSON.stringify(body));
  if (r.stage === 'waiting') {
    raw = await transition(d, key, raw, { ...r, stage: 'creating', name: body.name, plan });
    r = JSON.parse(raw);
    // From this point forward an absent/uncertain response NEVER authorizes another create.
    const made = await d.api('POST', '/broadcasts', body);
    need(object(made) && isId(made.id), 'create-uncertain');
    raw = await transition(d, key, raw, { ...r, stage: 'bound', id: made.id });
    r = JSON.parse(raw);
  }
  need(r.plan === plan && r.name === body.name, 'plan-changed');
  try {
    await guardedDraft(c, d, r, body);
  } catch (error) {
    if (error instanceof Stop && ['broadcast-identity', 'broadcast-target', 'broadcast-status', 'not-unsent-draft', 'draft-content'].includes(error.code)) {
      await transition(d, key, raw, { ...r, stage: 'held' });
    }
    throw error;
  }
  await recheck();
  // CAS is the sole permission to make the one send attempt. No lease and no TTL.
  raw = await transition(d, key, raw, { ...r, stage: 'sending' });
  r = JSON.parse(raw);
  const accepted = await d.api('POST', '/broadcasts/' + r.id + '/send', {});
  need(object(accepted) && accepted.id === r.id, 'send-uncertain');
  await transition(d, key, raw, { ...r, stage: 'accepted' });
  return { local: 'accepted', provider: 'send-request-accepted', delivery: 'not-proven' };
}
async function live(c, d, pull, e, proof, retry) {
  let verified;
  for (const wait of retry ? delays : [0]) {
    if (wait) await d.sleep(wait);
    try {
      verified = await d.verify({ repository: c.repository, pull, request: d.request, fetchText: d.fetchText, date: new Date(d.now()).toISOString().slice(0, 10) });
      break;
    } catch {
      verified = undefined;
    }
  }
  need(object(verified), 'live-verification-unavailable');
  if (verified.skipped === true) return null;
  return render(c, e.slug, article(c, e, proof, verified));
}
function eligiblePull(c, pull) {
  need(object(pull) && Number.isSafeInteger(pull.number) && pull.number > 0, 'pull-identity');
  need(pull.merged === true && pull.draft === false && pull.base?.ref === 'main' && pull.base?.repo?.full_name === c.repository, 'pull-not-eligible');
  need(isSha(pull.merge_commit_sha) && typeof pull.merged_at === 'string' && Number.isFinite(Date.parse(pull.merged_at)), 'pull-merge');
}
function timeGate(c, d, e, manual) {
  const now = d.now();
  need(c.enabled === true && now >= Date.parse(c.activation) && e.mergedMs >= Date.parse(c.activation), 'rollout-inactive');
  need(now >= e.mergedMs && now - e.mergedMs <= (manual ? 86400000 : 7200000), 'event-expired');
}
async function one(c, d, job, pull, original) {
  eligiblePull(c, pull);
  const manual = job.mode === 'resume';
  const e = {
    head: job.head, before: original?.before ?? job.before, after: original?.after ?? job.head,
    run: original?.run ?? job.run, pr: String(pull.number), merge: pull.merge_commit_sha,
    mergedMs: Date.parse(pull.merged_at)
  };
  timeGate(c, d, e, manual);
  const proof = await d.prove(c, e);
  if (!proof) {
    need(!manual, 'not-first-public');
    return { local: 'not-new' };
  }
  need(isSlug(proof.slug) && isSha(proof.parent) && isHash(proof.digest), 'first-proof');
  e.slug = proof.slug;
  e.parent = proof.parent;
  const who = identity(c, e);
  const key = ledgerKey(c, e.slug);
  let raw;
  if (manual) {
    need(who === job.identity, 'recovery-identity');
    raw = await d.kv.read(key);
    const record = receipt(raw, c, who);
    need(record.mergedMs === e.mergedMs && record.source === proof.digest, 'recovery-proof');
    need(record.stage === 'waiting' || record.stage === 'bound', 'receipt-not-resumable');
  } else {
    const value = { v: 1, stage: 'waiting', stamp: c.stamp, who, mergedMs: e.mergedMs, created: d.now(), source: proof.digest };
    raw = await transition(d, key, null, value);
  }
  d.log({ event: who, local: JSON.parse(raw).stage });
  const body = await live(c, d, pull, e, proof, true);
  if (body === null) {
    const r = JSON.parse(raw);
    await transition(d, key, raw, { ...r, stage: r.stage === 'waiting' ? 'skipped' : 'held' });
    return { local: 'skipped' };
  }
  return providerFlow(c, d, key, raw, body, async () => {
    timeGate(c, d, e, manual);
    const fresh = await live(c, d, pull, e, proof, false);
    need(fresh !== null && sha(JSON.stringify(fresh)) === sha(JSON.stringify(body)), 'live-plan-changed');
  });
}
async function testLane(c, d, job) {
  need(c.lane === 'test' && job.identity === `TEST-${c.site}-V1`, 'test-confirmation');
  const slug = 'synthetic-canary-v1';
  const key = ledgerKey(c, slug);
  const who = job.identity;
  if (job.mode === 'inspect-canary') return inspect(c, d, receipt(await d.kv.read(key), c, who));
  need(job.mode === 'canary', 'test-mode');
  const now = d.now();
  const raw = await transition(d, key, null, { v: 1, stage: 'waiting', stamp: c.stamp, who, mergedMs: now, created: now });
  const body = render(c, slug, {
    title: 'Announcement integration check',
    excerpt: 'Synthetic owner-only test. This is not a published article or a production announcement.',
    canonical: c.origin + '/', image: null
  });
  return providerFlow(c, d, key, raw, body, async () => {});
}
export async function run(c, d, job) {
  need(job.repository === c.repository && job.ref === 'refs/heads/main' && isSha(job.head), 'workflow-context');
  need(job.attempt === '1', 'rerun-forbidden');
  if (job.mode === 'canary' || job.mode === 'inspect-canary') {
    need(job.event === 'workflow_dispatch', 'manual-only');
    return [await testLane(c, d, job)];
  }
  need(c.lane === 'production', 'wrong-lane');
  let original;
  if (job.mode === 'push') {
    need(job.event === 'push' && job.forced === false && job.created === false && job.deleted === false && isSha(job.before) && job.after === job.head && isNumber(job.run), 'push-context');
    need(c.enabled === true && d.now() >= Date.parse(c.activation), 'rollout-inactive');
  } else {
    need(job.event === 'workflow_dispatch' && ['resume', 'inspect'].includes(job.mode), 'manual-mode');
    original = parseIdentity(c, job.identity);
    const r = receipt(await d.kv.read(ledgerKey(c, original.slug)), c, job.identity);
    if (job.mode === 'inspect') return [await inspect(c, d, r)];
    need(r.stage === 'waiting' || r.stage === 'bound', 'receipt-not-resumable');
    need(c.enabled === true, 'rollout-inactive');
  }
  const pulls = await d.resolve({ repository: c.repository, request: d.request, prNumber: undefined, pushBefore: original?.before ?? job.before, pushAfter: original?.after ?? job.head, sleep: d.sleep });
  need(Array.isArray(pulls), 'pull-list');
  const selected = original ? pulls.filter(p => String(p?.number) === original.pr && p.merge_commit_sha === original.merge) : pulls;
  if (original) need(selected.length === 1, 'original-pull-missing');
  const results = [];
  let failed = false;
  for (const pull of selected) {
    try {
      const result = await one(c, d, job, pull, original);
      results.push(result);
      d.log(result);
    } catch (error) {
      failed = true;
      d.log({ local: 'stopped', reason: safeCode(error) });
    }
  }
  need(!failed, 'announcement-stopped');
  return results;
}


// Coordinator adapter: no production path, no caller-controlled recipients,
// target, sender, publication or URL. The exact worker test lane is reused.
const config = {"repository":"SuperDudePro/Blog-Site","site":"OOD","origin":"https://ourolddad.com","domain":"mail.ourolddad.com","branch":"wilbert/45a-owner-canary","segment":"08576c66-8eb6-4f79-9e41-18cee6668a37","ownerhash":"114f8dfa996b33c040d0919305a24b91d707baeb457c3a39a2fd9acd929a6747","noncehash":"f39937e948c422a11c2b982e40685485f75238b046d2fb6a7b4a62ae6942b44d"};
const enabledPreview = e => e.VERCEL_ENV === 'preview' && e.VERCEL_GIT_COMMIT_REF === config.branch &&
  e.VERCEL_GIT_REPO_SLUG === config.repository.split('/')[1] && e.VERCEL_GIT_REPO_OWNER === 'SuperDudePro' &&
  typeof e.VERCEL_URL === 'string' && /^[a-z0-9-]+\.vercel\.app$/.test(e.VERCEL_URL);
function approved(value) {
  return typeof value === 'string' && /^[a-f0-9]{48}$/.test(value) &&
    timingSafeEqual(Buffer.from(sha(value),'hex'),Buffer.from(config.noncehash,'hex'));
}
function nonceFrom(req) {
  if(typeof req.body === 'string' && req.body.length <= 256) return new URLSearchParams(req.body).get('nonce');
  if(object(req.body) && Object.keys(req.body).length === 1) return req.body.nonce;
  return null;
}
function sendJson(res,code,body) {return res.status(code).json(body);}
export default async function handler(req,res) {
  const env=process.env;
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'none'; form-action 'self'; frame-ancestors 'none'");
  if(!enabledPreview(env)) return sendJson(res,404,{ok:false});
  if(req.method === 'GET') {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    return res.status(200).send('<!doctype html><title>Owner-only test</title><h1>Send one isolated test email</h1><p>No production subscribers are targeted.</p><form method="post"><label>One-time approval code <input type="password" name="nonce" required autocomplete="off"></label><button type="submit">Send test email</button></form>');
  }
  if(req.method !== 'POST') return sendJson(res,405,{ok:false});
  if(req.headers?.origin !== 'https://'+env.VERCEL_URL || !approved(nonceFrom(req))) return sendJson(res,403,{ok:false});
  try {
    const apiKey=env.RESEND_API_KEY, token=env.KV_REST_API_TOKEN, kvOrigin=env.KV_REST_API_URL, from=env.CONTACT_FROM_EMAIL;
    need(typeof apiKey==='string'&&/^re_[A-Za-z0-9_-]{10,}$/.test(apiKey),'resend-config');
    need(typeof token==='string'&&token.length>=16&&!/\s/.test(token),'kv-config');
    need(validOrigin(kvOrigin)&&new URL(kvOrigin).hostname.endsWith('.upstash.io'),'kv-config');
    need(typeof from==='string'&&from.length<=200,'from-config');
    const sender=from.includes('<')?from.match(/<([^<>]+)>$/)?.[1]:from;
    need(typeof sender==='string'&&sender.toLowerCase().split('@').length===2&&sender.toLowerCase().endsWith('@'+config.domain),'from-domain');
    need(env['RESEND_'+config.site+'_SEGMENT_ID']!==config.segment,'segment-isolation');
    const rawApi=resendPort(apiKey);
    async function checkAudience() {
      const q=await exchange(fetch,'https://api.resend.com/contacts?segment_id='+config.segment+'&limit=2',
        {method:'GET',headers:{Authorization:'Bearer '+apiKey,Accept:'application/json'}},65536);
      need(q.status===200,'test-membership-read');
      const a=JSON.parse(q.text);
      need(a?.has_more===false&&Array.isArray(a.data)&&a.data.length===1&&typeof a.data[0].email==='string'&&
        sha(a.data[0].email.trim().toLowerCase())===config.ownerhash&&a.data[0].unsubscribed===false,'test-membership-mismatch');
      await sleep(700);
    }
    // Recheck immediately before every provider mutation, including the send fence.
    const api=async(method,path,body)=>{
      if(method==='POST'){
        await checkAudience();
        if(path==='/broadcasts')need(body?.segment_id===config.segment&&body.send===false,'test-target');
        else need(/^\/broadcasts\/[0-9a-f-]+\/send$/.test(path),'test-route');
      }
      return rawApi(method,path,body);
    };
    await checkAudience();
    const c={site:config.site,repository:config.repository,origin:config.origin,segment:config.segment,from,lane:'test',
      stamp:sha(JSON.stringify(['preview-45A',config.site,config.repository,config.origin,config.segment,from,kvOrigin]))};
    const d={api,kv:kvPort(kvOrigin,token),sleep,now:Date.now};
    const result=await testLane(c,d,{mode:'canary',identity:'TEST-'+config.site+'-V1'});
    return sendJson(res,200,{ok:true,...result});
  }catch(e){return sendJson(res,409,{ok:false,reason:safeCode(e)});}
}
