# Our Old Dad

Deployable Vite + React repo for the Our Old Dad site.

## Run locally

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
```

The build regenerates `public/sitemap.xml`, `public/rss.xml`, and `public/llms.txt`, validates the post catalog and creates the Vite production bundle. Run `npm run check` for the full build plus TypeScript checks and all regression suites. The generated sitemap is not an input that authors must update.

## Posts

Each post lives in `src/content/posts/<slug>/index.ts` with its local images in the same folder.

Post URLs are clean paths such as `/post/the-math-isnt-good`. Old hash URLs still resolve and are replaced with the canonical clean URL in the browser.

To scaffold a post:

```bash
npm run create:post -- --title "Post Title" --section diary --excerpt "Short summary."
```

Then add the body/images and run `npm run build`. The sitemap is generated automatically.
