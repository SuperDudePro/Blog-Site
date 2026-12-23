import { getSiteProfile } from '../siteProfiles.mjs';
import { LEDGER_CONTEXT, mergedManifest, verifyLivePost, reconcileLedger, LedgerStageError } from './postLedger.mjs';

const validSha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value) && !/^0{40}$/.test(value);
const validNumber = value => Number.isSafeInteger(value) && value > 0;
const isCandidate = (repository, pr) => pr?.merged === true && pr.base?.ref === 'main'
  && pr.base?.repo?.full_name === repository && pr.head?.repo?.full_name === repository
  && typeof pr.head.ref === 'string' && pr.head.ref.startsWith('publisher/');
const fail = () => { throw new Error('Unproven Publisher push/PR identity; recover using explicit workflow dispatch.'); };

// Only the repository owner may request recovery/verification through a
// newly created comment on the exact publication PR. The webhook and
// authenticated actor, not the comment text, establish authority. All other
// publication, ancestry, live-source and ledger checks remain downstream.
const OWNER_ID = 268275316;
const owner = user => user?.id === OWNER_ID && user?.login === 'SuperDudePro' && user?.type === 'User';
export function authorizeLedgerComment({ repository, event, actorId, prNumber, verifyOnly }) {
  const profile = getSiteProfile({ repository });
  const command = event?.comment?.body;
  const mode = command === '/publisher-ledger verify' ? true : command === '/publisher-ledger recover' ? false : null;
  const number = event?.issue?.number;
  if (profile.repository !== repository || event?.repository?.full_name !== repository
      || !owner(event.repository.owner) || event.action !== 'created'
      || !owner(event.sender) || !owner(event.comment?.user)
      || String(actorId) !== String(OWNER_ID) || event.comment?.author_association !== 'OWNER'
      || !event.issue?.pull_request || event.issue.state !== 'closed'
      || !validNumber(number) || String(prNumber) !== String(number)
      || mode === null || verifyOnly !== mode) {
    throw new Error('Unauthorized Publisher ledger comment; no closeout executed.');
  }
  return {prNumber: String(number), verifyOnly: mode};
}



async function assertAncestor(request, from, main) {
  if (!validSha(from) || !validSha(main)) fail();
  if (from === main) return;
  const c = await request('/compare/' + from + '...' + main);
  if (c?.status !== 'ahead' || c.behind_by !== 0 || !(c.ahead_by > 0)) fail();
}

// Never infer publication from a commit message or branch label alone. Bound
// work on a push, hydrate actual PRs, and admit only exact merge commits.
export async function resolveMergedPublisherPulls({ repository, request, prNumber = '', pushBefore = '', pushAfter = '', sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const profile = getSiteProfile({ repository });
  if (profile.repository !== repository) fail();
  const ref = await request('/git/ref/heads/main');
  const main = ref?.object?.sha;
  if (ref?.ref !== 'refs/heads/main' || ref.object?.type !== 'commit' || !validSha(main)) fail();
  const hydrate = async n => {
    if (!validNumber(n)) fail();
    const pr = await request('/pulls/' + n);
    if (pr?.number !== n) fail();
    return pr;
  };
  if (prNumber !== '') {
    if (pushBefore || pushAfter || !/^[1-9][0-9]*$/.test(String(prNumber))) fail();
    const pr = await hydrate(Number(prNumber));
    if (!isCandidate(repository, pr)) fail();
    mergedManifest(repository, pr);
    await assertAncestor(request, pr.merge_commit_sha, main);
    return [pr];
  }
  if (!validSha(pushBefore) || !validSha(pushAfter)) fail();
  await assertAncestor(request, pushAfter, main);
  if (pushBefore === pushAfter) return [];
  const c = await request('/compare/' + pushBefore + '...' + pushAfter);
  if (c?.status !== 'ahead' || c.behind_by !== 0 || c.ahead_by !== c.total_commits
      || c.ahead_by < 1 || c.ahead_by > 20 || !Array.isArray(c.commits) || c.commits.length !== c.ahead_by) fail();
  const commits = new Set(c.commits.map(x => x?.sha));
  if (commits.size !== c.ahead_by || !commits.has(pushAfter) || [...commits].some(x => !validSha(x))) fail();
  // Compare's file list is capped at 300. A missing or full list cannot
  // establish that a post-bearing push is safe to skip.
  if (!Array.isArray(c.files) || c.files.length >= 300
      || c.files.some(f => typeof f?.filename !== 'string'
        || (f.previous_filename !== undefined && f.previous_filename !== null && typeof f.previous_filename !== 'string'))) fail();
  const touchesPosts = c.files.some(f => [f.filename, f.previous_filename].some(p => p?.startsWith('src/content/posts/')));
  const hinted = new Set(c.commits.filter(x => (Array.isArray(x.parents) && x.parents.length > 1)
    || /(?:^Merge pull request #[0-9]+|\(#[0-9]+\))/m.test(x.commit?.message || '')).map(x => x.sha));
  const guarded = touchesPosts ? commits : hinted;
  const guard = guarded.size > 0;
  const exactMerge = sha => sha === pushAfter || hinted.has(sha);
  const proves = (sha, pr) => pr?.merged === true && pr.base?.ref === 'main' && pr.base?.repo?.full_name === repository
    && commits.has(pr.merge_commit_sha) && (!exactMerge(sha) || pr.merge_commit_sha === sha);
  const associations = new Map([...commits].map(sha => [sha, new Set()]));
  const numbers = new Set(), hydrated = new Map();
  let complete = false;
  for (let pass = 0; pass < (guard ? 3 : 1); pass++) {
    if (pass) await sleep(3000);
    // Retry each unresolved commit, not just an entirely empty batch.
    // A returned unrelated PR is not proof of a merge in this push.
    for (const sha of commits) {
      const seen = associations.get(sha);
      const proved = () => [...seen].some(n => proves(sha, hydrated.get(n)));
      if (pass && (!guarded.has(sha) || proved())) continue;
      const associated = await request('/commits/' + sha + '/pulls?per_page=100');
      if (!Array.isArray(associated) || associated.length >= 100) fail();
      for (const pr of associated) {
        if (!validNumber(pr?.number)) fail();
        numbers.add(pr.number); seen.add(pr.number);
        if (numbers.size > 40) fail();
      }
      for (const n of seen) if (!hydrated.has(n) || hydrated.get(n)?.merged !== true) hydrated.set(n, await hydrate(n));
    }
    complete = [...guarded].every(sha => [...associations.get(sha)].some(n => proves(sha, hydrated.get(n))));
    if (complete || !guard) break;
  }
  // Direct/mixed changes or unresolved association lag are deliberately held
  // for explicit PR-number recovery. Commit text and paths are guards only.
  if (guard && !complete) fail();
  const selected = [];
  const identities = new Set(), merges = new Set();
  for (const n of numbers) {
    const pr = hydrated.get(n);
    if (!isCandidate(repository, pr) || !commits.has(pr.merge_commit_sha)) continue;
    const { manifest } = mergedManifest(repository, pr);
    if (identities.has(manifest.slug) || merges.has(pr.merge_commit_sha)) fail();
    identities.add(manifest.slug); merges.add(pr.merge_commit_sha);
    selected.push(pr);
    if (selected.length > 5) fail();
  }
  return selected.sort((a,b) => Date.parse(a.merged_at)-Date.parse(b.merged_at) || a.number-b.number);
}

export async function closePostLedger({ repository, request, createLedgerRequest, fetchText, prNumber, pushBefore, pushAfter,
  verifyOnly = false, targetUrl, date, retries = 24, retryDelayMs = 12000,
  maxElapsedMs = 540000, now = () => performance.now(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), log = console.log }) {
  if (!Number.isSafeInteger(retries) || retries < 1 || retries > 24 || typeof verifyOnly !== 'boolean'
      || !Number.isSafeInteger(maxElapsedMs) || maxElapsedMs < 1 || maxElapsedMs > 540000
      || !Number.isSafeInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 12000) throw new Error('Invalid closeout options.');
  // One deadline for resolver, public verification and all Git object/ref
  // work, not a new retry budget per PR. The actual I/O adapter enforces the
  // remaining timeout (including the response body). Do not abandon in-flight
  // mutations using Promise.race.
  const deadline = now() + maxElapsedMs;
  const remaining = () => {
    const ms = Math.floor(deadline - now());
    if (!(ms > 0)) throw new LedgerStageError('LEDGER_BATCH_DEADLINE', 'Closeout batch deadline reached; retry by explicit dispatch.');
    return ms;
  };
  const bounded = fn => async (path, options = {}) => {
    const value = await fn(path, {...options, timeoutMs: remaining()});
    remaining();
    return value;
  };
  const boundedSleep = async ms => {
    if (ms >= remaining()) throw new LedgerStageError('LEDGER_BATCH_DEADLINE', 'Closeout retry budget exhausted.');
    await sleep(ms);
    remaining();
  };
  const siteRequest = bounded(request);
  const pulls = await resolveMergedPublisherPulls({ repository, request: siteRequest, prNumber, pushBefore, pushAfter, sleep: boundedSleep });
  const results = [];
  for (const pull of pulls) {
    const { manifest } = mergedManifest(repository, pull);
    // Terminal statuses have their own short budget even if the work deadline
    // elapsed. Only sanitized descriptions and codes are emitted.
    const status = (state, description) => request('/statuses/' + pull.merge_commit_sha, { method: 'POST', timeoutMs: 12000, body: {
      state, context: LEDGER_CONTEXT, description: String(description).slice(0, 140), ...(targetUrl ? { target_url: targetUrl } : {}),
    } });
    try {
      if (!['Featured','Recent'].includes(manifest.status)) {
        await status('success', 'Non-public draft/placeholder; no published-ledger entry.');
        results.push({ pr: pull.number, outcome: 'SKIPPED_NON_PUBLIC' });
        continue;
      }
      remaining();
      await status('pending', 'Waiting for verified live post and ledger reconciliation.');
      let record;
      for (let i = 0; i < retries; i++) {
        remaining();
        try { record = await verifyLivePost({ repository, pull, request: siteRequest, fetchText: bounded(fetchText), date }); break; }
        catch (error) {
          if (error instanceof LedgerStageError && error.code === 'LEDGER_BATCH_DEADLINE') throw error;
          remaining();
          if (i === retries - 1) throw new LedgerStageError('LIVE_NOT_VERIFIED', 'Production identity verification failed.');
          await boundedSleep(retryDelayMs);
        }
      }
      if (!record || record.skipped) throw new LedgerStageError('LIVE_NOT_VERIFIED', 'No verified public post record.');
      remaining();
      const result = await reconcileLedger(record, bounded(createLedgerRequest()), { verifyOnly });
      const id = String(result.id).padStart(3, '0');
      if (result.outcome === 'VERIFIED_ON_MAIN') {
        await status('success', 'Published-post ledger verified on Wilbert main; entry ' + id + '.');
      } else if (result.outcome === 'STAGED_AWAITING_PR_MERGE') {
        await status('pending', 'Staged on Wilbert ' + result.branch + '; entry ' + id + '.');
      } else throw new Error('Unexpected ledger outcome.');
      results.push({ pr: pull.number, ...result });
      log('PR #' + pull.number + ': ' + result.outcome + ' entry ' + id);
      if (result.staged) log('LEDGER_STAGE_RECEIPT ' + JSON.stringify({
        pr: pull.number, id: result.id, branch: result.branch, base: result.baseCommit,
        commit: result.commit, blob: result.blob,
      }));
    } catch (error) {
      const code = error instanceof LedgerStageError ? error.code : 'LEDGER_RECONCILE_FAILED';
      const description = code === 'LEDGER_BRANCH_DIVERGED' ? 'Ledger staging branch diverged; inspect before retrying.'
        : code === 'LEDGER_BRANCH_CONFLICT' ? 'Ledger staging branch conflict; inspect without overwriting.'
        : code === 'LEDGER_MAIN_NOT_VERIFIED' ? 'Verification only: canonical ledger entry not verified; no ledger writes.'
        : code === 'LEDGER_BATCH_DEADLINE' ? 'Ledger batch deadline reached; retry by explicit workflow dispatch.'
        : 'Post ledger closeout failed; inspect and rerun this workflow.';
      let statusRecorded = false;
      try { await status('failure', description); statusRecorded = true; }
      catch { log('PR #' + pull.number + ': LEDGER_STATUS_WRITE_FAILED; inspect and dispatch explicitly.'); }
      log('PR #' + pull.number + ': ' + code);
      results.push({ pr: pull.number, outcome: 'FAILED', code, statusRecorded });
    }
  }
  return { ok: !results.some(r => r.outcome === 'FAILED'), results };
}
