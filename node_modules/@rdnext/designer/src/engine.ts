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
    const url = `${import.meta.env.BASE_URL}pkg/rdnext_wasm.js`;
    const head = await fetch(url, { method: 'HEAD' });
    if (!head.ok || (head.headers.get('content-type') ?? '').includes('text/html')) return null; // SPA fallback page, not the module
    const m = await import(/* @vite-ignore */ url);
    await m.default();
    const e = new m.Engine();
    const body = (r: RenderRequest) => JSON.stringify({ report: r.report, data: r.data, parameters: r.parameters, subreports: r.subreports, now: r.now ?? new Date().toISOString() });
    return {
      name: 'Rust (WebAssembly)',
      html: async (r) => e.renderHtml(body(r)),
      pdf: async (r) => e.renderPdf(body(r)),
      addFont: (bytes, family) => e.addFont(bytes, family),
    };
  } catch { return null; }
}

export async function loadEngine(): Promise<Engine> {
  return (await wasmEngine()) ?? tsEngine();
}
