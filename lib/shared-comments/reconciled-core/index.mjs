import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {isIP} from 'node:net';
import {canonicalHost} from './adapters.mjs';
import {GATE, CANCEL, COMMENTS} from './redis-scripts.mjs';

const COOKIE = '__Host-comment_session';
const QUALIFICATION_COOKIE = '__Host-comment_qualification_session';
export const QUALIFICATION_POST = 'wilbert-comments-qualification';
const SESSION_SECONDS = 604800;
const MAX_BYTES = 16384;
const ID = /^[0-9]{13}-[a-f0-9]{32}$/;
const BEARER = /^([a-f0-9]{64})\.([A-Za-z0-9_-]{43})$/;
const KEY = /^[A-Za-z0-9_-]{16,96}$/;
const SLUG = /^[a-z0-9]+(?:[-_/][a-z0-9]+)*$/;
const PROTECTED = ['signout', 'create', 'report', 'own', 'delete', 'export', 'erase'];
const STATUSES = new Set(['pending', 'approved', 'rejected', 'hidden']);
const PUBLIC_ACTIONS = new Set(['session', 'signin', 'verify', ...PROTECTED]);
const OWNER_ACTIONS = new Set(['pending', 'reports', 'approved', 'approve', 'reject', 'hide']);
const TYPE_DETAIL = Object.freeze({
  TYPE_RESPONSE_INVALID: 'core_schema_type_response_invalid',
  TYPE_MISMATCH: 'core_schema_type_mismatch',
  TYPE_UNRECOGNIZED: 'core_schema_type_unrecognized'
});
const MESSAGES = Object.freeze({
  // HTTP status, message, and the code from the UI's ApiErrorCode type.
  INVALID: [400, 'Invalid request.', 'validation_error'],
  TOO_LARGE: [413, 'Request too large.', 'validation_error'],
  METHOD: [405, 'Method not allowed.', 'validation_error'],
  ORIGIN: [403, 'Request origin denied.', 'origin_rejected'],
  AUTH: [401, 'Please sign in again.', 'unauthorized'],
  CSRF: [403, 'Please refresh and try again.', 'csrf_invalid'],
  FORBIDDEN: [403, 'Access denied.', 'unauthorized'],
  INVALID_TOKEN: [400, 'This link is invalid or expired.', 'invalid_token'],
  POST: [404, 'Comments are not open on this post.', 'post_not_allowed'],
  NOT_FOUND: [404, 'Not found.', 'conflict'],
  PARENT: [409, 'This comment cannot accept a reply.', 'parent_not_allowed'],
  CONFLICT: [409, 'The request conflicts with existing state.', 'conflict'],
  CAPACITY: [409, 'The comment or reporting limit has been reached.', 'conflict'],
  RATE_LIMIT: [429, 'Too many requests. Try again later.', 'rate_limited'],
  UNAVAILABLE: [503, 'Comments are temporarily unavailable.', 'service_unavailable']
});
class Fault extends Error { constructor(code) { super(code); this.code = code; } }
function fail(code = 'INVALID') { throw new Fault(code); }
function errorPacket(e) {
  const code = e instanceof Fault && Object.hasOwn(MESSAGES, e.code) ? e.code : 'UNAVAILABLE';
  const [status, error, publicCode] = MESSAGES[code];
  return {status, body: {ok: false, code: publicCode, error}};
}
function object(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
}
function shape(v, required, optional = []) {
  if (!object(v) || !required.every(k => Object.hasOwn(v, k)) || Object.keys(v).some(k => !required.includes(k) && !optional.includes(k))) fail();
}
function string(v, re) { if (typeof v !== 'string' || !re.test(v)) fail(); return v; }
function text(v, max, single = false) {
  if (typeof v !== 'string' || !v.isWellFormed()) fail();
  const s = v.normalize('NFC').replaceAll('\r\n', '\n').replaceAll('\r', '\n').trim();
  if (!s || s.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(s) || (single && /[\n\t\u2028\u2029\p{Cf}]/u.test(s))) fail();
  return s;
}
function email(v) {
  if (typeof v !== 'string') fail();
  const s = v.trim().toLowerCase();
  if (s.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/.test(s)) fail();
  const [local, domain] = s.split('@');
  if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) fail();
  try { canonicalHost(domain); } catch { fail(); }
  return s;
}
function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length > 256) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
function normalizedIP(ip) {
  if (typeof ip !== 'string' || ip.includes('%') || !isIP(ip)) fail('UNAVAILABLE');
  if (isIP(ip) === 4) return ip;
  const addr = new URL('http://[' + ip + ']/').hostname.slice(1, -1);
  const [left, right] = addr.split('::');
  const l = left ? left.split(':') : [];
  const r = right ? right.split(':') : [];
  const all = right === undefined ? l : [...l, ...Array(8 - l.length - r.length).fill('0'), ...r];
  if (all.slice(0, 5).every(s => s === '0') && all[5] === 'ffff') {
    const n = parseInt(all[6], 16), m = parseInt(all[7], 16);
    return [n >> 8, n & 255, m >> 8, m & 255].join('.');
  }
  return all.slice(0, 4).join(':') + '::/64';
}
function header(req, name) {
  const v = req.headers?.[name];
  if (v !== undefined && typeof v !== 'string') fail();
  if (Array.isArray(req.rawHeaders)) {
    let count = 0;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (String(req.rawHeaders[i]).toLowerCase() === name && ++count > 1) fail();
    }
  }
  return v;
}
function cookie(req, name = COOKIE) {
  const s = header(req, 'cookie') || '';
  if (s.length > 8192) fail('TOO_LARGE');
  const matches = s.split(';').map(t => t.trim()).filter(t => t.startsWith(name + '='));
  if (matches.length !== 1) return '';
  const value = matches[0].slice(name.length + 1);
  return BEARER.test(value) ? value : '';
}
function setCookie(raw, name = COOKIE) {
  return name + '=' + raw + '; Path=/; Max-Age=' + (raw ? SESSION_SECONDS : 0) + '; HttpOnly; Secure; SameSite=Lax';
}
async function readBody(req) {
  const ct = header(req, 'content-type') || '';
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(ct) || header(req, 'content-encoding')) fail();
  const cl = header(req, 'content-length');
  if (cl !== undefined && (!/^(?:0|[1-9][0-9]{0,9})$/.test(cl) || header(req, 'transfer-encoding'))) fail();
  if (cl !== undefined && Number(cl) > MAX_BYTES) fail('TOO_LARGE');
  let buf;
  // Vercel may supply an already parsed body. Require a bounded trusted wire
  // length in that case; never accept a parsed unbounded/chunked object.
  // The platform getter throws on invalid JSON, which is a bad request, not an outage.
  let supplied;
  try { supplied = req.body; } catch { fail(); }
  if (object(supplied)) {
    if (cl === undefined || Number(cl) === 0) fail();
    if (Buffer.byteLength(JSON.stringify(supplied)) > MAX_BYTES) fail('TOO_LARGE');
    return supplied;
  }
  if (Buffer.isBuffer(supplied) || typeof supplied === 'string') {
    buf = Buffer.from(supplied);
  } else {
    if (supplied !== undefined || typeof req[Symbol.asyncIterator] !== 'function') fail();
    let n = 0;
    const chunks = [];
    for await (const chunk of req) {
      const b = Buffer.from(chunk);
      n += b.length;
      if (n > MAX_BYTES) fail('TOO_LARGE');
      chunks.push(b);
    }
    buf = Buffer.concat(chunks);
  }
  if (buf.length > MAX_BYTES) fail('TOO_LARGE');
  if (cl !== undefined && Number(cl) !== buf.length) fail();
  try {
    const value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(buf));
    if (!object(value)) fail();
    return value;
  } catch { fail(); }
}
function list(v) {
  // Redis Lua cjson encodes an empty Lua table as an object.
  if (Array.isArray(v)) return v;
  if (object(v) && !Object.keys(v).length) return [];
  fail('UNAVAILABLE');
}
function checkUser(u, uid) {
  if (!object(u) || u.id !== uid || !/^[a-f0-9]{64}$/.test(u.account) || typeof u.displayName !== 'string') fail('UNAVAILABLE');
  // uid is derived from the email address, so clients see only the random account id.
  return {id: u.account, displayName: u.displayName};
}
function publicRow(r) {
  if (!object(r) || !ID.test(r.id) || !(r.parentId === null || r.parentId === false || typeof r.parentId === 'string' && ID.test(r.parentId)) || typeof r.author !== 'string' || typeof r.body !== 'string' || typeof r.createdAt !== 'string') fail('UNAVAILABLE');
  return {id: r.id, parentId: r.parentId === false ? null : r.parentId, author: r.author, body: r.body, createdAt: r.createdAt};
}
function ownRow(r) {
  if (!object(r) || !ID.test(r.id) || !(r.parentId === null || r.parentId === false || typeof r.parentId === 'string' && ID.test(r.parentId)) || typeof r.body !== 'string' || !STATUSES.has(r.status) || typeof r.createdAt !== 'string') fail('UNAVAILABLE');
  return {id: r.id, parentId: r.parentId === false ? null : r.parentId, body: r.body, status: r.status, createdAt: r.createdAt};
}

export function publishedSlugs(manifest) {
  if (!Array.isArray(manifest)) throw new TypeError('Published manifest required');
  return manifest.filter(p => p && p.published === true && p.draft !== true).map(p => p.slug);
}

// Deployment entry points build through this, so a missing setting answers 503.
export function failClosed(build, log = () => {}) {
  try { return build(); } catch {
    log('comments_misconfigured');
    const {status, body} = errorPacket();
    const closed = (req, res) => {
      res.setHeader('Cache-Control', 'private, no-store, max-age=0');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.status(status).json(body);
    };
    closed.moderate = async () => body;
    return closed;
  }
}

export function createCommentsHandler(config, deps) {
  const {site, host, posts, secret, qualification} = config || {};
  if (!['ood', 'le'].includes(site)) throw new TypeError('Invalid site');
  canonicalHost(host);
  if (!Array.isArray(posts) || !posts.every(p => typeof p === 'string' && p.length <= 160 && SLUG.test(p))) throw new TypeError('Invalid published slugs');
  const allowed = new Set(posts);
  if (allowed.size !== posts.length) throw new TypeError('Duplicate published slug');
  if (!Buffer.isBuffer(secret) || secret.length !== 32) throw new TypeError('Expected 32-byte comments secret');
  let qualificationEmail, qualificationKey;
  if (qualification !== undefined) {
    if (!object(qualification) || Object.keys(qualification).sort().join(',') !== 'email,key' ||
        !/^[a-f0-9]{64}$/.test(qualification.key || '') || /^0+$/.test(qualification.key) ||
        equal(qualification.key, secret.toString('hex')) || posts.length !== 1 || posts[0] !== QUALIFICATION_POST ||
        deps?.owner !== undefined) throw new TypeError('Invalid qualification binding');
    qualificationEmail = email(qualification.email);
    if (qualificationEmail !== qualification.email) throw new TypeError('Noncanonical qualification identity');
    qualificationKey = qualification.key;
  } else if (allowed.has(QUALIFICATION_POST)) throw new TypeError('Reserved qualification slug');
  // No canary sessions, accounts, tokens, CSRF or idempotency identities can survive into
  // public mode even if the same site secret and Redis namespace are reused. Records still
  // reach the existing site-scoped HQ moderation queue for the fixed synthetic slug.
  const secretCopy = qualification ? createHmac('sha256',secret).update('comments-qualification-v1').digest() : Buffer.from(secret);
  const cookieName = qualification ? QUALIFICATION_COOKIE : COOKIE;
  const run = deps?.eval, mail = deps?.mail, getIP = deps?.clientIP, owner = deps?.owner;
  const clock = deps?.now ?? Date.now, log = deps?.log ?? (() => {});
  // Optional internal fixed diagnostic sink. Not the normal public-site logger.
  const detailLog = deps?.diagnostic ?? (() => {});
  // Optional post-commit notifier. It cannot exist in qualification mode.
  const notice = qualification ? undefined : deps?.notice;
  if (notice !== undefined && typeof notice !== 'function') throw new TypeError('Invalid notice dependency');
  if (![run, mail, getIP, clock, log, detailLog].every(f => typeof f === 'function') || (owner !== undefined && typeof owner !== 'function')) throw new TypeError('Missing comments dependency');
  const note = stage => { try { detailLog(stage); } catch {} };
  const origin = 'https://' + host;
  const base = 'comments:v1:{' + site + '}:';
  const mac = (domain, ...parts) => createHmac('sha256', secretCopy).update(JSON.stringify([site, host, domain, ...parts])).digest('hex');
  const qualificationUid = qualification ? mac('identity', qualificationEmail) : null;
  const fresh = () => randomBytes(32).toString('base64url');
  const bearer = uid => uid + '.' + fresh();
  const sessionKey = raw => base + 'session:' + mac('session', raw);
  const magicKey = raw => base + 'magic:' + mac('magic', raw);
  // One opaque token per session, as the client contract expects.
  const csrf = raw => mac('csrf', raw);
  function validPost(p) {
    if (typeof p !== 'string' || !allowed.has(p)) fail('POST');
    return p;
  }
  function cursor(scope, value) {
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string' || value.length > 120) fail();
    const parts = value.split('.');
    if (parts.length !== 2 || !ID.test(parts[0]) || !equal(parts[1], mac('cursor', scope, parts[0]))) fail();
    return parts[0];
  }
  function next(scope, id) {
    if (id === null || id === false) return null;
    if (typeof id !== 'string' || !ID.test(id)) fail('UNAVAILABLE');
    return id + '.' + mac('cursor', scope, id);
  }
  async function execute(x, context) {
    const {raw = '', oldRaw = '', magic = '', ip = 'internal', actor = 'anonymous', idem = ''} = context;
    const uid = x.uid || 'anonymous';
    const keys = [sessionKey(raw), magicKey(magic),
      base + 'rate:ip:' + x.action + ':' + ip,
      base + 'rate:site:' + x.action,
      base + 'rate:actor:' + x.action + ':' + actor,
      base + 'idem:' + mac('idem-key', actor, idem),
      base + 'records', base + 'trees', base + 'public',
      base + 'pending', base + 'reported',
      base + 'own:' + uid, base + 'myreports:' + uid,
      base + 'audit', sessionKey(oldRaw), base + 'account:' + uid];
    if (x.notice === true) keys.push(base + 'moderation-notices');
    let value;
    try { value = await run(COMMENTS, keys, [JSON.stringify(x)]); }
    catch (e) { note('core_eval_failed'); throw e; }
    if (typeof value !== 'string') { note('core_result_nonstring'); fail('UNAVAILABLE'); }
    let result;
    try { result = JSON.parse(value); } catch { note('core_result_invalid_json'); fail('UNAVAILABLE'); }
    if (!object(result)) { note('core_result_nonobject'); fail('UNAVAILABLE'); }
    if (result.ok !== true) {
      const code = typeof result.code === 'string' && Object.hasOwn(MESSAGES, result.code) ? result.code : 'UNAVAILABLE';
      if (code === 'UNAVAILABLE') {
        note(result.ok === false && result.code === 'UNAVAILABLE' && typeof result.detail === 'string' && Object.hasOwn(TYPE_DETAIL, result.detail)
          ? TYPE_DETAIL[result.detail] : 'core_logical_unavailable');
      }
      fail(code);
    }
    return result;
  }
  async function processAction(input, ctx) {
    const a = input.action;
    const admin = ctx.admin === true;
    if (admin ? !OWNER_ACTIONS.has(a) : !(PUBLIC_ACTIONS.has(a) || (a === 'get' && ctx.get === true))) fail();
    const raw = ctx.raw || '';
    const uid = raw ? raw.split('.')[0] : '';
    const actor = admin ? ctx.actor : uid || 'anonymous';
    const now = clock();
    if (!Number.isSafeInteger(now) || now < 0) fail('UNAVAILABLE');
    const x = {action: a, at: new Date(now).toISOString(), uid};
    const c = {raw, ip: ctx.ip, actor};
    if (PROTECTED.includes(a)) {
      if (!raw) fail('AUTH');
      if (!equal(input.csrf, csrf(raw))) fail('CSRF');
    }
    if (a === 'session') {
      shape(input, ['action']);
      const r = await execute(x, c);
      if (r.user === null || r.user === false) return {ok: true, user: null, csrf: null};
      return {ok: true, user: checkUser(r.user, uid), csrf: csrf(raw)};
    }
    if (a === 'signin') {
      shape(input, ['action', 'email']);
      const to = email(input.email);
      x.uid = mac('identity', to);
      c.actor = x.uid;
      c.magic = bearer(x.uid);
      const r = await execute(x, c);
      if (typeof r.issue !== 'boolean') fail('UNAVAILABLE');
      if (r.issue) {
        try { await mail({to, host, token: c.magic}); }
        catch {
          // Invalidate the unusable challenge first. Known and unknown addresses
          // fail the same way, so an honest 503 reveals no account.
          await run(CANCEL, [magicKey(c.magic)], [x.uid]);
          fail('UNAVAILABLE');
        }
      }
      return {ok: true};
    }
    if (a === 'verify') {
      shape(input, ['action', 'token', 'displayName']);
      // A malformed token still reaches the script, so every guess is rate limited.
      const magic = typeof input.token === 'string' && BEARER.test(input.token) ? input.token : '';
      x.uid = magic ? magic.split('.')[0] : '0'.repeat(64);
      x.account = randomBytes(32).toString('hex');
      x.displayName = text(input.displayName, 60, true);
      const newRaw = bearer(x.uid);
      const r = await execute(x, {raw: newRaw, oldRaw: raw, magic, ip: ctx.ip, actor: x.uid});
      const u = checkUser(r.user, x.uid);
      ctx.cookie = setCookie(newRaw, cookieName);
      return {ok: true, user: u, csrf: csrf(newRaw)};
    }
    if (a === 'signout' || a === 'erase') {
      shape(input, ['action', 'csrf']);
      await execute(x, c);
      ctx.cookie = setCookie('', cookieName);
      return {ok: true};
    }
    if (a === 'export') {
      shape(input, ['action', 'csrf']);
      const r = await execute(x, c);
      const u = checkUser(r.user, uid);
      const comments = list(r.comments), reports = list(r.reports);
      if (comments.length > 128 || reports.length > 128) fail('UNAVAILABLE');
      return {ok: true, exportedAt: x.at, user: u, comments: comments.map(v => ({...ownRow(v), post: v.post, author: v.author})),
        reports: reports.map(v => ({id: v.id, post: v.post, reason: v.reason, createdAt: v.createdAt}))};
    }
    const queue = a === 'pending' || a === 'reports';
    if (!queue) x.post = admin ? string(input.post, SLUG) : validPost(input.post);
    if (queue || ['get', 'own', 'approved'].includes(a)) {
      shape(input, ['action', ...(queue ? [] : ['post']), ...(a === 'own' ? ['csrf'] : [])], admin ? ['cursor', 'limit'] : ['cursor']);
      const scope = [a, x.post || '', a === 'get' ? 'public' : actor];
      x.after = cursor(scope, input.cursor);
      x.limit = 25;
      if (input.limit !== undefined) {
        if (!Number.isSafeInteger(input.limit) || input.limit < 1) fail();
        x.limit = Math.min(input.limit, 25);
      }
      const r = await execute(x, c);
      try {
        const rows = list(r.rows);
        if (rows.length > x.limit) fail('UNAVAILABLE');
        const page = {ok: true, nextCursor: next(scope, r.after)};
        if (a === 'get') return {...page, comments: rows.map(publicRow)};
        if (a === 'own') return {...page, comments: rows.map(ownRow)};
        return {...page, items: rows.map(v => {
          const reports = list(v.reports).map(({id, reason, createdAt}) => ({id, reason, createdAt}));
          return {...publicRow(v), site, post: v.post, status: v.status, reportCount: v.reportCount, reports};
        })};
      } catch (e) { note('core_queue_shape_invalid'); throw e; }
    }
    c.idem = string(input.idempotencyKey, KEY);
    x.auditId = randomBytes(16).toString('hex');
    if (a === 'create') {
      shape(input, ['action', 'csrf', 'post', 'parentId', 'body', 'idempotencyKey']);
      // A malformed id gets the same answer as a hidden or missing comment.
      if (input.parentId !== null && (typeof input.parentId !== 'string' || !ID.test(input.parentId))) fail('PARENT');
      x.parentId = input.parentId ?? '';
      x.body = text(input.body, 2000);
      x.id = String(now).padStart(13, '0') + '-' + randomBytes(16).toString('hex');
      x.fingerprint = mac('request', a, x.post, x.parentId, x.body);
    } else {
      if (typeof input.id !== 'string' || !ID.test(input.id)) fail('NOT_FOUND');
      x.id = input.id;
      if (a === 'delete') {
        shape(input, ['action', 'csrf', 'post', 'id', 'idempotencyKey']);
      } else if (a === 'report') {
        shape(input, ['action', 'csrf', 'post', 'id', 'reason', 'idempotencyKey']);
        x.reason = text(input.reason, 300);
        x.reportId = mac('report', uid, x.id);
      } else {
        shape(input, ['action', 'post', 'id', 'expectedStatus', 'reason', 'idempotencyKey']);
        if (!admin || !STATUSES.has(input.expectedStatus)) fail();
        x.expected = input.expectedStatus;
        x.reason = text(input.reason, 300);
        x.actor = actor;
      }
      x.fingerprint = mac('request', a, x.post, x.id, x.reason || '', x.expected || '');
    }
    if (!admin && notice && (a === 'create' || a === 'report')) {
      x.notice = true;
      x.noticeAt = now;
    }
    const r = await execute(x, c);
    // The mutation and notification intent are already committed. Alert
    // delivery is never a reason to turn a successful mutation into failure.
    if (x.notice === true) {
      try { await notice(a === 'create' ? 'pending' : 'reported'); }
      catch { try { log('comments_moderation_notice_deferred'); } catch {} }
    }
    if (a === 'report') return {ok: true};
    if (typeof r.id !== 'string' || !ID.test(r.id) || (a !== 'create' && r.id !== x.id)) fail('UNAVAILABLE');
    const statuses = {create: 'pending', delete: 'deleted', approve: 'approved', reject: 'rejected', hide: 'hidden'};
    if (r.status !== statuses[a]) fail('UNAVAILABLE');
    if (a === 'delete') return {ok: true, id: r.id};
    if (!admin) return {ok: true, id: r.id, status: r.status};
    if (!/^[a-f0-9]{32}$/.test(r.auditId)) fail('UNAVAILABLE');
    return {ok: true, id: r.id, status: r.status, auditId: r.auditId};
  }
  async function handle(req, res) {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    let response, status = 200;
    try {
      if (req.method !== 'GET' && req.method !== 'POST') {
        res.setHeader('Allow', 'GET, POST');
        fail('METHOD');
      }
      if (header(req, 'host') !== host) fail('ORIGIN');
      const isGet = req.method === 'GET';
      if (!isGet) {
        if (header(req, 'origin') !== origin) fail('ORIGIN');
        const fetchSite = header(req, 'sec-fetch-site');
        if (fetchSite !== undefined && fetchSite !== 'same-origin') fail('ORIGIN');
      }
      if (typeof req.url !== 'string' || req.url.length > 1024) fail('TOO_LARGE');
      if (req.url.includes('#') || !/^\/api\/comments(?:\?|$)/.test(req.url)) fail();
      const url = new URL(req.url, origin);
      if (url.origin !== origin || url.pathname !== '/api/comments') fail();
      if (!isGet && req.url !== '/api/comments') fail();
      // In qualification mode reject wrong keys, identities, actions and post names
      // before contacting storage or mail. The key is never part of any adapter arguments.
      if (qualification) {
        if (!equal(header(req,'x-comments-qualification-key'), qualificationKey)) fail('FORBIDDEN');
        if (isGet && ((header(req,'origin') !== undefined && header(req,'origin') !== origin) ||
            (header(req,'sec-fetch-site') !== undefined && header(req,'sec-fetch-site') !== 'same-origin'))) fail('ORIGIN');
      }
      const ip = mac('network', normalizedIP(await getIP(req)));
      async function takeGate() {
        const gate = await run(GATE, [base + 'gate:ip:' + ip, base + 'gate:site'], ['100', '5000']);
        if (gate === 0) fail('RATE_LIMIT');
        if (gate !== 1) fail('UNAVAILABLE');
      }
      if (!qualification) await takeGate();
      const ctx = {ip, get: isGet};
      let input;
      if (isGet) {
        const q = url.searchParams;
        if ([...q.keys()].some(k => !['post', 'cursor'].includes(k)) || q.getAll('post').length !== 1 || q.getAll('cursor').length > 1) fail();
        input = {action: 'get', post: q.get('post'), cursor: q.get('cursor')};
      } else {
        ctx.raw = cookie(req, cookieName);
        input = await readBody(req);
        if (!PUBLIC_ACTIONS.has(input.action)) fail();
      }
      if (qualification) {
        if (ctx.raw && !equal(ctx.raw.split('.')[0], qualificationUid)) fail('FORBIDDEN');
        if (input.action === 'signin' && !equal(email(input.email), qualificationEmail)) fail('FORBIDDEN');
        if (input.action === 'verify' && (typeof input.token !== 'string' || !BEARER.test(input.token) ||
            !equal(input.token.split('.')[0], qualificationUid))) fail('INVALID_TOKEN');
        if (['get','create','report','own','delete'].includes(input.action) && input.post !== QUALIFICATION_POST) fail('POST');
      }
      if (qualification) await takeGate();
      response = await processAction(input, ctx);
      if (ctx.cookie) res.setHeader('Set-Cookie', ctx.cookie);
    } catch (e) {
      const packet = errorPacket(e);
      if (packet.status === 503) log('comments_unavailable');
      status = packet.status;
      response = packet.body;
    }
    return res.status(status).json(response);
  }
  // Never dispatch this method from the public HTTP handler. Context belongs
  // exclusively to the trusted server-side owner-authentication integration.
  handle.moderate = async function moderate(trustedContext, input) {
    try {
      if (!owner) fail('FORBIDDEN');
      const principal = await owner(trustedContext);
      if (!object(principal) || principal.verified !== true || principal.site !== site || typeof principal.id !== 'string' || !principal.id || principal.id.length > 200) fail('FORBIDDEN');
      if (!object(input) || !OWNER_ACTIONS.has(input.action)) fail();
      const actor = mac('owner', principal.id);
      return await processAction(input, {admin: true, actor});
    } catch (e) { return errorPacket(e).body; }
  };
  return handle;
}
