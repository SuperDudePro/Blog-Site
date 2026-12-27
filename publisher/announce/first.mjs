import { execFileSync } from 'node:child_process';
import { need, isSha, isSlug, sha, Stop } from './base.mjs';

export function proveFirst(root, c, event) {
  for (const hash of [event.head, event.after, event.before, event.merge, c.baseline, c.floor]) need(isSha(hash), 'git-identity');
  function git(...args) {
    try {
      return execFileSync('git', ['--no-pager', '-C', root, ...args], {
        encoding: 'utf8', timeout: 30000, maxBuffer: 32 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { PATH: process.env.PATH, LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' }
      });
    } catch { throw new Stop('git-proof-failed'); }
  }
  need(git('rev-parse', '--is-shallow-repository').trim() === 'false', 'git-shallow');
  need(git('rev-parse', 'HEAD').trim() === event.head, 'git-head');
  const chain = git('rev-list', '--first-parent', event.head).trim().split('\n');
  const index = hash => chain.indexOf(hash);
  const [after, before, merge, floor, baseline] = [event.after, event.before, event.merge, c.floor, c.baseline].map(index);
  need(after >= 0 && before > after && merge >= after && merge < before, 'merge-not-in-push');
  need(floor >= before && baseline >= floor, 'before-rollout-floor');
  const parent = chain[merge + 1];
  need(isSha(parent), 'merge-parent');
  const [prefix, suffix] = (c.folder + '/' + c.file).split('{slug}');
  const added = git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--diff-filter=A', '--name-only', '-z', parent, event.merge, '--').split('\0').filter(Boolean);
  const candidates = [];
  for (const path of added) {
    if (!path.startsWith(prefix) || !path.endsWith(suffix)) continue;
    const slug = path.slice(prefix.length, path.length - suffix.length);
    if (isSlug(slug) && c.folder.replace('{slug}', slug) + '/' + c.file === path) candidates.push({ slug, path });
  }
  if (!candidates.length) return null;
  need(candidates.length === 1, 'multiple-new-articles');
  const { slug, path } = candidates[0];
  const paths = [c.folder, ...c.history].map(x => ':(icase,literal)' + x.replace('{slug}', slug));
  // Conservative legacy slug screening also covers flat files and unknown old folders.
  const legacy = [':(glob,icase)**/'+slug+'/**', ':(glob,icase)**/'+slug+'.*'];
  const old = git('rev-list', '--first-parent', '-1', parent, '--', ...paths, ...legacy).trim();
  if (old) return null;
  const changed = git('rev-list', '--first-parent', '-1', `${event.merge}..${event.head}`, '--', ...paths).trim();
  need(!changed, 'article-changed-after-merge');
  const entry = git('ls-tree', event.merge, '--', path).trim();
  need(/^100644 blob [0-9a-f]{40}\t/.test(entry) && entry.endsWith('\t' + path), 'article-not-regular');
  const files = c.sourceFiles ?? [c.file];
  need(Array.isArray(files) && files[0] === c.file && files.length >= 1 && files.length <= 4 && new Set(files).size === files.length, 'article-file');
  const source = files.map(file => {
    need(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(file), 'article-file');
    const full = c.folder.replace('{slug}', slug) + '/' + file;
    need(added.includes(full), 'article-file-not-new');
    const info = git('ls-tree', event.merge, '--', full).trim();
    need(/^100644 blob [0-9a-f]{40}\t/.test(info) && info.endsWith('\t' + full), 'article-not-regular');
    const text = git('cat-file', 'blob', `${event.merge}:${full}`);
    need(text.length > 0 && !text.includes('\uFFFD') && !text.includes('\0'), 'article-encoding');
    return text;
  }).join('\n');
  return { slug, parent, digest: sha(source) };
}
