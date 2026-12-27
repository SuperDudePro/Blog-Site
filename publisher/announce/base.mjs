import { createHash } from 'node:crypto';

export class Stop extends Error {
  constructor(code) { super(code); this.code = code; }
}
export function need(ok, code = 'validation-failed') {
  if (!ok) throw new Stop(code);
}
export function safeCode(error) {
  return error instanceof Stop && /^[a-z0-9-]{1,64}$/.test(error.code)
    ? error.code : 'unexpected-failure';
}
export function sha(value) {
  return createHash('sha256').update(value).digest('hex');
}
export const isSha = x => typeof x === 'string' && /^[0-9a-f]{40}$/.test(x) && !/^0+$/.test(x);
export const isHash = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x) && !/^0+$/.test(x);
export const isId = x => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
export const isSlug = x => typeof x === 'string' && x.length <= 100 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(x);
export const isNumber = x => typeof x === 'string' && /^[1-9][0-9]{0,18}$/.test(x);
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export function object(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}
export function getField(root, path, optional = false) {
  need(typeof path === 'string' && /^(profile|manifest)(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(path), 'field-map');
  let value = root;
  for (const part of path.split('.')) {
    if (!object(value) || !Object.hasOwn(value, part)) {
      if (optional) return undefined;
      throw new Stop('metadata-missing');
    }
    value = value[part];
  }
  return value;
}
export function validOrigin(origin) {
  if (typeof origin !== 'string' || !/^https:\/\/[a-z0-9.-]+$/.test(origin)) return false;
  try {
    const u = new URL(origin);
    return u.origin === origin && u.hostname.includes('.') &&
      u.hostname.split('.').every(x => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(x));
  } catch { return false; }
}
function pathTemplate(value, route) {
  need(typeof value === 'string' && value.split('{slug}').length === 2, 'path-template');
  const sample = value.replace('{slug}', 'article');
  need(sample.startsWith('/') === route && /^[A-Za-z0-9_./-]+$/.test(sample), 'path-template');
  const parts = sample.split('/');
  if (route) parts.shift();
  if (route && parts.at(-1) === '') parts.pop();
  need(parts.length > 0 && parts.every(x => x && x !== '.' && x !== '..'), 'path-template');
}
export function configure(all, repository, env, test = false) {
  need(object(all) && object(all.OOD) && object(all.LE), 'sites-missing');
  const matches = Object.keys(all).filter(k => all[k].repository === repository);
  need(matches.length === 1 && ['OOD', 'LE'].includes(matches[0]), 'repository-not-pinned');
  const site = matches[0];
  const p = all[site];
  need(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository), 'repository-invalid');
  need(validOrigin(p.origin) && validOrigin(all.OOD.origin) && validOrigin(all.LE.origin) && all.OOD.origin !== all.LE.origin, 'origin-not-pinned');
  need(isSha(p.baseline) && isSha(p.floor), 'floor-not-pinned');
  need(typeof p.activation === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(p.activation) && Number.isFinite(Date.parse(p.activation)), 'activation-invalid');
  need(p.historyReviewed === true && Array.isArray(p.history), 'history-unreviewed');
  pathTemplate(p.route, true);
  pathTemplate(p.folder, false);
  for (const item of p.history) pathTemplate(item, false);
  need(typeof p.file === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(p.file), 'article-file');
  need(object(p.fields), 'field-map');
  const pins = [all.OOD.segmentSha256, all.LE.segmentSha256, all.OOD.testSegmentSha256, all.LE.testSegmentSha256];
  need(pins.every(isHash) && new Set(pins).size === pins.length, 'segment-pins');
  const segment = test ? env.RESEND_TEST_SEGMENT_ID : env[`RESEND_${site}_SEGMENT_ID`];
  need(isId(segment) && sha(segment) === (test ? p.testSegmentSha256 : p.segmentSha256), 'segment-config');
  const key = env.RESEND_API_KEY;
  need(typeof key === 'string' && /^re_[A-Za-z0-9_-]{10,}$/.test(key) && sha(key) === p.keySha256, 'resend-key-config');
  const from = env.CONTACT_FROM_EMAIL;
  need(typeof from === 'string' && from.length <= 200 && /^(?:[A-Za-z0-9 .&_-]{1,80} <[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}>|[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})$/.test(from) && sha(from) === p.fromSha256, 'from-config');
  const kv = env.KV_REST_API_URL;
  need(validOrigin(kv) && new URL(kv).hostname.endsWith('.upstash.io') && sha(kv) === p.kvOriginSha256, 'kv-origin-config');
  need(typeof env.KV_REST_API_TOKEN === 'string' && env.KV_REST_API_TOKEN.length >= 16 && !/\s/.test(env.KV_REST_API_TOKEN), 'kv-token-config');
  const lane = test ? 'test' : 'production';
  const stamp = sha(JSON.stringify([1, site, repository, p.origin, p.route, p.folder, p.file, p.history, p.fields, lane, sha(segment), sha(from), sha(kv)]));
  return { ...p, site, repository, segment, from, lane, stamp };
}
export function clean(value, max) {
  need(typeof value === 'string' && value.length > 0 && value.length <= max && value === value.trim(), 'metadata-text');
  need(!/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}{}]/u.test(value), 'metadata-text');
  return value;
}
export function escapeHtml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll(String.fromCharCode(34), '&quot;').replaceAll(String.fromCharCode(39), '&#39;');
}
export function imageUrl(origin, value) {
  if (value === undefined || value === null || value === '') return null;
  clean(value, 1500);
  need(value.startsWith('/') || value.startsWith(origin + '/'), 'image-origin');
  const relative = value.startsWith(origin + '/') ? value.slice(origin.length) : value;
  need(/^\/[A-Za-z0-9_./~-]+$/.test(relative) && !relative.includes('//'), 'image-path');
  need(relative.split('/').slice(1).every(x => x && x !== '.' && x !== '..'), 'image-path');
  need(/\.(?:png|jpe?g|webp|gif|avif)$/i.test(relative), 'image-extension');
  const u = new URL(relative, origin);
  need(u.origin === origin && !u.username && !u.password && u.href === origin + relative, 'image-origin');
  return u.href;
}
export function article(c, event, proof, verified) {
  need(object(verified) && !verified.skipped, 'verification-missing');
  need(verified.repository === c.repository && verified.mergeCommit === event.merge && verified.prNumber === Number(event.pr), 'verification-identity');
  need(typeof verified.mergedAt === 'string' && Date.parse(verified.mergedAt) === event.mergedMs, 'verification-time');
  need(typeof verified.sourceText === 'string' && sha(verified.sourceText) === proof.digest, 'source-mismatch');
  const f = c.fields;
  need(getField(verified, f.origin) === c.origin && getField(verified, f.slug) === event.slug, 'verification-site');
  const canonical = c.origin + c.route.replace('{slug}', event.slug);
  need(new URL(canonical).origin === c.origin, 'canonical-origin');
  if (f.canonical !== null) need(getField(verified, f.canonical) === canonical, 'canonical-mismatch');
  return {
    title: clean(getField(verified, f.title), 180),
    excerpt: clean(getField(verified, f.excerpt), 600),
    image: imageUrl(c.origin, getField(verified, f.image, true)),
    canonical
  };
}
export function render(c, slug, info) {
  const title = clean(info.title, 180);
  const excerpt = clean(info.excerpt, 600);
  const canonical = info.canonical;
  need(canonical === (c.lane === 'test' ? c.origin + '/' : c.origin + c.route.replace('{slug}', slug)), 'canonical-mismatch');
  const image = imageUrl(c.origin, info.image);
  const esc = escapeHtml;
  const unsub = '{{{RESEND_UNSUBSCRIBE_URL}}}';
  const label = new URL(c.origin).hostname;
  const subject = c.lane === 'test' ? `[TEST] ${title}` : `New post: ${title}`;
  const hero = image ? `<tr><td style='padding:0 32px 24px'><img src='${esc(image)}' alt='' width='536' style='display:block;width:100%;height:auto;border-radius:12px'></td></tr>` : '';
  const html = `<!doctype html><html lang='en'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>${esc(subject)}</title></head><body style='margin:0;background:#f4f6f8;color:#172b36;font-family:Arial,sans-serif'><table role='presentation' width='100%' cellspacing='0' cellpadding='0'><tr><td align='center' style='padding:28px 12px'><table role='presentation' width='600' cellspacing='0' cellpadding='0' style='width:100%;max-width:600px;background:#fff;border-radius:16px'><tr><td style='padding:32px'><div style='font-size:13px;color:#31665f;font-weight:bold;letter-spacing:1px'>${esc(label)} · ${c.lane === 'test' ? 'TEST ONLY' : 'NEW ARTICLE'}</div><h1 style='font-size:30px;line-height:1.25;margin:16px 0'>${esc(title)}</h1><p style='font-size:17px;line-height:1.65;margin:0'>${esc(excerpt)}</p></td></tr>${hero}<tr><td style='padding:0 32px 32px'><a href='${esc(canonical)}' style='display:inline-block;background:#18594f;color:#fff;padding:14px 22px;border-radius:8px;text-decoration:none;font-size:16px;font-weight:bold'>Read the article</a><p style='font-size:13px;line-height:1.6;word-break:break-all'><a href='${esc(canonical)}' style='color:#18594f'>${esc(canonical)}</a></p></td></tr><tr><td style='border-top:1px solid #e4e9eb;padding:24px 32px;color:#53636e;font-size:13px;line-height:1.6'>You are receiving updates from ${esc(label)}.<br><a href='${unsub}' style='color:#385b67'>Unsubscribe</a></td></tr></table></td></tr></table></body></html>`;
  const text = [title, '', excerpt, '', `Read the article: ${canonical}`, ...(image ? ['', `Article image: ${image}`] : []), '', `Updates from ${label}.`, `Unsubscribe: ${unsub}`].join('\n');
  const name = `post-v1-${c.site}-${c.lane}-${sha(c.repository + ':' + slug).slice(0, 32)}`;
  return { from: c.from, subject, html, text, name, segment_id: c.segment, send: false };
}
