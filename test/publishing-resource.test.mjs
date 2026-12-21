import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { classifyPublicResource, rawPublicPath, verifyBuiltPublicResource } from '../scripts/public-resource.mjs';

// Both repositories must intentionally update this digest together.
const CONTRACT_SHA256 = '2f28ebf2c5e8ee13f2c468600d3fafecfb429d12bd921d0b709d6a0afeb1a853';
test('shared public-resource source matches reviewed cross-site contract digest', () => {
  const source = fs.readFileSync(new URL('../scripts/public-resource.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(createHash('sha256').update(source).digest('hex'), CONTRACT_SHA256);
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'publisher-resource-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['public/downloads', 'dist/downloads']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  return root;
}
test('ordinary and interactive routes remain indexable route candidates', t => {
  const root = fixture(t);
  assert.deepEqual(classifyPublicResource(root, '/posts/interactive-tool'), { kind: 'route', decoded: '/posts/interactive-tool' });
  assert.equal(classifyPublicResource(root, '/contact').kind, 'route');
});
test('physical download is an asset; built bytes must match source', t => {
  const root = fixture(t);
  const file = 'downloads/worksheet.csv';
  fs.writeFileSync(path.join(root, 'public', file), 'a,b\n1,2\n');
  const resource = classifyPublicResource(root, '/' + file);
  assert.equal(resource.kind, 'asset');
  assert.equal(verifyBuiltPublicResource(root, resource), false);
  fs.writeFileSync(path.join(root, 'dist', file), '<html>SPA shell</html>');
  assert.equal(verifyBuiltPublicResource(root, resource), false);
  fs.copyFileSync(resource.source.path, path.join(root, 'dist', file));
  assert.equal(verifyBuiltPublicResource(root, resource), true);
});
test('missing download cannot be classified as an editorial route', t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'dist/index.html'), '<html>Fallback</html>');
  for (const name of ['missing.pdf', 'missing.csv', 'missing.xlsx', 'missing.zip', 'tool.html', 'extensionless', 'novel.unknown']) {
    const resource = classifyPublicResource(root, '/downloads/' + name);
    assert.equal(resource.kind, 'asset');
    assert.equal(resource.source, null);
    assert.equal(verifyBuiltPublicResource(root, resource), false);
  }
});
test('extensionless actual public files are assets; empty files fail', t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'public/downloads/tool'), 'download');
  assert.equal(classifyPublicResource(root, '/downloads/tool').kind, 'asset');
  fs.writeFileSync(path.join(root, 'public/downloads/empty.pdf'), '');
  assert.equal(classifyPublicResource(root, '/downloads/empty.pdf').source, null);
  fs.writeFileSync(path.join(root, 'public/downloads/empty-tool'), '');
  assert.deepEqual(classifyPublicResource(root, '/downloads/empty-tool'),
    { kind: 'asset', source: null, decoded: '/downloads/empty-tool' });
  fs.writeFileSync(path.join(root, 'public/contact'), '');
  assert.equal(classifyPublicResource(root, '/contact').kind, 'asset');
  assert.equal(classifyPublicResource(root, '/contact').source, null);
});
test('encoded path traversal and external symlink cannot satisfy a download', t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'outside.pdf'), 'secret');
  fs.symlinkSync(path.join(root, 'outside.pdf'), path.join(root, 'public/downloads/symlink.pdf'));
  assert.equal(classifyPublicResource(root, '/downloads/symlink.pdf').kind, 'invalid');
  for (const name of ['/downloads/%2e%2e/outside.pdf', '/downloads/%5Coutside.pdf', '/downloads/%00.pdf', '/downloads/%ZZ.pdf', '/posts%2Ffixture', '/downloads/%2fworksheet.csv', '/downloads/a//b']) {
    assert.equal(classifyPublicResource(root, name).kind, 'invalid');
  }
});
test('symlinked routes and ancestor directories cannot masquerade as files or pages', t => {
  const root = fixture(t);
  fs.symlinkSync(path.join(root, 'absent'), path.join(root, 'public/contact'));
  assert.equal(classifyPublicResource(root, '/contact').kind, 'invalid');
  fs.symlinkSync(path.join(root, 'dist/downloads'), path.join(root, 'public/other'));
  assert.equal(classifyPublicResource(root, '/other/foo').kind, 'invalid');
  fs.writeFileSync(path.join(root, 'public/downloads/report.csv'), 'data');
  fs.symlinkSync(path.join(root, 'public/downloads/report.csv'), path.join(root, 'dist/downloads/report.csv'));
  assert.equal(verifyBuiltPublicResource(root, classifyPublicResource(root, '/downloads/report.csv')), false);
});

test('raw path preserves encoded traversal for the classifier instead of URL-normalizing it', t => {
  const root = fixture(t);
  for (const href of ['/downloads/%2e%2e/contact#fragment', 'https://example.test/downloads/%2e%2e/contact?x=y']) {
    assert.equal(classifyPublicResource(root, rawPublicPath(href)).kind, 'invalid');
  }
});

test('encoded ordinary filenames are contained and exact', t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'public/downloads/my file.pdf'), 'PDF');
  fs.copyFileSync(path.join(root, 'public/downloads/my file.pdf'), path.join(root, 'dist/downloads/my file.pdf'));
  const resource = classifyPublicResource(root, '/downloads/my%20file.pdf');
  assert.equal(resource.kind, 'asset');
  assert.equal(verifyBuiltPublicResource(root, resource), true);
  assert.equal(classifyPublicResource(root, '/downloads/my%20file.pdf/').source, null);
});

function write(root, name, content) {
  const dest = path.join(root, name);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content);
}

const life = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).name === 'lifeeducation-site';
const origin = life ? 'https://www.lifeeducation.org' : 'https://ourolddad.com';
const postRoute = (life ? '/posts/' : '/post/') + 'fixture';
const script = name => fileURLToPath(new URL('../scripts/' + name, import.meta.url));
function run(root, name, ...args) {
  return spawnSync(process.execPath, [script(name), ...args], { cwd: root, encoding: 'utf8' });
}

test('site generator replaces stale sitemap from actual canonical post metadata', t => {
  const root = fixture(t);
  write(root, 'public/sitemap.xml', '<urlset><url><loc>' + origin + '/old</loc></url></urlset>');
  if (life) {
    write(root, 'src/data/domainsData.ts', 'const domains = [{"slug": "fixture-domain"}];');
    write(root, 'src/content/posts/fixture/meta.ts', 'export default {slug: "fixture", status: "Recent", publishedAt: "2026-11-07"};');
    write(root, 'src/content/posts/draft/meta.ts', 'export default {slug: "draft", status: "Draft"};');
  } else {
    write(root, 'src/content/posts/fixture/index.ts', 'export default {slug: "fixture", title: "Fixture", section: "diary", publishedAt: "2026-11-07",};');
  }
  const result = run(root, 'generate-sitemap.mjs');
  assert.equal(result.status, 0, result.stderr);
  const xml = fs.readFileSync(path.join(root, 'public/sitemap.xml'), 'utf8');
  assert.ok(xml.includes('<loc>' + origin + postRoute + '</loc>'));
  assert.ok(!xml.includes(origin + '/old'));
  assert.ok(!xml.includes(origin + '/downloads/'));
  if (life) assert.ok(!xml.includes(origin + '/posts/draft'));
  const rerun = run(root, 'generate-sitemap.mjs');
  assert.equal(rerun.status, 0, rerun.stderr);
  assert.equal(fs.readFileSync(path.join(root, 'public/sitemap.xml'), 'utf8'), xml);
});
function routePage(route) {
  const url = origin + route;
  const title = route === '/ask' ? 'Ask LifeEducation | Questions About the Framework' : route === postRoute
    ? 'Fixture | ' + (life ? 'LifeEducation.org' : 'Our Old Dad') : 'Fixture';
  const type = route === '/' ? 'WebSite' : route === postRoute ? 'Article' : 'WebPage';
  const graph = { '@type': type, url, ...(type === 'Article' ? { mainEntityOfPage: url } : {}) };
  const article = route === postRoute ? '<article data-static-post><h1>Fixture</h1><div data-static-post-body><p>' + 'Complete synthetic article. '.repeat(32) + '</p></div></article>' : '';
  const openGraphImage = life && route === postRoute ? '<meta property="og:image" content="' + origin + '/downloads/card.jpg" />' : '';
  return '<html><head><title>' + title + '</title><meta name="description" content="fixture" /><link rel="canonical" href="' + url + '" /><meta property="og:url" content="' + url + '" />' + openGraphImage + '<script data-site-jsonld type="application/ld+json">' + JSON.stringify(graph) + '</script></head><body>' + article + '</body></html>';
}
function validatorFixture(t) {
  const root = fixture(t);
  const routes = ['/', postRoute, ...(life ? ['/ask'] : ['/section/diary'])];
  const xml = '<urlset>' + routes.map(route => '<url><loc>' + origin + route + '</loc></url>').join('') + '</urlset>';
  for (const directory of ['public', 'dist']) {
    write(root, directory + '/sitemap.xml', xml);
    write(root, directory + '/robots.txt', 'Sitemap: ' + origin + '/sitemap.xml\n');
    write(root, directory + '/downloads/report.csv', 'a,b\n1,2\n');
    write(root, directory + '/downloads/card.jpg', 'synthetic image bytes');
  }
  for (const route of routes) write(root, 'dist' + (route === '/' ? '' : route) + '/index.html', routePage(route));
  write(root, 'src/link.tsx', 'const fixture = <a href="/downloads/report.csv">Download</a>;');
  write(root, 'vercel.json', '{"headers":[]}');
  return { root, xml };
}
test('actual site and discovery validators accept protected route and raw download; reject SPA fallback, stale deployed sitemap, and downloadable sitemap route', t => {
  const { root, xml } = validatorFixture(t);
  const site = () => run(root, 'validate-site.mjs');
  const discovery = () => run(root, 'validate-discovery.mjs', origin, '--built');
  let result = site(); assert.equal(result.status, 0, result.stderr);
  result = discovery(); assert.equal(result.status, 0, result.stderr);
  write(root, 'dist/downloads/report.csv', '<html>SPA fallback</html>');
  result = site(); assert.notEqual(result.status, 0); assert.match(result.stderr, /missing or different built public asset/);
  write(root, 'dist/downloads/report.csv', 'a,b\n1,2\n');
  fs.rmSync(path.join(root, 'public/downloads/report.csv'));
  result = site(); assert.notEqual(result.status, 0); assert.match(result.stderr, /missing public asset/);
  write(root, 'public/downloads/report.csv', 'a,b\n1,2\n');
  write(root, 'dist/sitemap.xml', '<urlset/>');
  result = discovery(); assert.notEqual(result.status, 0); assert.match(result.stderr, /deployed sitemap does not match/);
  const invalid = xml.replace('</urlset>', '<url><loc>' + origin + '/downloads/report.csv</loc></url></urlset>');
  for (const directory of ['public', 'dist']) write(root, directory + '/sitemap.xml', invalid);
  result = discovery(); assert.notEqual(result.status, 0); assert.match(result.stderr, /non-editorial resource/);
});

test('canonical generator fails duplicate post or domain URL before writing the sitemap', t => {
  const root = fixture(t);
  write(root, 'public/sitemap.xml', 'previous snapshot');
  if (life) {
    write(root, 'src/data/domainsData.ts', 'const domains = [{"slug": "repeat"}, {"slug": "repeat"}];');
    write(root, 'src/content/posts/fixture/meta.ts', 'export default {slug: "fixture", status: "Recent", publishedAt: "2026-11-07"};');
  } else {
    for (const dir of ['one', 'two']) write(root, 'src/content/posts/' + dir + '/index.ts',
      'export default {slug: "repeat", title: "Fixture", section: "diary", publishedAt: "2026-11-07",};');
  }
  const result = run(root, 'generate-sitemap.mjs');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Duplicate sitemap URL/);
  assert.equal(fs.readFileSync(path.join(root, 'public/sitemap.xml'), 'utf8'), 'previous snapshot');
});

test('built validators reject route collisions, encoded slashes, traversal and duplicate sitemap aliases', t => {
  const { root, xml } = validatorFixture(t);
  const site = () => run(root, 'validate-site.mjs');
  const discovery = () => run(root, 'validate-discovery.mjs', origin, '--built');
  for (const target of [postRoute.replace(/\/(fixture)$/, '%2F$1'), origin + '/downloads/%2e%2e' + postRoute]) {
    write(root, 'src/link.tsx', 'const fixture = <a href="' + target + '">Link</a>;');
    let result = site(); assert.notEqual(result.status, 0); assert.match(result.stderr, /malformed or unsafe public path/);
  }
  write(root, 'src/link.tsx', 'const fixture = <a href="' + postRoute.replace('fixture', '%66ixture') + '">Link</a>;');
  let result = site(); assert.equal(result.status, 0, result.stderr);
  write(root, 'public' + postRoute, '');
  result = site(); assert.notEqual(result.status, 0); assert.match(result.stderr, /non-editorial or unsafe sitemap route/);
  result = discovery(); assert.notEqual(result.status, 0); assert.match(result.stderr, /non-editorial resource/);
  fs.rmSync(path.join(root, 'public' + postRoute));
  fs.symlinkSync(path.join(root, 'missing'), path.join(root, 'public' + postRoute));
  result = discovery(); assert.notEqual(result.status, 0); assert.match(result.stderr, /non-editorial resource/);
  fs.rmSync(path.join(root, 'public' + postRoute));
  for (const duplicate of [postRoute, postRoute.replace('fixture', '%66ixture')]) {
    const bad = xml.replace('</urlset>', '<url><loc>' + origin + duplicate + '</loc></url></urlset>');
    for (const directory of ['public', 'dist']) write(root, directory + '/sitemap.xml', bad);
    result = discovery(); assert.notEqual(result.status, 0); assert.match(result.stderr, /duplicate route/);
  }
});
