// Embedding protocol (v1): lets a host page drive the designer inside an <iframe> with window.postMessage.
// Docs: docs/embed.md. Client helper: public/embed-client.js.
//
// host -> designer   rd:load {report, data?, parameters?, subreports?, fileName?}
//                    rd:get {id}                 (answered with rd:result)
//                    rd:configure {hide: string[]}   (hide: new, open, save, pdf, xlsx, docx, font)
//                    rd:font {bytes: ArrayBuffer}
// designer -> host   rd:ready {protocol}, rd:change {report, dirty}, rd:save {report, data, parameters, subreports, fileName},
//                    rd:result {id, report, data, parameters, subreports}, rd:error {message, id?}
//
// Security: only messages from the embedding window are read. If the iframe URL has `?origin=https://host.example` messages from
// any other origin are ignored and replies go only there. Without it the first message's origin is trusted from then on
// (the designer announces itself with `rd:ready`, which carries no data).
export const PROTOCOL = 1;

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
