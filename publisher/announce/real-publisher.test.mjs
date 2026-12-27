import test from 'node:test';
import assert from 'node:assert/strict';
import {getSiteProfile} from '../siteProfiles.mjs';
import {verifyLivePost} from '../lib/postLedger.mjs';
import {resolveMergedPublisherPulls} from '../lib/postLedgerCloseout.mjs';
import {preparePush,publicSites} from './publisherProof.mjs';
import {githubReaders} from './ports.mjs';
import {sha} from './base.mjs';
const before='a'.repeat(40),head='b'.repeat(40),review='c'.repeat(40);
for(const [repository,p] of Object.entries(publicSites)){
 test(repository+' exact production Publisher resolver and verifier run through real transport adapter',async()=>{
   const profile=getSiteProfile({repository}),slug='new-post',date='2026-12-27',mergedAt=date+'T21:00:00Z';
   const manifest={targetSite:profile.targetSite,repository,title:'New article',slug,excerpt:'New article excerpt',publishedAt:date,status:'Recent',...(p.site==='OOD'?{section:'diary',format:'junk-drawer'}:{topic:'Domains',tags:['LifeEducation']}),canonicalUrl:profile.canonicalPrefix+slug,destinationPath:'src/content/posts/'+slug+'/',buildCommand:profile.buildCommand,images:['card','hero'].map(role=>({role,file:profile.imageDirectory+role+'-image.webp',alt:role,caption:null,sha256:'d'.repeat(64)}))};
   const meta=Object.entries(manifest).filter(([k,v])=>typeof v==='string').map(([k,v])=>k+': '+JSON.stringify(v)+',').join('\n');
   const sources=p.sourceFiles.map((_,n)=>n===0?meta:'<article>body source</article>');
   const pull={number:12,title:'Publish '+manifest.title,body:'- Site profile: **'+manifest.targetSite+'**\n- Slug: `'+slug+'`\n- Destination: `'+manifest.destinationPath+'`\n- Canonical URL: '+manifest.canonicalUrl+'\n- Handoff method: **Direct GitHub**\n\n## Publisher manifest\n```json\n'+JSON.stringify(manifest)+'\n```',merged:true,draft:false,html_url:'https://github.com/'+repository+'/pull/12',merged_at:mergedAt,merge_commit_sha:head,base:{ref:'main',repo:{full_name:repository}},head:{repo:{full_name:repository},ref:'publisher/'+slug,sha:review}};
   const requests=[];
   const {request,fetchText}=githubReaders({...p,repository},'synthetic',async(url,init)=>{
     assert.equal(init.method,'GET');requests.push(url);
     const u=new URL(url);
     if(u.origin===p.origin){
        if(u.pathname==='/deployment.json')return new Response(JSON.stringify({commit:head}));
        assert.equal(p.origin+u.pathname,manifest.canonicalUrl);
        return new Response('<html><head><title>New article</title><link rel="canonical" href="'+manifest.canonicalUrl+'"></head><body><article data-static-post>Body</article></body></html>');
     }
     assert.equal(u.origin,'https://api.github.com');assert.ok(u.pathname.startsWith('/repos/'+repository+'/'));
     const route=u.pathname.slice(('/repos/'+repository).length);
     let obj;
     if(route==='/git/ref/heads/main')obj={ref:'refs/heads/main',object:{sha:head,type:'commit'}};
     else if(route==='/compare/'+before+'...'+head)obj={status:'ahead',behind_by:0,ahead_by:1,total_commits:1,commits:[{sha:head,commit:{message:'Publish new article (#12)'}}],files:[{filename:p.folder.replace('{slug}',slug)+'/'+p.file}]};
     else if(route==='/commits/'+head+'/pulls')obj=[{number:12}];
     else if(route==='/pulls/12')obj=pull;
     else if(route==='/contents/'+manifest.destinationPath.slice(0,-1))obj=p.sourceFiles.map(name=>({name,type:'file',sha:review}));
     else if(route.startsWith('/contents/'+manifest.destinationPath)){
       const n=p.sourceFiles.indexOf(route.split('/').at(-1));assert.ok(n>=0);
       obj={type:'file',encoding:'base64',sha:review,content:Buffer.from(sources[n]).toString('base64')};
     }else throw Error('unexpected exact read '+route);
     return new Response(JSON.stringify(obj));
   });
   const c={...p,repository,floor:before},d={request,fetchText,resolve:resolveMergedPublisherPulls,verify:verifyLivePost,prove:async()=>({slug,parent:before,digest:sha(sources.join('\n'))}),sleep:async()=>{},now:()=>Date.parse(mergedAt)};
   const plans=await preparePush(c,d,{repository,head,before,after:head,run:'40'});
   assert.equal(plans.length,1);assert.equal(plans[0].canonicalUrl,manifest.canonicalUrl);
   assert.equal(plans[0].sourceDigest,sha(sources.join('\n')));assert.equal(plans[0].deployedCommit,head);
   assert.equal(requests.filter(url=>url.includes('/deployment.json')).length,2);
 });
}
