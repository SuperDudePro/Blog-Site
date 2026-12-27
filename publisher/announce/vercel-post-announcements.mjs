// Place beside the existing 45A ESM files. The public route imports only the factory.
import { Readable } from 'node:stream';
import * as base from './base.mjs';
import * as flow from './flow.mjs';
import * as ports from './ports.mjs';
import { createProductionHandler, nodeVercel } from './post-announcements-server.mjs';

export function vercelPostAnnouncements({ site, policy, binding, live }) {
  // Log fixed stage names only, never the tokens, claims, headers or request bodies.
  // Rate-limit rejected diagnostics per warm instance.
  let lastRejected=0;
  const diagnostic=(result,phase)=>{
    const now=Date.now();
    if(result==='auth-rejected'){if(now-lastRejected<30000)return;lastRejected=now;}
    console.info(JSON.stringify({site,announcementAuth:result,phase}));
  };
  const handler = createProductionHandler({ site, policy, binding, live, base, flow, ports, diagnostic });
  return nodeVercel(handler, site, stream => Readable.toWeb(stream));
}
