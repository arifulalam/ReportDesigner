// Embedding protocol (v2): lets a host page drive the designer inside an <iframe> with window.postMessage.
// Docs: docs/embed.md. Client helper: public/embed-client.js.
//
// host -> designer   rd:load {report, data?, parameters?, subreports?, fileName?}
//                    rd:get {id}                 (answered with rd:result)
//                    rd:configure {hide?, brand?, theme?, icons?, footer?}   (see ConfigureMsg below)
//                    rd:font {bytes: ArrayBuffer}
// designer -> host   rd:ready {protocol}, rd:change {report, dirty}, rd:save {report, data, parameters, subreports, fileName},
//                    rd:result {id, report, data, parameters, subreports}, rd:error {message, id?}
//
// `rd:configure` is a generic, free, no-license-required UI customization mechanism (like v1's `hide` was) --
// it is the plumbing that any host can use. Whether USING it to present someone else's product as your own
// is something you're licensed to do is a business/legal question outside this file's scope (see the Pro
// repo's designer-whitelabel package, which adds the entitlement check before calling it for OEM use).
//
// `hide`: array of UI sections to hide: `new`, `open`, `save`, `pdf`, `xlsx`, `docx`, `font` (unchanged from v1),
//   plus new in v2: `templates` (the Templates button/menu, previously tied to `new`), `wizards` (the wizard
//   menu, likewise previously tied to `new`), `json` (the JSON side-panel tab).
// `brand`: `{ name?: string, logoUrl?: string }` -- replaces the "ReportDesigner" header text (and the
//   "<name> — ReportDesigner" document title suffix) with `name`; if `logoUrl` is set, a small image renders
//   before it. Leaving a sub-field out keeps the designer's own default for just that part.
// `theme`: a map of CSS custom-property names (without their leading `--`, e.g. `"acc"`, `"bg"`) to CSS color
//   values -- overrides the designer's own color tokens (see src/styles.css's `:root` block for the full set).
// `icons`: a map of toolbox item type (e.g. `"text"`, `"field"`, `"image"` -- see Panels.tsx's TOOLS list) to a
//   replacement glyph/label shown in the toolbox palette, in place of the designer's own.
// `footer`: `{ text: string, url?: string } | null` -- adds a small link in the status bar footer (e.g. an
//   OEM host's own "Powered by Acme Reports" link); `null` removes one a previous `rd:configure` added. There
//   is no footer by default.
//
// Security: only messages from the embedding window are read. If the iframe URL has `?origin=https://host.example` messages from
// any other origin are ignored and replies go only there. Without it the first message's origin is trusted from then on
// (the designer announces itself with `rd:ready`, which carries no data).
export const PROTOCOL = 2;

export interface Brand { name?: string; logoUrl?: string }
export interface Footer { text: string; url?: string }
export interface ConfigureMsg {
  hide?: string[];
  brand?: Brand;
  theme?: Record<string, string>;
  icons?: Record<string, string>;
  footer?: Footer | null;
}

export const isEmbedded = (): boolean => {
  try { return window.parent !== window || new URLSearchParams(location.search).has('embed'); } catch { return true; }
};

export interface Peer { post(type: string, payload?: Record<string, unknown>): void; dispose(): void }

export function createPeer(onMessage: (m: { type: string; [k: string]: unknown }) => void): Peer {
  const fixed = new URLSearchParams(location.search).get('origin');
  let peer: string | null = fixed;
  const target = () => (peer === null || peer === 'null' ? '*' : peer);
  const handler = (e: MessageEvent) => {
    if (e.source !== window.parent) return;
    if (fixed && e.origin !== fixed) return;
    const m = e.data;
    if (!m || typeof m !== 'object' || typeof m.type !== 'string' || !m.type.startsWith('rd:')) return;
    if (peer === null) peer = e.origin;
    onMessage(m);
  };
  window.addEventListener('message', handler);
  return {
    post(type, payload = {}) {
      if (type !== 'rd:ready' && peer === null) return;   // never send document data before a host has spoken
      window.parent.postMessage({ type, v: PROTOCOL, ...payload }, target());
    },
    dispose() { window.removeEventListener('message', handler); },
  };
}
