import { getProfile, ok, runId, gitSha, envelopeShape, compact, record, strictJSON, fetchAt, MAX_BODY } from './post-announcements-wire.mjs';

function mintURL(raw, audience) {
  ok(typeof raw === 'string' && raw.length <= 4096);
  const u = new URL(raw);
  ok(u.protocol === 'https:' && !u.username && !u.password && !u.hash && raw.startsWith(u.origin + '/'));
  // Hosted-runner token service, not the discovery/JWKS URL. Fail closed for a new host family.
  ok(u.hostname === 'pipelines.actions.githubusercontent.com' || /^pipelinesghub[a-z0-9-]{1,40}\.actions\.githubusercontent\.com$/.test(u.hostname));
  ok(!u.port);
  const guid = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
  ok(new RegExp('^/(?:[a-z0-9._~-]+/)*_apis/distributedtask/hubs/Actions/plans/' + guid + '/jobs/' + guid + '/idtoken$', 'i').test(u.pathname));
  ok(!u.pathname.split('/').some(x => x === '.' || x === '..'));
  u.searchParams.set('audience', audience);
  return u.href;
}

export async function requestGitHubOIDCToken(site, { env = process.env, fetcher = fetch } = {}) {
  try {
    const p = getProfile(site);
    const url = mintURL(env.ACTIONS_ID_TOKEN_REQUEST_URL, p.endpoint);
    const bearer = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    ok(typeof bearer === 'string' && bearer.length <= 8192 && /^[A-Za-z0-9._~+\/-]+={0,2}$/.test(bearer));
    const reply = await fetchAt(fetcher, url, { method: 'GET', headers: { authorization: 'Bearer ' + bearer, accept: 'application/json' } }, 200, ['application/json'], 16384);
    const parsed = strictJSON(reply);
    ok(record(parsed) && compact(parsed.value));
    return parsed.value;
  } catch { throw new Error('oidc_request_failed'); }
}

// Transport only. Invoke in the pinned job, after proof, never in the caller or post code.
export async function postVerifiedAnnouncement(site, envelope, { env = process.env, fetcher = fetch } = {}) {
  try {
    const p = getProfile(site);
    // Snapshot the wire bytes before awaiting the token. Validate exactly what will be sent.
    const body = JSON.stringify(envelope);
    ok(typeof body === 'string' && Buffer.byteLength(body) <= MAX_BODY);
    const e = strictJSON(body);
    envelopeShape(p, e);
    ok(env.GITHUB_REPOSITORY === p.repository && env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_RUN_ATTEMPT === '1');
    ok(runId(env.GITHUB_RUN_ID) && env.GITHUB_RUN_ID === e.runId && gitSha(env.GITHUB_SHA) && env.GITHUB_SHA === e.head);
    const token = await requestGitHubOIDCToken(site, { env, fetcher });
    await fetchAt(fetcher, p.endpoint, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body }, 204, null, 0);
  } catch { throw new Error('publication_not_confirmed_do_not_retry'); }
}

// No-send qualification, used only by the initial main workflow-file change.
// The same endpoint rejects an unsigned body at 401; after authenticating the
// exact trusted token it rejects the deliberately invalid {} envelope at 400,
// before a ledger claim, live-article lookup or provider operation.
export async function qualifyProductionOIDC(site,{env=process.env,fetcher=fetch,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
  const p=getProfile(site);
  ok(env.GITHUB_REPOSITORY===p.repository&&env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_EVENT_NAME==='push'&&env.GITHUB_RUN_ATTEMPT==='1');
  const init={method:'POST',headers:{'content-type':'application/json'},body:'{}'};
  let ready=false;
  for(const delay of [0,15000,30000,60000,90000,120000]){
    if(delay)await sleep(delay);
    try{await fetchAt(fetcher,p.endpoint,init,401,null,0);ready=true;break;}catch{}
  }
  ok(ready);
  const token=await requestGitHubOIDCToken(site,{env,fetcher});
  const claims=strictJSON(Buffer.from(token.split('.')[1],'base64url').toString('utf8'));
  ok(claims.repository===p.repository&&claims.sha===env.GITHUB_SHA&&claims.run_id===env.GITHUB_RUN_ID);
  await fetchAt(fetcher,p.endpoint,{...init,headers:{...init.headers,authorization:'Bearer '+token}},400,null,0);
}
