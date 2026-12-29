// Shared production binding candidate. No configuration is created by this module.
import {createCommentsHandler,failClosed,QUALIFICATION_POST} from '../reconciled-core/index.mjs';
import {canonicalHost,createRedisEval,createResendMailer,vercelClientIP} from '../reconciled-core/adapters.mjs';
import {createModerationNotice} from '../reconciled-core/moderation-notice.mjs';
const HOSTS=Object.freeze({ood:'ourolddad.com',le:'www.lifeeducation.org'});
const SLUG=/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
function must(condition){if(!condition)throw new Error('Comments configuration unavailable');}
function existingSiteSender(site,value){
  must(typeof value==='string'&&value.length<=320&&!/[\r\n]/.test(value));
  const raw=value.trim(), display=raw.match(/^[^<>]+<([a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+)>$/);
  const email=display?display[1]:raw;
  must(/^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+$/.test(email));
  const domain=email.split('@')[1].toLowerCase();
  const root=site==='ood'?'ourolddad.com':'lifeeducation.org';
  must(domain===root||domain.endsWith('.'+root));
  return email;
}
// verifyOwner must come from the reviewed trusted server integration, never a public HTTP request.
// Requiring it before enabling public writes avoids accepting comments no one can moderate.
export function createSiteRuntime({site,env=process.env,posts,verifyOwner,publicOnly=false,fetchImpl=globalThis.fetch,log=()=>{}}={}){
  const safeLog=typeof log==='function'?log:()=>{};
  return failClosed(()=>{
    must(Object.hasOwn(HOSTS,site));
    const off = value => value === undefined || value === 'false';
    must(off(env.COMMENTS_QUALIFICATION_ENABLED)||env.COMMENTS_QUALIFICATION_ENABLED==='true');
    must(off(env.COMMENTS_QUALIFICATION_UI_ENABLED)||env.COMMENTS_QUALIFICATION_UI_ENABLED==='true');
    const qualificationEnabled = env.COMMENTS_QUALIFICATION_ENABLED==='true';
    if (qualificationEnabled) {
      // Qualification MUST NOT coincide with public release flags; no normal post is accepted.
      must(publicOnly&&verifyOwner===undefined&&off(env.COMMENTS_ENABLED)&&off(env.COMMENTS_MODERATION_READY)&&off(env.VITE_COMMENTS_ENABLED));
    } else {
      must(env.COMMENTS_ENABLED==='true'&&off(env.COMMENTS_QUALIFICATION_UI_ENABLED)&&env.COMMENTS_QUALIFICATION_EMAIL===undefined&&env.COMMENTS_QUALIFICATION_KEY===undefined);
    }
    // Public sites cannot verify HQ identity. Require explicit release proof gate,
    // and never supply an owner callback from a site request.
    if(publicOnly){must(verifyOwner===undefined&&(qualificationEnabled||env.COMMENTS_MODERATION_READY==='true'));}
    else must(typeof verifyOwner==='function');
    must(Array.isArray(posts)&&posts.length>0&&posts.every(p=>typeof p==='string'&&p.length<=160&&SLUG.test(p))&&new Set(posts).size===posts.length&&!posts.includes(QUALIFICATION_POST));
    // Dedicated comment secret, never reuse newsletter, KV, OIDC or mail credentials.
    must(typeof env.COMMENTS_SECRET==='string'&&/^[a-f0-9]{64}$/.test(env.COMMENTS_SECRET)&&!/^0+$/.test(env.COMMENTS_SECRET));
    const kvHost=canonicalHost(env.COMMENTS_KV_HOST);
    // Existing publisher policies restrict the known Redis architecture to Upstash.
    must(kvHost.endsWith('.upstash.io'));
    const host=HOSTS[site];
    // Never fall back to the existing broad newsletter KV credential.
    must(typeof env.COMMENTS_KV_TOKEN==='string'&&env.COMMENTS_KV_TOKEN!==env.KV_REST_API_TOKEN);
    const run=createRedisEval({url:env.COMMENTS_KV_URL,token:env.COMMENTS_KV_TOKEN,allowedHosts:[kvHost],fetchImpl});
    // Owner explicitly approved reuse of this existing site's contact sender.
    // Keep its site-local Resend credential in this project; never send to HQ.
    const mail=createResendMailer({apiKey:env.RESEND_API_KEY,from:existingSiteSender(site,env.CONTACT_FROM_EMAIL),host,fetchImpl});
    // Configuration deliberately accepts only the owner-approved inbox.
    // No notification during private qualification or when flag is absent.
    const noticeEnabled=!qualificationEnabled&&env.COMMENTS_MODERATION_NOTICE_ENABLED==='true';
    must(off(env.COMMENTS_MODERATION_NOTICE_ENABLED)||env.COMMENTS_MODERATION_NOTICE_ENABLED==='true');
    if(noticeEnabled) must(!qualificationEnabled&&env.COMMENTS_MODERATION_NOTICE_TO==='will@superdudepro.com');
    const notice=noticeEnabled?createModerationNotice({site,run:createRedisEval({
      url:env.COMMENTS_KV_URL,token:env.COMMENTS_KV_TOKEN,allowedHosts:[kvHost],fetchImpl,timeout:1200
    }),apiKey:env.RESEND_API_KEY,from:existingSiteSender(site,env.CONTACT_FROM_EMAIL),
      to:env.COMMENTS_MODERATION_NOTICE_TO,fetchImpl,log:safeLog}):undefined;
    const qualification=qualificationEnabled?{email:env.COMMENTS_QUALIFICATION_EMAIL,key:env.COMMENTS_QUALIFICATION_KEY}:undefined;
    return createCommentsHandler({site,host,posts:qualificationEnabled?[QUALIFICATION_POST]:[...posts],secret:Buffer.from(env.COMMENTS_SECRET,'hex'),qualification},{eval:run,mail,clientIP:vercelClientIP,owner:verifyOwner,log:safeLog,notice});
  },safeLog);
}
