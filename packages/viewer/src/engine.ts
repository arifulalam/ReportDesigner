import { layout, renderHtml, renderPdf, parameterOptions as computeParameterOptions, DefaultDataProvider, type ReportDef } from '@rdnext/core';
import type { RenderRequest, ViewerEngine } from './types.ts';

/**
 * The pure-TypeScript reference engine, with zero WASM/build step — the same engine `apps/designer` falls back to
 * and the conformance suite treats as the spec. Good as a default while you're wiring things up, or anywhere a WASM
 * build genuinely isn't worth it; the Rust/WASM engine (`loadWasmEngine`) is faster and is the one that can also
 * produce XLSX/DOCX/CSV.
 */
export function tsReferenceEngine(): ViewerEngine {
  const run = (r: RenderRequest) => layout(r.report, {
    parameters: r.parameters, memoryData: (r.data ?? {}) as never, now: r.now ? new Date(r.now) : new Date(),
    reportResolver: (ref) => r.subreports?.[ref] as ReportDef,
  });
  return {
    name: 'TypeScript reference',
    renderHtml: async (json) => renderHtml(await run(JSON.parse(json))),
    renderPdf: async (json) => renderPdf(await run(JSON.parse(json))),
    parameterOptions: async (json) => {
      const req = JSON.parse(json) as RenderRequest & { parameter: string };
      const opts = await computeParameterOptions(req.report, req.parameter, {
        parameters: req.parameters,
        dataProvider: new DefaultDataProvider((req.data ?? {}) as never),
      });
      return JSON.stringify(opts);
    },
  };
}

/**
 * Lazily loads the engine built by `apps/preview/build.sh` (`rustup target add wasm32-unknown-unknown` +
 * `wasm-pack build crates/rdnext-wasm`), served as static files. `base` defaults to `"./pkg/"` resolved against the
 * document, so the usual layout is your HTML page next to a `pkg/` folder holding `rdnext_wasm.js` +
 * `rdnext_wasm_bg.wasm` (copy them there, or point `base` elsewhere — a CDN path works too).
 *
 * Returns `null` instead of throwing when the files aren't there, so callers can fall back to `tsReferenceEngine()`
 * (which is exactly what `createDefaultEngine` and the element's own auto-load do).
 */
export async function loadWasmEngine(base = './pkg/'): Promise<ViewerEngine | null> {
  try {
    const glueUrl = new URL('rdnext_wasm.js', new URL(base, document.baseURI)).href;
    const res = await fetch(glueUrl);
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || type.includes('text/html')) return null;
    const code = await res.text();
    if (code.trimStart().startsWith('<')) return null; // an SPA/dev-server fallback page answered instead
    // A plain `import(glueUrl)` would work from a real static file, but bundlers (Vite's /public, webpack's
    // copy-plugin output) sometimes serve this path in a way their own `import()` refuses to touch; going through a
    // Blob URL sidesteps that uniformly, the same trick `apps/designer/src/engine.ts` uses.
    const blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    let m: any;
    try { m = await import(/* @vite-ignore */ blobUrl); } finally { URL.revokeObjectURL(blobUrl); }
    const wasmUrl = new URL('rdnext_wasm_bg.wasm', new URL(base, document.baseURI)).href;
    await m.default({ module_or_path: wasmUrl });
    const e = new m.Engine();
    return {
      name: 'Rust (WebAssembly)',
      renderHtml: (json) => e.renderHtml(json),
      renderPdf: (json) => e.renderPdf(json),
      renderXlsx: (json) => e.renderXlsx(json),
      renderDocx: (json) => e.renderDocx(json),
      renderCsv: (json) => e.renderCsv(json),
      parameterOptions: (json) => e.parameterOptions(json),
    };
  } catch (err) {
    console.warn('<rdnext-viewer>: WebAssembly engine not loaded, falling back to the TypeScript reference engine:', err);
    return null;
  }
}

/** `(await loadWasmEngine(base)) ?? tsReferenceEngine()` — what the element uses when you don't set `.engine` yourself. */
export async function createDefaultEngine(base?: string): Promise<ViewerEngine> {
  return (await loadWasmEngine(base)) ?? tsReferenceEngine();
}
