# Browser and web front ends

Two separate things live here: **rendering in the browser** (the engine compiled to WebAssembly) and **hosting the visual
designer** so people can design reports.

## Rendering in the browser (WebAssembly)

The engine builds to a small WASM module with the same API as the other SDKs. It renders HTML and PDF (and XLSX/DOCX) fully
on the client: no server round trip, good for previews and offline apps.

```
rustup target add wasm32-unknown-unknown
apps/preview/build.sh          # wasm-pack or wasm-bindgen -> apps/preview/pkg/
```
CI also publishes the built package as the `rdnext-wasm` artifact. Serve the `pkg/` folder as static files.

```html
<script type="module">
  import init, { Engine, featuresUsed } from './pkg/rdnext_wasm.js';
  await init();                                         // loads rdnext_wasm_bg.wasm
  const engine = new Engine();
  // engine.addFont(new Uint8Array(await (await fetch('/fonts/NotoSansBengali-Regular.ttf')).arrayBuffer()), null);

  const request = JSON.stringify({ report, parameters: { Region: 'EU' }, data: { invoices: rows }, now: new Date().toISOString() });
  document.querySelector('iframe').srcdoc = engine.renderHtml(request);                       // preview
  const pdf = new Blob([engine.renderPdf(request)], { type: 'application/pdf' });             // Uint8Array -> Blob
  window.open(URL.createObjectURL(pdf));
</script>
```
`apps/preview/index.html` is a complete working page (open it through any static server from the repo root, e.g.
`npx serve .`, then `/apps/preview/`).

In the WASM build **you** supply all data: pass rows in `data` (the browser has no database); `sql`/`rest` sources are not
available client-side.

### React / Vue / Angular / Svelte

Treat the engine as an async-initialised singleton:

```ts
// reportEngine.ts
import init, { Engine } from './pkg/rdnext_wasm.js';
let engine: Promise<Engine> | null = null;
export const getEngine = () => (engine ??= init().then(() => new Engine()));

// component
const pdf = (await getEngine()).renderPdf(JSON.stringify(request));
```
- **Vite**: put `pkg/` under `src/` and import it; Vite handles the `.wasm` file (`new URL('./x.wasm', import.meta.url)` is built in by wasm-bindgen's web target).
- **webpack 5 / Angular**: enable `experiments.asyncWebAssembly` or copy `pkg/` to `assets/` and load it with a dynamic `import()` from a URL.
- **Next.js**: load it in a client component (`'use client'`) with a dynamic import; it cannot run in the Edge runtime server side (use the Node SDK there).
- Heavy reports block the main thread: run the engine inside a **Web Worker** and `postMessage` the request / result.

## Hosting the designer

The designer is a static single-page app (`apps/designer`, React + Vite). Build it and host the files anywhere
(nginx, S3/CloudFront, GitHub Pages, your ASP.NET `wwwroot`, Laravel `public/`, Django static files):

```
npm ci
npm run build -w @rdnext/designer          # -> apps/designer/dist
npm run wasm -w @rdnext/designer      # optional: copy apps/preview/pkg so the designer previews with the Rust engine instead of the TypeScript one
```
Set Vite's `base` (`vite build --base=/designer/`) if you serve it from a sub-path.

How it works with your application today: the designer **opens and saves report definitions as `.json` files** and previews with
sample or pasted data. Your app stores the saved files (in the repo, a database, blob storage) and renders them with the
server SDK or WASM. There is no server component.

Not yet available (planned): an embed API (`postMessage` load/save) and a hosted-storage plug-in, for embedding the designer
inside your own admin screens. Until then, embed it in an `<iframe>` and exchange files through the download/upload buttons,
or fork `apps/designer/src/App.tsx` where open/save are two small functions.

## Plain HTML sites

Server-render with any SDK and ship the HTML (`renderHtml` output is a complete page; inline CSS and SVG, no external
requests) in an `iframe` (`srcdoc`) or save it as a static file. For PDFs, link to the file or stream it from your back end.
