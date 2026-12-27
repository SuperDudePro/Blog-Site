import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { metadataRows, rssRows, llmsRows, assessPosts, verifyLocalArtifacts } from '../scripts/validate-post-discovery.mjs';
const origin='https://ourolddad.com', url=s=>origin+'/post/'+s;
const date='2026-02-28', noon='Sat, 28 Feb 2026 12:00:00 GMT';
const source=[{slug:'alpha',publishedAt:date},{slug:'beta',publishedAt:date}];
const data=()=>({source:structuredClone(source),metadata:structuredClone(source),rss:source.map(s=>({url:url(s.slug),pubDate:noon})),llms:source.map(s=>({url:url(s.slug)}))});
test('exact positive control',()=>assert.equal(assessPosts(data()).ok,true));
for(const [name,mutate] of Object.entries({
 'same count replacement metadata':x=>x.metadata[1].slug='gamma',
 'duplicate source':x=>x.source.push(x.source[0]),
 'invalid source date':x=>x.source[0].publishedAt='2026-02-31',
 'missing source entry':x=>x.source[0].missingIndex=true,
 'missing metadata date':x=>delete x.metadata[0].publishedAt,
 'stale metadata date':x=>x.metadata[0].publishedAt='2025-02-28',
 'duplicate metadata':x=>x.metadata.push(x.metadata[0]),
 'wrong host RSS':x=>x.rss[0].url='https://elsewhere.test/post/alpha',
 'trailing slash RSS':x=>x.rss[0].url+='/',
 'duplicate RSS':x=>x.rss.push(x.rss[0]),
 'missing RSS':x=>x.rss.pop(),
 'wrong RSS noon':x=>x.rss[0].pubDate='Sat, 28 Feb 2026 13:00:00 GMT',
 'invalid RSS date':x=>x.rss[0].pubDate='2026-02-31',
 'same count replacement LLM':x=>x.llms[0].url=url('gamma'),
 'duplicate LLM':x=>x.llms.push(x.llms[0]),
 'missing LLM':x=>x.llms.pop(),
 'unexpected static RSS':x=>x.rss.push({url:origin+'/about',pubDate:noon}),
 'empty source':x=>x.source=[],
})){test(name,()=>{const x=data();mutate(x);assert.equal(assessPosts(x).ok,false)});}
const wrap=rows=>'export const postMetadata: PostMetadata[] = [\n'+rows+'\n];\n';
const row='  { slug: "alpha", excerpt: "fake slug: \\"other\\"", publishedAt: "2026-02-28", heroImage: heroImage_0 },';
test('quoted field-like text and image identifiers',()=>assert.deepEqual(metadataRows(wrap(row)),[source[0]]));
test('duplicate metadata field fails',()=>assert.throws(()=>metadataRows(wrap(row.replace('excerpt:','slug:')))));
test('nonliteral generated metadata field fails',()=>assert.throws(()=>metadataRows(wrap(row.replace('"alpha"','read()')))));
test('known LLM links allowed, unexpected links retained',()=>assert.deepEqual(llmsRows('- [About]('+origin+'/about)\n- [RSS]('+origin+'/rss.xml)\n- [Post]('+url('alpha')+'): desc\n- [Other](https://elsewhere.test/foo)'),[{url:url('alpha')},{url:'https://elsewhere.test/foo'}]));
test('integration with actual existing RSS and llms generators and CLI',()=>{
 const root=mkdtempSync(join(tmpdir(),'ood-discovery-'));
 try {
  for(const p of ['scripts','src/content/posts/alpha','src/content/posts/beta','public','dist'])mkdirSync(join(root,p),{recursive:true});
  for(const p of ['read-posts.mjs','generate-rss.mjs','generate-llms.mjs','validate-post-discovery.mjs'])copyFileSync(fileURLToPath(new URL('../scripts/'+p,import.meta.url)),join(root,'scripts',p));
  for(const s of source)writeFileSync(join(root,'src/content/posts',s.slug,'index.ts'),`const post = { slug: "${s.slug}", title: "Title & <tag>", excerpt: "A text.", section: "diary", publishedAt: "${s.publishedAt}", }; export default post;\n`);
  writeFileSync(join(root,'src/content/postMetadata.generated.ts'),wrap(source.map(s=>`  { slug: "${s.slug}", publishedAt: "${s.publishedAt}" },`).join('\n')));
  for(const p of ['generate-rss.mjs','generate-llms.mjs'])execFileSync(process.execPath,['scripts/'+p],{cwd:root,stdio:'pipe'});
  for(const p of ['rss.xml','llms.txt'])copyFileSync(join(root,'public',p),join(root,'dist',p));
  assert.equal(verifyLocalArtifacts(root,source).ok,true);
  assert.match(execFileSync(process.execPath,['scripts/validate-post-discovery.mjs'],{cwd:root,stdio:'pipe'}).toString(),/passed: 2 source posts/);
  const rss=readFileSync(join(root,'public/rss.xml'),'utf8');
  assert.equal(rssRows(rss).length,2);
  assert.throws(()=>rssRows(rss.replace('</rss>','')));
  assert.throws(()=>rssRows(rss.replace('<channel>','<channel><!-- fake -->')));
  assert.throws(()=>rssRows(rss.replace('<guid isPermaLink="true">'+url('alpha'),'<guid isPermaLink="true">'+url('gamma'))));
  writeFileSync(join(root,'dist/rss.xml'),rss+' ');
  assert.equal(verifyLocalArtifacts(root,source).ok,false);
  assert.throws(()=>execFileSync(process.execPath,['scripts/validate-post-discovery.mjs'],{cwd:root,stdio:'pipe'}));
 } finally {rmSync(root,{recursive:true,force:true});}
});
