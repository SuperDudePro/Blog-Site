import { getProfile, ok, runId, gitSha, envelopeShape, compact, record, strictJSON, fetchAt, MAX_BODY } from './post-announcements-wire.mjs';

function mintURL(raw, audience, stage) {
  ok(typeof raw === 'string' && raw.length > 0 && raw.length <= 4096);
  stage('mint-url-present');
  const u = new URL(raw);
  ok(u.protocol === 'https:' && !u.username && !u.password && !u.hash && !u.port);
  stage('mint-url-https');
  // GitHub provisions this URL in the immutable hosted runner. Its service
  // region and opaque routing identifiers are not a published API contract.
  // Retain the first-party Actions service boundary, HTTPS and no redirects.
  ok(u.hostname === 'actions.githubusercontent.com' ||
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.actions\.githubusercontent\.com$/.test(u.hostname));
  stage('mint-host-trusted');
  // The hosted runner supplies the complete token service path. GitHub's
  // supported client contract treats it as opaque; do not guess its format.
  // The credential stays on the first-party Actions HTTPS origin and redirects
  // are forbidden. The exact requested audience and server-side signed claims
  // still constrain the resulting credential to this publication endpoint.
  stage('mint-path-from-runner');
  u.searchParams.set('audience', audience);
  return u.href;
}

export async function requestGitHubOIDCToken(site, { env = process.env, fetcher = fetch, stage = () => {} } = {}) {
  try {
    const p = getProfile(site);
    stage('mint-url-check');
    const url = mintURL(env.ACTIONS_ID_TOKEN_REQUEST_URL, p.endpoint, stage);
    stage('mint-url-valid');
    const bearer = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    ok(typeof bearer === 'string' && bearer.length <= 8192 && /^[A-Za-z0-9._~+\/-]+={0,2}$/.test(bearer));
    stage('mint-credential-valid');
    const reply = await fetchAt(async (url, init) => { const r = await fetcher(url, init); stage('mint-response', r.status); return r; }, url, { method: 'GET', headers: { authorization: 'Bearer ' + bearer, accept: 'application/json' } }, 200, ['application/json'], 16384);
    const parsed = strictJSON(reply);
    ok(record(parsed) && compact(parsed.value));
    stage('mint-token-valid');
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
export async function qualifyProductionOIDC(site,{env=process.env,fetcher=fetch,sleep=ms=>new Promise(r=>setTimeout(r,ms)),stage=()=>{}}={}){
  const p=getProfile(site);
  ok(env.GITHUB_REPOSITORY===p.repository&&env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_EVENT_NAME==='push'&&env.GITHUB_RUN_ATTEMPT==='1');
  const init={method:'POST',headers:{'content-type':'application/json'},body:'{}'};
  let ready=false;
  for(const delay of [0,15000,30000,60000,90000,120000]){
    if(delay)await sleep(delay);
    try{
      const marker=await fetchAt(fetcher,p.origin+'/deployment.json',{method:'GET',headers:{'cache-control':'no-cache'}},200,['application/json'],8192);
      ok(strictJSON(marker).commit===env.GITHUB_SHA);
      await fetchAt(fetcher,p.endpoint,init,401,null,0);ready=true;break;
    }catch{}
  }
  ok(ready);
  stage('unsigned-401');
  const token=await requestGitHubOIDCToken(site,{env,fetcher,stage});
  const claims=strictJSON(Buffer.from(token.split('.')[1],'base64url').toString('utf8'));
  ok(claims.repository===p.repository&&claims.sha===env.GITHUB_SHA&&claims.run_id===env.GITHUB_RUN_ID);
  stage('token-identity-verified');
  await fetchAt(async (url, options) => { const r = await fetcher(url, options); stage('signed-response',r.status); return r; },p.endpoint,{...init,headers:{...init.headers,authorization:'Bearer '+token}},400,null,0);
}

// Only invoked by the single reviewed qualification installation push.
export async function qualifyProductionOwnerSend(site,{env=process.env,fetcher=fetch}={}){
  const p=getProfile(site);
  ok(env.GITHUB_REPOSITORY===p.repository&&env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_EVENT_NAME==='push'&&env.GITHUB_RUN_ATTEMPT==='1');
  ok(gitSha(env.GITHUB_SHA)&&runId(env.GITHUB_RUN_ID));
  const token=await requestGitHubOIDCToken(site,{env,fetcher});
  const body=JSON.stringify({mode:'owner-qualification-v1',repository:p.repository,head:env.GITHUB_SHA,runId:env.GITHUB_RUN_ID});
  // One attempt only; never replay an uncertain send.
  await fetchAt(fetcher,p.endpoint,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body},204,null,0);
}
