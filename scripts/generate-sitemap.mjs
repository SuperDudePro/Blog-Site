import { writeCommentsManifest } from './comments-manifest.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { readPosts } from './read-posts.mjs';

const siteUrl = (process.env.SITE_URL || 'https://ourolddad.com').replace(/\/$/, '');
const today = new Date().toISOString().slice(0, 10);
const posts = readPosts()
  .filter((post) => !post.missingIndex && post.slug)
  .sort((a, b) => new Date(b.publishedAt || '1900-01-01') - new Date(a.publishedAt || '1900-01-01'));
const latestPostDate = posts[0]?.publishedAt || today;
const sections = ['everything', 'diary', 'life-education', 'music-playlists', 'slow-travel', 'advice', 'junk-drawer'];

function sectionLastmod(section) {
  return section === 'everything' ? latestPostDate : posts.find((post) => (post.format === 'junk-drawer' ? 'junk-drawer' : post.section) === section)?.publishedAt || latestPostDate;
}
function escapeXml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll("'", '&apos;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const urls = [
  { loc: `${siteUrl}/`, lastmod: latestPostDate, changefreq: 'weekly', priority: '1.0' },
  { loc: `${siteUrl}/categories`, lastmod: latestPostDate, changefreq: 'weekly', priority: '0.9' },
  { loc: `${siteUrl}/playlists`, lastmod: latestPostDate, changefreq: "weekly", priority: "0.9" },
  { loc: `${siteUrl}/archive`, lastmod: latestPostDate, changefreq: 'weekly', priority: '0.9' },
  ...sections.map((section) => ({ loc: `${siteUrl}/section/${section}`, lastmod: sectionLastmod(section), changefreq: 'weekly', priority: section === 'everything' ? '0.9' : '0.8' })),
  { loc: `${siteUrl}/about`, changefreq: 'monthly', priority: '0.5' },
  { loc: `${siteUrl}/contact`, changefreq: 'monthly', priority: '0.5' },
  { loc: `${siteUrl}/wilbert`, changefreq: 'yearly', priority: '0.1' },
  ...posts.map((post) => ({ loc: `${siteUrl}/post/${post.slug}`, lastmod: post.publishedAt || today, changefreq: 'monthly', priority: '0.8' })),
];

const seenUrls = new Set();
for (const { loc } of urls) {
  if (seenUrls.has(loc)) throw new Error(`Duplicate sitemap URL: ${loc}`);
  seenUrls.add(loc);
}

const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((url) => `  <url>\n    <loc>${escapeXml(url.loc)}</loc>\n    ${url.lastmod ? `<lastmod>${escapeXml(url.lastmod)}</lastmod>\n    ` : ''}\n    <changefreq>${escapeXml(url.changefreq)}</changefreq>\n    <priority>${escapeXml(url.priority)}</priority>\n  </url>`).join('\n')}\n</urlset>\n`;
const outPath = path.join(process.cwd(), 'public', 'sitemap.xml');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, xml);
writeCommentsManifest(xml, { origin: 'https://ourolddad.com', prefix: '/post/' });
console.log(`Generated public/sitemap.xml with ${urls.length} URLs.`);
