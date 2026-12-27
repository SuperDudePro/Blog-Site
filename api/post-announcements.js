import {vercelPostAnnouncements} from '../publisher/announce/vercel-post-announcements.mjs';
import {binding,live,existingServerPolicy} from '../publisher/announce/site-binding.mjs';
const site='OOD';
const policy=existingServerPolicy(site,'1597aaaffff0bb95a0ba0f9567909b9324043852','7cb6dc54d804740eb90011972c56ae63740a358a','2026-12-27T21:41:29Z');
export default vercelPostAnnouncements({site,policy,binding,live});
