import { getSiteProfile } from '../siteProfiles.mjs';
import { validateManifest } from './validation.mjs';
import { parseDirectManifest } from './directHandoff.mjs';
import { jobFromPullRequest } from './publishingJobs.mjs';
import { extractField } from '../src/packageManifest.js';
import { deployedCommitIsReady, inspectPublishedHtml } from './publishStatus.mjs';

export const LEDGER_REPO = 'SuperDudePro/Wilbert';
export const LEDGER_PATH = '14_Writing_Communications/blog_post_tracker.md';
export const LEDGER_CONTEXT = 'Wilbert post ledger';
const SHA = /^[a-f0-9]{40}$/i;
const placeholder = '## Placeholder / Not Social-Ready';
const indexHeader = '## Current Social-Ready Index';
const clean = value => String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
const scalar = value => clean(value).replace(/</g, '&lt;').replace(/>/g, '&gt;');
const oneLine = (value, max = 1500) => {
  const s = scalar(value);
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  return cut.slice(0, cut.lastIndexOf(' ') > max / 2 ? cut.lastIndexOf(' ') : cut.length) + '…';
};
const siteName = profile => {
  if (profile.id === 'our-old-dad') return 'OurOldDad';
  if (profile.id === 'lifeeducation') return 'LifeEducation';
  throw new Error('Unsupported ledger site profile.');
};
const exactSite = value => clean(value).replace(/\s/g, '').toLowerCase();
const field = (block, label) => block.match(new RegExp('^- ' + label + ': (.*)$', 'm'))?.[1] || '';
const slugOf = block => field(block, 'Slug').replace(/^\x60|\x60$/g, '');
const sections = source => [...source.matchAll(/<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/gi)].map(m => plain(m[1])).filter(Boolean);
function plain(value) {
  return clean(String(value || '').replace(/<[^>]*>/g, '').replace(/&(?:apos|#39);/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&mdash;/g, '—').replace(/&ndash;/g, '–').replace(/\{\s*["']([^"']*)["']\s*\}/g, '$1'));
}
function fallbackEditorial(source, manifest) {
  const paragraphs = [...source.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map(m => plain(m[1])).filter(p => p.length >= 35 && !/\$\{|[{}]/.test(p));
  const hooks = [manifest.title, ...sections(source).slice(0, 3), manifest.excerpt];
  return {
    synopsis: oneLine('Source-derived extract: ' + (paragraphs.slice(0, 2).join(' ') || manifest.excerpt), 700),
    socialHooks: oneLine('Source-derived hooks: ' + [...new Set(hooks)].join('; '), 700),
  };
}

function blockEntries(source) {
  const start = source.indexOf(indexHeader);
  const end = source.indexOf(placeholder, start);
  if (start < 0 || end < 0 || source.indexOf(indexHeader, start + indexHeader.length) >= 0) {
    throw new Error('Canonical tracker structure is not recognized.');
  }
  const body = source.slice(start, end);
  const matches = [...body.matchAll(/^### (\d{3,}) — (.+)$/gm)];
  if (!matches.length) throw new Error('Canonical tracker has no numbered entries.');
  const entries = matches.map((m, i) => {
    const a = start + m.index;
    const b = i + 1 < matches.length ? start + matches[i + 1].index : end;
    const block = source.slice(a, b);
    return { id: Number(m[1]), a, b, block, site: exactSite(field(block, 'Site')), slug: slugOf(block), title: m[2] };
  });
  if (new Set(entries.map(x => x.id)).size !== entries.length) throw new Error('Duplicate tracker numbers; refusing write.');
  if (entries.some(x => !['ourolddad', 'lifeeducation'].includes(x.site) || !x.slug)) throw new Error('Tracker entry identity is incomplete; refusing write.');
  const keys = entries.map(x => x.site + '/' + x.slug);
  if (new Set(keys).size !== keys.length) throw new Error('Duplicate tracker post identity; refusing write.');
  return { entries, end };
}

function putField(block, labels, name, value) {
  const pattern = new RegExp('^- (?:' + labels + '):[^\\n]*$', 'm');
  const line = '- ' + name + ': ' + value;
  return pattern.test(block) ? block.replace(pattern, () => line) : block.trimEnd() + '\n' + line + '\n\n';
}

function updateCount(source, date) {
  const { entries } = blockEntries(source);
  const legacy = entries.filter(e => /Legacy\s*\/\s*unverified/i.test(field(e.block, 'Status'))).length;
  const ood = entries.filter(e => e.site === 'ourolddad' && !/Legacy\s*\/\s*unverified/i.test(field(e.block, 'Status'))).length;
  const life = entries.filter(e => e.site === 'lifeeducation' && !/Legacy\s*\/\s*unverified/i.test(field(e.block, 'Status'))).length;
  const count = '## Inventory Count Checkpoint — ' + date + '\n\n- **' + entries.length + ' numbered tracker entries:** ' + ood + ' Our Old Dad, ' + life + ' LifeEducation and ' + legacy + ' retained legacy/unverified. This is the indexed inventory, not an independent recount of all live URLs. Draft/Coming Soon placeholders are excluded.\n\n';
  const pattern = /^## Inventory Count Checkpoint[^\n]*\n[\s\S]*?(?=^## |\s*$)/m;
  // Use the next top-level heading, not a paragraph break, as the boundary.
  const start = source.indexOf('## Inventory Count Checkpoint');
  if (start < 0 || !pattern.test(source)) throw new Error('Tracker count checkpoint is missing.');
  const rest = source.slice(start + 3);
  const next = rest.search(/^## /m);
  if (next < 0) throw new Error('Tracker checkpoint boundary is missing.');
  let out = source.slice(0, start) + count + source.slice(start + 3 + next);
  // Keep the category summary derived from the same existing records.
  if (/^- Published Junk Drawer entries:/m.test(out)) {
    const junk = entries.filter(e => e.site === 'ourolddad' && /\bformat: junk-drawer\b/i.test(e.block));
    const titles = junk.map(e => '**' + String(e.id).padStart(3, '0') + ' — ' + e.title + '**').join(', ');
    out = out.replace(/^- Published Junk Drawer entries:[^\n]*$/m, () => '- Published Junk Drawer entries: ' + (titles || 'none recorded') + '. These use the diary section and junk-drawer format.');
  }
  return out;
}

export function upsertLedger(source, record) {
  const { manifest, profile, sourceText, mergeCommit, prNumber, mergedAt, date } = record;
  const original = String(source || '').replace(/\r\n/g, '\n');
  const { entries, end } = blockEntries(original);
  const site = siteName(profile);
  const existing = entries.find(e => e.site === exactSite(site) && e.slug === manifest.slug);
  const previousEvidence = existing && field(existing.block, 'Publisher verification');
  const priorDate = previousEvidence?.match(/merged at ([0-9TZ:.-]+);/)?.[1];
  if (priorDate && Date.parse(priorDate) > Date.parse(mergedAt)) return { content: source, changed: false, id: existing.id, reason: 'newer entry already verified' };
  const id = existing?.id ?? Math.max(...entries.map(e => e.id)) + 1;
  const heading = '### ' + String(id).padStart(3, '0') + ' — ' + oneLine(manifest.title, 300);
  const metadataFile = profile.sourceFiles[0];
  const evidence = 'PR #' + prNumber + '; merged at ' + mergedAt + '; merge ' + mergeCommit + '; verified live canonical route and deployed source identity.';
  const fallback = fallbackEditorial(sourceText, manifest);
  const tracker = manifest.tracker && typeof manifest.tracker === 'object' ? manifest.tracker : {};
  const synopsis = typeof tracker.synopsis === 'string' && tracker.synopsis.trim() ? oneLine(tracker.synopsis) : fallback.synopsis;
  const hooks = Array.isArray(tracker.socialHooks) ? tracker.socialHooks.filter(x => typeof x === 'string').map(x => clean(x)).filter(Boolean).join('; ') : tracker.socialHooks;
  const social = typeof hooks === 'string' && hooks.trim() ? oneLine(hooks) : fallback.socialHooks;
  // Only source-authoritative fields and this writer's own verification lines
  // are replaced; retain hand-authored synopsis, hooks, categories and history.
  let block = existing ? existing.block.replace(/^### [^\n]+/, () => heading) : heading + '\n\n';
  const sourceSection = (manifest.section || manifest.topic) + (manifest.format ? '; format: ' + manifest.format : '');
  const existingSection = existing && (field(block, 'Section/topic') || field(block, 'Section/topic (current site)'));
  // Curated series labels belong to Writing & Communications, not the source
  // section enum. Preserve that enrichment when the source category agrees.
  const section = existingSection && (existingSection === sourceSection || existingSection.startsWith(sourceSection + ' /') || existingSection.startsWith(sourceSection + ' (')) ? existingSection : sourceSection;
  const values = [
    ['Site', 'Site', site],
    ['Status', 'Status', manifest.status + '; live publication verified'],
    ['Publish date(?: \\([^\\n]*\\))?', 'Publish date', manifest.publishedAt],
    ['Section/topic(?: \\([^\\n]*\\))?', 'Section/topic', oneLine(section)],
    ['Slug', 'Slug', '\x60' + manifest.slug + '\x60'],
    ['(?:Intended )?(?:canonical )?URL', 'URL', manifest.canonicalUrl],
    ['Source', 'Source', '\x60' + profile.repository + '/' + manifest.destinationPath + metadataFile + '\x60 (merged source)'],
    ['Excerpt', 'Excerpt', oneLine(manifest.excerpt)],
    ['Publisher image roles', 'Publisher image roles', manifest.images.map(x => x.role).join(', ')],
    ['Publisher verification', 'Publisher verification', evidence],
  ];
  if (!existing || !field(block, 'Synopsis')) values.push(['Synopsis', 'Synopsis', synopsis]);
  if (!existing || !field(block, 'Social angles/hooks')) values.push(['Social angles/hooks', 'Social angles/hooks', social]);
  if (manifest.format === 'junk-drawer' && !field(block, 'Editorial category')) values.push(['Editorial category', 'Editorial category', 'The Junk Drawer']);
  for (const [labels, name, value] of values) block = putField(block, labels, name, value);
  block = block.trimEnd() + '\n\n';
  const next = existing ? original.slice(0, existing.a) + block + original.slice(existing.b) : original.slice(0, end) + block + original.slice(end);
  if (next === original) return { content: source, changed: false, id };
  let result = updateCount(next, date);
  const version = result.match(/^Version: (\d+)\.(\d+)$/m);
  if (!version || !/^Last Updated: \d{4}-\d{2}-\d{2}$/m.test(result)) throw new Error('Tracker version header is not recognized.');
  const bumped = version[1] + '.' + (Number(version[2]) + 1);
  result = result.replace(/^Version: \d+\.\d+$/m, 'Version: ' + bumped)
    .replace(/^Last Updated: \d{4}-\d{2}-\d{2}$/m, 'Last Updated: ' + date);
  if (!/^## Change Log$/m.test(result)) throw new Error('Tracker changelog is missing.');
  result = result.replace(/^## Change Log$/m, '## Change Log\n- ' + date + ': v' + bumped + ' Publisher reconciled ' + site + ' entry ' + String(id).padStart(3, '0') + ' from verified PR #' + prNumber + '.');
  return { content: result, changed: true, id };
}

export function ledgerStatusFromStatuses(statuses) {
  const status = (Array.isArray(statuses) ? statuses : []).find(s => s.context === LEDGER_CONTEXT && s.creator?.login === 'github-actions[bot]' && s.creator?.type === 'Bot');
  const desc = String(status?.description || '').trim();
  if (!status) return { state: 'pending', code: 'LEDGER_WAITING', error: 'Waiting for automatic posts-ledger reconciliation.' };
  if (status.state === 'success') {
    if (desc === 'Non-public draft/placeholder; no published-ledger entry.') return { state: 'success', code: 'LEDGER_SKIPPED_NON_PUBLIC', skipped: true };
    if (/^Published-post ledger verified on Wilbert main; entry \d{3,}\.$/.test(desc)) return { state: 'success', code: 'LEDGER_VERIFIED_ON_MAIN' };
    // Backward-compatible actual success description emitted by the released old engine.
    if (/^Published-post ledger verified; entry \d{3,}\.$/.test(desc)) return { state: 'success', code: 'LEDGER_LEGACY_VERIFIED' };
    return { state: 'pending', code: 'LEDGER_UNRECOGNIZED_STATUS', error: 'Ledger success receipt was not recognized; verify or rerun closeout.' };
  }
  if (status.state === 'failure' || status.state === 'error') {
    const code = desc.startsWith('Ledger staging branch diverged') ? 'LEDGER_BRANCH_DIVERGED'
      : desc.startsWith('Ledger staging branch conflict') ? 'LEDGER_BRANCH_CONFLICT' : 'LEDGER_RECONCILE_FAILED';
    return { state: 'failed', code, error: desc || 'The post is live, but ledger reconciliation failed. Rerun the Post ledger closeout workflow.' };
  }
  if (status.state === 'pending' && desc.startsWith('Staged on Wilbert publisher-ledger/reconcile-')) {
    return { state: 'pending', code: 'LEDGER_STAGED_AWAITING_MERGE', error: desc };
  }
  return { state: 'pending', code: 'LEDGER_RUNNING', error: 'Posts-ledger reconciliation is running.' };
}

export function mergedManifest(repository, pull) {
  const profile = getSiteProfile({ repository });
  const job = jobFromPullRequest(repository, pull);
  if (!job || pull.merged !== true || !pull.merged_at || pull.base?.ref !== 'main' || pull.base?.repo?.full_name !== repository || !Number.isFinite(Date.parse(pull.merged_at)) || !Number.isSafeInteger(pull.number) || pull.number < 1 || !SHA.test(pull.merge_commit_sha || '')) {
    throw new Error('Only a merged same-repository main Publisher PR can reconcile the ledger.');
  }
  const manifest = validateManifest(parseDirectManifest(pull.body));
  if (manifest.repository !== repository || manifest.targetSite !== profile.targetSite || pull.head?.ref !== 'publisher/' + manifest.slug ||
    job.manifest.slug !== manifest.slug || job.manifest.title !== manifest.title || job.manifest.destinationPath !== manifest.destinationPath ||
    job.manifest.canonicalUrl !== manifest.canonicalUrl || job.manifest.targetSite !== manifest.targetSite) throw new Error('Publishing identity does not match the merged manifest.');
  return { profile, manifest };
}

function decodeFile(file) {
  if (!file || file.type !== 'file' || file.encoding !== 'base64' || !SHA.test(file.sha || '') || typeof file.content !== 'string') throw new Error('GitHub did not return a readable source file.');
  return Buffer.from(file.content, 'base64').toString('utf8');
}
function folderIdentity(items) {
  if (!Array.isArray(items) || !items.length || items.some(x => !SHA.test(x.sha || '') || !x.name)) throw new Error('Could not establish merged folder identity.');
  return JSON.stringify(items.map(x => [x.name, x.type, x.sha]).sort((a,b) => a[0].localeCompare(b[0])));
}

export async function verifyLivePost({ repository, pull, request, fetchText, date }) {
  const { profile, manifest } = mergedManifest(repository, pull);
  if (!['Recent', 'Featured'].includes(manifest.status)) return { skipped: true };
  const mergeCommit = pull.merge_commit_sha;
  const markerUrl = new URL('/deployment.json', manifest.canonicalUrl);
  markerUrl.searchParams.set('publisher_verify', mergeCommit);
  const marker = JSON.parse(await fetchText(markerUrl.href));
  const deployed = marker.commit;
  let comparison = null;
  if (SHA.test(deployed || '') && deployed !== mergeCommit) comparison = (await request('/compare/' + mergeCommit + '...' + deployed)).status;
  if (!deployedCommitIsReady(mergeCommit, deployed, comparison)) throw new Error('Merged post has not reached production.');
  const folder = '/contents/' + manifest.destinationPath.replace(/\/$/, '');
  const mergedFolder = await request(folder + '?ref=' + mergeCommit);
  if (deployed !== mergeCommit && folderIdentity(mergedFolder) !== folderIdentity(await request(folder + '?ref=' + deployed))) {
    throw new Error('Deployed post folder differs from the merged post; refusing stale metadata.');
  }
  const identity = folderIdentity(mergedFolder);
  if (!SHA.test(pull.head?.sha || '') || identity !== folderIdentity(await request(folder + '?ref=' + pull.head.sha))) throw new Error('Merged post folder differs from the reviewed publishing head.');
  const sourceFiles = await Promise.all(profile.sourceFiles.map(name => request(folder + '/' + name + '?ref=' + deployed)));
  const meta = decodeFile(sourceFiles[0]);
  for (const key of profile.metadataFields) if (extractField(meta, key) !== String(manifest[key] ?? '')) throw new Error('Merged source metadata differs from manifest: ' + key);
  if (extractField(meta, 'format') !== (manifest.format || '')) throw new Error('Merged source format differs from manifest.');
  const route = new URL(manifest.canonicalUrl);
  route.searchParams.set('publisher_verify', mergeCommit);
  const html = await fetchText(route.href);
  const inspection = inspectPublishedHtml(html, manifest.canonicalUrl, manifest.title);
  if (!inspection.ok || !/<article\b[^>]*data-static-post(?:[\s=>])/i.test(html)) throw new Error('Production article identity is not verified.');
  // A production alias change between marker and article must not certify the wrong revision.
  if (JSON.parse(await fetchText(markerUrl.href)).commit !== deployed) throw new Error('Production deployment changed during verification.');
  return { repository, profile, manifest, sourceText: sourceFiles.map(decodeFile).join('\n'), mergeCommit, prNumber: pull.number, mergedAt: pull.merged_at, date };
}

export class LedgerStageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LedgerStageError';
    this.code = code;
  }
}

const stageError = (code, message) => new LedgerStageError(code, message);
const validSha = value => typeof value === 'string' && SHA.test(value) && !/^0{40}$/.test(value);
const ledgerEndpoint = '/contents/' + LEDGER_PATH;
const refPath = branch => '/git/ref/heads/' + branch;
const pinnedFile = (request, commit) => request(ledgerEndpoint + '?ref=' + commit);

export function ledgerBranchName(record) {
  const profile = getSiteProfile(record?.manifest);
  if (record?.profile?.id !== profile.id || record.profile.repository !== profile.repository
      || !Number.isSafeInteger(record.prNumber) || record.prNumber < 1
      || !validSha(record.mergeCommit) || !Number.isFinite(Date.parse(record.mergedAt))) {
    throw stageError('LEDGER_INVALID_IDENTITY', 'Cannot derive ledger branch without verified site and PR identity.');
  }
  return 'publisher-ledger/reconcile-' + exactSite(siteName(profile)) + '-pr-' + record.prNumber;
}

function verifiedEntry(text, record, { exact = false, expectedId } = {}) {
  const entry = blockEntries(text).entries.find(e => e.site === exactSite(siteName(record.profile)) && e.slug === record.manifest.slug);
  if (!entry || (expectedId !== undefined && entry.id !== expectedId)) return null;
  if (!/^(?:Featured|Recent); live publication verified$/.test(field(entry.block, 'Status'))) return null;
  const evidence = field(entry.block, 'Publisher verification');
  const match = evidence.match(/^PR #([1-9]\d*); merged at (\S+); merge ([0-9a-f]{40}); verified live canonical route and deployed source identity\.$/i);
  if (!match || !Number.isFinite(Date.parse(match[2]))) return null;
  const same = Number(match[1]) === record.prNumber && Date.parse(match[2]) === Date.parse(record.mergedAt)
    && match[3].toLowerCase() === record.mergeCommit.toLowerCase();
  return same || (!exact && Date.parse(match[2]) > Date.parse(record.mergedAt)) ? entry : null;
}

async function readHead(request, branch, optional = false) {
  let data;
  try { data = await request(refPath(branch)); }
  catch (error) { if (optional && error?.status === 404) return null; throw error; }
  if (data?.ref !== 'refs/heads/' + branch || data?.object?.type !== 'commit' || !validSha(data.object.sha)) {
    throw stageError('LEDGER_REF_INVALID', 'Invalid exact ledger branch reference.');
  }
  return data.object.sha;
}

async function readCommit(request, commit) {
  const data = await request('/git/commits/' + commit);
  if (data?.sha !== commit || !validSha(data.tree?.sha) || !Array.isArray(data.parents) || data.parents.some(p => !validSha(p?.sha))) {
    throw stageError('LEDGER_COMMIT_INVALID', 'Invalid ledger commit evidence.');
  }
  return data;
}

// Inspect the base tree lexically; never replace a symlink, executable or
// other non-document entry. Non-recursive tree calls avoid truncated scans.
async function assertLedgerBlob(request, rootTree, expectedBlob) {
  let treeSha = rootTree;
  const parts = LEDGER_PATH.split('/');
  for (let i = 0; i < parts.length; i++) {
    const tree = await request('/git/trees/' + treeSha);
    if (tree?.sha !== treeSha || tree.truncated !== false || !Array.isArray(tree.tree)) {
      throw stageError('LEDGER_TREE_INVALID', 'Incomplete ledger tree evidence.');
    }
    const entries = tree.tree.filter(e => e.path === parts[i]);
    const entry = entries[0];
    const last = i === parts.length - 1;
    if (entries.length !== 1 || !validSha(entry?.sha)
        || (last ? entry.type !== 'blob' || entry.mode !== '100644' : entry.type !== 'tree' || entry.mode !== '040000')) {
      throw stageError('LEDGER_TREE_INVALID', 'Ledger is not a regular canonical document.');
    }
    if (last && entry.sha !== expectedBlob) throw stageError('LEDGER_TREE_INVALID', 'Ledger tree and file blob do not agree.');
    treeSha = entry.sha;
  }
}

// A stage must be one immutable child of pinned main with exactly the one
// intended document changed. File equality alone cannot rule out foreign edits.
async function verifyStagedCommit(request, base, stage, desired, record, expectedTree) {
  const commit = await readCommit(request, stage);
  if (commit.parents.length !== 1 || commit.parents[0].sha !== base) {
    throw stageError('LEDGER_BRANCH_DIVERGED', 'Staging branch is not based on current Wilbert main; inspect before retrying.');
  }
  if (expectedTree && commit.tree.sha !== expectedTree) throw stageError('LEDGER_READBACK_MISMATCH', 'Stage commit tree differs from created tree.');
  const comparison = await request('/compare/' + base + '...' + stage);
  const files = comparison?.files;
  if (comparison?.status !== 'ahead' || comparison.ahead_by !== 1 || comparison.behind_by !== 0
      || comparison.total_commits !== 1 || !Array.isArray(files) || files.length !== 1
      || files[0]?.filename !== LEDGER_PATH || files[0]?.status !== 'modified' || files[0].previous_filename) {
    throw stageError('LEDGER_BRANCH_CONFLICT', 'Staging branch changes more than the intended ledger document.');
  }
  const file = await pinnedFile(request, stage);
  const text = decodeFile(file);
  if (text !== desired.content || !verifiedEntry(text, record, { exact: true, expectedId: desired.id })) {
    throw stageError('LEDGER_BRANCH_CONFLICT', 'Staging branch differs from the deterministic ledger output; inspect without overwriting.');
  }
  await assertLedgerBlob(request, commit.tree.sha, file.sha);
  return file.sha;
}

function stableRecord(record, mainText) {
  // A retry tomorrow must not differ solely because the clock changed.
  // Preserve an already later canonical Last Updated date.
  const mainDate = mainText.match(/^Last Updated: (\d{4}-\d{2}-\d{2})$/m)?.[1];
  const mergedDate = new Date(record.mergedAt).toISOString().slice(0, 10);
  if (!mainDate || !Number.isFinite(Date.parse(mainDate)) || new Date(mainDate + 'T00:00:00Z').toISOString().slice(0, 10) !== mainDate) throw stageError('LEDGER_MAIN_VERIFY_FAILED', 'Canonical tracker date is missing or invalid.');
  return { ...record, date: mainDate > mergedDate ? mainDate : mergedDate };
}

export async function reconcileLedger(record, request, { attempts = 3, verifyOnly = false } = {}) {
  const originalBranch = ledgerBranchName(record);
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 10) throw new Error('Invalid bounded ledger retry count.');
  for (let attempt = 0; attempt < attempts; attempt++) {
    const mainCommit = await readHead(request, 'main');
    const mainFile = await pinnedFile(request, mainCommit);
    const mainText = decodeFile(mainFile);

    // A trusted canonical receipt takes precedence over derived metadata;
    // human edits after a verified merge do not cause a rewrite.
    const certified = verifiedEntry(mainText, record);
    if (certified) {
      const base = await readCommit(request, mainCommit);
      await assertLedgerBlob(request, base.tree.sha, mainFile.sha);
      if (await readHead(request, 'main') !== mainCommit) continue;
      return { outcome: 'VERIFIED_ON_MAIN', changed: false, staged: false, id: certified.id, mainCommit };
    }

    if (verifyOnly) throw stageError('LEDGER_MAIN_NOT_VERIFIED', 'Canonical entry not verified; verification-only run made no ledger writes.');

    const current = blockEntries(mainText).entries.find(e => e.site === exactSite(siteName(record.profile)) && e.slug === record.manifest.slug);
    const currentEvidence = current && field(current.block, 'Publisher verification');
    const previousDate = currentEvidence?.match(/merged at ([0-9TZ:.-]+);/)?.[1];
    if (previousDate && Date.parse(previousDate) >= Date.parse(record.mergedAt)) {
      throw stageError('LEDGER_MAIN_VERIFY_FAILED', 'Existing same/newer ledger receipt is inconsistent; inspect canonical main before staging.');
    }
    const desired = upsertLedger(mainText, stableRecord(record, mainText));
    if (!desired.changed) throw stageError('LEDGER_MAIN_VERIFY_FAILED', 'Main entry unchanged without a verified receipt.');
    // A stale original ref is immutable. Prove that it was a genuine
    // deterministic stage on an ancestor, and that no one changed this
    // publication's canonical entry in the meantime. Then use an exact-base
    // ref for recovery; the document guard independently binds it to main.
    let branch = originalBranch;
    let existing = await readHead(request, branch, true);
    if (existing && existing !== mainCommit) {
      const original = await readCommit(request, existing);
      if (original.parents.length !== 1) {
        throw stageError('LEDGER_BRANCH_CONFLICT', 'Original staging commit is not a single-parent commit.');
      }
      const parent = original.parents[0].sha;
      if (parent !== mainCommit) {
        const ancestry = await request('/compare/' + parent + '...' + mainCommit);
        if (ancestry?.status !== 'ahead' || ancestry.behind_by !== 0 || !Number.isSafeInteger(ancestry.ahead_by) || ancestry.ahead_by < 1) {
          throw stageError('LEDGER_BRANCH_CONFLICT', 'Original staging base is not an ancestor of current main.');
        }
        const priorFile = await pinnedFile(request, parent);
        const priorText = decodeFile(priorFile);
        const priorCommit = await readCommit(request, parent);
        await assertLedgerBlob(request, priorCommit.tree.sha, priorFile.sha);
        const priorDesired = upsertLedger(priorText, stableRecord(record, priorText));
        if (!priorDesired.changed) throw stageError('LEDGER_BRANCH_CONFLICT', 'Original stage has no deterministic change.');
        await verifyStagedCommit(request, parent, existing, priorDesired, record);
        if (await readHead(request, originalBranch) !== existing) {
          throw stageError('LEDGER_BRANCH_TIP_MISMATCH', 'Original stage changed during recovery verification.');
        }
        const priorEntry = blockEntries(priorText).entries.find(e => e.site === exactSite(siteName(record.profile)) && e.slug === record.manifest.slug);
        if (priorEntry?.block !== current?.block) {
          throw stageError('LEDGER_BRANCH_CONFLICT', 'Canonical publication entry changed since original stage; inspect before recovery.');
        }
        if (await readHead(request, 'main') !== mainCommit) continue;
        branch = originalBranch + '-base-' + mainCommit;
        existing = await readHead(request, branch, true);
      }
    }
    if (existing) {
      if (existing === mainCommit) throw stageError('LEDGER_BRANCH_CONFLICT', 'Existing empty staging branch requires authorized inspection; no ref will be updated.');
      const blob = await verifyStagedCommit(request, mainCommit, existing, desired, record);
      if (await readHead(request, 'main') !== mainCommit) continue;
      if (await readHead(request, branch) !== existing) throw stageError('LEDGER_BRANCH_TIP_MISMATCH', 'Staging branch changed during verification.');
      return { outcome: 'STAGED_AWAITING_PR_MERGE', changed: false, staged: true, id: desired.id, branch, baseCommit: mainCommit, commit: existing, blob };
    }

    // Construct an isolated Git object before creating ANY ref. The Contents
    // PUT API compares a blob, not the branch tip, so it could write over an
    // advanced branch. The sole mutable operation here is create-ref (never
    // PATCH, PUT, DELETE, force, PR creation, or a main write).
    const base = await readCommit(request, mainCommit);
    await assertLedgerBlob(request, base.tree.sha, mainFile.sha);
    const tree = await request('/git/trees', { method: 'POST', body: {
      base_tree: base.tree.sha,
      tree: [{ path: LEDGER_PATH, mode: '100644', type: 'blob', content: desired.content }],
    } });
    if (!validSha(tree?.sha)) throw stageError('LEDGER_WRITE_NO_RECEIPT', 'Missing staged tree receipt.');
    const created = await request('/git/commits', { method: 'POST', body: {
      message: 'Publisher: stage ' + record.profile.targetSite + ' post ' + record.manifest.slug + ' (PR #' + record.prNumber + ')',
      tree: tree.sha, parents: [mainCommit],
    } });
    if (!validSha(created?.sha)) throw stageError('LEDGER_WRITE_NO_RECEIPT', 'Missing staged commit receipt.');
    const blob = await verifyStagedCommit(request, mainCommit, created.sha, desired, record, tree.sha);
    if (await readHead(request, 'main') !== mainCommit) continue; // only unreferenced objects exist
    let ref;
    try {
      ref = await request('/git/refs', { method: 'POST', body: { ref: 'refs/heads/' + branch, sha: created.sha } });
    } catch (error) {
      if ([409, 422].includes(error?.status) && attempt + 1 < attempts) continue;
      throw error;
    }
    if (ref?.ref !== 'refs/heads/' + branch || ref?.object?.sha !== created.sha || ref?.object?.type !== 'commit') {
      throw stageError('LEDGER_WRITE_NO_RECEIPT', 'Missing exact stage ref receipt.');
    }
    if (await readHead(request, branch) !== created.sha) throw stageError('LEDGER_BRANCH_TIP_MISMATCH', 'Staging branch tip failed readback.');
    if (await readHead(request, 'main') !== mainCommit) continue; // preserve the stale ref; retry within the fixed budget
    return { outcome: 'STAGED_AWAITING_PR_MERGE', changed: true, staged: true, id: desired.id, branch, baseCommit: mainCommit, commit: created.sha, blob };
  }
  throw stageError('LEDGER_CONCURRENT_RETRY_EXHAUSTED', 'Ledger changed during bounded staging retries; inspect and rerun.');
}
