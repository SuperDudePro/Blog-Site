import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePostSource } from './post-parser.mjs';
import { readPosts } from './read-posts.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const narrations = JSON.parse(await readFile(path.join(rootDir, 'src/content/narrations.json'), 'utf8'));
const sitemapPath = path.join(rootDir, 'public', 'sitemap.xml');
const distDir = path.join(rootDir, 'dist');
const indexPath = path.join(distDir, 'index.html');
const manifestDir = path.join(distDir, '.vite');
const manifestPath = path.join(manifestDir, 'manifest.json');
const canonicalHost = 'https://ourolddad.com';
const staticRouteMetadata = new Map([
  ['/categories', { title: 'Categories | Our Old Dad', description: 'Browse every Our Old Dad category and find the latest post in each one.' }],
  ['/playlists', { title: 'All Playlists | Our Old Dad', description: 'Play Our Old Dad playlists by year, era, artist, Straight Greats, and miscellaneous collections.' }],
  ['/archive', { title: 'Archive | Our Old Dad', description: 'Search every published Our Old Dad post by words, section, or year.' }],
  ['/about', { title: 'About | Our Old Dad', description: 'Notes on fatherhood, music, memory, learning, and the attempt to build a bigger life while time is still on the clock.' }],
  ['/contact', { title: 'Contact | Our Old Dad', description: 'Send a note to Our Old Dad without exposing a public email address.' }],
  ['/section/everything', { title: 'Everything | Our Old Dad', description: 'All posts in one place.' }],
  ['/section/diary', { title: 'Diary of an Old Dad | Our Old Dad', description: 'Scenes, memory, family life, and the day-to-day absurdity of being an old dad.' }],
  ['/section/life-education', { title: 'Life Education | Our Old Dad', description: 'What is worth learning, how kids grow, and what makes a life feel real.' }],
  ['/section/music-playlists', { title: 'Music Playlists | Our Old Dad', description: 'Songs, seasons, road soundtracks, memory triggers, and what to put on next.' }],
  ['/section/slow-travel', { title: 'Slow Travel | Our Old Dad', description: 'Building the trip, building the life, and learning how to move more slowly on purpose.' }],
  ['/section/advice', { title: "An Old Dad's Advice | Our Old Dad", description: 'Direct pieces, sharper takes, hard-earned advice, and a little fatherly bluntness.' }],
  ['/section/junk-drawer', { title: 'Junk Drawer | Our Old Dad', description: 'Short stories, stray memories, and bits and pieces that deserve somewhere to land.' }],
]);
// The public category is the post's format when it is a dedicated series.
// Keep the underlying section in post source for Publisher compatibility.
const postCategory = (post) => post.format === 'junk-drawer' ? 'junk-drawer' : post.section;
const sectionNames = new Map([
  ['diary', 'Diary of an Old Dad'],
  ['life-education', 'Life Education'],
  ['music-playlists', 'Music Playlists'],
  ['slow-travel', 'Slow Travel'],
  ['advice', "An Old Dad's Advice"],
  ['junk-drawer', 'Junk Drawer'],
]);
// Vite's manifest maps each imported source image to its hashed built file.
const assetManifest = existsSync(manifestPath) ? JSON.parse(await readFile(manifestPath, 'utf8')) : {};

function shareImage(post) {
  const parsed = parsePostSource(post.source, post.indexPath);
  for (const [imageField, altField] of [['cardImage', 'cardAlt'], ['heroImage', 'heroAlt']]) {
    const filename = parsed.imageImports.get(parsed.identifiers.get(imageField));
    const built = filename && assetManifest[`src/content/posts/${post.folder}/${filename}`]?.file;
    if (built) return { url: `${canonicalHost}/${built}`, alt: parsed.values.get(altField) || '' };
    const external = parsed.values.get(imageField);
    if (typeof external === 'string' && /^https:\/\//.test(external)) return { url: external, alt: parsed.values.get(altField) || '' };
  }
  return undefined;
}

const postMetadata = new Map(
  readPosts()
    .filter((post) => !post.missingIndex && post.slug)
    .map((post) => [`/post/${post.slug}`, {
      title: `${post.seoTitle || post.title} | Our Old Dad`,
      description: post.seoDescription || post.excerpt,
      post,
      modifiedAt: parsePostSource(post.source, post.indexPath).values.get('modifiedAt'),
      image: shareImage(post),
    }]),
);

function escapeAttribute(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeText(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function replaceMetadata(html, name, value, attribute = 'name') {
  const pattern = new RegExp(`<meta ${attribute}="${name}" content="[^"]*" \\/>`);
  return html.replace(pattern, `<meta ${attribute}="${name}" content="${escapeAttribute(value)}" />`);
}

function staticPostBody(post) {
  // Resolve only approved local image imports using Vite's emitted asset manifest.
  // Never alter the approved article markup or image ordering.
  const parsed = parsePostSource(post.source, post.indexPath);
  const replacements = new Map();
  for (const [identifier, filename] of parsed.imageImports) {
    const built = assetManifest[`src/content/posts/${post.folder}/${filename}`]?.file;
    if (built) replacements.set(identifier, `/${built}`);
  }
  return post.bodyHtml
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/\$\{([A-Za-z_$][\w$]*)\}/g, (match, identifier) => replacements.get(identifier) ?? match);
}

function staticNarrationMarkup(slug) {
  const narration = narrations[slug];
  if (!narration) return '';
  const duration = `${Math.floor(narration.durationSeconds / 60)}:${String(narration.durationSeconds % 60).padStart(2, '0')}`;
  const src = escapeAttribute(narration.src);
  return `<section id="listen" class="post-narration" aria-label="Listen to this post"><div><strong>Listen to this post</strong><span> · ${escapeText(duration)}</span></div><audio controls preload="none" aria-label="Listen to this post" src="${src}"><a href="${src}">Listen to the MP3</a></audio></section>`;
}

function staticPostMarkup(post) {
  const body = staticPostBody(post);
  return `<main data-static-post-shell><article data-static-post><header><h1>${escapeText(post.title)}</h1><p>${escapeText(post.excerpt)}</p><p><time datetime="${escapeAttribute(post.publishedAt)}">${escapeText(post.publishedAt)}</time></p></header>${staticNarrationMarkup(post.slug)}${body}</article></main>`;
}

// Non-post pages get a crawlable shell (heading, intro, and post links) that the app replaces on load,
// so crawlers that do not run JavaScript still see content and internal links.
const publishedPosts = [...postMetadata.values()]
  .map(({ post }) => post)
  .filter((post) => post.publishedAt)
  .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));

const siteNavMarkup = `<nav aria-label="Site sections"><ul>${[
  ['/', 'Home'],
  ['/section/everything', 'Everything'],
  ...[...sectionNames].map(([key, name]) => [`/section/${key}`, name]),
  ['/playlists', 'All playlists'],
  ['/archive', 'Archive'],
  ['/categories', 'Categories'],
  ['/about', 'About'],
  ['/contact', 'Contact'],
].map(([href, label]) => `<li><a href="${href}">${escapeText(label)}</a></li>`).join('')}</ul></nav>`;

function postListMarkup(posts) {
  return `<ul>${posts.map((post) => `<li><a href="/post/${escapeAttribute(post.slug)}">${escapeText(post.title)}</a> <time datetime="${escapeAttribute(post.publishedAt)}">${escapeText(post.publishedAt)}</time><p>${escapeText(post.excerpt)}</p></li>`).join('')}</ul>`;
}

function staticPageMarkup(route, metadata) {
  const heading = route === '/' ? 'Our Old Dad' : metadata.title.replace(/ \| Our Old Dad$/, '');
  let body = '';
  const sectionKey = route.match(/^\/section\/([a-z-]+)$/)?.[1];
  if (route === '/' ) {
    body = `<h2>Latest posts</h2>${postListMarkup(publishedPosts.slice(0, 12))}`;
  } else if (sectionKey) {
    body = postListMarkup(sectionKey === 'everything' ? publishedPosts : publishedPosts.filter((post) => postCategory(post) === sectionKey));
  } else if (route === '/playlists') {
    body = '<h2>Listen by year, era, artist, Straight Greats, or miscellaneous</h2>' + postListMarkup(publishedPosts.filter(post => post.section === 'music-playlists'));
  } else if (route === '/archive') {
    body = postListMarkup(publishedPosts);
  } else if (route === '/categories') {
    body = `<ul>${[...sectionNames].map(([key, name]) => {
      const latest = publishedPosts.find((post) => postCategory(post) === key);
      return `<li><a href="/section/${key}">${escapeText(name)}</a>${latest ? ` — latest: <a href="/post/${escapeAttribute(latest.slug)}">${escapeText(latest.title)}</a>` : ''}</li>`;
    }).join('')}</ul>`;
  }
  return `<main data-static-page-shell><header><h1>${escapeText(heading)}</h1><p>${escapeText(metadata.description)}</p></header><p style="padding:0.6rem;background:#fff5d8;color:#151515">If this page appears as plain text, the site's interactive JavaScript has not loaded. In Edge, try Ctrl+Shift+R or open a new InPrivate window. If the problem persists, check whether JavaScript or an extension is blocking this site.</p>${siteNavMarkup}${body}</main>`;
}

const [sitemap, indexHtml] = await Promise.all([
  readFile(sitemapPath, 'utf8'),
  readFile(indexPath, 'utf8'),
]);

const routes = new Set();
const locationPattern = /<loc>https?:\/\/[^/]+([^<]*)<\/loc>/gi;
let match;

while ((match = locationPattern.exec(sitemap)) !== null) {
  const pathname = decodeURIComponent(match[1] || '/').replace(/\/+$/, '') || '/';
  if (pathname !== '/') routes.add(pathname);
}

// Wilbert's public OAuth disclosure page is a standalone static HTML asset copied
// from public/ by Vite; do not overwrite it with the React site shell.
for (const route of routes) {
  if (route === '/wilbert') continue;
  const relativePath = route.replace(/^\/+/, '');
  const routeDir = path.join(distDir, relativePath);
  const canonicalUrl = `${canonicalHost}${route}`;
  let routeHtml = indexHtml
    .replace(/<link rel="canonical" href="[^"]*" \/>/, `<link rel="canonical" href="${canonicalUrl}" />`);
  routeHtml = replaceMetadata(routeHtml, 'og:url', canonicalUrl, 'property');

  const metadata = postMetadata.get(route) ?? staticRouteMetadata.get(route);
  if (metadata) {
    routeHtml = routeHtml.replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeAttribute(metadata.title)}</title>`);
    routeHtml = replaceMetadata(routeHtml, 'description', metadata.description);
    routeHtml = replaceMetadata(routeHtml, 'og:title', metadata.title, 'property');
    routeHtml = replaceMetadata(routeHtml, 'og:description', metadata.description, 'property');
    routeHtml = replaceMetadata(routeHtml, 'og:type', metadata.post ? 'article' : 'website', 'property');
    routeHtml = replaceMetadata(routeHtml, 'twitter:title', metadata.title);
    routeHtml = replaceMetadata(routeHtml, 'twitter:description', metadata.description);
    const jsonLd = JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'Person', '@id': `${canonicalHost}/#author`, name: 'Will Gayhart', url: `${canonicalHost}/about` },
        { '@type': 'WebSite', '@id': `${canonicalHost}/#website`, url: `${canonicalHost}/`, name: 'Our Old Dad', description: 'Family life, slow travel, playlists, and advice from an old dad.', publisher: { '@id': `${canonicalHost}/#author` } },
        metadata.post ? {
          '@type': 'BlogPosting',
          '@id': `${canonicalUrl}#article`,
          headline: metadata.post.title,
          description: metadata.post.seoDescription || metadata.post.excerpt,
          url: canonicalUrl,
          mainEntityOfPage: canonicalUrl,
          datePublished: metadata.post.publishedAt,
          ...(metadata.modifiedAt ? { dateModified: metadata.modifiedAt } : {}),
          ...(metadata.image ? { image: metadata.image.url } : {}),
          author: { '@id': `${canonicalHost}/#author` },
          publisher: { '@id': `${canonicalHost}/#author` },
          isPartOf: { '@id': `${canonicalHost}/#website` },
          articleSection: sectionNames.get(postCategory(metadata.post)) ?? postCategory(metadata.post),
        } : {
          '@type': 'WebPage',
          '@id': `${canonicalUrl}#webpage`,
          url: canonicalUrl,
          name: metadata.title,
          description: metadata.description,
          isPartOf: { '@id': `${canonicalHost}/#website` },
        },
      ],
    }).replaceAll('<', '\\u003c');
    routeHtml = routeHtml.replace(
      /<script type="application\/ld\+json" data-site-jsonld>[\s\S]*?<\/script>/,
      `<script type="application/ld+json" data-site-jsonld>${jsonLd}</script>`,
    );
    if (metadata.image) {
      routeHtml = replaceMetadata(routeHtml, 'twitter:card', 'summary_large_image');
      const imageTags = [
        `<meta property="og:image" content="${escapeAttribute(metadata.image.url)}" />`,
        ...(metadata.image.alt ? [`<meta property="og:image:alt" content="${escapeAttribute(metadata.image.alt)}" />`] : []),
        `<meta name="twitter:image" content="${escapeAttribute(metadata.image.url)}" />`,
        ...(metadata.image.alt ? [`<meta name="twitter:image:alt" content="${escapeAttribute(metadata.image.alt)}" />`] : []),
      ];
      routeHtml = routeHtml.replace('</head>', `    ${imageTags.join('\n    ')}\n  </head>`);
    }
    const shell = metadata.post ? staticPostMarkup(metadata.post) : staticPageMarkup(route, metadata);
    routeHtml = routeHtml.replace('<div id="root"></div>', `<div id="root">${shell}</div>`);
  }

  await mkdir(routeDir, { recursive: true });
  await writeFile(path.join(routeDir, 'index.html'), routeHtml, 'utf8');
}

// The home page is dist/index.html itself; add its shell last so the other routes start from the clean template.
await writeFile(indexPath, indexHtml.replace('<div id="root"></div>', `<div id="root">${staticPageMarkup('/', {
  title: 'Our Old Dad',
  description: 'Family life, slow travel, playlists, and advice from an old dad.',
})}</div>`), 'utf8');

// The manifest is only a build input; do not deploy it.
await rm(manifestDir, { recursive: true, force: true });

console.log(`Generated static entry pages for ${routes.size} routes plus the home page shell.`);
