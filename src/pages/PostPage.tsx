import {ReaderCommentsMount} from '../shared/comments/ReaderCommentsMount';
import { useEffect, useState } from 'react';
import { FeaturedImage } from '../components/FeaturedImage';
import { PostCard } from '../components/PostCard';
import { PostResponsePrompt } from '../components/PostResponsePrompt';
import { SharePost } from '../components/SharePost';
import { SiteLink } from '../components/SiteLink';
import { YouTubePlaylistPlayers, extractYouTubePlaylists } from '../components/YouTubePlaylistPlayers';
import { SubscribeForm } from '../components/SubscribeForm';
import { formatPostDate, getPostCategoryKey, getPostCategoryName, getPostMetadataBySlug, getRelatedPosts, loadPostBySlug } from '../content/loadPosts';
import type { BlogPost, PostMetadata } from '../content/postTypes';
import narrations from '../content/narrations.json';
import { site } from '../data/siteContent';
import { sectionPath } from '../routes';

type Props = { slug: string };

function PostHero({ post }: { post: PostMetadata }) {
  return (
    <header className="page-hero page-hero--post post-hero-heading">
      <h1>{post.title}</h1>
      <span className="eyebrow">{getPostCategoryName(post)}</span>
      <p className="lead">{post.excerpt}</p>
      <p className="post-page__meta">{formatPostDate(post)}</p>
      <div className="hero__actions">
        <SiteLink className="button button--primary" href={sectionPath(getPostCategoryKey(post))}>More in this category</SiteLink>
        {post.section === "music-playlists" ? <SiteLink className="button button--ghost" href="/playlists">All playlists</SiteLink> : <SiteLink className="button button--ghost" href="/archive">Search the archive</SiteLink>}
      </div>
    </header>
  );
}
function PostNarration({ slug }: { slug: string }) {
  const narration = (narrations as Record<string, { src: string; durationSeconds: number }>)[slug];
  if (!narration) return null;
  const duration = `${Math.floor(narration.durationSeconds / 60)}:${String(narration.durationSeconds % 60).padStart(2, '0')}`;
  return (
    <section id="listen" className="post-narration" aria-label="Listen to this post">
      <div><strong>Listen to this post</strong><span> · {duration}</span></div>
      <audio controls preload="none" aria-label="Listen to this post" src={narration.src}>
        <a href={narration.src}>Listen to the MP3</a>
      </audio>
    </section>
  );
}

function PostHeroImage({ post }: { post: PostMetadata }) {
  return <div className="page-hero page-hero--post post-hero-image"><FeaturedImage src={post.heroImage} alt={post.heroAlt} className="feature-image" /></div>;
}

export function PostPage({ slug }: Props) {
  const [post, setPost] = useState<BlogPost>();
  const [loadedSlug, setLoadedSlug] = useState('');

  useEffect(() => {
    let active = true;
    setPost(undefined);
    setLoadedSlug('');
    void loadPostBySlug(slug)
      .then((loadedPost) => {
        if (active) setPost(loadedPost);
      })
      .catch(() => {
        if (active) setPost(undefined);
      })
      .finally(() => {
        if (active) setLoadedSlug(slug);
      });
    return () => { active = false; };
  }, [slug]);

  const metadata = getPostMetadataBySlug(slug);

  if (loadedSlug !== slug) {
    // Render the hero from metadata while the body chunk loads so the layout does not jump.
    if (metadata) {
      return (
        <div className="page-wrap">
          <PostHero post={metadata} />
          <PostNarration slug={metadata.slug} />
          <PostHeroImage post={metadata} />
          <article className="post-article" aria-busy="true"><p className="lead">Loading post…</p></article>
        </div>
      );
    }
    return <div className="page-wrap"><section className="page-hero"><p className="lead">Loading post…</p></section></div>;
  }

  if (!post) {
    return (
      <div className="page-wrap">
        <section className="page-hero">
          <div>
            <span className="eyebrow">not found</span>
            <h1>That post is not here.</h1>
            <p className="lead">That link does not point to a post that exists here.</p>
            <div className="hero__actions"><SiteLink className="button button--primary" href={sectionPath('everything')}>Browse everything</SiteLink></div>
          </div>
          <FeaturedImage />
        </section>
      </div>
    );
  }

  const related = getRelatedPosts(post);
  const shareUrl = new URL(`/post/${post.slug}`, site.url).href;
  const shareImageSource = post.cardImage ?? post.heroImage;
  const shareImage = shareImageSource ? new URL(shareImageSource, site.url).href : undefined;

  return (
    <div className="page-wrap">
      <article data-static-post="">
      <PostHero post={post} />
      <PostNarration slug={post.slug} />
      <PostHeroImage post={post} />

      {post.section === "music-playlists" ? <nav className="content-band" aria-label="Playlist directory"><SiteLink className="button button--ghost" href="/playlists">Browse all playlists by year, era, artist, Straight Greats, or miscellaneous</SiteLink></nav> : null}
      {post.section === 'music-playlists' && extractYouTubePlaylists(post).length > 0 ? <section className="music-post__playlists" aria-label="Listen to the playlists"><h2>Listen here</h2><YouTubePlaylistPlayers key={post.slug} post={post} playlists={extractYouTubePlaylists(post)} /></section> : null}
      <div className="post-article">
        <div dangerouslySetInnerHTML={{ __html: post.bodyHtml }} />
        {post.slug === slug && <ReaderCommentsMount post={post.slug} fallback={<PostResponsePrompt key={post.slug} slug={post.slug} title={post.title} />} />}
        <SharePost title={post.title} excerpt={post.excerpt} url={shareUrl} {...(shareImage ? { image: shareImage } : {})} />
      </div>
      </article>
      {related.length > 0 && (
        <section className="content-band" aria-labelledby="related-posts-title">
          <div className="section-heading"><span className="eyebrow">keep reading</span><h2 id="related-posts-title">Related pieces</h2></div>
          <div className="post-grid">{related.map((item) => <PostCard key={item.slug} post={item} />)}</div>
        </section>
      )}
      <SubscribeForm />
    </div>
  );
}
