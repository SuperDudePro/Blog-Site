import {vercelPostAnnouncements} from '../publisher/announce/vercel-post-announcements.mjs';
import {binding,live,existingServerPolicy} from '../publisher/announce/site-binding.mjs';
const site='OOD';
const policy=existingServerPolicy(site,'8411c73d751cf761d883a079b87aa80a2330ac37','7cb6dc54d804740eb90011972c56ae63740a358a','2026-12-27T21:41:29Z');
policy.ownerQualificationUntil='2026-12-27T22:25:00Z';
export default vercelPostAnnouncements({site,policy,binding,live});
