import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {need,safeCode,sleep} from './base.mjs';
import {proveFirst} from './first.mjs';
import {githubReaders} from './ports.mjs';
import {publicSites,trustedPush,preparePush} from './publisherProof.mjs';
import {postVerifiedAnnouncement,qualifyProductionOIDC,qualifyProductionOwnerSend} from './post-announcements-client.mjs';
import {resolveMergedPublisherPulls} from '../lib/postLedgerCloseout.mjs';
import {verifyLivePost} from '../lib/postLedger.mjs';

async function main(){
  const env=process.env;
  need(process.versions.node.split('.')[0]==='22','node-version');
  const payload=JSON.parse(await readFile(env.GITHUB_EVENT_PATH,'utf8'));
  const event=trustedPush(env,payload);
  const p=publicSites[event.repository],c={...p,repository:event.repository,floor:p.baseline};
  const root=resolve('history');
  const d={...githubReaders(c,env.GH_READ_TOKEN),resolve:resolveMergedPublisherPulls,verify:verifyLivePost,
    prove:(cfg,e)=>proveFirst(root,cfg,e),sleep,now:Date.now};
  const plans=await preparePush(c,d,event);
  need(plans.length<=1,'multiple-new-articles');
  if(plans.length===1){
    await postVerifiedAnnouncement(p.site,plans[0],{env});
    console.log(JSON.stringify({site:p.site,local:'accepted',delivery:'not-proven'}));
    return;
  }
  // Only an installation/update to the reviewed caller file automatically
  // qualifies OIDC without a subscriber send; ordinary no-post pushes are silent.
  const names=execFileSync('git',['--no-pager','-C',root,'diff','--no-ext-diff','--no-textconv','--name-only','-z',event.before,event.head,'--','.github/workflows/post-announcements.yml'],
    {encoding:'utf8',timeout:15000,stdio:['ignore','pipe','ignore'],env:{PATH:env.PATH,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_NO_REPLACE_OBJECTS:'1'}})
    .split('\0').filter(Boolean);
  if(names.includes('.github/workflows/post-announcements.yml')){
    await qualifyProductionOIDC(p.site,{env,sleep,stage:(phase,status)=>console.log(JSON.stringify({site:p.site,qualification:phase,...(Number.isInteger(status)?{status}:{})}))});
    console.log(JSON.stringify({site:p.site,local:'oidc-qualified',delivery:'not-attempted'}));
    await qualifyProductionOwnerSend(p.site,{env});
    console.log(JSON.stringify({site:p.site,local:'owner-only-send-accepted',delivery:'awaiting-provider-proof'}));
  }else console.log(JSON.stringify({site:p.site,local:'no-new-publication'}));
}
main().catch(e=>{console.error(JSON.stringify({local:'stopped',reason:safeCode(e)}));process.exitCode=1;});
