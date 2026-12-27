import { ENDPOINT, OWNER, MAX_BODY, MAX_HEADERS, getProfile, ok, exact, gitSha, utcSeconds, envelopeShape, cleanPath, media, headerBudget, readText, strictJSON, fetchAt, nowSeconds } from './post-announcements-wire.mjs';
import { createOIDCVerifier, tokenTime } from './post-announcements-oidc.mjs';

const json = ['application/json'];
const secret = v => typeof v === 'string' && /^[\x21-\x7e]{1,4096}$/.test(v);
const methods = (v, names) => !!v && names.every(k => typeof v[k] === 'function');
const fromOK = (s, domain) => {
  if (typeof s !== 'string' || s.length > 250 || s.trim() !== s || /[\u0000-\u001f\u007f-\u009f]/u.test(s)) return false;
  const m = /^(?:[^<>]{1,80} <([^<>]+)>|([^<>]+))$/.exec(s);
  if (!m) return false;
  const parts = (m[1] ?? m[2]).split('@');
  return parts.length === 2 && parts[1] === domain && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(parts[0]) && !parts[0].includes('..') && !parts[0].endsWith('.');
};

export function validateVerifiedEnvelope(p, e, claims, policy, now) {
  const merged = envelopeShape(p, e);
  tokenTime(claims, now, policy.activation);
  ok(e.repository === claims.repository && e.head === claims.sha && e.runId === claims.runId);
  ok(e.head !== policy.floorSha && merged >= policy.floor && merged >= policy.activation && merged <= claims.iat && now - merged <= 1800);
  return Object.freeze(e);
}

function settings(p, policy, env, base) {
  ok(policy?.enabled === true && gitSha(policy.reusableSha) && gitSha(policy.floorSha));
  const activation = utcSeconds(policy.activation), floor = utcSeconds(policy.floor);
  ok(floor <= activation && policy.stamp != null);
  ok(env.VERCEL === '1' && env.VERCEL_ENV === 'production' && (env.VERCEL_TARGET_ENV === undefined || env.VERCEL_TARGET_ENV === 'production'));
  ok(env.VERCEL_GIT_COMMIT_REF === 'main' && env.VERCEL_GIT_REPO_OWNER === OWNER && env.VERCEL_GIT_REPO_SLUG === p.repo);
  ok(env.VERCEL_GIT_REPO_ID === undefined || env.VERCEL_GIT_REPO_ID === p.repositoryId);
  ok(typeof policy.kvHost === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.upstash\.io$/.test(policy.kvHost));
  const kvOrigin = 'https://' + policy.kvHost;
  ok(env.KV_REST_API_URL === kvOrigin || env.KV_REST_API_URL === kvOrigin + '/');
  ok(secret(env.KV_REST_API_TOKEN) && secret(env.RESEND_API_KEY));
  const segment = env[p.segmentEnv], from = env.CONTACT_FROM_EMAIL;
  ok(typeof segment === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(segment) && base.sha(segment) === p.segmentHash);
  ok(fromOK(from, p.senderDomain));
  ok(cleanPath(policy.markerPath) && policy.markerPath !== ENDPOINT && !policy.markerPath.startsWith(p.route));
  ok(['application/json', 'text/plain'].includes(policy.markerType));
  const c = Object.freeze({ site: p.site, repository: p.repository, origin: p.origin, route: p.route + '{slug}', segment, from, lane: 'production', stamp: policy.stamp });
  return Object.freeze({ c, activation, floor, floorSha: policy.floorSha, pin: policy.reusableSha, marker: p.origin + policy.markerPath, markerType: policy.markerType,
    kvOrigin, kvToken: env.KV_REST_API_TOKEN, resendKey: env.RESEND_API_KEY });
}

export function emptyResponse(status) {
  const headers = { 'cache-control': 'no-store' };
  if (status === 405) headers.allow = 'POST';
  return new Response(null, { status, headers });
}

// live and binding are reviewed, server-only adapters to the existing deployments and 45A.
// They are initialized by the site module, never chosen by the request.
export function createProductionHandler({ site, policy, env = process.env, base, flow, ports, binding, live, fetcher = fetch, clock = nowSeconds, diagnostic = () => {} }) {
  let p, s, authenticate;
  try {
    p = getProfile(site);
    ok(methods(base, ['sha', 'render', 'sleep']) && methods(flow, ['ledgerKey', 'identity', 'receipt', 'providerFlow']) && methods(ports, ['kvPort', 'resendPort']));
    ok(methods(binding, ['proof', 'info', 'open', 'sent']) && methods(live, ['markerCommit', 'article']));
    s = settings(p, policy, env, base);
    authenticate = createOIDCVerifier(p, s.pin, s.activation, { fetcher, clock });
  } catch { return null; }

  const headers = { 'cache-control': 'no-cache' };
  async function verifyLive(e) {
    const marker = async () => {
      const text = await fetchAt(fetcher, s.marker, { method: 'GET', headers }, 200, [s.markerType], 8192);
      const doc = s.markerType === 'application/json' ? strictJSON(text) : text;
      ok(await live.markerCommit(doc) === e.deployedCommit);
    };
    await marker();
    const html = await fetchAt(fetcher, e.canonicalUrl, { method: 'GET', headers }, 200, ['text/html'], 1048576);
    const proof = await live.article(html, e.canonicalUrl);
    ok(proof?.staticArticle === true && proof.canonicalUrl === e.canonicalUrl && proof.title === e.title);
    await marker();
  }

  return async function handle(request) {
    if (clock() < s.activation || request.url !== p.endpoint) return emptyResponse(404);
    if (request.method !== 'POST') return emptyResponse(405);
    try {
      headerBudget(request.headers);
      ok(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') || ''));
      const enc = request.headers.get('content-encoding');
      ok(enc === null || enc === 'identity');
      ok(media(request.headers) === 'application/json');
    } catch { return emptyResponse(400); }
    let j, phase='token-header';
    const auth = request.headers.get('authorization');
    try { j = await authenticate(auth, value => { phase=value; }); }
    catch { if (auth?.startsWith('Bearer ')) diagnostic('auth-rejected',phase); return emptyResponse(401); }
    diagnostic('auth-accepted','authenticated');
    let e;
    try {
      e = validateVerifiedEnvelope(p, strictJSON(await readText(request, MAX_BODY, { exactLength: true })), j, s, clock());
    } catch { return emptyResponse(400); }
    try {
      const { c } = s;
      const key = flow.ledgerKey(c, e.slug);
      const who = flow.identity(c, binding.proof(e));
      const body = base.render(c, e.slug, binding.info(e));
      ok(exact(body, ['from', 'subject', 'html', 'text', 'name', 'segment_id', 'send']));
      ok(body.from === c.from && body.segment_id === c.segment && body.send === false);
      ok(['subject', 'html', 'text', 'name'].every(k => typeof body[k] === 'string' && body[k].length > 0));
      await verifyLive(e);
      tokenTime(j, clock(), s.activation);
      const kv = ports.kvPort(s.kvOrigin, s.kvToken, fetcher);
      const resend = ports.resendPort(s.resendKey, fetcher);
      const worker = binding.open({ kv, resend, sleep: base.sleep, c });
      ok(worker?.d && typeof worker.claimNew === 'function');
      // Only the new-claim path may return raw. No read-and-adopt or resume path.
      const raw = await worker.claimNew({ key, who, c, envelope: e });
      if (raw === null) return emptyResponse(409);
      ok(typeof raw === 'string' && raw.length > 0 && flow.receipt(raw, c, who));
      let rechecked = false;
      const recheck = async () => {
        rechecked = false;
        tokenTime(j, clock(), s.activation);
        await verifyLive(e);
        tokenTime(j, clock(), s.activation);
        rechecked = true;
        return true;
      };
      const result = await flow.providerFlow(c, worker.d, key, raw, body, recheck);
      ok(rechecked && await binding.sent(result) === true);
      return emptyResponse(204);
    } catch { return emptyResponse(503); }
  };
}

// Default-export adapter for a native Vercel Node function. No framework body parser.
export function nodeVercel(handler, site, toWeb) {
  const p = getProfile(site);
  return async function postAnnouncements(req, res) {
    let reply;
    try {
      if (!handler || req.url !== ENDPOINT) reply = emptyResponse(404);
      else {
        const h = new Headers(), seen = new Set();
        const single = new Set(['host', 'authorization', 'content-type', 'content-length', 'content-encoding']);
        ok(Array.isArray(req.rawHeaders) && req.rawHeaders.length % 2 === 0);
        let size = 0;
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const k = req.rawHeaders[i].toLowerCase(), v = req.rawHeaders[i + 1];
          size += Buffer.byteLength(k) + Buffer.byteLength(v) + 4;
          ok(size <= MAX_HEADERS && (!single.has(k) || !seen.has(k)));
          seen.add(k);
          h.append(k, v);
        }
        if (h.get('host') !== new URL(p.origin).host) reply = emptyResponse(404);
        else if (req.method !== 'POST') reply = emptyResponse(405);
        else {
          ok(!req.readableEnded && !req.destroyed);
          const request = new Request(p.endpoint, { method: 'POST', headers: h, body: toWeb(req), duplex: 'half' });
          reply = await handler(request);
        }
      }
    } catch { reply = emptyResponse(400); }
    res.statusCode = reply.status;
    for (const [k, v] of reply.headers) res.setHeader(k, v);
    res.end();
  };
}
