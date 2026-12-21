import { getSiteProfile } from '../siteProfiles.mjs';
import { LEDGER_CONTEXT, mergedManifest, verifyLivePost, reconcileLedger, LedgerStageError } from './postLedger.mjs';

const validSha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value) && !/^0{40}$/.test(value);
const validNumber = value => Number.isSafeInteger(value) && value > 0;
const isCandidate = (repository, pr) => pr?.merged === true && pr.base?.ref === 'main'
  && pr.base?.repo?.full_name === repository && pr.head?.repo?.full_name === repository
  && typeof pr.head.ref === 'string' && pr.head.ref.startsWith('publisher/');
const fail = () => { throw new Error('Unproven Publisher push/PR identity; recover using explicit workflow dispatch.'); };

async function assertAncestor(request, from, main) {
  if (!validSha(from) || !validSha(main)) fail();
  if (from === main) return;
  const c = await request('/compare/' + from + '...' + main);
  if (c?.status !== 'ahead' || c.behind_by !== 0 || !(c.ahead_by > 0)) fail();
}

// Never infer publication from a commit message or branch label alone. Bound
// work on a push, hydrate actual PRs, and admit only exact merge commits.
export async function resolveMergedPublisherPulls({ repository, request, prNumber = '', pushBefore = '', pushAfter = '' }) {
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
  const numbers = new Set();
  for (const sha of commits) {
    const associated = await request('/commits/' + sha + '/pulls?per_page=100');
    if (!Array.isArray(associated) || associated.length >= 100) fail();
    for (const pr of associated) {
      if (!validNumber(pr?.number)) fail();
      numbers.add(pr.number);
      if (numbers.size > 40) fail();
    }
  }
  const selected = [];
  const identities = new Set(), merges = new Set();
  for (const n of numbers) {
    const pr = await hydrate(n);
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
  verifyOnly = false, targetUrl, date, retries = 24, retryDelayMs = 12000, sleep, log = console.log }) {
  if (!Number.isSafeInteger(retries) || retries < 1 || retries > 24 || typeof verifyOnly !== 'boolean') throw new Error('Invalid closeout options.');
  const pulls = await resolveMergedPublisherPulls({ repository, request, prNumber, pushBefore, pushAfter });
  const results = [];
  for (const pull of pulls) {
    const { manifest } = mergedManifest(repository, pull);
    const status = (state, description) => request('/statuses/' + pull.merge_commit_sha, { method: 'POST', body: {
      state, context: LEDGER_CONTEXT, description, ...(targetUrl ? { target_url: targetUrl } : {}),
    } });
    if (!['Featured','Recent'].includes(manifest.status)) {
      await status('success', 'Non-public draft/placeholder; no published-ledger entry.');
      results.push({ pr: pull.number, outcome: 'SKIPPED_NON_PUBLIC' });
      continue;
    }
    await status('pending', 'Waiting for verified live post and ledger reconciliation.');
    try {
      let record;
      for (let i = 0; i < retries; i++) {
        try { record = await verifyLivePost({ repository, pull, request, fetchText, date }); break; }
        catch { if (i === retries - 1) throw new LedgerStageError('LIVE_NOT_VERIFIED', 'Production identity verification failed.'); await sleep(retryDelayMs); }
      }
      if (!record || record.skipped) throw new LedgerStageError('LIVE_NOT_VERIFIED', 'No verified public post record.');
      const result = await reconcileLedger(record, createLedgerRequest(), { verifyOnly });
      const id = String(result.id).padStart(3, '0');
      if (result.outcome === 'VERIFIED_ON_MAIN') {
        await status('success', 'Published-post ledger verified on Wilbert main; entry ' + id + '.');
      } else if (result.outcome === 'STAGED_AWAITING_PR_MERGE') {
        await status('pending', 'Staged on Wilbert ' + result.branch + '; entry ' + id + '. Open/merge PR, then rerun.');
      } else throw new Error('Unexpected ledger outcome.');
      results.push({ pr: pull.number, ...result });
      log('PR #' + pull.number + ': ' + result.outcome + ' entry ' + id);
    } catch (error) {
      const code = error instanceof LedgerStageError ? error.code : 'LEDGER_RECONCILE_FAILED';
      const description = code === 'LEDGER_BRANCH_DIVERGED' ? 'Ledger staging branch diverged; inspect before retrying.'
        : code === 'LEDGER_BRANCH_CONFLICT' ? 'Ledger staging branch conflict; inspect without overwriting.'
        : code === 'LEDGER_MAIN_NOT_VERIFIED' ? 'Verification only: canonical ledger entry not verified; no ledger writes.'
        : 'Post ledger closeout failed; inspect and rerun this workflow.';
      await status('failure', description);
      log('PR #' + pull.number + ': ' + code);
      results.push({ pr: pull.number, outcome: 'FAILED', code });
    }
  }
  return { ok: !results.some(r => r.outcome === 'FAILED'), results };
}
