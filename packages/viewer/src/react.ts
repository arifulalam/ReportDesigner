// A thin React wrapper around <rdnext-viewer>: it renders the custom element and wires a few convenience props
// (engine, wasmBase, request, onError, onLoad) to it, but never duplicates its API. `ref` gives you the actual
// <rdnext-viewer> DOM node, so `ref.current.load(...)`, `.refresh()`, `.export(...)` etc. are called directly on it,
// exactly as in plain HTML/JS — this file adds no parallel method surface to keep in sync.
//
// Angular/Vue/Blazor: use the custom element directly (`<rdnext-viewer>` works natively in all three with minimal,
// well-known configuration — see docs/browser.md); this wrapper is React-specific because React is explicitly in
// the ReportDesigner project's own stated stack.
import * as React from 'react';
import './define.ts';
import type { RdnextViewerElement } from './element.ts';
import type { RenderErrorDetail, RenderRequest, ViewerEngine } from './types.ts';

export interface ReportViewerProps {
  /** Your own engine (a server round trip, a wrapped native binding...). Omit it to auto-load WASM-then-TS-reference. */
  engine?: ViewerEngine;
  /** Where to fetch `rdnext_wasm.js`/`rdnext_wasm_bg.wasm` from when no `engine` is given. Default `"./pkg/"`. */
  wasmBase?: string;
  /** Loaded (and re-loaded, on every change) via `viewer.load(request, promptForParameters)`. */
  request?: RenderRequest;
  promptForParameters?: boolean;
  onError?: (detail: RenderErrorDetail) => void;
  onLoad?: (pageCount: number) => void;
  className?: string;
  style?: React.CSSProperties;
  id?: string;
}

export const ReportViewer = React.forwardRef<RdnextViewerElement, ReportViewerProps>(function ReportViewer(
  { engine, wasmBase, request, promptForParameters = true, onError, onLoad, className, style, id },
  forwardedRef,
) {
  const localRef = React.useRef<RdnextViewerElement | null>(null);

  const setRef = React.useCallback((node: RdnextViewerElement | null) => {
    localRef.current = node;
    if (typeof forwardedRef === 'function') forwardedRef(node);
    else if (forwardedRef) (forwardedRef as React.MutableRefObject<RdnextViewerElement | null>).current = node;
  }, [forwardedRef]);

  React.useEffect(() => { if (localRef.current && engine) localRef.current.engine = engine; }, [engine]);
  React.useEffect(() => { if (localRef.current && wasmBase) localRef.current.wasmBase = wasmBase; }, [wasmBase]);

  React.useEffect(() => {
    const el = localRef.current;
    if (!el || !onError) return;
    const handler = (e: Event) => onError((e as CustomEvent<RenderErrorDetail>).detail);
    el.addEventListener('rdnext-error', handler);
    return () => el.removeEventListener('rdnext-error', handler);
  }, [onError]);

  React.useEffect(() => {
    const el = localRef.current;
    if (!el || !onLoad) return;
    const handler = (e: Event) => onLoad((e as CustomEvent<{ pageCount: number }>).detail.pageCount);
    el.addEventListener('rdnext-load', handler);
    return () => el.removeEventListener('rdnext-load', handler);
  }, [onLoad]);

  React.useEffect(() => {
    const el = localRef.current;
    if (!el || !request) return;
    void el.load(request, promptForParameters);
    // `promptForParameters` deliberately excluded: it should not by itself trigger a reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  return React.createElement('rdnext-viewer', { ref: setRef, class: className, style, id });
});
