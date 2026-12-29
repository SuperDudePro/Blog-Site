import {readFileSync,writeFileSync,mkdirSync,existsSync,lstatSync,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {stripTypeScriptTypes,createRequire} from 'node:module';
const route='comments-login';
const assets=['index.html','client-contract.mjs','login-page.mjs','boot.mjs','login.css'];
export const LOGIN_FILES=Object.freeze(assets.map(name=>route+'/'+name));
// Both existing site projects already pin TypeScript. Use that compiler in their build.
export function siteCompiler(siteRoot){
  const ts=createRequire(join(resolve(siteRoot),'package.json'))('typescript');
  return source=>{
    const result=ts.transpileModule(source,{fileName:'clientContract.ts',reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,isolatedModules:true}});
    if(result.diagnostics?.some(d=>d.category===ts.DiagnosticCategory.Error))throw new Error('Comments client contract could not compile');
    return result.outputText;
  };
}
// outputDir is a newly built, trusted working tree, never a request field.
function loginBytes({contractSource,pageSource,enabled=false,qualification=false,compile=source=>stripTypeScriptTypes(source,{mode:'strip'})}){
  if(typeof enabled!=='boolean'||typeof qualification!=='boolean'||(enabled&&qualification))throw new Error('Invalid flag combination');
  // The helper contains type-only imports; executable imports would violate the standalone boundary.
  const js=compile(readFileSync(contractSource,'utf8'));
  if(/^\s*import\b/m.test(js))throw new Error('Unexpected login helper runtime import');
  const page=readFileSync(pageSource,'utf8');
  const boot=`import {mountLogin} from './login-page.mjs';\nmountLogin({window,document,enabled:${enabled},qualification:${qualification}});\n`;
  const html=`<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'"><title>Comment sign-in</title><link rel="stylesheet" href="/comments-login/login.css"><script type="module" src="/comments-login/boot.mjs"></script></head><body><main><h1>Confirm comment sign-in</h1><p id="login-status" role="status" aria-live="polite">Checking your sign-in link…</p><form id="login-form" hidden><label for="login-name">Display name (shown on approved comments)</label><input id="login-name" required maxlength="60" autocomplete="nickname"><button type="submit" id="login-submit" disabled>Confirm sign-in</button></form>${qualification?'<section id="qualification-panel" hidden><h2>Private comment qualification</h2><p>Only the configured test identity and synthetic test thread are accepted. Do not enter real reader data.</p><label for="qualification-key">Qualification key (not stored)</label><input type="password" id="qualification-key" autocomplete="off" spellcheck="false" maxlength="64"><form id="qualification-signin"><label for="qualification-email">Authorized test email</label><input type="email" id="qualification-email" required autocomplete="off"><button type="submit">Send test sign-in email</button></form><form id="qualification-action"><label for="qualification-operation">Test action</label><select id="qualification-operation"><option value="session">Check session</option><option value="get">Read approved test comments</option><option value="create">Submit pending comment or reply</option><option value="own">Read my comments</option><option value="report">Report approved comment</option><option value="export">Export test data</option><option value="delete">Delete test comment</option><option value="erase">Erase test account</option><option value="signout">Sign out</option></select><label for="qualification-id">Comment or parent ID (blank for root)</label><input id="qualification-id" autocomplete="off"><label for="qualification-body">Synthetic comment/report reason, or type ERASE to erase</label><textarea id="qualification-body"></textarea><button type="submit">Execute selected test action</button></form><pre id="qualification-result" role="status" aria-live="polite"></pre></section>':''}<p><a href="/">Return to the site</a></p><noscript>JavaScript is required. Opening this page does not confirm sign-in.</noscript></main></body></html>\n`;
  const css=`:root{color-scheme:light dark;font-family:system-ui,sans-serif}body{margin:0;padding:1.5rem}main{max-width:36rem;margin:8vh auto}form:not([hidden]){display:grid;gap:.75rem}input,button,select,textarea{font:inherit;padding:.7rem}a:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid currentColor;outline-offset:3px}\n`;
  return {'index.html':html,'client-contract.mjs':js,'login-page.mjs':page,'boot.mjs':boot,'login.css':css};
}
export function emitLogin(options){
  const root=resolve(options.outputDir),dir=join(root,route);
  if(!existsSync(root)||!lstatSync(root).isDirectory()||existsSync(dir))throw new Error('Missing output or comments-login route collision');
  const bytes=loginBytes(options);
  mkdirSync(dir);for(const [name,value] of Object.entries(bytes))writeFileSync(join(dir,name),value,{flag:'wx'});
  return assets.map(name=>join(dir,name));
}
export function verifyLogin(options){
  const dir=join(resolve(options.outputDir),route);
  const bytes=loginBytes(options);
  if(!lstatSync(dir).isDirectory()||readdirSync(dir).sort().join(',')!==[...assets].sort().join(','))throw new Error('Unexpected login route inventory');
  for(const [name,value] of Object.entries(bytes)){const file=join(dir,name);if(!lstatSync(file).isFile()||readFileSync(file,'utf8')!==value)throw new Error('Unexpected login asset: '+name);}
  return LOGIN_FILES;
}
// Explicit build-time flag; default remains disabled. No configuration writes.
export function siteLoginOptions(siteRoot,outputDir){
  return {outputDir,contractSource:join(siteRoot,'src/shared/comments/clientContract.ts'),pageSource:join(siteRoot,'scripts/shared-comments/login-page.mjs'),enabled:process.env.VITE_COMMENTS_ENABLED==='true',qualification:process.env.COMMENTS_QUALIFICATION_UI_ENABLED==='true',compile:siteCompiler(siteRoot)};
}
