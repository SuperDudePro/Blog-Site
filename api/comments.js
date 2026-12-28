// Fixed public Vercel route. HQ moderation is a separate trusted server.
import posts from '../lib/shared-comments/published.generated.mjs';
import {createSiteRuntime} from '../lib/shared-comments/site-runtime/site-runtime.mjs';
const handle=createSiteRuntime({site:'ood',posts,publicOnly:true});
export default function comments(request,response){return handle(request,response);}
