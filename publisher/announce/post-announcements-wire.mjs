export const ISSUER = 'https://token.actions.githubusercontent.com';
export const JWKS = ISSUER + '/.well-known/jwks';
export const OWNER = 'SuperDudePro';
export const OWNER_ID = '268275316';
export const ENDPOINT = '/api/post-announcements';
export const REUSABLE = OWNER + '/Blog-Site/.github/workflows/trusted-post-announcements.yml';
export const MAX_BODY = 8192;
export const MAX_TOKEN = 12288;
export const MAX_HEADERS = 16384;
const profile = (site, repo, repositoryId, origin, route, segmentEnv, segmentHash, senderDomain) => Object.freeze({
  site, repository: OWNER + '/' + repo, repo, repositoryId, origin, route, segmentEnv, segmentHash, senderDomain,
  endpoint: origin + ENDPOINT,
  workflow: OWNER + '/' + repo + '/.github/workflows/post-announcements.yml@refs/heads/main'
});
const profiles = Object.freeze({
  OOD: profile('OOD', 'Blog-Site', '1217708714', 'https://ourolddad.com', '/post/', 'RESEND_OOD_SEGMENT_ID', '32713f036ee2bbda396b3b71d45c60f39c1fcdb70abab10911fe145d685480bc', 'mail.ourolddad.com'),
  LE: profile('LE', 'LifeEducationOrg', '1182154764', 'https://www.lifeeducation.org', '/posts/', 'RESEND_LE_SEGMENT_ID', 'd675f6cecc8d63133734afd972f30dcd30fd4d16a072bc6fe53c03fc6156de63', 'mail.lifeeducation.org')
});
export function ok(condition) { if (!condition) throw new Error('boundary_rejected'); }
export function getProfile(site) { ok(typeof site === 'string' && Object.hasOwn(profiles, site)); return profiles[site]; }
export const record = x => !!x && Object.getPrototypeOf(x) === Object.prototype;
export const exact = (x, keys) => record(x) && Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
export const gitSha = x => typeof x === 'string' && /^[0-9a-f]{40}$/.test(x) && !/^0+$/.test(x);
export const runId = x => typeof x === 'string' && /^[1-9][0-9]{0,19}$/.test(x);
export const compact = x => typeof x === 'string' && x.length <= MAX_TOKEN && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(x);
export const nowSeconds = () => Math.floor(Date.now() / 1000);
export const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// JSON.parse validates the grammar. The token pass rejects duplicate decoded keys,
// including escaped aliases, and bounds nesting. It does not inspect values as keys.
export function strictJSON(text) {
  const value = JSON.parse(text);
  const stack = [];
  for (const m of text.matchAll(/\x22(?:[^\x22\\]|\\[\s\S])*\x22([ \t\r\n]*:)?|[{}\[\]]/g)) {
    if (m[0] === '{' || m[0] === '[') { stack.push(m[0] === '{' ? new Set() : null); ok(stack.length <= 24); }
    else if (m[0] === '}' || m[0] === ']') stack.pop();
    else if (m[1]) {
      const key = JSON.parse(m[0].slice(0, -m[1].length));
      const seen = stack.at(-1);
      ok(seen && !seen.has(key));
      seen.add(key);
    }
  }
  return value;
}

export function utcSeconds(s) {
  ok(typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s));
  const n = Date.parse(s);
  ok(Number.isFinite(n) && new Date(n).toISOString() === s.slice(0, -1) + '.000Z');
  return n / 1000;
}
export function cleanPath(s) {
  return typeof s === 'string' && s.length <= 512 && /^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+$/.test(s) && !s.split('/').some(v => v === '.' || v === '..');
}
const fields = 'v repository runId head before mergeCommit firstParent prNumber mergedAt slug sourceDigest title excerpt image canonicalUrl deployedCommit'.split(' ');
const line = (s, max, empty = false) => typeof s === 'string' && Buffer.byteLength(s) <= max && s === s.trim() && (empty || s.length > 0) && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(s);
export function envelopeShape(p, e) {
  ok(exact(e, fields) && e.v === 1 && e.repository === p.repository && runId(e.runId));
  ok([e.head, e.before, e.mergeCommit, e.firstParent, e.deployedCommit].every(gitSha));
  // Intentionally one merge on this push, and the live deployment must be that head.
  ok(e.head === e.mergeCommit && e.before === e.firstParent && e.before !== e.head && e.deployedCommit === e.head);
  ok(Number.isSafeInteger(e.prNumber) && e.prNumber > 0);
  ok(typeof e.slug === 'string' && e.slug.length <= 100 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(e.slug));
  ok(typeof e.sourceDigest === 'string' && /^[0-9a-f]{64}$/.test(e.sourceDigest));
  ok(e.canonicalUrl === p.origin + p.route + e.slug);
  ok(line(e.title, 256) && line(e.excerpt, 1024, true));
  // Null means no image. This lane permits only an absolute same-site static image URL.
  ok(e.image === null || (typeof e.image === 'string' && e.image.startsWith(p.origin + '/') && cleanPath(e.image.slice(p.origin.length))));
  return utcSeconds(e.mergedAt);
}

export const media = h => (h.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
export function headerBudget(headers) {
  let n = 0;
  for (const [k, v] of headers) { n += Buffer.byteLength(k) + Buffer.byteLength(v) + 4; ok(n <= MAX_HEADERS); }
}
export function discard(r) { if (r?.body) void r.body.cancel().catch(() => {}); }
export async function readText(message, max, { signal = AbortSignal.timeout(5000), exactLength = false } = {}) {
  const length = message.headers.get('content-length');
  if (length !== null) ok(/^(0|[1-9][0-9]{0,8})$/.test(length) && Number(length) <= max);
  ok(message.body);
  const reader = message.body.getReader();
  let onAbort, completed = false, total = 0;
  const stop = new Promise((_, reject) => {
    onAbort = () => reject(new Error('boundary_timeout'));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  const out = Buffer.alloc(max);
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), stop]);
      if (done) { completed = true; break; }
      ok(value instanceof Uint8Array && total + value.byteLength <= max);
      out.set(value, total);
      total += value.byteLength;
    }
    if (exactLength && length !== null) ok(total === Number(length));
    return decoder.decode(out.subarray(0, total));
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (!completed) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
export async function fetchAt(fetcher, url, init, status, types, max) {
  const signal = AbortSignal.timeout(5000);
  let r;
  try {
    r = await fetcher(url, { ...init, redirect: 'error', cache: 'no-store', credentials: 'omit', signal });
    ok(r.url === url && !r.redirected && r.status === status);
    if (!types) return;
    ok(types.includes(media(r.headers)));
    return await readText(r, max, { signal });
  } finally { discard(r); }
}
