import {readDirectory} from '../../ood-candidate/directory';
import { useEffect, useState } from 'react';
import { getPostsForSection, loadPostBySlug } from '../content/loadPosts';
import { SiteLink } from '../components/SiteLink';
import { postPath } from '../routes';
import { site } from '../data/siteContent';
import skull from '../assets/playlist-skull-transparent.webp';
import { YouTubePlaylistPlayers } from '../components/YouTubePlaylistPlayers';
import { buildPlaylistDirectory, categories, entriesForCategory, loadDirectoryPosts } from '../content/playlistDirectory';
import type { Category, Entry } from '../content/playlistDirectory';
import './PlaylistDirectoryPage.css';

const musicPosts = getPostsForSection('music-playlists');
function PlaylistCard({ entry }: { entry: Entry }) {
  const { post } = entry;
  const coverSrc = post.cardImage || post.heroImage;
  return <article className="playlist-directory__card">
    {coverSrc ? <div className="playlist-directory__artwork">
      <img src={coverSrc} alt={post.cardAlt || post.heroAlt || `Artwork for ${post.title}`} loading="lazy" decoding="async" />
    </div> : null}
    <div className="playlist-directory__card-heading">
      <h3>{post.title}</h3>
      {entry.artists.length ? <p className="playlist-directory__artist">{entry.artists.join(', ')}</p> : null}
    </div>
    <YouTubePlaylistPlayers post={post} playlists={[entry.playlist]} showLinks />
    <div className="playlist-directory__story">
      <SiteLink href={postPath(post.slug)}>Read the story</SiteLink>
      {entry.relatedPosts.length > 0 ? <div className="playlist-directory__updates">
        <span>Playlist updates:</span>
        {entry.relatedPosts.map(update => <SiteLink key={update.slug} href={postPath(update.slug)}>{update.title}</SiteLink>)}
      </div> : null}
    </div>
  </article>;
}
export function PlaylistDirectoryPage() {
  const [entries, setEntries] = useState<Entry[]>(() => readDirectory() ?? []);
  const [loading, setLoading] = useState(() => readDirectory() === undefined);
  const [active, setActive] = useState<Category>('All');
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    if (readDirectory() !== undefined) return;
    let mounted = true;
    void loadDirectoryPosts(musicPosts.map(post => post.slug), loadPostBySlug).then(({ posts, incomplete }) => {
      if (!mounted) return;
      setEntries(buildPlaylistDirectory(posts, post => {
        const document = new DOMParser().parseFromString(post.bodyHtml, 'text/html');
        return Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'), anchor => anchor.getAttribute('href') || '');
      }));
      setLoadError(incomplete);
    }).catch(() => { if (mounted) setLoadError(true); }).finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, []);
  const matching = entriesForCategory(entries, active);
  const sorted = [...matching].sort((a,b) => a.post.title.localeCompare(b.post.title));
  return <div className="page-wrap playlist-directory">
    <header className="playlist-directory__intro">
      <div className="playlist-directory__intro-copy">
        <span className="eyebrow">OOD Playlists</span>
        <h1>Just the playlists.</h1>
        <p className="lead">All the music in one place. Pick a category, press play, and skip the essays unless you want the stories behind the songs.</p>
        <div className="playlist-directory__channel-links">
          <SiteLink className="text-link" href="/section/music-playlists">Browse the music posts</SiteLink>
          <a className="text-link" href={site.youtubeUrl} target="_blank" rel="noopener noreferrer">Visit our YouTube channel</a>
        </div>
      </div>
      <img className="playlist-directory__skull" src={skull} alt="A bearded Our Old Dad skull wearing sunglasses and headphones while enjoying music." width="340" height="340" />
    </header>
    <nav className="playlist-directory__tabs" aria-label="Playlist categories">
      {categories.map(group => <button type="button" key={group} aria-pressed={active === group} onClick={() => setActive(group)}>{group === 'Misc' ? 'Miscellaneous' : group}{!loading ? ` (${entriesForCategory(entries, group).length})` : ''}</button>)}
    </nav>
    <section className="playlist-directory__content" aria-live="polite">
      <h2>{active === 'All' ? 'All playlists' : active === 'Misc' ? 'Miscellaneous' : active}</h2>
      {active === 'Artist' ? <p>Artist favorites and Straight Greats are collected together here. Browse the album-run series separately under Straight Greats.</p> : null}
      {loadError ? <p role="status">Some music posts could not be loaded. This list may be incomplete; try refreshing the page.</p> : null}
      {loading ? <p>Loading playlists…</p> : sorted.length ? <div className="playlist-directory__grid">{sorted.map(entry => <PlaylistCard key={entry.playlist.id} entry={entry} />)}</div> : <p>No playlists in this category yet. Browse the music posts or visit the YouTube channel to listen.</p>}
    </section>
  </div>;
}
