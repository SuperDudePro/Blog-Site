// Place beside the existing 45A ESM files. The public route imports only the factory.
import { Readable } from 'node:stream';
import * as base from './base.mjs';
import * as flow from './flow.mjs';
import * as ports from './ports.mjs';
import { createProductionHandler, nodeVercel } from './post-announcements-server.mjs';

export function vercelPostAnnouncements({ site, policy, binding, live }) {
  const handler = createProductionHandler({ site, policy, binding, live, base, flow, ports });
  return nodeVercel(handler, site, stream => Readable.toWeb(stream));
}
