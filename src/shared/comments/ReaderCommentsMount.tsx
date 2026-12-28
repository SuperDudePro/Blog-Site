import {ReaderCommentsPanel} from './ReaderCommentsPanel';
import './comments.css';
// Generated from the existing canonical sitemap before Vite/Astro compilation.
// Missing build artifact (e.g. dev before generating sitemap) fails closed.
const sources = import.meta.glob('./published.generated.json', {eager:true, import:'default'});
const raw = sources['./published.generated.json'];
const published = new Set<string>(Array.isArray(raw) && raw.every(v => typeof v === 'string') ? raw : []);
export function ReaderCommentsMount({post}:{post:string}) {
  if(import.meta.env.VITE_COMMENTS_ENABLED !== 'true' || !published.has(post)) return null;
  return <ReaderCommentsPanel key={post} post={post} allowlisted />;
}
