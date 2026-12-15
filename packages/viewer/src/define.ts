// Side-effect module: registers the custom element if it hasn't been already (import this once, anywhere).
// Separate from element.ts so a consumer who wants the class without registering it (a subclass, a test) still can.
import { RdnextViewerElement } from './element.ts';

if (!customElements.get('rdnext-viewer')) customElements.define('rdnext-viewer', RdnextViewerElement);

declare global {
  interface HTMLElementTagNameMap {
    'rdnext-viewer': RdnextViewerElement;
  }
}
