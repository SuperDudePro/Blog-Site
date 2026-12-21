import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { readPosts } from '../scripts/read-posts.mjs';

// Run the actual production model on Node 20, 22 or 24. The repo already
// uses TypeScript to parse posts; no extra dependency or test-only model.
const { buildPlaylistDirectory, categories, directoryPlaylistIds, entriesForCategory, loadDirectoryPosts } =
  process.features.typescript
    ? await import('../src/content/playlistDirectory.ts')
    : await (async () => {
        const ts = createRequire(import.meta.url)('typescript');
        const source = readFileSync(new URL('../src/content/playlistDirectory.ts', import.meta.url), 'utf8');
        const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
        return import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
      })();

const music = readPosts().filter(post => post.section === 'music-playlists');
const numbered = music.filter(post => /^Straight Greats No\.\s*\d+:/i.test(post.title));
const hrefs = post => [...post.bodyHtml.matchAll(/\bhref=(?:"([^"]*)"|'([^']*)')/gi)]
  .map(m => (m[1] ?? m[2]).replaceAll('&amp;', '&'));
const youtubeLinks = post => hrefs(post).flatMap(href => {
  try {
    const url = new URL(href);
    return ['youtube.com', 'www.youtube.com', 'music.youtube.com'].includes(url.hostname) && url.searchParams.has('list') ? [url] : [];
  } catch { return []; }
});
const entries = buildPlaylistDirectory(music, hrefs);
const byId = new Map(entries.map(entry => [entry.playlist.id, entry]));
const ownedInventorySnapshot = [
  'PLKqhESU25rZs', 'PLJngcclfZ4hw', 'PLGWTRVSj7pzs', 'PLKdFg3sCanAc',
  'PLaTUDkmoLmiY', 'PLeIYOcI6NDh0', 'PLG4FxJ0KHX58', 'PLKD5ZqhVcm1g',
  'PLGck6rFcDtTE', 'PLUPi6_JoWgyI', 'PLfY6ggILXuf8', 'PLMN1VkF5l6d0',
  'PLVk3UJeVFX7I', 'PLB6srd_Z0UfQ', 'PLRlr-UN4_b6I', 'PLFQOgHMDLmVs', 'PLe9vndU6dOhQ', 'PLJgE1qUeneKE',
];
// Snapshot checked against the connected Our Old Dad YouTube public inventory 2026-11-11.
// Added the owner-approved Stevie Wonder playlist on 2026-11-26.
// Added the owner-approved Sammy Hagar playlist on 2026-12-06.
// This is a minimum reviewed regression baseline, not a playlist registry or a production data source.
// New owner-approved articles may add IDs and updates without rewriting this baseline.
// Article link ownership remains an editorial approval requirement; a PL prefix alone is not ownership proof.

test('numbered Straight Greats runs remain consecutive and appear in both series and artist categories', () => {
  const numbers = numbered.map(p => Number(p.title.match(/No\.\s*(\d+)/i)[1])).sort((a,b) => a-b);
  assert.ok(numbers.length >= 6, 'The six reviewed runs must remain');
  assert.deepEqual(numbers, Array.from({ length: numbers.length }, (_, i) => i + 1));
  const straight = entriesForCategory(entries, 'Straight Greats');
  const artists = entriesForCategory(entries, 'Artist');
  for (const post of numbered) {
    const entry = straight.find(entry => entry.post.slug === post.slug);
    assert.ok(entry, post.slug);
    assert.ok(artists.includes(entry), post.slug + ': missing from Artist');
  }
});

test('OOD playlists use valid, regular YouTube links and music post slugs are unique', () => {
  assert.equal(new Set(music.map(p => p.slug)).size, music.length);
  for (const post of music) {
    if (post.slug === 'within-a-listen') continue; // Commercial albums
    for (const url of youtubeLinks(post)) {
      assert.ok(['youtube.com', 'www.youtube.com'].includes(url.hostname), post.slug + ': unexpected source');
      assert.equal(directoryPlaylistIds([url.href]).length, 1, post.slug + ': invalid playlist URL');
    }
  }
});

test('directory contains exactly one card per reviewed playlist, excludes commercial albums and retains both monthly updates', () => {
  assert.equal(byId.size, entries.length);
  for (const id of ownedInventorySnapshot) assert.ok(byId.has(id), 'Missing reviewed playlist: ' + id);
  const shared = byId.get('PLGWTRVSj7pzs');
  assert.equal(shared.post.slug, '2000-or-so-things');
  const related = shared.relatedPosts.map(post => post.slug);
  assert.ok(related.includes('2000-or-so-things-november-2026'));
  assert.ok(related.includes('2000-or-so-things-thanksgiving-2026'));
  assert.equal(new Set(related).size, related.length);
  assert.ok(related.indexOf('2000-or-so-things-november-2026') < related.indexOf('2000-or-so-things-thanksgiving-2026'));
  assert.ok(entries.every(entry => entry.post.slug !== 'within-a-listen'));
  assert.equal(directoryPlaylistIds(hrefs(music.find(post => post.slug === 'within-a-listen'))).length, 0);
});

test('reviewed playlists are in their intended categories including artist overlaps', () => {
  const expected = {
    Year: ['PLB6srd_Z0UfQ', 'PLUPi6_JoWgyI', 'PLfY6ggILXuf8', 'PLFQOgHMDLmVs'],
    Era: ['PLKqhESU25rZs', 'PLJngcclfZ4hw'],
    Artist: ['PLKdFg3sCanAc', 'PLVk3UJeVFX7I', 'PLMN1VkF5l6d0', 'PLe9vndU6dOhQ', 'PLJgE1qUeneKE'],
    'Straight Greats': ['PLGck6rFcDtTE', 'PLKD5ZqhVcm1g', 'PLG4FxJ0KHX58', 'PLeIYOcI6NDh0', 'PLaTUDkmoLmiY', 'PLRlr-UN4_b6I'],
    Misc: ['PLGWTRVSj7pzs'],
  };
  for (const [group, ids] of Object.entries(expected)) {
    const selected = entriesForCategory(entries, group);
    for (const id of ids) {
      assert.equal(byId.get(id).category, group, id);
      assert.ok(selected.includes(byId.get(id)), group + ': ' + id);
    }
  }
  assert.deepEqual(entriesForCategory(entries, 'All'), entries);
  assert.deepEqual(categories, ['All', 'Year', 'Era', 'Artist', 'Straight Greats', 'Misc']);
});

test('links validate origin, path, protocol and ID, and duplicate IDs collapse', () => {
  assert.deepEqual(directoryPlaylistIds([
    'https://www.youtube.com/playlist?list=PLvalid_1-2',
    'https://youtube.com/watch?v=abc&list=PLvalid_1-2',
    'https://youtube.com/playlist?list=PLsecond&si=abc',
    'https://youtube.com/playlist?list=OLAKcommercial',
    'https://music.youtube.com/playlist?list=PLother',
    'http://youtube.com/playlist?list=PLother',
    'https://youtube.com.evil.test/playlist?list=PLother',
    'https://evil.test/?list=PLother',
    'https://evil.test@youtube.com/playlist?list=PLother',
    'https://youtube.com:1234/playlist?list=PLother',
    'https://youtube.com/redirect?list=PLother',
    'https://youtube.com/playlist?list=PLbad%20id',
    'https://youtube.com/playlist?list=PL',
    'https://youtube.com/playlist?list=PLone&list=PLtwo',
    'https://youtube.com/playlist?list=',
    '/playlist?list=PLrelative',
    'not a URL',
  ]), ['PLvalid_1-2', 'PLsecond']);
});

test('artist names match complete slug tokens; ties choose a stable original and duplicate update links collapse', () => {
  const fixture = (slug, publishedAt = '2026-01-01', title = slug) => ({ slug, publishedAt, title, bodyHtml: '' });
  const rem = fixture('rem-great-songs');
  const miscellaneous = fixture('remember-the-summer');
  const older = fixture('a-original');
  const update = fixture('z-update');
  const fixtures = [update, miscellaneous, older, rem, update];
  const links = post => {
    const id = post === rem ? 'PLrem' : post === miscellaneous ? 'PLmisc' : 'PLshared';
    return ['https://youtube.com/playlist?list=' + id, 'https://youtube.com/playlist?list=' + id];
  };
  const built = buildPlaylistDirectory(fixtures, links);
  assert.deepEqual(built, buildPlaylistDirectory([...fixtures].reverse(), links));
  assert.deepEqual(built.find(entry => entry.playlist.id === 'PLrem').artists, ['R.E.M.']);
  assert.equal(built.find(entry => entry.playlist.id === 'PLmisc').category, 'Misc');
  const shared = built.find(entry => entry.playlist.id === 'PLshared');
  assert.equal(shared.post, older);
  assert.deepEqual(shared.relatedPosts, [update]);
});

test('each reviewed directory card has accessible source artwork', () => {
  for (const id of ownedInventorySnapshot) {
    const { post } = byId.get(id);
    assert.ok((post.hasCardImage || /\bcardImage\s*,/.test(post.source)) && post.hasCardAlt || (post.hasHeroImage || /\bheroImage\s*,/.test(post.source)) && post.hasHeroAlt, post.slug + ': card artwork/alt missing');
    assert.ok(post.importedImages.length > 0, post.slug + ': artwork import missing');
  }
});

test('loading one rejected or missing music post leaves the other playlists usable', async () => {
  const original = music.find(post => post.slug === '2000-or-so-things');
  const result = await loadDirectoryPosts([original.slug, 'rejected', 'missing', 'sync-error'], slug => {
    if (slug === 'sync-error') throw new Error('sync failure');
    if (slug === 'rejected') return Promise.reject(new Error('chunk failure'));
    return Promise.resolve(slug === original.slug ? original : undefined);
  });
  assert.equal(result.incomplete, true);
  assert.deepEqual(result.posts, [original]);
  assert.equal(buildPlaylistDirectory(result.posts, hrefs)[0].playlist.id, 'PLGWTRVSj7pzs');
  assert.deepEqual(await loadDirectoryPosts([original.slug], async () => original), { posts: [original], incomplete: false });
});
