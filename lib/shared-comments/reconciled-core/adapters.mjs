import {isIP} from 'node:net';

export function canonicalHost(value) {
  if (typeof value !== 'string' || value.length > 253 || !value.includes('.') || isIP(value)) throw new TypeError('Invalid configured host');
  if (!value.split('.').every(s => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))) throw new TypeError('Invalid configured host');
  const u = new URL('https://' + value);
  if (u.hostname !== value || u.host !== value) throw new TypeError('Invalid configured host');
  return value;
}

function credential(s) {
  if (typeof s !== 'string' || !s || /[\s\x00-\x1f\x7f]/.test(s)) throw new TypeError('Missing adapter credential');
  return s;
}

function transport(fetchImpl) {
  if (typeof fetchImpl !== 'function') throw new TypeError('Missing HTTPS transport');
  return fetchImpl;
}

// The URL is deployment configuration, never request data. The host must be
// pinned separately so a misdirected URL cannot receive the bearer credential.
export function createRedisEval({url, token, allowedHosts, fetchImpl = globalThis.fetch, timeout = 5000}) {
  if (!Array.isArray(allowedHosts) || !allowedHosts.length) throw new TypeError('Missing Redis allowlist');
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 5000) throw new TypeError('Invalid transport timeout');
  const pins = new Set(allowedHosts.map(canonicalHost));
  const u = new URL(url);
  if (u.protocol !== 'https:' || !pins.has(u.hostname) || u.username || u.password || u.port || u.pathname !== '/' || u.search || u.hash || ![u.origin, u.origin + '/'].includes(url)) throw new TypeError('Invalid Redis origin');
  const endpoint = u.origin + '/';
  const auth = 'Bearer ' + credential(token);
  const send = transport(fetchImpl);
  return async function redisEval(script, keys, args) {
    if (typeof script !== 'string' || !Array.isArray(keys) || !Array.isArray(args) || !keys.length || ![...keys, ...args].every(s => typeof s === 'string')) throw new TypeError('Invalid EVAL command');
    const response = await send(endpoint, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout),
      headers: {authorization: auth, 'content-type': 'application/json'},
      body: JSON.stringify(['EVAL', script, keys.length, ...keys, ...args])
    });
    if (!response.ok) throw new Error('Redis unavailable');
    const packet = await response.json();
    if (!packet || Object.hasOwn(packet, 'error') || !Object.hasOwn(packet, 'result')) throw new Error('Redis unavailable');
    return packet.result;
  };
}

export function createResendMailer({apiKey, from, host, fetchImpl = globalThis.fetch}) {
  const origin = 'https://' + canonicalHost(host);
  const auth = 'Bearer ' + credential(apiKey);
  if (typeof from !== 'string' || !/^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+$/.test(from) || from.length > 254) throw new TypeError('Invalid sender');
  const send = transport(fetchImpl);
  return async function mail({to, host: requestedHost, token}) {
    if ('https://' + requestedHost !== origin || typeof to !== 'string' || !/^[^\s@<>]+@[^\s@<>]+$/.test(to) || !/^[a-f0-9]{64}\.[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Invalid mail arguments');
    const link = origin + '/comments-login/#comment_verify=' + token;
    const response = await send('https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(6000),
      headers: {authorization: auth, 'content-type': 'application/json'},
      body: JSON.stringify({from, to: [to], subject: 'Confirm your comment sign-in',
        text: 'Open this link and explicitly confirm your sign-in. The link expires in 15 minutes and can be used once.\n\n' + link + '\n\nIf you did not request this, ignore this message.'})
    });
    if (!response.ok) throw new Error('Mail unavailable');
    const receipt = await response.json();
    if (!receipt || typeof receipt.id !== 'string' || !receipt.id) throw new Error('Mail unavailable');
  };
}

// Use only behind the documented trusted platform boundary. Do not substitute
// an arbitrary Forwarded/X-Forwarded-For value supplied by a public client.
export function vercelClientIP(req) {
  const value = req.headers?.['x-vercel-forwarded-for'];
  if (typeof value !== 'string' || !isIP(value)) throw new Error('Trusted client address unavailable');
  return value;
}
