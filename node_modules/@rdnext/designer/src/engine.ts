import { layout, renderHtml, renderPdf, type ReportDef } from '@rdnext/core';

export type Rows = Record<string, unknown>[];

export interface RenderRequest {
  report: ReportDef;
  data: Record<string, Rows>;
  parameters: Record<string, unknown>;
  subreports: Record<string, ReportDef>;
  now?: string;
}

/** What the designer needs from an engine. The Rust/WASM engine and the TypeScript reference engine are interchangeable (same conformance suite). */
export interface Engine {
  name: 'Rust (WebAssembly)' | 'TypeScript reference';
  html(r: RenderRequest): Promise<string>;
  pdf(r: RenderRequest): Promise<Uint8Array>;
  /** Excel and Word export: only the Rust engine has them */
  xlsx?(r: RenderRequest): Promise<Uint8Array>;
  docx?(r: RenderRequest): Promise<Uint8Array>;
  addFont(bytes: Uint8Array, family?: string): void;
}

function tsEngine(): Engine {
  const run = async (r: RenderRequest) => layout(r.report, {
    parameters: r.parameters, memoryData: r.data as never, now: r.now ? new Date(r.now) : new Date(),
    reportResolver: (ref) => r.subreports[ref],
  });
  return {
    name: 'TypeScript reference',
    html: async (r) => renderHtml(await run(r)),
    pdf: async (r) => renderPdf(await run(r)),
    addFont: () => { /* the reference engine has base-14 fonts only; use the WebAssembly engine for embedded fonts */ },
  };
}

async function wasmEngine(): Promise<Engine | null> {
  try {
    const base = `${import.meta.env.BASE_URL}pkg/`;
    // Vite refuses `import()` of files in /public, so fetch the glue code and import it from a Blob URL;
    // the .wasm file is then passed to init() explicitly (import.meta.url is the blob URL there).
    const res = await fetch(`${base}rdnext_wasm.js`);
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || type.includes('text/html')) return null; // missing: the dev server answered with the SPA page
    const code = await res.text();
    if (code.trimStart().startsWith('<')) return null;
    const blob = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const m = await import(/* @vite-ignore */ blob);
    URL.revokeObjectURL(blob);
    await m.default({ module_or_path: new URL(`${base}rdnext_wasm_bg.wasm`, window.location.href) });
    const e = new m.Engine();
    const body = (r: RenderRequest) => JSON.stringify({ report: r.report, data: r.data, parameters: r.parameters, subreports: r.subreports, now: r.now ?? new Date().toISOString() });
    return {
      name: 'Rust (WebAssembly)',
      html: async (r) => e.renderHtml(body(r)),
      pdf: async (r) => e.renderPdf(body(r)),
      xlsx: async (r) => e.renderXlsx(body(r)),
      docx: async (r) => e.renderDocx(body(r)),
      addFont: (bytes, family) => e.addFont(bytes, family),
    };
  } catch (err) { console.warn('WebAssembly engine not loaded, using the TypeScript reference engine:', err); return null; }
}

export async function loadEngine(): Promise<Engine> {
  return (await wasmEngine()) ?? tsEngine();
}
