import { setTimeout as wait } from 'node:timers/promises';
import { readFileSync } from 'node:fs';
import { getSiteProfile } from '../siteProfiles.mjs';
import { LEDGER_REPO } from '../lib/postLedger.mjs';
import { authorizeLedgerComment, closePostLedger } from '../lib/postLedgerCloseout.mjs';

const repository = process.env.SITE_REPOSITORY;
const token = process.env.GITHUB_TOKEN;
const verifyFlag = process.env.LEDGER_VERIFY_ONLY ?? 'true';
getSiteProfile({ repository });
if (!token || !['true','false'].includes(verifyFlag)) throw new Error('Missing trusted site token or invalid verification-only flag.');
if (process.env.GITHUB_EVENT_NAME === 'issue_comment') {
  // Verify the original GitHub event before even constructing an API
  // requester. Never evaluate or interpolate the comment as executable code.
  authorizeLedgerComment({
    repository, event: JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')),
    actorId: process.env.GITHUB_ACTOR_ID, prNumber: process.env.PUBLISHING_PR_NUMBER,
    verifyOnly: verifyFlag === 'true',
  });
}
function requester(repo, credential) {
  if (!credential) throw new Error('Missing trusted repository token.');
  return async (path, options = {}) => {
    const response = await fetch('https://api.github.com/repos/' + repo + path, {
      method: options.method || 'GET', redirect: 'error', signal: AbortSignal.timeout(Math.min(25000, options.timeoutMs ?? 25000)),
      headers: { accept: 'application/vnd.github+json', authorization: 'Bearer ' + credential, 'content-type': 'application/json', 'x-github-api-version': '2022-11-28', 'user-agent': 'wilbert-post-ledger' },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });
    if (!response.ok) throw Object.assign(new Error('GitHub request failed (HTTP ' + response.status + ').'), { status: response.status });
    return response.json();
  };
}
const fetchText = async (url, options = {}) => {
  const response = await fetch(url, {cache:'no-store',redirect:'error',signal:AbortSignal.timeout(Math.min(15000, options.timeoutMs ?? 15000)),headers:{'cache-control':'no-cache'}});
  if (!response.ok) throw new Error('Public verification HTTP ' + response.status);
  const limit = new URL(url).pathname === '/deployment.json' ? 65536 : 2097152;
  if (Number(response.headers.get('content-length')) > limit || !response.body) throw new Error('Public response exceeds verification bound or is missing.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let size = 0, text = '';
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > limit) throw new Error('Public response exceeds verification bound.');
      text += decoder.decode(value,{stream:true});
    }
  } finally { await reader.cancel().catch(() => {}); }
};
try {
  const result = await closePostLedger({
    repository, request: requester(repository, token),
    createLedgerRequest: () => requester(LEDGER_REPO, process.env.WILBERT_LEDGER_TOKEN),
    fetchText, prNumber: process.env.PUBLISHING_PR_NUMBER || '',
    pushBefore: process.env.LEDGER_PUSH_BEFORE || '', pushAfter: process.env.LEDGER_PUSH_AFTER || '',
    verifyOnly: verifyFlag === 'true', targetUrl: 'https://github.com/' + repository + '/actions/runs/' + process.env.GITHUB_RUN_ID,
    date: new Date().toISOString().slice(0,10), sleep: wait,
  });
  if (!result.ok) process.exitCode = 1;
  if (!result.results.length) console.log('No eligible merged Publisher PR in this push.');
} catch {
  console.error('Post ledger closeout could not prove the eligible PR set or record its status. Inspect and retry by explicit dispatch.');
  process.exitCode = 1;
}
