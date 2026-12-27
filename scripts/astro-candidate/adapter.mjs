import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {tree,state,check,text,save,files} from './common.mjs';
const src=path.join(tree,'src');
const parse=(file,source)=>ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,file.endsWith('x')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
const visit=(node,fn)=>{fn(node);ts.forEachChild(node,n=>visit(n,fn))};
function where(sf,node){return path.relative(tree,sf.fileName)+':'+(sf.getLineAndCharacterOfPosition(node.getStart(sf)).line+1)}
function guard(sf,node,ok,message){check(ok,where(sf,node)+' '+message)}
function callName(node){return ts.isCallExpression(node)?node.expression.getText().split('.').at(-1):''}
function replace(source,edits){
  let prior=source.length+1;
  for(const [start,end,value] of edits.sort((a,b)=>b[0]-a[0])){
    check(end<=prior,'Candidate adapter produced overlapping source edits');
    source=source.slice(0,start)+value+source.slice(end);prior=start;
  }
  return source;
}
function containingStatement(node){while(node&&!ts.isStatement(node))node=node.parent;return node}
export function discover(){
  const app=path.join(src,'App.tsx');
  const main=path.join(src,'main.tsx');
  check(fs.existsSync(main),'src/main.tsx:1 expected Vite entry importing site CSS');
  const list=files(src).filter(f=>f.endsWith('.tsx')&&!f.includes('/content/posts/'));
  const pages=list.filter(f=>f===path.join(src,'pages/PostPage.tsx')&&text(f).includes('loadPostBySlug')&&text(f).includes('bodyHtml'));
  check(pages.length===1,'Expected one PostPage TSX module containing loadPostBySlug and bodyHtml; inspect '+pages.map(f=>path.relative(tree,f)).join(', ')+' and src/App.tsx:1');
  const post=pages[0];
  const entry=parse(main,text(main));
  const css=[];
  for(const node of entry.statements){
    if(ts.isImportDeclaration(node)&&/\.(css|scss|sass|less)$/.test(node.moduleSpecifier.text)){
      const spec=node.moduleSpecifier.text;
      guard(entry,node,spec.startsWith('.'),'Expected relative CSS import; adapt the CSS entry generator');
      const file=path.resolve(path.dirname(main),spec);
      guard(entry,node,fs.existsSync(file),'CSS entry not present: '+file);
      css.push('import '+JSON.stringify('/src/'+path.relative(src,file).split(path.sep).join('/'))+';');
    }
  }
  const allStyles=list.some(f=>/import\s+['"][^'"]+\.css['"]/.test(text(f)));
  check(css.length||allStyles,'src/main.tsx:1 no site stylesheet imports discovered');
  save(path.join(tree,'ood-candidate/styles.ts'),css.join('\n')+'\n');
  const appSource=text(app);
  check(/export\s+default\s+(?:function\s+)?App\b/.test(appSource)||/export\s+(?:function|const)\s+App\b/.test(appSource),'src/App.tsx:1 expected named or default App export');
  const appImport=/export\s+default\s+(?:function\s+)?App\b/.test(appSource)?'import App from \'../src/App\';':'import {App} from \'../src/App\';';
  save(path.join(tree,'ood-candidate/app.ts'),appImport+'\nexport default App;\n');
  console.log('ADAPTER',path.relative(tree,post),'CSS',css);
  return {app,post};
}
function adaptPost(sf,source){
  const states=[];const effects=[];
  visit(sf,node=>{
    if(ts.isVariableDeclaration(node)&&ts.isArrayBindingPattern(node.name)&&node.initializer&&callName(node.initializer)==='useState'){
      const names=node.name.elements.map(e=>e.getText(sf));
      states.push({node,call:node.initializer,name:names[0],setter:names[1]});
    }
    if(callName(node)==='useEffect'&&node.getText(sf).includes('loadPostBySlug'))effects.push(node);
  });
  guard(sf,sf,effects.length===1,'Expected exactly one useEffect loading loadPostBySlug; inspect PostPage loader');
  const effect=effects[0];const effectSource=effect.getText(sf);
  const candidates=states.filter(s=>s.setter&&effectSource.includes(s.setter)&&(/BlogPost/.test(s.call.getText(sf))||/^(post|loadedPost|fullPost|article|postData)$/.test(s.name)));
  guard(sf,effect,candidates.length===1,'Cannot unambiguously identify BlogPost useState; states: '+states.map(s=>s.name).join(', '));
  const article=candidates[0];
  const edits=[];
  const setInitial=(s,expression)=>{
    const call=s.call;
    const start=call.arguments.pos;const end=call.arguments.end;
    edits.push([start,end,expression]);
    console.log('POST STATE',where(sf,s.node),s.name,expression);
  };
  setInitial(article,'() => __oodReadArticle()');
  const touched=states.filter(s=>s!==article&&s.setter&&effectSource.includes(s.setter));
  for(const s of touched){
    if(s.name==='loadedSlug')setInitial(s,'slug');
    else if(/loading|pending|fetching|busy/i.test(s.name))setInitial(s,'false');
    else if(/error|failed|notFound/i.test(s.name)){
      const original=s.call.arguments[0]?.getText(sf);
      guard(sf,s.node,['false','null','undefined',undefined,"''",'""'].includes(original),'Unrecognized loader error state '+s.name);
    }else guard(sf,s.node,false,'Loader also changes '+s.name+'; preserve its behavior explicitly before adapting this effect');
  }
  guard(sf,effect,!/fetch\s*\(|subscribe\s*\(|addEventListener\s*\(|analytics|trackEvent|localStorage|sessionStorage|document\./.test(effectSource),'Loader effect has unrelated side effects; split it before suppressing the asynchronous loader');
  const statement=containingStatement(effect);
  guard(sf,effect,ts.isExpressionStatement(statement)&&statement.expression===effect,'Expected standalone loader useEffect statement');
  edits.push([statement.getStart(sf),statement.end,'']);
  const bridge=path.relative(path.dirname(sf.fileName),path.join(tree,'ood-candidate/article')).split(path.sep).join('/');
  console.log('POST LOADER',where(sf,effect),'replaced by synchronous article initialization');
  return 'import {readArticle as __oodReadArticle} from '+JSON.stringify(bridge.startsWith('.')?bridge:'./'+bridge)+';\n'+replace(source,edits);
}
function adaptApp(sf,source){
  const calls=[];
  visit(sf,n=>{if(callName(n)==='applyRouteMetadata')calls.push(n)});
  guard(sf,sf,calls.length===1,'Expected exactly one applyRouteMetadata call; inspect src/App.tsx metadata effect');
  const call=calls[0];
  let effect=call.parent;
  while(effect&&callName(effect)!=='useEffect')effect=effect.parent;
  guard(sf,call,!!effect,'Expected applyRouteMetadata inside useEffect');
  const statement=containingStatement(effect);
  const original=containingStatement(call);
  guard(sf,call,ts.isExpressionStatement(original)&&original.expression===call,'Expected standalone applyRouteMetadata(...) expression');
  guard(sf,call,call.arguments.length>=1&&call.arguments.every(n=>ts.isIdentifier(n)||ts.isPropertyAccessExpression(n)),'Metadata arguments must be identifiers or property accesses available in App scope');
  const names=call.arguments.map(n=>n.getText(sf).split('.')[0]);
  const locals=[];
  visit(effect.arguments[0],n=>{if(ts.isVariableDeclaration(n))locals.push(n.name.getText(sf))});
  guard(sf,call,!names.some(n=>locals.includes(n)),'Metadata effect computes local arguments. Move corresponding pure values to the candidate bridge');
  guard(sf,statement,ts.isExpressionStatement(statement),'Expected standalone App metadata effect');
  console.log('METADATA',where(sf,call),call.getText(sf));
  return replace(source,[[statement.getStart(sf),statement.getStart(sf),'if (import.meta.env.SSR) { '+call.getText(sf)+'; }\n'],[original.getStart(sf),original.end,'void 0;']]);
}
function adaptLegacy(sf,source){
  const identifiers=[];
  const strings=new Set();
  for(const statement of sf.statements){
    if(ts.isVariableStatement(statement))for(const decl of statement.declarationList.declarations){
      if(ts.isIdentifier(decl.name))identifiers.push(decl.name.text);
    }
  }
  visit(sf,node=>{if(ts.isStringLiteralLike(node)&&node.text.startsWith('/'))strings.add(node.text)});
  return source+'\nexport const __oodLegacyInputs = {values:['+identifiers.join(',')+'], literals:'+JSON.stringify([...strings])+'};\n';
}
export function candidatePlugin(){
  const {app,post}=discover();
  const legacy=path.join(src,'data/legacyRoutes.ts');
  const routes=path.join(src,'routes.ts');
  const virtual=new Map();
  return {
    name:'ood-checked-source-bridge',enforce:'pre',
    resolveId(id,importer){
      if(!importer||!id.startsWith('.')||!importer.split('?')[0].startsWith(src+path.sep))return null;
      const clean=id.split('?')[0];
      if(!/\.(webp|avif|png|jpe?g|gif|svg|ico)$/i.test(clean))return null;
      if(id.includes('?')&&!id.endsWith('?url'))throw Error('Unsupported image import at '+importer+': '+id);
      const file=path.resolve(path.dirname(importer.split('?')[0]),clean);
      check(file.startsWith(tree+path.sep)&&fs.existsSync(file),'Missing imported image '+file+' from '+importer);
      const bytes=fs.readFileSync(file);
      const digest=crypto.createHash('sha256').update(bytes).digest('hex').slice(0,24);
      const name=digest+path.extname(file).toLowerCase();
      const key=String.fromCharCode(0)+'ood-image:'+name+'.js';
      save(path.join(state,'media',name),bytes);
      virtual.set(key,'export default '+JSON.stringify('/ood-media/'+name)+';');
      return key;
    },
    load(id){return virtual.get(id)??null},
    transform(source,id){
      const file=id.split('?')[0];
      if(file!==app&&file!==post&&file!==legacy&&file!==routes)return null;
      let result=source;
      if(file===post)result=adaptPost(parse(file,result),result);
      if(file===app) {
        result=adaptApp(parse(file,result),result);
        const before='const handleNavigationChange = () => {';
        check(result.includes(before),'Expected navigation handler');
        result=result.replace(before,"const handleNavigationChange = (event?: Event) => { if (event?.type === 'hashchange' && !window.location.hash.startsWith('#/')) return;");
      }
      if(file===legacy)result=adaptLegacy(parse(file,result),result);
      if(file===routes) {
        const bad="if (!hash.startsWith('#/')) return { page: 'not-found', canonicalPath: sectionPath('everything') };";
        check(result.includes(bad),'Expected legacy heading parser');
        result=result.replace(bad,"if (!hash.startsWith('#/')) return null;");
      }
      return {code:result,map:null};
    }
  };
}
