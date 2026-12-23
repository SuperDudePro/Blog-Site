import type { BlogPost } from '../../postTypes';
import cardImage from './card-image.webp';
import heroImage from './hero-image.webp';
import bodyImage1 from './body-image-1.webp';
import bodyImage2 from './body-image-2.webp';

const post: BlogPost = {
  slug: "the-fourteen-year-internship",
  title: "The Fourteen-Year Internship",
  excerpt: "Why should fourteen years of a kid’s life be worth any less than fourteen years of mine?",
  section: 'diary',
  format: 'junk-drawer',
  publishedAt: '2026-12-23',
  status: 'Recent',
  cardImage,
  cardAlt: "A child climbs beside a giant hourglass.",
  heroImage,
  heroAlt: "A junk drawer represents fourteen years of childhood and schooling.",
  bodyHtml: `
    <p><strong>The Junk Drawer — WTF's Up With That?</strong></p>
    <p><em>Random shit I've been thinking about. Some of it might turn into something bigger, some of it probably won't. Either way, I'd love to hear what you think.</em></p>
    <p>At my age, you couldn't sell me on a fourteen-year internship. I don't care what you're going to teach me. I'm not giving you fourteen years of my life.</p>
    <p>Why should that time have been worth any less to me when I was four?</p>
    <p>A year of preschool, a year of kindergarten, and twelve years of elementary and secondary school. Fourteen years.</p>
    <p>As my two oldest kids are finally finishing up, I'm looking back on those years, and if I'm honest, I think school was largely a waste of time for both of them.</p>
    <p>That's a pretty extraordinary thing to say considering that one of them was student body president, a debate champion, a varsity athlete, an early graduate, and will have completed the equivalent of her first year of college.</p>
    <p>She did pretty much everything we ask kids to do. And I still think it was a shitty bargain when I consider what else she could have done with fourteen years of her life.</p>
    <figure class="post-figure"><img src="${bodyImage1}" alt="Academic achievements set against the passage of time." loading="lazy" decoding="async" /></figure>
    <p>Teaching high school seniors hasn't made me feel any better about those fourteen years. Some of the hardest work I do in my classroom is getting kids to stop worrying about what I want them to do and start thinking for themselves. After fourteen years of education, I shouldn't have to work this hard at that.</p>
    <p>Why don't we value a kid's time as much as we value an old man's?</p>
    <p>I think some of it comes down to our own convenience. We need somewhere for the kids to go. I get that. But there are a million other things they could be doing while they're there.</p>
    <figure class="post-figure"><img src="${bodyImage2}" alt="A child daydreams beyond the classroom window." loading="lazy" decoding="async" /></figure>
    <p>It's one of the reasons I've been working on <a href="https://lifeeducation.org/">LifeEducation</a>. I've got two more little ones, and I'm increasingly unwilling to make that same bargain on their behalf.</p>
    <p>If you're going to force my kids to spend fourteen years of their lives in an institution, they better get a hell of a lot more out of it than they are right now.</p>
    <p>Would you make the same bargain with fourteen years of your own life? <a href="https://ourolddad.com/contact">Let me know.</a></p>
  `,
};
export default post;
