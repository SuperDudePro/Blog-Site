import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const sitemap = readFileSync('public/sitemap.xml', 'utf8');
const routes = [...sitemap.matchAll(/<loc>https:\/\/ourolddad\.com(\/[^<]*)<\/loc>/g)].map(([, path]) => path);
assert.ok(routes.length >= 50, 'Unexpectedly short sitemap');
const origin = 'http://127.0.0.1:4175';
const server = spawn('npm', ['run', 'preview', '--', '--host', '127.0.0.1', '--port', '4175', '--strictPort'], { stdio: 'ignore', detached: true });
const results = [], errors = [];
try {
  let ready = false;
  for (let n = 0; n < 80; n++) {
    try { ready = (await fetch(origin)).ok; if (ready) break; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  assert.ok(ready, 'Preview did not start');
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox'] });
  try {
    for (const route of routes) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
      try {
        const response = await page.goto(origin + route, { waitUntil: 'domcontentloaded', timeout: 25000 });
        assert.equal(response?.status(), 200, route + ' HTTP');
        await page.locator('main h1').first().waitFor({ timeout: 16000 });
        if (route.startsWith('/post/')) await page.locator('.post-article[aria-busy]').waitFor({ state: 'detached', timeout: 16000 }).catch(() => {});
        const info = await page.evaluate(() => ({
          h1: document.querySelectorAll('main h1').length,
          main: document.querySelectorAll('main').length,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 4,
          heading: document.querySelector('main h1')?.textContent?.trim(),
          postImageCount: document.querySelectorAll('article.post-article img').length,
          images: [...document.querySelectorAll('article.post-article img')].map(el => ({ src: el.getAttribute('src'), alt: el.getAttribute('alt') })),
          invalidInternalLinks: [...document.querySelectorAll('a[href]')].filter(a => a.getAttribute('href')?.startsWith('/post/')).filter(a => !a.pathname || a.pathname === '/post/').length
        }));
        assert.equal(info.h1, 1, route + ' H1 count');
        assert.equal(info.main, 1, route + ' main count');
        assert.ok(!info.overflow, route + ' horizontal mobile overflow');
        if (route.startsWith('/post/')) {
          // Publishing 2.0 permits author-selected zero body images; validate any images that exist.
          assert.ok(info.images.every(i => i.src && i.alt !== null), route + ' image src/alt missing');
          // Force lazy inline images to load and verify decoded bytes, not just DOM tags.
          const decoded = await page.locator('article.post-article img').evaluateAll(async (images) =>
            Promise.all(images.map(async (img) => {
              img.loading = 'eager';
              const timeout = new Promise(resolve => setTimeout(() => resolve(false), 12000));
              const loaded = img.decode().then(() => true).catch(() => false);
              return { src: img.getAttribute('src'), ok: await Promise.race([loaded, timeout]) && img.naturalWidth > 0 };
            }))
          );
          const broken = decoded.filter(image => !image.ok);
          assert.deepEqual(broken, [], route + ' broken decoded body images');
        }
        assert.equal(info.invalidInternalLinks, 0, route + ' invalid post links');
        results.push({ route, status: 'pass', ...info });
      } catch (error) {
        errors.push({ route, message: error.message });
        results.push({ route, status: 'fail', message: error.message });
      } finally { await page.close(); }
    }
    // Playlist directory regression: actual mobile React behavior, not just static HTML.
    const playlistPage = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    try {
      await playlistPage.goto(origin + '/playlists', { waitUntil: 'domcontentloaded' });
      await playlistPage.locator('.playlist-directory__card').first().waitFor({ timeout: 16000 });
      const cardLocator = playlistPage.locator('.playlist-directory__card');
      const cards = () => cardLocator.count();
      const allCount = await cards();
      assert.ok(allCount >= 18, 'Playlists: retain at least the 18 reviewed unique playlists');
      assert.equal(await playlistPage.locator('[role="status"]').filter({ hasText: 'Some music posts' }).count(), 0, 'Directory must load completely');
      const readCardLinks = () => cardLocator.locator('.ood-playlist-player__actions a').evaluateAll(links => links.map(link => link.href));
      const allLinks = await readCardLinks();
      assert.equal(allLinks.length, allCount, 'Every card has a direct YouTube link');
      assert.equal(new Set(allLinks).size, allCount, 'One card per playlist');
      for (const href of allLinks) {
        const url = new URL(href);
        assert.equal(url.origin + url.pathname, 'https://www.youtube.com/playlist');
        assert.match(url.searchParams.get('list') || '', /^PL[A-Za-z0-9_-]+$/);
      }
      const storyPaths = await cardLocator.locator('.playlist-directory__story a').evaluateAll(links => links.map(link => new URL(link.href).pathname));
      assert.ok(storyPaths.length >= allCount && storyPaths.every(path => routes.includes(path)), 'Every card has a story link to a published route');
      const artwork = await cardLocator.locator('.playlist-directory__artwork img').evaluateAll(async images =>
        Promise.all(images.map(async img => {
          img.loading = 'eager';
          const loaded = await Promise.race([img.decode().then(() => true).catch(() => false), new Promise(resolve => setTimeout(() => resolve(false), 12000))]);
          return { src: img.getAttribute('src'), ok: loaded && img.naturalWidth > 0 && Boolean(img.alt.trim()) };
        }))
      );
      assert.equal(artwork.length, allCount, 'Every reviewed playlist card has artwork');
      assert.deepEqual(artwork.filter(image => !image.ok), [], 'Playlist card images must decode and have alt text');
      const livingPlaylist = cardLocator.filter({ has: playlistPage.getByRole('heading', { name: '2000 or So Things', exact: true }) });
      assert.equal(await livingPlaylist.count(), 1, 'The living playlist must retain one card');
      const historyLinks = await livingPlaylist.locator('.playlist-directory__story a').evaluateAll(links => links.map(link => new URL(link.href).pathname));
      assert.equal(historyLinks[0], '/post/2000-or-so-things');
      const november = historyLinks.indexOf('/post/2000-or-so-things-november-2026');
      const thanksgiving = historyLinks.indexOf('/post/2000-or-so-things-thanksgiving-2026');
      assert.ok(november > 0 && thanksgiving > november, 'Retain reviewed updates in chronological order; allow future updates');
      assert.equal(new Set(historyLinks).size, historyLinks.length, 'Do not repeat update links');
      assert.ok(historyLinks.every(path => routes.includes(path)), 'Story and update links must exist in the sitemap');
      const groupLinks = new Map();
      // A reviewed minimum rather than exact legacy counts: adding a playlist
      // or a living-playlist update must not break future publications.
      for (const [name, minimum] of [['Year', 4], ['Era', 2], ['Artist', 11], ['Straight Greats', 6], ['Miscellaneous', 1], ['All', 18]]) {
        const tab = playlistPage.getByRole('button', { name: new RegExp('^' + name + ' \\(') });
        await tab.click();
        const count = await cards();
        assert.ok(count >= minimum, 'Playlist category ' + name + ' below reviewed minimum');
        assert.equal(await tab.getAttribute('aria-pressed'), 'true', name + ' is selected');
        assert.equal(await tab.innerText(), name + ' (' + count + ')', name + ' label matches rendered cards');
        groupLinks.set(name, await readCardLinks());
        assert.ok(await playlistPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 4),
          'Playlists: mobile horizontal overflow in category ' + name);
      }
      assert.deepEqual(groupLinks.get('All'), allLinks, 'All restores the original directory');
      assert.ok(groupLinks.get('Straight Greats').every(link => groupLinks.get('Artist').includes(link)), 'Straight Greats are also discoverable under Artist');
      assert.equal(await playlistPage.locator('iframe').count(), 0, 'Playlists should not embed videos before the reader clicks play');
      // Verify click-to-load wiring in a fresh, signed-out browser without
      // making the CI result depend on YouTube or claiming video playback.
      await playlistPage.route('https://www.youtube-nocookie.com/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Embed request test</title>' }));
      const embedUrl = 'https://www.youtube-nocookie.com/embed/videoseries?list=PLGWTRVSj7pzs';
      const embedRequest = playlistPage.waitForRequest(request => request.url() === embedUrl, { timeout: 16000 });
      await livingPlaylist.getByRole('button', { name: 'Load player for 2000 or So Things' }).click();
      await embedRequest;
      const player = livingPlaylist.locator('iframe');
      await player.waitFor();
      assert.equal(await player.getAttribute('src'), embedUrl);
      assert.equal(await playlistPage.locator('iframe').count(), 1, 'Loading one player must not load every player');
      results.push({ route: '/playlists#interaction', status: 'pass', uniquePlaylists: allCount, embedWiring: 'pass', externalPlaybackVerified: false, submitted: false });
    } catch (error) {
      errors.push({ route: '/playlists#interaction', message: error.message });
    } finally { await playlistPage.close(); }
    // Exercise native form constraints without clicking submit or calling any API.
    const formPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await formPage.goto(origin + '/contact', { waitUntil: 'domcontentloaded' });
      await formPage.locator('form input[name="email"]').first().waitFor();
      const contact = formPage.locator('main form').first();
      assert.equal(await contact.evaluate(form => form.checkValidity()), false, 'empty contact form should be invalid');
      await contact.locator('[name="name"]').fill('Audit');
      await contact.locator('[name="email"]').fill('not-an-email');
      await contact.locator('[name="message"]').fill('Validation only; do not send');
      assert.equal(await contact.evaluate(form => form.checkValidity()), false, 'invalid contact email accepted');
      await contact.locator('[name="email"]').fill('audit@example.com');
      assert.equal(await contact.evaluate(form => form.checkValidity()), true, 'valid contact inputs rejected');
      const subscription = formPage.locator('footer form').first();
      assert.equal(await subscription.evaluate(form => form.checkValidity()), false, 'empty subscription accepted');
      await subscription.locator('input[name="email"]').fill('bad-email');
      assert.equal(await subscription.evaluate(form => form.checkValidity()), false, 'malformed subscription email accepted');
      await subscription.locator('input[name="email"]').fill('audit@example.com');
      assert.equal(await subscription.evaluate(form => form.checkValidity()), true, 'valid subscription email rejected');
      results.push({ route: '/contact#validation-only', status: 'pass', submitted: false });
    } catch (error) {
      errors.push({ route: '/contact#validation-only', message: error.message });
    } finally { await formPage.close(); }
  } finally { await browser.close(); }
} finally {
  try { process.kill(-server.pid); } catch {}
  writeFileSync('route-browser-report.json', JSON.stringify({ total: routes.length, failed: errors.length, errors, results }, null, 2) + '\n');
}
console.log('Browser audit:', routes.length, 'routes,', errors.length, 'failures');
if (errors.length) { console.error(errors.map(x => x.route + ': ' + x.message).join('\n')); process.exitCode = 1; }
