// Post-only discovery integrity. Complements validate-discovery.mjs (all routes,
// built HTML canonicals/SEO). No regeneration, HTTP claims, or network.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ORIGIN = 'https://ourolddad.com';
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const bad = (message) => { throw new Error(message); };
function ymd(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T12:00:00Z');
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === s;
}
function noon(s) { return new Date(s + 'T12:00:00Z').toUTCString(); }
function postUrl(slug) { return ORIGIN + '/post/' + slug; }

// Read only the exact static grammar emitted by generate-post-metadata.mjs.
// The parser consumes whole JSON strings, so quoted "slug:" text in an excerpt
// cannot masquerade as a field. Image identifiers are never evaluated.
export function metadataRows(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf('export const postMetadata: PostMetadata[] = [');
  const end = lines.indexOf('];', start + 1);
  if (start < 0 || end < 0 || lines.slice(end + 1).some(x => x.trim()))
    bad('Invalid generated metadata array');
  const rows = [];
  const token = /([A-Za-z][A-Za-z0-9]*):\s*("(?:[^"\\]|\\.)*"|(?:heroImage|cardImage)_\d+)/y;
  for (const line of lines.slice(start + 1, end)) {
    const m = /^  \{ (.*) \},$/.exec(line);
    if (!m) bad('Unrecognized generated metadata row');
    const fields = Object.create(null);
    let pos = 0;
    while (pos < m[1].length) {
      token.lastIndex = pos;
      const t = token.exec(m[1]);
      if (!t || Object.hasOwn(fields, t[1])) bad('Invalid/duplicate metadata field');
      fields[t[1]] = t[2].startsWith('"') ? JSON.parse(t[2]) : null;
      pos = token.lastIndex;
      if (pos < m[1].length) {
        if (m[1].slice(pos, pos + 2) !== ', ') bad('Invalid metadata field separator');
        pos += 2;
        if (pos === m[1].length) bad('Trailing metadata separator');
      }
    }
    rows.push({slug: fields.slug, publishedAt: fields.publishedAt});
  }
  return rows;
}
// Bounded reader for the site's generated RSS shape; not a generic XML parser.
// Reject comments/CDATA and nonconforming item shapes rather than guessing.
function xmlText(s) {
  if (/[<>]/.test(s) || /&(?!(?:amp|quot|apos|lt|gt);)/.test(s)) bad('Unsupported XML text');
  return s.replace(/&(amp|quot|apos|lt|gt);/g, (_,k) => ({amp:'&',quot:'"',apos:"'",lt:'<',gt:'>'})[k]);
}
export function rssRows(text) {
  if (/<!--|<!DOCTYPE|<!\[CDATA\[/i.test(text)) bad('Unexpected RSS markup');
  const prefix = /^<\?xml version="1\.0" encoding="UTF-8"\?>\s*<rss version="2\.0" xmlns:atom="http:\/\/www\.w3\.org\/2005\/Atom">\s*<channel>\s*<title>[^<]*<\/title>\s*<link>https:\/\/ourolddad\.com<\/link>\s*<description>[^<]*<\/description>\s*<language>[^<]*<\/language>\s*<lastBuildDate>[^<]*<\/lastBuildDate>\s*<atom:link href="https:\/\/ourolddad\.com\/rss\.xml" rel="self" type="application\/rss\+xml" \/>/.exec(text);
  const suffix = /<\/channel>\s*<\/rss>\s*$/.exec(text);
  if (!prefix || !suffix || prefix[0].length > suffix.index) bad('Malformed generated RSS envelope');
  // Linear scanner: no nested quantifiers across repeated item bodies.
  const inner = text.slice(prefix[0].length, suffix.index);
  const items = [];
  let pos = 0;
  while (pos < inner.length) {
    while (pos < inner.length && /\s/.test(inner[pos])) pos++;
    if (pos === inner.length) break;
    if (!inner.startsWith('<item>', pos)) bad('Unexpected RSS channel content');
    const end = inner.indexOf('</item>', pos + 6);
    if (end < 0) bad('Malformed RSS item envelope');
    items.push(['', inner.slice(pos + 6, end)]);
    pos = end + 7;
  }
  return items.map(([,body]) => {
    // Fixed generator order and exact structural shape, including permalink GUID.
    const m = /^\s*<title>([^<]*)<\/title>\s*<link>([^<]*)<\/link>\s*<guid isPermaLink="true">([^<]*)<\/guid>\s*<pubDate>([^<]*)<\/pubDate>\s*<category>([^<]*)<\/category>\s*<description>([^<]*)<\/description>\s*$/.exec(body);
    if (!m) bad('Malformed RSS item');
    m.slice(1).forEach(xmlText);
    const url = xmlText(m[2]), guid = xmlText(m[3]), pubDate = xmlText(m[4]);
    if (url !== guid) bad('RSS GUID/link mismatch: ' + url);
    return {url, pubDate};
  });
}
export function llmsRows(text) {
  const rows = [];
  const seen = new Set();
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('- [')) {
      if (/^\s*(?:[-*+]|\d+[.)])\s/.test(line)) bad('Unexpected llms.txt list format');
      continue;
    }
    const m = /^- \[[^\]]*\]\(([^)]+)\)(?:: .*)?$/.exec(line);
    if (!m) bad('Malformed llms.txt index link');
    const url = m[1];
    if (seen.has(url)) bad('Duplicate llms.txt link: ' + url);
    seen.add(url);
    if ([ORIGIN+'/about',ORIGIN+'/archive',ORIGIN+'/rss.xml',ORIGIN+'/sitemap.xml'].includes(url)) continue;
    rows.push({url}); // Unknown/foreign URLs are extras, not silently filtered.
  }
  return rows;
}
export function assessPosts({source, metadata, rss, llms}) {
  const errors = [];
  const expected = new Map();
  const check = (rows, key, label, validate) => {
    const seen = new Set();
    for (const row of rows) {
      const id = key(row);
      if (seen.has(id)) errors.push(label + ': duplicate ' + id);
      seen.add(id);
      if (!expected.has(id)) errors.push(label + ': unexpected ' + id);
      else validate(row, expected.get(id));
    }
    for (const id of expected.keys()) if (!seen.has(id)) errors.push(label + ': missing ' + id);
  };
  for (const row of source) {
    if (row.missingIndex || !SLUG.test(row.slug ?? '') || !ymd(row.publishedAt)) {
      errors.push('source: missing/invalid identity or date ' + (row.folder ?? row.slug ?? '?'));
      continue;
    }
    const id = postUrl(row.slug);
    if (expected.has(id)) errors.push('source: duplicate ' + id);
    expected.set(id, row.publishedAt);
  }
  if (!expected.size) errors.push('source: no valid posts');
  check(metadata, row => postUrl(row.slug), 'metadata', (row, date) => {
    if (row.publishedAt !== date) errors.push('metadata: date mismatch ' + row.slug);
  });
  check(rss, row => row.url, 'RSS', (row,date) => {
    if (row.pubDate !== noon(date)) errors.push('RSS: date mismatch ' + row.url);
  });
  check(llms, row => row.url, 'LLM index', () => {});
  return {ok: errors.length === 0, count: expected.size, errors};
}
export function verifyLocalArtifacts(root, source) {
  const read = file => readFileSync(resolve(root,file));
  // Compare actual bytes, not claimed digest or invented receipt. dist corresponds
  // to this local build only; existing checker separately proves HTML route parity.
  const rss = read('public/rss.xml'), llms = read('public/llms.txt');
  const errors = [];
  for (const [name, bytes] of [['rss.xml',rss],['llms.txt',llms]]) {
    if (!bytes.equals(read('dist/'+name))) errors.push('dist: byte mismatch '+name);
  }
  const result = assessPosts({source,metadata:metadataRows(read('src/content/postMetadata.generated.ts').toString('utf8')),
    rss:rssRows(rss.toString('utf8')),llms:llmsRows(llms.toString('utf8'))});
  return {ok:result.ok && errors.length===0,count:result.count,errors:[...errors,...result.errors]};
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const {readPosts} = await import('./read-posts.mjs');
    const report = verifyLocalArtifacts(process.cwd(),readPosts());
    if (!report.ok) { console.error(report.errors.join('\n')); process.exitCode=1; }
    else console.log('Post discovery integrity passed: '+report.count+' source posts, metadata, RSS and LLM index; built feed bytes match.');
  } catch(e) { console.error('Post discovery integrity failed: '+e.message); process.exitCode=1; }
}
