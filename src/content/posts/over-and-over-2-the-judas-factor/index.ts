import type { BlogPost } from '../../postTypes';
import cardImage from './card-image.webp';
import heroImage from './hero-image.webp';
import bodyImageOne from './body-image-1.webp';
import bodyImageTwo from './body-image-2.webp';

const post: BlogPost = {
  slug: 'over-and-over-2-the-judas-factor',
  title: 'Over and Over #2 — The Judas Factor',
  excerpt: 'Some songs nourish something in me. Others make me wonder why I care so much about admitting that I love them.',
  section: 'music-playlists',
  publishedAt: '2026-12-23',
  status: 'Recent',
  cardImage,
  cardAlt: 'Our Old Dad bearded skeleton mascot sheepishly hiding a Whitesnake record sleeve behind his back.',
  heroImage,
  heroAlt: 'An older listener enjoys a flamboyant 1980s rock guitarist, sports car, and giant wind machine.',
  bodyHtml: `
    <p>My Over and Over playlist is up to nine songs now. These aren't nine songs that have recently grabbed me. I'm reaching back through my life, remembering songs that, at one time or another, I couldn't seem to get enough of.</p>
    <p>That probably happens to me two or three times a year. I've undoubtedly forgotten many of them, and I'm sure some of them would annoy the fuck out of me if I heard them today. But there are probably a hundred or so that still have something for me.</p>
    <p>What's interesting about playing these nine songs together is that it feels like no time passes at all. It transports me.</p>
    <p>I don't necessarily feel compelled to play these songs anymore, but when I do, there's still something there. Sometimes it's the message, sometimes it's the feeling, sometimes it's the tone. Sometimes I have no idea what it is.</p>
    <p>It's almost like a vitamin. It nourishes some part of me without my necessarily understanding what that part is or why it needs nourishing.</p>
    <figure class="post-figure">
      <img src="${bodyImageOne}" alt="Miniature vinyl records spill from an open vitamin bottle." loading="lazy" decoding="async" />
    </figure>
    <p>Robin Trower's <a href="https://youtu.be/ioYRGyhLAhM" target="_blank" rel="noreferrer"><em>Long Misty Days</em></a> makes me melancholy. It can bring me to tears. And there's absolutely nothing about my affection for that song that embarrasses me.</p>
    <p>And then there's Whitesnake.</p>
    <p>I fucking love <em>Here I Go Again</em>. At several different points in my life, that song has been on heavy rotation. And yet there's something about Whitesnake that embarrasses me. There's a cheese factor that I can't quite get past, even though it apparently has no bearing on how much I enjoy the song.</p>
    <p>In a vacuum, it's one of my favorites. But catch me singing along to it and I might become Judas and denounce the whole fucking band.</p>
    <figure class="post-figure">
      <img src="${bodyImageTwo}" alt="A dad sings enthusiastically in a car while two laughing children sit in their rear car seats." loading="lazy" decoding="async" />
    </figure>
    <p>Maybe it's the performative nature of it all. Maybe it's my general disdain for all things '80s, despite being largely made of the '80s myself.</p>
    <p>I don't know.</p>
    <p>But apparently, the part of me that loves music and the part of me that wants to have good taste in music aren't always on speaking terms.</p>
    <div class="ood-playlist-player">
      <iframe title="Whitesnake — Here I Go Again (official music video)" src="https://www.youtube-nocookie.com/embed/WyF8RHM1OCg" frameborder="0" loading="lazy" allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
    </div>
    <div class="post-links">
      <a class="button button--primary" href="https://www.youtube.com/playlist?list=PLKeCv4_3aEaE" target="_blank" rel="noreferrer">Over and Over — YouTube Playlist</a>
      <a class="button button--ghost" href="https://youtu.be/WyF8RHM1OCg" target="_blank" rel="noreferrer">Here I Go Again — YouTube</a>
      <a class="button button--ghost" href="/post/over-and-over">The original Over and Over post</a>
    </div>
    <section class="post-reader-cta" aria-labelledby="judas-song-cta">
      <h2 id="judas-song-cta">What's your Judas song?</h2>
      <p>The song you love but might be a little embarrassed to get caught singing.</p>
      <a class="button post-reader-cta__button" href="/contact">Tell me yours</a>
    </section>
  `,
};

export default post;
