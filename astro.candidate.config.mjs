import {defineConfig} from 'astro/config';
import {candidatePlugin} from './scripts/astro-candidate/adapter.mjs';
export default defineConfig({
  site:'https://ourolddad.com',
  srcDir:'./ood-candidate',
  publicDir:'./public',
  outDir:'./.ood-astro-output',
  cacheDir:'./.ood-astro-state/astro-cache',
  output:'static',
  trailingSlash:'never',
  compressHTML:false,
  build:{format:'directory',assets:'_astro'},
  devToolbar:{enabled:false},
  vite:{
    plugins:[candidatePlugin()],
    esbuild:{jsx:'automatic'},
    resolve:{dedupe:['react','react-dom']},
    ssr:{external:['jsdom']},
    build:{sourcemap:false}
  }
});
