// Pure shared link classification for Publisher's two sites. Public files
// are assets, not editorial routes. A missing file must not be "fixed" by
// adding its URL to the sitemap or relying on an SPA fallback.
import fs from 'node:fs';
import path from 'node:path';

const staticExtensions = new Set([
  '.avif', '.css', '.csv', '.docx', '.gif', '.html', '.ico', '.jpeg', '.jpg',
  '.json', '.pdf', '.png', '.pptx', '.svg', '.txt', '.webp', '.xlsx', '.xml', '.zip',
]);

function decodedPath(pathname) {
  try {
    const value = decodeURIComponent(pathname);
    if (!value.startsWith('/') || value.startsWith('//') || /[\\\u0000]/.test(value)
        || /[?#]/.test(value) || value.split('/').some(part => part === '.' || part === '..')) return null;
    return value;
  } catch { return null; }
}

function containedFile(root, decoded) {
  try {
    const directory = fs.realpathSync(root);
    const candidate = fs.realpathSync(path.resolve(directory, '.' + decoded));
    const relative = path.relative(directory, candidate);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null;
    const stat = fs.statSync(candidate);
    return stat.isFile() && stat.size > 0 ? { path: candidate, size: stat.size } : null;
  } catch { return null; }
}

export function classifyPublicResource(root, pathname) {
  const decoded = decodedPath(pathname);
  if (decoded === null) return { kind: 'invalid' };
  const source = containedFile(path.join(root, 'public'), decoded);
  return source || staticExtensions.has(path.extname(decoded).toLowerCase())
    ? { kind: 'asset', source, decoded }
    : { kind: 'route', decoded };
}

export function verifyBuiltPublicResource(root, resource) {
  if (resource.kind !== 'asset' || !resource.source) return false;
  const built = containedFile(path.join(root, 'dist'), resource.decoded);
  // Vite copies public files verbatim. A 200 HTML shell or directory is not
  // proof that a linked download exists. Compare the actual copied bytes.
  return Boolean(built && built.size === resource.source.size
    && fs.readFileSync(built.path).equals(fs.readFileSync(resource.source.path)));
}
