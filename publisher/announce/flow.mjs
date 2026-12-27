import { randomUUID } from 'node:crypto';
import { need, Stop, safeCode, object, isId, isHash, isSha, isNumber, isSlug, sha, article, render } from './base.mjs';

export const delays = [0, 15000, 30000, 60000, 90000, 120000];
const stages = new Set(['waiting', 'skipped', 'creating', 'bound', 'held', 'sending', 'accepted']);
export function ledgerKey(c, slug) {
  need(isSlug(slug), 'slug-invalid');
  return `blog:announcement:v1:${c.site}:${c.lane}:${slug}`;
}
export function identity(c, e) {
  return [c.site, e.slug, e.run, e.pr, e.before, e.after, e.merge, e.parent].join(':');
}
export function parseIdentity(c, token) {
  need(typeof token === 'string' && token.length <= 350, 'recovery-identity');
  const parts = token.split(':');
  need(parts.length === 8, 'recovery-identity');
  const [site, slug, run, pr, before, after, merge, parent] = parts;
  need(site === c.site && isSlug(slug) && isNumber(run) && isNumber(pr) && Number.isSafeInteger(Number(pr)) && [before, after, merge, parent].every(isSha), 'recovery-identity');
  return { slug, run, pr, before, after, merge, parent };
}
export function receipt(raw, c, who) {
  need(typeof raw === 'string' && raw.length <= 16000, 'receipt-required');
  let r;
  try { r = JSON.parse(raw); } catch { throw new Stop('receipt-corrupt'); }
  need(object(r) && r.v === 1 && r.stamp === c.stamp && r.who === who && stages.has(r.stage) && isId(r.rev), 'receipt-mismatch');
  need(Number.isSafeInteger(r.created) && Number.isSafeInteger(r.mergedMs), 'receipt-corrupt');
  if (['creating', 'bound', 'held', 'sending', 'accepted'].includes(r.stage)) {
    need(isHash(r.plan) && typeof r.name === 'string' && /^post-v1-(OOD|LE)-(production|test)-[0-9a-f]{32}$/.test(r.name), 'receipt-corrupt');
  }
  if (['bound', 'held', 'sending', 'accepted'].includes(r.stage)) need(isId(r.id), 'receipt-corrupt');
  return r;
}
export async function transition(d, key, raw, value) {
  const next = JSON.stringify({ ...value, rev: randomUUID() });
  need(await d.kv.cas(key, raw, next), 'claim-conflict');
  return next;
}
export async function segmentProof(c, d) {
  const result = await d.api('GET', '/segments/' + c.segment);
  need(object(result) && result.id === c.segment, 'segment-proof');
}
function providerIdentity(c, r, value) {
  need(object(value) && value.id === r.id && value.name === r.name && value.segment_id === c.segment, 'broadcast-identity');
  need(value.topic_id == null && (value.audience_id == null || value.audience_id === c.segment), 'broadcast-target');
  need(typeof value.status === 'string', 'broadcast-status');
}
async function readId(c, d, r) {
  let value;
  for (const ms of [0, 1500, 4000, 9000]) {
    if (ms) await d.sleep(ms);
    value = await d.api('GET', '/broadcasts/' + r.id);
    if (value !== null) {
      providerIdentity(c, r, value);
      return value;
    }
  }
  throw new Stop('provider-not-visible');
}
async function findName(c, d, r) {
  const found = new Map();
  const seen = new Set();
  let cursor = '';
  for (let page = 0; page < 100; page++) {
    const path = '/broadcasts?limit=100' + (cursor ? '&after=' + cursor : '');
    const list = await d.api('GET', path);
    need(object(list) && Array.isArray(list.data) && typeof list.has_more === 'boolean' && list.data.length <= 100, 'provider-list-shape');
    for (const item of list.data) {
      need(object(item) && isId(item.id) && typeof item.name === 'string', 'provider-list-entry');
      if (item.name === r.name) found.set(item.id, item);
    }
    if (!list.has_more) {
      need(found.size <= 1, 'provider-name-ambiguous');
      if (!found.size) return null;
      const id = [...found.keys()][0];
      return readId(c, d, { ...r, id });
    }
    need(list.data.length > 0, 'provider-list-cursor');
    cursor = list.data.at(-1).id;
    need(!seen.has(cursor), 'provider-list-cursor');
    seen.add(cursor);
  }
  throw new Stop('provider-list-incomplete');
}
export async function inspect(c, d, r) {
  if (r.stage === 'waiting' || r.stage === 'skipped') return { local: r.stage, provider: 'not-attempted' };
  const b = r.stage === 'creating' ? await findName(c, d, r) : await readId(c, d, r);
  if (!b) return { local: r.stage, provider: 'not-visible-uncertain' };
  const known = new Set(['draft', 'scheduled', 'queued', 'sending', 'sent', 'failed', 'canceled', 'paused']);
  const status = known.has(b.status) ? b.status : 'unknown';
  return { local: r.stage, provider: status, delivery: 'not-proven' };
}
async function guardedDraft(c, d, r, body) {
  const draft = await readId(c, d, r);
  need(draft.status === 'draft' && draft.scheduled_at == null && draft.sent_at == null, 'not-unsent-draft');
  // The provider must echo these reviewed fields for this deployment to activate.
  // Missing or normalized content is a deliberate fail-closed compatibility gate.
  for (const key of ['from', 'subject', 'html', 'text']) need(draft[key] === body[key], 'draft-content');
}
export async function providerFlow(c, d, key, raw, body, recheck) {
  let r = receipt(raw, c, JSON.parse(raw).who);
  need(r.stage === 'waiting' || r.stage === 'bound', 'receipt-not-resumable');
  await segmentProof(c, d);
  const plan = sha(JSON.stringify(body));
  if (r.stage === 'waiting') {
    raw = await transition(d, key, raw, { ...r, stage: 'creating', name: body.name, plan });
    r = JSON.parse(raw);
    // From this point forward an absent/uncertain response NEVER authorizes another create.
    const made = await d.api('POST', '/broadcasts', body);
    need(object(made) && isId(made.id), 'create-uncertain');
    raw = await transition(d, key, raw, { ...r, stage: 'bound', id: made.id });
    r = JSON.parse(raw);
  }
  need(r.plan === plan && r.name === body.name, 'plan-changed');
  try {
    await guardedDraft(c, d, r, body);
  } catch (error) {
    if (error instanceof Stop && ['broadcast-identity', 'broadcast-target', 'broadcast-status', 'not-unsent-draft', 'draft-content'].includes(error.code)) {
      await transition(d, key, raw, { ...r, stage: 'held' });
    }
    throw error;
  }
  await recheck();
  // CAS is the sole permission to make the one send attempt. No lease and no TTL.
  raw = await transition(d, key, raw, { ...r, stage: 'sending' });
  r = JSON.parse(raw);
  const accepted = await d.api('POST', '/broadcasts/' + r.id + '/send', {});
  need(object(accepted) && accepted.id === r.id, 'send-uncertain');
  await transition(d, key, raw, { ...r, stage: 'accepted' });
  return { local: 'accepted', provider: 'send-request-accepted', delivery: 'not-proven' };
}
async function live(c, d, pull, e, proof, retry) {
  let verified;
  for (const wait of retry ? delays : [0]) {
    if (wait) await d.sleep(wait);
    try {
      verified = await d.verify({ repository: c.repository, pull, request: d.request, fetchText: d.fetchText, date: new Date(d.now()).toISOString().slice(0, 10) });
      break;
    } catch {
      verified = undefined;
    }
  }
  need(object(verified), 'live-verification-unavailable');
  if (verified.skipped === true) return null;
  return render(c, e.slug, article(c, e, proof, verified));
}
function eligiblePull(c, pull) {
  need(object(pull) && Number.isSafeInteger(pull.number) && pull.number > 0, 'pull-identity');
  need(pull.merged === true && pull.draft === false && pull.base?.ref === 'main' && pull.base?.repo?.full_name === c.repository, 'pull-not-eligible');
  need(isSha(pull.merge_commit_sha) && typeof pull.merged_at === 'string' && Number.isFinite(Date.parse(pull.merged_at)), 'pull-merge');
}
function timeGate(c, d, e, manual) {
  const now = d.now();
  need(c.enabled === true && now >= Date.parse(c.activation) && e.mergedMs >= Date.parse(c.activation), 'rollout-inactive');
  need(now >= e.mergedMs && now - e.mergedMs <= (manual ? 86400000 : 7200000), 'event-expired');
}
async function one(c, d, job, pull, original) {
  eligiblePull(c, pull);
  const manual = job.mode === 'resume';
  const e = {
    head: job.head, before: original?.before ?? job.before, after: original?.after ?? job.head,
    run: original?.run ?? job.run, pr: String(pull.number), merge: pull.merge_commit_sha,
    mergedMs: Date.parse(pull.merged_at)
  };
  timeGate(c, d, e, manual);
  const proof = await d.prove(c, e);
  if (!proof) {
    need(!manual, 'not-first-public');
    return { local: 'not-new' };
  }
  need(isSlug(proof.slug) && isSha(proof.parent) && isHash(proof.digest), 'first-proof');
  e.slug = proof.slug;
  e.parent = proof.parent;
  const who = identity(c, e);
  const key = ledgerKey(c, e.slug);
  let raw;
  if (manual) {
    need(who === job.identity, 'recovery-identity');
    raw = await d.kv.read(key);
    const record = receipt(raw, c, who);
    need(record.mergedMs === e.mergedMs && record.source === proof.digest, 'recovery-proof');
    need(record.stage === 'waiting' || record.stage === 'bound', 'receipt-not-resumable');
  } else {
    const value = { v: 1, stage: 'waiting', stamp: c.stamp, who, mergedMs: e.mergedMs, created: d.now(), source: proof.digest };
    raw = await transition(d, key, null, value);
  }
  d.log({ event: who, local: JSON.parse(raw).stage });
  const body = await live(c, d, pull, e, proof, true);
  if (body === null) {
    const r = JSON.parse(raw);
    await transition(d, key, raw, { ...r, stage: r.stage === 'waiting' ? 'skipped' : 'held' });
    return { local: 'skipped' };
  }
  return providerFlow(c, d, key, raw, body, async () => {
    timeGate(c, d, e, manual);
    const fresh = await live(c, d, pull, e, proof, false);
    need(fresh !== null && sha(JSON.stringify(fresh)) === sha(JSON.stringify(body)), 'live-plan-changed');
  });
}
async function testLane(c, d, job) {
  need(c.lane === 'test' && job.identity === `TEST-${c.site}-V1`, 'test-confirmation');
  const slug = 'synthetic-canary-v1';
  const key = ledgerKey(c, slug);
  const who = job.identity;
  if (job.mode === 'inspect-canary') return inspect(c, d, receipt(await d.kv.read(key), c, who));
  need(job.mode === 'canary', 'test-mode');
  const now = d.now();
  const raw = await transition(d, key, null, { v: 1, stage: 'waiting', stamp: c.stamp, who, mergedMs: now, created: now });
  const body = render(c, slug, {
    title: 'Announcement integration check',
    excerpt: 'Synthetic owner-only test. This is not a published article or a production announcement.',
    canonical: c.origin + '/', image: null
  });
  return providerFlow(c, d, key, raw, body, async () => {});
}
export async function run(c, d, job) {
  need(job.repository === c.repository && job.ref === 'refs/heads/main' && isSha(job.head), 'workflow-context');
  need(job.attempt === '1', 'rerun-forbidden');
  if (job.mode === 'canary' || job.mode === 'inspect-canary') {
    need(job.event === 'workflow_dispatch', 'manual-only');
    return [await testLane(c, d, job)];
  }
  need(c.lane === 'production', 'wrong-lane');
  let original;
  if (job.mode === 'push') {
    need(job.event === 'push' && job.forced === false && job.created === false && job.deleted === false && isSha(job.before) && job.after === job.head && isNumber(job.run), 'push-context');
    need(c.enabled === true && d.now() >= Date.parse(c.activation), 'rollout-inactive');
  } else {
    need(job.event === 'workflow_dispatch' && ['resume', 'inspect'].includes(job.mode), 'manual-mode');
    original = parseIdentity(c, job.identity);
    const r = receipt(await d.kv.read(ledgerKey(c, original.slug)), c, job.identity);
    if (job.mode === 'inspect') return [await inspect(c, d, r)];
    need(r.stage === 'waiting' || r.stage === 'bound', 'receipt-not-resumable');
    need(c.enabled === true, 'rollout-inactive');
  }
  const pulls = await d.resolve({ repository: c.repository, request: d.request, prNumber: undefined, pushBefore: original?.before ?? job.before, pushAfter: original?.after ?? job.head, sleep: d.sleep });
  need(Array.isArray(pulls), 'pull-list');
  const selected = original ? pulls.filter(p => String(p?.number) === original.pr && p.merge_commit_sha === original.merge) : pulls;
  if (original) need(selected.length === 1, 'original-pull-missing');
  const results = [];
  let failed = false;
  for (const pull of selected) {
    try {
      const result = await one(c, d, job, pull, original);
      results.push(result);
      d.log(result);
    } catch (error) {
      failed = true;
      d.log({ local: 'stopped', reason: safeCode(error) });
    }
  }
  need(!failed, 'announcement-stopped');
  return results;
}
