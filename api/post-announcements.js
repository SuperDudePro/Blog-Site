import {vercelPostAnnouncements} from '../publisher/announce/vercel-post-announcements.mjs';
import {binding,live,existingServerPolicy} from '../publisher/announce/site-binding.mjs';
const site='OOD';
const policy=existingServerPolicy(site,'17dea4d9889446f386eca63acb376dee58ba2e61','7cb6dc54d804740eb90011972c56ae63740a358a','2026-12-27T21:41:29Z');
export default vercelPostAnnouncements({site,policy,binding,live});
