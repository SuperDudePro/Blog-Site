import type { BlogPost } from '../../postTypes';
import heroImage from './hero-image.webp';
import cardImage from './card-image.webp';

const post: BlogPost = {
  slug: 'sammy-hagar',
  title: 'Sammy Hagar',
  excerpt: 'A Van Halen song sent me down a Sammy Hagar rabbit hole and left me a bigger fan than I was going in.',
  seoTitle: 'Sammy Hagar Playlist: 47 Songs Featuring the Red Rocker',
  seoDescription: 'A 47-song Sammy Hagar playlist inspired by Van Halen’s “Don’t Tell Me (What Love Can Do).”',
  section: 'music-playlists',
  publishedAt: '2026-12-06',
  status: 'Recent',
  heroImage,
  heroAlt: 'Black, cream, gold and purple OOD Playlists banner for Sammy Hagar with the bearded skull mascot, record and waveform graphics.',
  cardImage,
  cardAlt: 'Charcoal illustration of an electric guitar, headphones and a collection of records.',
  bodyHtml: `
    <div class="post-center">
      <strong>OOD PLAYLISTS</strong><br>
      <strong>Sammy Hagar</strong><br>
      <em>A Sammy Hagar Rabbit Hole</em><br>
      47 TRACKS | ARTIST PLAYLIST
    </div>
    <p>Every once in a while, I get on one of those kicks where I can't stop playing a particular song. This time it was Van Halen's "Don't Tell Me (What Love Can Do)."</p>
    <p>That led to me putting together a playlist of songs featuring Sammy Hagar on vocals, and before long, I was down a bit of a Sammy Hagar rabbit hole.</p>
    <p>The deeper I got into his catalog and the more I played the playlist, the more I liked him. I've always liked Sammy, but I came away with a much greater appreciation for his body of work.</p>
    <p>That's one of the things I enjoy about putting these playlists together. Sometimes you come out of it a bigger fan than you were going in.</p>
    <p>Got a favorite Sammy Hagar song that I missed? <a href="https://ourolddad.com/contact">Let me know.</a></p>
    <div class="post-links">
      <a class="button button--primary" href="https://youtube.com/playlist?list=PLJgE1qUeneKE&amp;si=RTR9gZp-zXmBV0eB" target="_blank" rel="noreferrer">Watch on YouTube</a>
    </div>
  `,
};

export default post;
