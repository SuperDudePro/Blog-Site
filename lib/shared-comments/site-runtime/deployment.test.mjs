import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {writeCommentsManifest} from '../../../scripts/comments-manifest.mjs';
test('exact canonical sitemap generates a stable importable site allowlist',async()=>{
 const temp=mkdtempSync(join(tmpdir(),'comments-map-'));
 try{
 const xml='<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://ourolddad.com/</loc></url><url><loc>https://ourolddad.com/post/alpha</loc></url></urlset>';
 const options={origin:'https://ourolddad.com',prefix:'/post/'};
 assert.deepEqual(writeCommentsManifest(xml,options,temp),['alpha']);
 assert.equal(readFileSync(join(temp,'lib/shared-comments/published.generated.mjs'),'utf8'),'export default ["alpha"];\n');
 assert.deepEqual(JSON.parse(readFileSync(join(temp,'src/shared/comments/published.generated.json'),'utf8')),['alpha']);
 assert.throws(()=>writeCommentsManifest(xml.replace('https://ourolddad.com/post/alpha','https://example.test/post/alpha'),options,temp));
 }finally{rmSync(temp,{recursive:true,force:true})}
});
