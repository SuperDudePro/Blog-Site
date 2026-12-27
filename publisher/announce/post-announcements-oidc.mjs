import { constants, createPublicKey, verify } from 'node:crypto';
import { ISSUER, JWKS, OWNER, OWNER_ID, REUSABLE, ok, record, gitSha, runId, compact, decoder, strictJSON, fetchAt, nowSeconds } from './post-announcements-wire.mjs';

const KID = /^[A-Za-z0-9_-]{1,128}$/;
function unb64(s, limit) {
  ok(typeof s === 'string' && s.length <= Math.ceil(limit * 4 / 3) && /^[A-Za-z0-9_-]+$/.test(s));
  const b = Buffer.from(s, 'base64url');
  ok(b.length <= limit && b.toString('base64url') === s);
  return b;
}

function decodeKeys(text) {
  const doc = strictJSON(text);
  ok(record(doc) && Array.isArray(doc.keys) && doc.keys.length > 0 && doc.keys.length <= 24);
  const kids = new Set(), keys = new Map();
  for (const j of doc.keys) {
    ok(record(j) && typeof j.kid === 'string' && KID.test(j.kid) && !kids.has(j.kid));
    kids.add(j.kid);
    if (j.kty !== 'RSA' || (j.alg !== undefined && j.alg !== 'RS256') || (j.use !== undefined && j.use !== 'sig')) continue;
    if (j.key_ops !== undefined) ok(Array.isArray(j.key_ops) && j.key_ops.length === 1 && j.key_ops[0] === 'verify');
    ok(j.e === 'AQAB' && !Object.hasOwn(j, 'd'));
    const modulus = unb64(j.n, 512);
    ok(modulus.length >= 256 && modulus[0] !== 0);
    // Only the issuer's RSA public parameters are used; never dereference key material URLs.
    const key = createPublicKey({ key: { kty: 'RSA', n: j.n, e: j.e }, format: 'jwk' });
    const bits = key.asymmetricKeyDetails?.modulusLength;
    ok(key.asymmetricKeyType === 'rsa' && bits >= 2048 && bits <= 4096);
    keys.set(j.kid, { key, bytes: Math.ceil(bits / 8) });
  }
  ok(keys.size > 0);
  return keys;
}

export function tokenTime(j, n, activation) {
  ok(Number.isSafeInteger(n) && [j.iat, j.nbf, j.exp].every(Number.isSafeInteger));
  ok(j.iat >= activation && j.iat <= n && j.nbf <= n && j.exp > n);
  ok(j.exp > j.iat && j.exp > j.nbf && j.exp - j.iat <= 600 && Math.abs(j.iat - j.nbf) <= 600);
}

export function createOIDCVerifier(p, pin, activation, { fetcher = fetch, clock = nowSeconds } = {}) {
  ok(gitSha(pin) && Number.isSafeInteger(activation));
  let cached, expires = -Infinity, nextFetch = -Infinity, inFlight;
  async function issuerKeys() {
    const n = clock();
    if (cached && n < expires) return cached;
    if (!inFlight) {
      ok(n >= nextFetch);
      nextFetch = n + 30;
      inFlight = (async () => {
        const text = await fetchAt(fetcher, JWKS, { method: 'GET', headers: { accept: 'application/json, application/jwk-set+json' } }, 200, ['application/json', 'application/jwk-set+json'], 32768);
        cached = decodeKeys(text);
        expires = clock() + 300;
        return cached;
      })().finally(() => { inFlight = undefined; });
    }
    return inFlight;
  }
  return async function authenticate(auth, stage = () => {}) {
    stage('token-header');
    ok(typeof auth === 'string' && auth.startsWith('Bearer '));
    const token = auth.slice(7);
    ok(compact(token));
    const [a, b, c] = token.split('.');
    stage('jwt-header');
    const h = strictJSON(decoder.decode(unb64(a, 1024)));
    ok(record(h) && h.alg === 'RS256' && typeof h.kid === 'string' && KID.test(h.kid));
    ok(Object.keys(h).every(k => ['alg', 'kid', 'typ', 'x5t', 'x5t#S256'].includes(k)) && (h.typ === undefined || h.typ === 'JWT'));
    if (h.x5t !== undefined) ok(unb64(h.x5t, 20).length === 20);
    if (h['x5t#S256'] !== undefined) ok(unb64(h['x5t#S256'], 32).length === 32);
    stage('jwt-payload');
    const j = strictJSON(decoder.decode(unb64(b, 8192)));
    const signature = unb64(c, 512);
    stage('issuer-audience');
    ok(record(j) && j.iss === ISSUER && j.aud === p.endpoint);
    stage('subject');
    ok(j.sub === 'repo:' + p.repository + ':ref:refs/heads/main');
    stage('repository');
    ok(j.repository === p.repository && j.repository_id === p.repositoryId && j.repository_owner === OWNER && j.repository_owner_id === OWNER_ID);
    stage('ref-event');
    ok(j.ref === 'refs/heads/main' && j.ref_type === 'branch' && j.event_name === 'push');
    stage('runner-attempt');
    ok(j.run_attempt === '1' && j.runner_environment === 'github-hosted');
    stage('workflow-pin');
    ok(j.workflow_ref === p.workflow && j.job_workflow_ref === REUSABLE + '@' + pin && j.job_workflow_sha === pin);
    stage('environment');
    ok(!Object.keys(j).some(k => k === 'environment' || k.startsWith('environment_')));
    stage('pr-refs');
    ok((j.base_ref === undefined || j.base_ref === '') && (j.head_ref === undefined || j.head_ref === ''));
    stage('head-run');
    ok(gitSha(j.sha) && runId(j.run_id));
    stage('token-time');
    tokenTime(j, clock(), activation);
    // An unknown kid cannot induce a fetch while the bounded cache is fresh.
    stage('issuer-key');
    const entry = (await issuerKeys()).get(h.kid);
    ok(entry && signature.length === entry.bytes);
    stage('signature');
    ok(verify('RSA-SHA256', Buffer.from(a + '.' + b, 'ascii'), { key: entry.key, padding: constants.RSA_PKCS1_PADDING }, signature));
    tokenTime(j, clock(), activation);
    stage('authenticated');
    return Object.freeze({ repository: j.repository, sha: j.sha, runId: j.run_id, iat: j.iat, nbf: j.nbf, exp: j.exp });
  };
}
