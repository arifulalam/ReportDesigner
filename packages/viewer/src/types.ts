import type { ReportDef } from '@rdnext/core';

/** What `<rdnext-viewer>` sends to `load()`/`refresh()`. The same shape every SDK's `ReportEngine` accepts, just not
 * yet JSON-stringified — the element does that for you before handing it to a `ViewerEngine`. */
export interface RenderRequest {
  report: ReportDef;
  parameters?: Record<string, unknown>;
  data?: Record<string, Record<string, unknown>[]>;
  subreports?: Record<string, ReportDef>;
  now?: string;
}

/**
 * The contract `<rdnext-viewer>` renders against. The Rust/WebAssembly engine's own `Engine` class already satisfies
 * this shape method-for-method (see `loadWasmEngine`), so does the TypeScript reference engine (`tsReferenceEngine`),
 * and so can a thin wrapper around your own server round trip — the element never cares which one it got.
 *
 * Every method takes the exact JSON string `ReportEngine.renderHtml`/etc. take in every other SDK (object with
 * `report`/`parameters`/`data`/`subreports`/`now`, plus `parameter` for `parameterOptions`), and may answer
 * synchronously or with a Promise.
 */
export interface ViewerEngine {
  /** Shown in error messages and, if you want it, your own "rendered by" UI. */
  readonly name?: string;
  renderHtml(requestJson: string): string | Promise<string>;
  renderPdf(requestJson: string): Uint8Array | Promise<Uint8Array>;
  /** Not every engine can produce these (the TypeScript reference engine can't) — the toolbar hides formats the engine lacks. */
  renderXlsx?(requestJson: string): Uint8Array | Promise<Uint8Array>;
  renderDocx?(requestJson: string): Uint8Array | Promise<Uint8Array>;
  renderCsv?(requestJson: string): string | Promise<string>;
  /** Returns a JSON `{label, value}[]` array. Needed only for reports with `dynamicValues` parameters. */
  parameterOptions?(requestJson: string): string | Promise<string>;
}

export interface ParameterOption { label: string; value: unknown; }

/** Fired as `detail` on the element's `rdnext-error` CustomEvent. */
export interface RenderErrorDetail {
  /** Which call failed. */
  action: 'load' | 'refresh' | 'parameterOptions' | 'print' | 'export';
  error: unknown;
}
