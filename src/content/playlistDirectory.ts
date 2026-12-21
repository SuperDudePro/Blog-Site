import type { BlogPost } from './postTypes';

export const categories = ['All', 'Year', 'Era', 'Artist', 'Straight Greats', 'Misc'] as const;
export type Category = typeof categories[number];
export type Entry = {
  post: BlogPost;
  playlist: { id: string };
  relatedPosts: BlogPost[];
  artists: string[];
  category: Exclude<Category, 'All'>;
};

const artistNames: Record<string, string> = {
  'bad-company': 'Bad Company', 'joe-walsh': 'Joe Walsh', journey: 'Journey',
  'stevie-wonder': 'Stevie Wonder', 'sammy-hagar': 'Sammy Hagar',
  radiohead: 'Radiohead', aerosmith: 'Aerosmith', rem: 'R.E.M.',
  'rolling-stones': 'The Rolling Stones', 'pink-floyd': 'Pink Floyd', 'the-cult': 'The Cult',
};

function hasSlugTokens(slug: string, tokens: string) {
  return ('-' + slug.toLowerCase() + '-').includes('-' + tokens + '-');
}

function getArtists(post: BlogPost) {
  return Object.entries(artistNames)
    .filter(([key]) => hasSlugTokens(post.slug, key))
    .map(([, name]) => name);
}

function classify(post: BlogPost, artists: string[]): Entry['category'] {
  if (['straight-greats', 'three-straight', '3-straight', 'the-cult-three-great'].some(key => hasSlugTokens(post.slug, key))
    || /^Straight Greats No\.\s*\d+:/i.test(post.title)) return 'Straight Greats';
  if (/^(19|20)\d\d:/.test(post.title) || hasSlugTokens(post.slug, 'the-83-hawaii')) return 'Year';
  if (artists.length > 0) return 'Artist';
  if (['five-years-before', 'reconsider-the-80s'].some(key => hasSlugTokens(post.slug, key))) return 'Era';
  return 'Misc';
}

// Published article links remain authoritative; PL is a format check, not proof
// of channel ownership. Ownership is reviewed editorially before publication.
// Commercial album (OLAK) links belong in their stories, not this directory.
export function directoryPlaylistIds(hrefs: Iterable<string>): string[] {
  const ids = new Set<string>();
  for (const href of hrefs) {
    try {
      const url = new URL(href);
      if (url.protocol !== 'https:' || url.username || url.password || url.port
        || !['youtube.com', 'www.youtube.com'].includes(url.hostname)) continue;
      if (url.pathname !== '/playlist' && url.pathname !== '/watch') continue;
      const lists = url.searchParams.getAll('list');
      const id = lists[0];
      if (lists.length === 1 && id && /^PL[A-Za-z0-9_-]+$/.test(id)) ids.add(id);
    } catch { /* An invalid link cannot hide the other playlists. */ }
  }
  return [...ids];
}

export function buildPlaylistDirectory(posts: readonly BlogPost[], getLinks: (post: BlogPost) => Iterable<string>): Entry[] {
  const byPlaylistId = new Map<string, Entry>();
  const ordered = [...posts].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt) || a.slug.localeCompare(b.slug));
  for (const post of ordered) {
    const artists = getArtists(post);
    for (const id of directoryPlaylistIds(getLinks(post))) {
      const existing = byPlaylistId.get(id);
      if (existing) {
        if (existing.post.slug !== post.slug && !existing.relatedPosts.some(item => item.slug === post.slug)) {
          existing.relatedPosts.push(post);
        }
      } else {
        byPlaylistId.set(id, { post, playlist: { id }, relatedPosts: [], artists, category: classify(post, artists) });
      }
    }
  }
  return [...byPlaylistId.values()];
}

// Both the displayed counts and the cards use the same category selector.
export function entriesForCategory(entries: readonly Entry[], category: Category): Entry[] {
  return entries.filter(entry => category === 'All'
    || (category === 'Artist' ? entry.artists.length > 0 || entry.category === 'Straight Greats' : entry.category === category));
}

// Retain successful loads when a single post fails or is missing.
export async function loadDirectoryPosts(
  slugs: readonly string[],
  load: (slug: string) => Promise<BlogPost | undefined>,
): Promise<{ posts: BlogPost[]; incomplete: boolean }> {
  const results = await Promise.allSettled(slugs.map(async slug => load(slug)));
  const posts = results.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
  return { posts, incomplete: posts.length !== slugs.length };
}
