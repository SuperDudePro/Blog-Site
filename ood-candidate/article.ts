import type {BlogPost} from '../src/content/postTypes';
let current:BlogPost|undefined;
export function installArticle(value:BlogPost|undefined){current=value}
export function readArticle():BlogPost{
  if(!current)throw Error('PostPage rendered without a catalog-approved article. Check src/App.tsx route selection and the PostPage adapter.');
  return current;
}
