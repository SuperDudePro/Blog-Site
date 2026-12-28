import { readFileSync } from 'node:fs';

// Accept only the site-specific canonical path format in the trusted generated
// sitemap. This is not a general XML parser or a remote lookup.
export function publishedPosts(xml, { origin, prefix }) {
  if (typeof xml !== 'string' || Buffer.byteLength(xml) > 2_000_000 ||
      !xml.includes('<urlset ') || !xml.trimEnd().endsWith('</urlset>') ||
      /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Invalid generated sitemap');
  const canonical = new URL(origin);
  if (canonical.protocol !== 'https:' || canonical.origin !== origin ||
      !['/post/', '/posts/'].includes(prefix)) throw new Error('Invalid site configuration');
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)];
  if (!locs.length || locs.length !== (xml.match(/<loc>/g) || []).length)
    throw new Error('Malformed sitemap loc entries');
  const allowed = new Set();
  for (const [, loc] of locs) {
    const url = new URL(loc);
    if (url.origin !== canonical.origin || url.username || url.password || url.search || url.hash)
      throw new Error('Noncanonical entry in generated sitemap');
    if (!url.pathname.startsWith(prefix)) continue;
    const slug = url.pathname.slice(prefix.length);
    if (!/^[a-z0-9][a-z0-9_-]{0,159}$/.test(slug) || loc !== origin + prefix + slug)
      throw new Error('Invalid article path in generated sitemap');
    if (allowed.has(slug)) throw new Error('Duplicate article identity');
    allowed.add(slug);
  }
  if (!allowed.size) throw new Error('Empty published article set');
  return Object.freeze([...allowed].sort());
}

export function readPublishedPosts(sitemapPath, config) {
  return publishedPosts(readFileSync(sitemapPath, 'utf8'), config);
}

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

export function writeCommentsManifest(xml, config, root = process.cwd()) {
  const out = resolve(root, 'lib/shared-comments/published.generated.mjs');
  const slugs = publishedPosts(xml, config);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, 'export default ' + JSON.stringify(slugs) + ';\n');
  const clientOut = resolve(root, 'src/shared/comments/published.generated.json');
  mkdirSync(dirname(clientOut), { recursive: true });
  writeFileSync(clientOut, JSON.stringify(slugs) + '\n');
  return slugs;
}
