// Pure shared link classification for Publisher's two sites. Public files
// are assets, not editorial routes. Only real nonempty files may be served.
import fs from 'node:fs';
import path from 'node:path';

const staticExtensions = new Set([
  '.avif', '.css', '.csv', '.docx', '.epub', '.gif', '.gz', '.html', '.ico',
  '.jpeg', '.jpg', '.json', '.m4a', '.mp3', '.mp4', '.ogg', '.pdf', '.png',
  '.pptx', '.svg', '.txt', '.wav', '.webm', '.webp', '.xlsx', '.xml', '.zip',
]);

// Recover the literal path after callers have validated the URL origin.
// URL.pathname alone can normalize encoded dot segments before validation.
export function rawPublicPath(value) {
  if (typeof value !== 'string' || /[\\\u0000-\u001f\u007f]/u.test(value)) return null;
  if (value.startsWith('/')) return value.split(/[?#]/)[0];
  const match = value.match(/^https?:\/\/[^/?#]+(\/[^?#]*)?(?:[?#][\s\S]*)?$/i);
  return match ? match[1] || '/' : null;
}

function decodedPath(pathname) {
  try {
    if (typeof pathname !== 'string' || /%2f/i.test(pathname)) return null;
    const value = decodeURIComponent(pathname);
    if (!value.startsWith('/') || value.includes('//') || /[\\\u0000-\u001f\u007f]/u.test(value)
        || /[?#]/.test(value) || value.split('/').some(part => part === '.' || part === '..')) return null;
    return value;
  } catch { return null; }
}

// Examine every path component without following symlinks. A broken,
// external or internal symlink must never silently become an editorial
// route, nor can it stand in for the exact file copied by the build.
function inspectPath(root, decoded) {
  try {
    let candidate = path.resolve(root);
    let stat = fs.lstatSync(candidate);
    if (!stat.isDirectory()) return { kind: 'invalid' };
    for (const segment of decoded.split('/').filter(Boolean)) {
      if (!stat.isDirectory()) return { kind: 'invalid' };
      candidate = path.join(candidate, segment);
      stat = fs.lstatSync(candidate);
      if (stat.isSymbolicLink()) return { kind: 'invalid' };
    }
    if (stat.isDirectory()) return { kind: 'directory' };
    if (!stat.isFile()) return { kind: 'invalid' };
    return { kind: 'file', source: stat.size > 0 ? { path: candidate, size: stat.size } : null };
  } catch (error) {
    return { kind: error.code === 'ENOENT' ? 'missing' : 'invalid' };
  }
}

export function classifyPublicResource(root, pathname) {
  const decoded = decodedPath(pathname);
  if (decoded === null) return { kind: 'invalid' };
  const entry = inspectPath(path.join(root, 'public'), decoded);
  if (entry.kind === 'invalid') return { kind: 'invalid' };
  return entry.kind === 'file' || decoded === '/downloads' || decoded.startsWith('/downloads/')
    || staticExtensions.has(path.extname(decoded).toLowerCase())
    ? { kind: 'asset', source: decoded.endsWith('/') ? null : entry.source || null, decoded }
    : { kind: 'route', decoded };
}

export function verifyBuiltPublicResource(root, resource) {
  if (resource.kind !== 'asset' || !resource.source) return false;
  const built = inspectPath(path.join(root, 'dist'), resource.decoded).source;
  // A 200 HTML shell, empty file, directory or symlink is not proof that a
  // download exists. Compare actual source and copied bytes.
  try {
    return Boolean(built && built.size === resource.source.size
      && fs.readFileSync(built.path).equals(fs.readFileSync(resource.source.path)));
  } catch { return false; }
}
