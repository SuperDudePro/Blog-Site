import { need, Stop, object, sleep } from './base.mjs';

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
    const prefix = '/repos/' + c.repository + '/';
    // Real Publisher verifiers use repo-relative routes, not full REST URLs.
    // Do not resolve arbitrary relative URLs or allow path normalization.
    need(!path.includes('\\') && !path.includes('#') && !/%2f|%5c|%2e/i.test(path) && !path.split('?')[0].split('/').some(part => part === '.' || part === '..'), 'github-path');
    const relative = path.startsWith('/') && !path.startsWith('//') && !path.startsWith('/repos/') ? prefix + path.slice(1) : path;
    const url = new URL(relative, 'https://api.github.com');
    need(url.origin === 'https://api.github.com' && !url.username && !url.password && url.pathname.startsWith(prefix) && !/%2f|%5c/i.test(url.pathname), 'github-origin');
    const route = url.pathname.slice(prefix.length);
    const sha = '[a-f0-9]{40}', slug = '[a-z0-9]+(?:-[a-z0-9]+)*';
    const allowed = route === 'git/ref/heads/main' && !url.search ||
      new RegExp('^compare/' + sha + '\\.\\.\\.' + sha + '$').test(route) && !url.search ||
      /^pulls\/[1-9][0-9]*$/.test(route) && !url.search ||
      new RegExp('^commits/' + sha + '/pulls$').test(route) && url.search === '?per_page=100' ||
      new RegExp('^contents/src/content/posts/' + slug + '(?:/(?:index\\.ts|meta\\.ts|index\\.tsx))?$').test(route) &&
        new RegExp('^\\?ref=' + sha + '$').test(url.search);
    need(allowed, 'github-route');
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
