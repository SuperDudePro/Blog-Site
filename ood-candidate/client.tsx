import React from 'react';
import {hydrateRoot} from 'react-dom/client';
import SiteIsland from './components/SiteIsland';
import {installDirectory} from './directory';
import {installArticle} from './article';
const root=document.getElementById('root');
const payload=document.getElementById('ood-article');
if(root&&payload){
  const data=JSON.parse(payload.textContent||'null');
  installArticle(data||undefined);
  installDirectory(JSON.parse(document.getElementById('ood-directory')?.textContent||'null')??undefined);
  hydrateRoot(root,<SiteIsland/>,{
    onRecoverableError(error){console.error('OOD hydration mismatch',error)}
  });
}
