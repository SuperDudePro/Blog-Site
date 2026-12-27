import { need, isSha, isSlug, isHash, sha, clean } from './base.mjs';
import { proveFirst } from './first.mjs';
import { githubReaders } from './ports.mjs';

export const publicSites = {
  'SuperDudePro/Blog-Site': {site:'OOD',repositoryId:'1217708714',origin:'https://ourolddad.com',route:'/post/{slug}',folder:'src/content/posts/{slug}',file:'index.ts',sourceFiles:['index.ts'],history:[],baseline:'7cb6dc54d804740eb90011972c56ae63740a358a'},
  'SuperDudePro/LifeEducationOrg': {site:'LE',repositoryId:'1182154764',origin:'https://www.lifeeducation.org',route:'/posts/{slug}',folder:'src/content/posts/{slug}',file:'meta.ts',sourceFiles:['meta.ts','index.tsx'],history:['src/posts/{slug}'],baseline:'c1341ce84167aa7e27923f5fd19f109f78421128'}
};

export function envelopeFrom(c, event, proof, verified, deployedCommit) {
  if (verified?.skipped === true) return null;
  need(verified?.repository===c.repository && verified.profile?.repository===c.repository &&
    verified.profile.canonicalPrefix===c.origin+c.route.replace('{slug}','') &&
    verified.mergeCommit===event.merge && verified.prNumber===Number(event.pr) &&
    Date.parse(verified.mergedAt)===event.mergedMs,'verification-identity');
  need(isSlug(proof.slug)&&isSha(proof.parent)&&isHash(proof.digest)&&
    sha(verified.sourceText)===proof.digest,'source-mismatch');
  const m=verified.manifest;
  const canonicalUrl=c.origin+c.route.replace('{slug}',proof.slug);
  need(m?.slug===proof.slug && m.canonicalUrl===canonicalUrl &&
    ['Featured','Recent'].includes(m.status) && isSha(deployedCommit),'verification-site');
  return {v:1,repository:c.repository,runId:event.run,head:event.head,before:event.before,
    mergeCommit:event.merge,firstParent:proof.parent,prNumber:Number(event.pr),
    mergedAt:verified.mergedAt,slug:proof.slug,sourceDigest:proof.digest,
    title:clean(m.title,180),excerpt:clean(m.excerpt,600),image:null,canonicalUrl,deployedCommit};
}

// Inputs come from the exact first-attempt GitHub push event. The reusable
// workflow checks out the pinned engine and the site's commit history as data.
export function trustedPush(env,payload) {
  const repository=env.GITHUB_REPOSITORY,p=publicSites[repository];
  need(p && env.GITHUB_ACTIONS==='true' && env.GITHUB_EVENT_NAME==='push' &&
    env.GITHUB_REF==='refs/heads/main' && env.GITHUB_RUN_ATTEMPT==='1' &&
    env.GITHUB_WORKFLOW_REF===repository+'/.github/workflows/post-announcements.yml@refs/heads/main','push-context');
  need(payload?.repository?.full_name===repository && String(payload.repository.id)===p.repositoryId &&
    String(payload.repository.owner?.id)==='268275316' && payload.ref===env.GITHUB_REF &&
    payload.after===env.GITHUB_SHA && isSha(payload.before)&&isSha(payload.after)&&
    payload.forced===false&&payload.created===false&&payload.deleted===false &&
    /^[1-9][0-9]{0,18}$/.test(env.GITHUB_RUN_ID??''),'push-context');
  return {repository,head:payload.after,before:payload.before,after:payload.after,run:env.GITHUB_RUN_ID};
}
export async function preparePush(c,d,event) {
  need(c.repository===event.repository && isSha(c.baseline) && isSha(c.floor),'rollout-config');
  const pulls=await d.resolve({repository:c.repository,request:d.request,prNumber:'',pushBefore:event.before,pushAfter:event.after,sleep:d.sleep});
  need(Array.isArray(pulls) && pulls.length<=5,'pull-list');
  const plans=[];
  for(const pull of pulls) {
    need(pull?.base?.repo?.full_name===c.repository && pull.base?.ref==='main' &&
      pull.head?.repo?.full_name===c.repository && pull.merged===true && pull.draft===false &&
      Number.isSafeInteger(pull.number)&&pull.number>0&&isSha(pull.merge_commit_sha)&&
      Number.isFinite(Date.parse(pull.merged_at)),'pull-identity');
    const e={...event,merge:pull.merge_commit_sha,pr:String(pull.number),mergedMs:Date.parse(pull.merged_at)};
    const proof=await d.prove(c,e);
    if(!proof)continue;
    let verified=null,deployedCommit=null;
    for(const ms of [0,15000,30000,60000,90000,120000]) {
      if(ms)await d.sleep(ms);
      const markers=[];
      const fetchText=async url=>{
        const value=await d.fetchText(url);
        if(new URL(url).pathname==='/deployment.json'){
          const m=JSON.parse(value);
          need(isSha(m.commit),'deployment-marker');
          markers.push(m.commit);
        }
        return value;
      };
      try{
        const result=await d.verify({repository:c.repository,pull,request:d.request,fetchText,date:new Date(d.now()).toISOString().slice(0,10)});
        if(result?.skipped===true){verified=result;break;}
        need(markers.length===2 && markers[0]===markers[1],'deployment-marker');
        verified=result;deployedCommit=markers[0];break;
      }catch{verified=null;}
    }
    need(verified,'live-verification-unavailable');
    const plan=envelopeFrom(c,e,proof,verified,deployedCommit);
    if(plan)plans.push(plan);
  }
  return plans;
}
