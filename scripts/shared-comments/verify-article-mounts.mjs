// Runs inside the existing production build verifiers; no network/browser dependencies.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const prefixes=Object.freeze({ood:'/post/',le:'/posts/'});
const SLUG=/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
export function verifyCommentInventory({site,root,paths}){
  assert(Object.hasOwn(prefixes,site),'Unknown comments site');
  assert(Array.isArray(paths)&&new Set(paths).size===paths.length,'Missing or duplicate canonical routes');
  const prefix=prefixes[site];
  const expected=paths.filter(p=>p.startsWith(prefix)).map(p=>p.slice(prefix.length)).sort();
  assert(expected.length&&expected.every(s=>SLUG.test(s)&&s.length<=160&&s!=='wilbert-comments-qualification'),'Invalid eligible comment slug');
  const client=JSON.parse(readFileSync(join(root,'src/shared/comments/published.generated.json'),'utf8'));
  assert.deepEqual(client,expected,'Reader manifest differs from canonical article inventory');
  const server=readFileSync(join(root,'lib/shared-comments/published.generated.mjs'),'utf8');
  assert.equal(server,'export default '+JSON.stringify(expected)+';\n','Server manifest differs from canonical article inventory');
  return new Set(expected);
}
export function verifyArticleCommentMount({site,path,doc,eligible,enabled}){
  assert(Object.hasOwn(prefixes,site),'Unknown comments site');
  assert.equal(typeof enabled,'boolean','Expected explicit build mode');
  const prefix=prefixes[site],article=path.startsWith(prefix);
  const slug=article?path.slice(prefix.length):null;
  assert(!article||eligible.has(slug),'Article not eligible for comments: '+path);
  const panels=[...doc.querySelectorAll('.sc-root')];
  const oldPrompts=[...doc.querySelectorAll('.post-response')];
  const live=article&&enabled, legacy=article&&site==='ood'&&!enabled;
  assert.equal(panels.length,live?1:0,'Unexpected comments mount count: '+path);
  assert.equal(oldPrompts.length,legacy?1:0,'Unexpected legacy response form count: '+path);
  if(live){
    const panel=panels[0];
    assert.equal(panel.getAttribute('data-comment-post'),slug,'Comments attached to incorrect article: '+path);
    assert.equal(panel.querySelectorAll('h2.sc-heading').length,1,'Missing or duplicate comments heading: '+path);
    assert.equal(panel.querySelector('h2.sc-heading').textContent.trim(),'Reader Comments','Incorrect comments heading: '+path);
    assert(!panel.closest('[hidden], [aria-hidden="true"]'),'Comments root unexpectedly hidden: '+path);
  }
  if(legacy){
    assert.equal(oldPrompts[0].querySelectorAll('form.post-response__form').length,1,'Missing or duplicate legacy response composer: '+path);
    assert.equal(oldPrompts[0].querySelector('textarea')?.id,'post-response-'+slug,'Legacy composer attached to incorrect article: '+path);
  }
}
