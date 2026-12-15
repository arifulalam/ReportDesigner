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

## Drop-in viewer: `<rdnext-viewer>`

`@rdnext/viewer` is a framework-agnostic Web Component: page navigation, zoom, print and export, plus an
auto-generated parameter prompt (a native `<dialog>`, cascading `dynamicValues` lists included) — over an `<iframe>`
that renders the same HTML every other host renders (WinForms, WPF, Swing, a server, an exported PDF...). It ships
as plain TypeScript/ESM, the same way the other `@rdnext/*` workspace packages do.

```html
<rdnext-viewer id="v" style="width:100%;height:80vh"></rdnext-viewer>
<script type="module">
  import '@rdnext/viewer';                       // registers <rdnext-viewer>; import '@rdnext/viewer/define' for the side effect alone
  const viewer = document.getElementById('v');
  await viewer.load({ report, parameters: { Region: 'EU' }, data: { invoices: rows } });
</script>
```

Without an `.engine` of your own, it lazily loads the WebAssembly engine from `wasm-base` (default `./pkg/` — the
same `pkg/` folder `apps/preview/build.sh` produces), falling back automatically to the pure-TypeScript reference
engine (`tsReferenceEngine()`, also exported) if that build isn't there — so it renders out of the box with **no
WASM build and no server required**, and upgrades itself the moment you add one. Set `.engine` yourself to point it
at anything else that implements `ViewerEngine` (`renderHtml`/`renderPdf`/optional `renderXlsx`/`renderDocx`/
`renderCsv`/`parameterOptions`, each sync-or-`Promise`) — a thin wrapper around your own server round trip, say.

| Member | What it does |
|---|---|
| `engine` / `wasmBase` | The `ViewerEngine` to render with, and where to auto-load WASM from if you don't set one. |
| `load(request, promptForParameters = true)` | Prompts (if the report has `parameters`) then renders; resolves `false` if the dialog was cancelled. |
| `refresh()` | Re-renders the last request, e.g. after changing `request.parameters` yourself. |
| `editParameters()` | Reopens the parameter dialog, then re-renders on OK. |
| `goToPage(n)`, `pageCount`, `currentPage` | Page navigation. |
| `zoom` | 1.0 = 100%; also drives the toolbar's zoom picker. |
| `print()` | Calls the rendered report's own `window.print()` inside the iframe. |
| `export(format, { download, filename })` | `format` is `"pdf"`, `"xlsx"`, `"docx"` or `"csv"`; triggers a browser download and resolves with the `Blob` (there's no filesystem path to save to in a browser). |
| `rdnext-error` / `rdnext-load` events | `addEventListener('rdnext-error', e => ...)` instead of a render/print/export call throwing out of a UI handler. |

### React

```tsx
import { ReportViewer } from '@rdnext/viewer/react';

<ReportViewer request={{ report, parameters, data }} onError={(d) => console.error(d)} />
```
A thin `forwardRef` wrapper: `ref.current` is the actual `<rdnext-viewer>` element, so `ref.current.export('pdf')`
etc. are called directly on it — the wrapper adds no parallel API to keep in sync.

### Angular / Vue / Blazor

These consume the native custom element directly, with only the usual minimal configuration a plain project needs
for any Web Component library:

- **Angular**: add `CUSTOM_ELEMENTS_SCHEMA` to the module/component that uses `<rdnext-viewer>` (Angular otherwise
  errors on an unknown element), and `import '@rdnext/viewer'` once (e.g. in `main.ts`).
- **Vue**: tell the compiler the tag is a custom element — `isCustomElement: (tag) => tag === 'rdnext-viewer'`
  (`vue.config.js`, or `compilerOptions.isCustomElement` in a Vite `vue()` plugin config) — and `import '@rdnext/viewer'`
  once.
- **Blazor**: `import '@rdnext/viewer'` from your `wwwroot`'s module entry (or a `<script type="module">` tag), then
  use it from a `.razor` component like any other HTML element; drive it from C# with a small `IJSObjectReference`
  wrapper around `document.getElementById(...)` calling `load`/`export`/etc. — the same JS-interop pattern Blazor
  already uses for any third-party JS widget.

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
