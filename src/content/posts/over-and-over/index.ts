import type { BlogPost } from '../../postTypes';
import heroImage from './hero-image.webp';
import cardImage from './card-image.webp';

const post: BlogPost = {
  slug: 'over-and-over',
  title: 'Over and Over',
  excerpt: 'Not necessarily my favorite songs, but the ones I couldn\'t stop playing. A growing collection of temporary musical obsessions.',
  seoTitle: 'Over and Over: Songs I Cannot Stop Playing | Our Old Dad',
  seoDescription: 'Not necessarily my favorite songs, but the ones I couldn\'t stop playing. A growing collection of temporary musical obsessions.',
  section: 'music-playlists',
  publishedAt: '2026-12-22',
  status: 'Recent',
  heroImage,
  heroAlt: 'Black, cream, gold and purple OOD Playlists banner for Over and Over, with the bearded skull mascot and repeat arrows.',
  cardImage,
  cardAlt: 'A finger pressing the previous-track button on a stereo.',
  bodyHtml: `
    <div class="post-center">
      <strong>OOD PLAYLISTS</strong><br>
      <strong>Over and Over</strong><br>
      <em>Temporary musical obsessions</em>
    </div>
    <p>There are songs that I just can't get out of my system.</p>
    <p>I'll hear something and have to play it again. And again. I'll either put it on repeat or keep hitting the back button. Sometimes I'll play it so many times that it just absorbs into the background of whatever else I'm doing.</p>
    <p>These aren't necessarily my favorite songs. That's what makes this interesting to me.</p>
    <p>Sometimes the binge lasts a day or two. Sometimes it goes on for a few months, during which I'll listen to the same song at least a few times a day. Then I get over it and don't particularly want to hear it much anymore.</p>
    <p>What is it that the song triggers? What am I getting out of hearing it for the fiftieth time that I didn't get out of hearing it for the forty-ninth?</p>
    <p>Am I even listening to it anymore, or am I just enjoying being in whatever space the song creates?</p>
    <p>Apparently, there's some science behind this. Repeated listening allows us to become more immersed in music, anticipating what's coming and almost participating in it. Eventually, we reach a point of saturation.</p>
    <p>I guess I just keep going until I've had enough.</p>
    <h2>Today's Obsession: Long Misty Days — Robin Trower</h2>
    <p>I've been going through Robin Trower's catalog lately, and for whatever reason, I never really noticed this song before.</p>
    <p>Now I can't fucking stop playing it.</p>
    <p>There's something about Trower's guitar and James Dewar's voice on this one that is tonally otherworldly to me. I don't know if that's a thing, but I think it is.</p>
    <p>Interestingly, Trower has said that the song came out of a drive through the misty English countryside in 1975. Whatever he was experiencing that day, he and Dewar managed to put some of it into a song.</p>
    <div class="post-links">
      <a class="button button--primary" href="https://youtu.be/ioYRGyhLAhM?si=WLGFeUKHAA6T2301" target="_blank" rel="noreferrer">Long Misty Days — Robin Trower</a>
    </div>
    <h2>The Playlist</h2>
    <p>I'm starting a collection called <strong>Over and Over</strong> with nine songs that have done this to me at one time or another.</p>
    <p>This isn't a greatest-hits playlist. It's more of a historical record of my temporary musical obsessions. I'll add to it whenever another song gets hold of me.</p>
    <div class="post-links">
      <a class="button button--primary" href="https://youtube.com/playlist?list=PLKeCv4_3aEaE&amp;si=BavIPNrlKsnpSmTU" target="_blank" rel="noreferrer">Over and Over — YouTube Playlist</a>
    </div>
    <p>I'm curious whether other people do this to the same extent. Do you have songs that you practically live inside for a while, only to eventually move on?</p>
    <p>And what is it about those particular songs? <a href="https://ourolddad.com/contact">Let me know.</a></p>
  `,
};

export default post;
