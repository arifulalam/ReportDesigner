export { RdnextViewerElement } from './element.ts';
export { tsReferenceEngine, loadWasmEngine, createDefaultEngine } from './engine.ts';
export type { RenderRequest, ViewerEngine, ParameterOption, RenderErrorDetail } from './types.ts';

// Registering the element is the whole point of importing this package plainly (`import '@rdnext/viewer'`);
// import '@rdnext/viewer/define' instead if you only want the class/types with no registration side effect.
import './define.ts';
