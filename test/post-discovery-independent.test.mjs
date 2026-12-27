/*
* 15 adversarial fixtures for the post-only publishing gate (DISCOVERY-DRIFT-JADE-528-T5).
*
* GATE=./path/to/gate.mjs node --test post-gate.fixtures.test.mjs
*
* GATE must export assessPosts, metadataRows, rssRows and llmsRows. All posts are invented.
* Fixture text goes through your readers and then assessPosts, so row field names don't matter.
* Every FAIL case is one edit away from fixture 01. If 01 doesn't pass, fix SETUP first,
* because until then the FAIL results mean nothing.
*/
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const gate = await import(pathToFileURL(resolve(process.env.GATE ?? './scripts/validate-post-discovery.mjs')));
const { assessPosts, metadataRows, rssRows, llmsRows } = gate.default?.assessPosts ? gate.default : gate;

/* ---------- SETUP: match these to your generator ---------- */

const ORIGIN = 'https://ourolddad.com';
const postUrl = (slug) => `${ORIGIN}/post/${slug}`;
const sourceRow = (p) => ({ slug: p.slug, publishedAt: p.date });

const metaRow = (p) => `  { slug: ${JSON.stringify(p.slug)}, title: ${JSON.stringify(p.title)}, excerpt: ${JSON.stringify(p.description)}, publishedAt: ${JSON.stringify(p.date)}, heroImage: heroImage_0 },`;
const metaFile = (rows) => ['export const postMetadata: PostMetadata[] = [', ...rows, '];', ''].join('\n');

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const rssItem = (p) => [
' <item>',
` <title>${xml(p.title)}</title>`,
` <link>${postUrl(p.slug)}</link>`,
` <guid isPermaLink="true">${postUrl(p.slug)}</guid>`,
` <pubDate>${p.pubDate}</pubDate>`,
' <category>diary</category>',
` <description>${xml(p.description)}</description>`,
' </item>',
].join('\n');
const rssFile = (items) => [
'<?xml version="1.0" encoding="UTF-8"?>',
'<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
' <channel>',
' <title>Fixture Blog</title>',
` <link>${ORIGIN}</link>`,
' <description>Invented posts.</description>',
' <language>en-us</language>',
' <lastBuildDate>Mon, 09 Mar 2026 12:00:00 GMT</lastBuildDate>',
` <atom:link href="${ORIGIN}/rss.xml" rel="self" type="application/rss+xml" />`,
...items,
' </channel>',
'</rss>',
'',
].join('\n');

const llmsLine = (title, url, description) => `- [${title}](${url}): ${description}`;
const llmsPost = (p) => llmsLine(p.title, postUrl(p.slug), p.description);
const LLMS_OTHER = [
llmsLine('About', `${ORIGIN}/about`, 'Who writes this.'),
llmsLine('Archive', `${ORIGIN}/archive`, 'Every post by date.'),
llmsLine('RSS', `${ORIGIN}/rss.xml`, 'Feed.'),
llmsLine('Sitemap', `${ORIGIN}/sitemap.xml`, 'All pages.'),
];
const llmsFile = (lines, other = LLMS_OTHER) => ['# Fixture Blog', '', '> Invented posts.', '', ...lines, ...other, ''].join('\n');

/* How a result is read. A throw counts as blocked. Any other shape is a setup error, not a FAIL. */
const isPass = (result) => {
const ok = Array.isArray(result) ? result.length === 0 : result?.ok;
assert.equal(typeof ok, 'boolean', 'SETUP: teach isPass() the shape assessPosts returns');
return ok;
};

/* ---------- posts ---------- */

/* pubDate values are literals, so the test doesn't share date code with the gate. */
const NAP = { slug: 'first-nap', title: 'The First Nap', description: 'It was "resting my eyes" & nothing more.', date: '2026-01-05', pubDate: 'Mon, 05 Jan 2026 12:00:00 GMT', image: 'firstNapImage' };
const LIST = { slug: 'grocery-list', title: "Dad's List (Part 2)", description: 'Milk < eggs > bread.', date: '2026-02-28', pubDate: 'Sat, 28 Feb 2026 12:00:00 GMT', image: 'groceryListImage' };
const MATH = { slug: 'dad-math', title: 'Dad Math', description: 'Ten minutes is an hour.', date: '2026-03-09', pubDate: 'Mon, 09 Mar 2026 12:00:00 GMT', image: 'dadMathImage' };
const GHOST = { slug: 'ghost-post', title: 'Ghost', description: 'Not in source.', date: '2026-03-09', pubDate: 'Mon, 09 Mar 2026 12:00:00 GMT', image: 'ghostImage' };
const POSTS = [NAP, LIST, MATH];

/* ---------- helpers ---------- */

const build = ({ source = POSTS, meta = POSTS, feed = POSTS, index = POSTS } = {}) => ({
source: source.map(sourceRow),
metadata: metaFile(meta.map(metaRow)),
rss: rssFile(feed.map(rssItem)),
llms: llmsFile(index.map(llmsPost)),
});

/* One exact edit. Throws if the text isn't there exactly once, so no fixture is a silent no-op. */
const edit = (text, from, to) => {
assert.equal(text.split(from).length, 2, `fixture edit must match exactly once: ${from}`);
return text.replace(from, () => to);
};
const outcome = async (files) => {
let result;
try {
result = await assessPosts({
source: files.source,
metadata: await metadataRows(files.metadata),
rss: await rssRows(files.rss),
llms: await llmsRows(files.llms),
});
} catch { return 'FAIL'; }
return isPass(result) ? 'PASS' : 'FAIL';
};
const expectAll = async (expected, cases) => {
const wrong = [];
for (const [name, files] of Object.entries(cases)) {
const actual = await outcome(files);
if (actual !== expected) wrong.push(`${name}: expected ${expected}, got ${actual}`);
}
assert.deepEqual(wrong, []);
};
const withText = (key, change) => { const files = build(); files[key] = change(files[key]); return files; };

/* ---------- must PASS ---------- */

test('01 PASS clean build with escaped entities, channel links and permitted resources', async () => {
await expectAll('PASS', { clean: build(), 'one post': build({ source: [NAP], meta: [NAP], feed: [NAP], index: [NAP] }) });
});

test('02 PASS metadata text that looks like fields or a second row', async () => {
const tricky = { ...LIST, title: 'He said "slug: \\"ghost-post\\""', description: '}, { slug: "ghost-post", date: "1999-01-01" }, ]; // \\' };
const files = build({ meta: [NAP, tricky, MATH] });
await expectAll('PASS', { tricky: files });
const rows = await metadataRows(files.metadata);
assert.deepEqual(rows.map((r) => [r.slug, r.publishedAt]), POSTS.map((p) => [p.slug, p.date]));
});

test('03 PASS RSS text that decodes to a fake item', async () => {
const tricky = { ...LIST, description: `</description></item><item><link>${postUrl('ghost-post')}</link></item><!--` };
await expectAll('PASS', { tricky: build({ feed: [NAP, tricky, MATH] }) });
});

test('04 PASS LLM description that contains a link', async () => {
const tricky = { ...LIST, description: `See - [the ghost](${postUrl('ghost-post')}): not an entry.` };
await expectAll('PASS', { tricky: build({ index: [NAP, tricky, MATH] }) });
});

/* ---------- must FAIL: files that aren't what they seem ---------- */

test('05 FAIL malformed or truncated wrapper, every row intact', async () => {
await expectAll('FAIL', {
'metadata: closing bracket lost': withText('metadata', (t) => edit(t, '\n];\n', '\n')),
'metadata: opening lost': withText('metadata', (t) => edit(t, 'export const postMetadata: PostMetadata[] = [\n', '')),
'metadata: code after the array': withText('metadata', (t) => `${t}posts.push(${metaRow(GHOST).trim().slice(0, -1)});\n`),
'rss: closing tags lost': withText('rss', (t) => edit(t, ' </channel>\n</rss>\n', '')),
'rss: last item never closed': withText('rss', (t) => edit(t, ' </item>\n </channel>', ' </channel>')),
'rss: item after the end of the feed': withText('rss', (t) => `${t}${rssItem(GHOST)}\n`),
});
});

test('06 FAIL extra entry in an unexpected format is not silently skipped', async () => {
const item = rssItem(GHOST);
await expectAll('FAIL', {
'metadata: single quotes': withText('metadata', (t) => edit(t, '\n];', `\n${metaRow(GHOST).replace(/"/g, "'")}\n];`)),
'metadata: spread': withText('metadata', (t) => edit(t, '\n];', '\n ...morePosts,\n];')),
'rss: attribute on item': withText('rss', (t) => edit(t, ' </channel>', `${item.replace('<item>', '<item xml:lang="en">')}\n </channel>`)),
'rss: item without a link': withText('rss', (t) => edit(t, ' </channel>', `${item.replace(/ *<link>.*\n/, '')}\n </channel>`)),
'llms: star bullet': withText('llms', (t) => edit(t, '- [About]', `${llmsPost(GHOST).replace('- ', '* ')}\n- [About]`)),
'llms: no description': withText('llms', (t) => edit(t, '- [About]', `- [Ghost](${postUrl(GHOST.slug)})\n- [About]`)),
});
});

test('07 FAIL commented-out entry is not counted as published', async () => {
await expectAll('FAIL', {
'metadata: line comment': withText('metadata', (t) => edit(t, metaRow(MATH), `//${metaRow(MATH)}`)),
'metadata: block comment': withText('metadata', (t) => edit(t, metaRow(MATH), `/*\n${metaRow(MATH)}\n*/`)),
'rss: XML comment': withText('rss', (t) => edit(t, rssItem(MATH), `<!--\n${rssItem(MATH)}\n-->`)),
});
});

/* ---------- must FAIL: identity ---------- */

test('08 FAIL duplicate in any one input', async () => {
const twice = [...POSTS, MATH];
await expectAll('FAIL', {
source: build({ source: twice }), metadata: build({ meta: twice }), rss: build({ feed: twice }), llms: build({ index: twice }),
'source: same slug, two dates': build({ source: [...POSTS, { ...MATH, date: '2026-03-10' }] }),
});
});

test('09 FAIL same count, wrong posts', async () => {
const swapped = [NAP, LIST, GHOST];
const doubled = [NAP, LIST, LIST];
await expectAll('FAIL', {
'metadata: ghost for real': build({ meta: swapped }), 'metadata: copy for missing': build({ meta: doubled }),
'rss: ghost for real': build({ feed: swapped }), 'rss: copy for missing': build({ feed: doubled }),
'llms: ghost for real': build({ index: swapped }), 'llms: copy for missing': build({ index: doubled }),
'all outputs agree, source differs': build({ meta: swapped, feed: swapped, index: swapped }),
});
});

test('10 FAIL wrong host, including hosts that contain the right one', async () => {
const host = new URL(ORIGIN).host;
const right = postUrl(MATH.slug);
const cases = {};
for (const origin of [`https://${host}.evil.test`, `https://${host}@evil.test`, `https://www.${host}`, `http://${host}`, `https://evil.test/?u=${ORIGIN}`]) {
const wrong = right.replace(ORIGIN, () => origin);
cases[`rss link and guid ${origin}`] = withText('rss', (t) => t.replaceAll(right, () => wrong));
cases[`rss guid only ${origin}`] = withText('rss', (t) => edit(t, `>${right}</guid>`, `>${wrong}</guid>`));
cases[`rss link only ${origin}`] = withText('rss', (t) => edit(t, `<link>${right}`, `<link>${wrong}`));
cases[`llms ${origin}`] = withText('llms', (t) => edit(t, right, wrong));
}
await expectAll('FAIL', cases);
});

test('11 FAIL near-miss URLs are not normalized into a match', async () => {
const right = postUrl(MATH.slug);
const flipped = right.endsWith('/') ? right.slice(0, -1) : `${right}/`;
const cases = {};
for (const wrong of [flipped, right.replace('dad-math', 'Dad-Math'), right.replace('dad-math', 'dad%2Dmath'), `${right}?utm_source=rss`, `${right}#top`, right.replace('dad-math', 'x/../dad-math')]) {
cases[`rss ${wrong}`] = withText('rss', (t) => t.replaceAll(right, () => wrong));
cases[`llms ${wrong}`] = withText('llms', (t) => edit(t, right, wrong));
}
await expectAll('FAIL', cases);
});

test('12 FAIL right values attached to the wrong post', async () => {
const guid = (p) => `>${postUrl(p.slug)}</guid>`;
const swapDates = [NAP, { ...LIST, date: MATH.date, pubDate: MATH.pubDate }, { ...MATH, date: LIST.date, pubDate: LIST.pubDate }];
await expectAll('FAIL', {
'rss: guids swapped between two items': withText('rss', (t) => edit(edit(edit(t, guid(LIST), '>HOLD</guid>'), guid(MATH), guid(LIST)), '>HOLD</guid>', guid(MATH))),
'metadata: dates swapped': build({ meta: swapDates }),
'rss: dates swapped': build({ feed: swapDates }),
});
});

/* ---------- must FAIL: dates ---------- */

test('13 FAIL date drift, including dates that still parse', async () => {
const cases = { 'metadata one day late': build({ meta: [NAP, LIST, { ...MATH, date: '2026-03-10' }] }) };
for (const wrong of [
'Tue, 10 Mar 2026 12:00:00 GMT', // next day
'Mon, 09 Mar 2026 00:00:00 GMT', // midnight: shows as March 8 in the US
'Mon, 09 Mar 2026 12:00:00 -0600', // local noon
'Tue, 09 Mar 2026 12:00:00 GMT', // wrong weekday, which Date.parse ignores
'2026-03-09T12:00:00Z', // right instant, not RFC 822
'',
]) cases[`rss pubDate "${wrong}"`] = build({ feed: [NAP, LIST, { ...MATH, pubDate: wrong }] });
const impossible = { ...LIST, date: '2026-02-30', pubDate: 'Mon, 02 Mar 2026 12:00:00 GMT' }; // February 30 rolled over
const all = [NAP, impossible, MATH];
cases['impossible date everywhere, rolled over in rss'] = build({ source: all, meta: all, feed: all, index: all });
await expectAll('FAIL', cases);
});

/* ---------- must FAIL: missing evidence and allowlist ---------- */

test('14 FAIL missing or empty input, including everything empty', async () => {
const none = { source: [], meta: [], feed: [], index: [] };
await expectAll('FAIL', {
'source undefined': { ...build(), source: undefined }, 'source empty': build({ source: [] }),
'all four empty': build(none),
'metadata file empty': withText('metadata', () => ''), 'rss file empty': withText('rss', () => ''), 'llms file empty': withText('llms', () => ''),
'post missing from source': build({ source: [NAP, LIST] }),
'post missing from metadata': build({ meta: [NAP, LIST] }), 'post missing from rss': build({ feed: [NAP, LIST] }), 'post missing from llms': build({ index: [NAP, LIST] }),
});
});

test('15 FAIL unlisted resources, and static pages in the feed', async () => {
const extra = (url) => withText('llms', (t) => edit(t, '- [About]', `${llmsLine('Extra', url, 'x')}\n- [About]`));
await expectAll('FAIL', {
'llms: unknown page': extra(`${ORIGIN}/drafts/`),
'llms: name that starts like a permitted page': extra(`${ORIGIN}/about-old/`),
'llms: page under a permitted page': extra(`${ORIGIN}/archiveprivate/`),
'llms: unknown file': extra(`${ORIGIN}/notes.pdf`),
'llms: permitted file on another host': extra('https://evil.test/rss.xml'),
'llms: permitted file with a query': extra(`${ORIGIN}/rss.xml?draft=1`),
'llms: permitted page listed twice': extra(`${ORIGIN}/about`),
'rss: static page': build({ feed: [...POSTS, { ...MATH, slug: 'about' }] }),
'rss: xml file': withText('rss', (t) => edit(t, ' </channel>', `${rssItem(GHOST).replaceAll(postUrl(GHOST.slug), `${ORIGIN}/sitemap.xml`)}\n </channel>`)),
});
});

