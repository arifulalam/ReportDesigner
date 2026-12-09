// ReportDesigner for Node.js — thin wrapper over the native C ABI (rdnext.h, ABI v1) using koffi (no compiler needed).
import koffi from 'koffi';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ABI_VERSION = 1;

function libraryPath() {
  if (process.env.RDNEXT_LIB) return process.env.RDNEXT_LIB;
  const file = process.platform === 'win32' ? 'rdnext.dll' : process.platform === 'darwin' ? 'librdnext.dylib' : 'librdnext.so';
  const rid = `${process.platform}-${process.arch}`; // e.g. linux-x64, win32-x64, darwin-arm64
  const candidates = [join(here, '..', 'native', rid, file), join(here, '..', 'native', file), join(here, '..', '..', '..', 'target', 'release', file)];
  return candidates.find(existsSync) ?? file; // last resort: normal library search path
}

const lib = koffi.load(libraryPath());
const RdBuffer = koffi.struct('RdBuffer', { data: 'void *', len: 'size_t' });
const DataCb = koffi.proto('int RdDataCallback(void *user, const char *datasource_json, const char *params_json, void *sink)');
const fn = {
  abi: lib.func('uint32_t rd_abi_version()'),
  version: lib.func('const char *rd_version()'),
  engineNew: lib.func('void *rd_engine_new()'),
  engineFree: lib.func('void rd_engine_free(void *e)'),
  addFont: lib.func('int rd_add_font(void *e, const uint8_t *data, size_t len, const char *family, _Out_ RdBuffer *out)'),
  render: lib.func('int rd_render(void *e, const char *request, int format, RdDataCallback *cb, void *user, _Out_ RdBuffer *out)'),
  features: lib.func('int rd_features_used(const char *report, const char *tier, _Out_ RdBuffer *out)'),
  sinkWrite: lib.func('void rd_sink_write(void *sink, const uint8_t *data, size_t len)'),
  bufferFree: lib.func('void rd_buffer_free(RdBuffer *b)'),
};
if (fn.abi() !== ABI_VERSION) throw new Error(`rdnext native library ABI ${fn.abi()} does not match this package (expects ${ABI_VERSION})`);

export class ReportError extends Error { constructor(message) { super(message); this.name = 'ReportError'; } }

function take(out) {
  const n = Number(out.len);
  const bytes = n ? Buffer.from(new Uint8Array(koffi.view(out.data, n))) : Buffer.alloc(0); // copy, then free native memory
  fn.bufferFree(out);
  return bytes;
}

function check(rc, out) {
  const bytes = take(out);
  if (rc !== 0) throw new ReportError(bytes.toString('utf8'));
  return bytes;
}

export const nativeVersion = () => fn.version();

/** `{ used: string[], unlicensed: {feature, tier}[] }` for a report definition (object or JSON string). */
export function featuresUsed(report, tier = null) {
  const json = typeof report === 'string' ? report : JSON.stringify(report);
  const out = {};
  const rc = fn.features(json, tier, out);
  return JSON.parse(check(rc, out).toString('utf8'));
}

/**
 * The report engine. Create one per process, reuse it, call close() at shutdown.
 * Rendering is synchronous (it blocks the event loop): run heavy reports in a worker_thread.
 */
export class ReportEngine {
  #handle;
  /**
   * @param {{ dataSource?: (ds: object, params: object) => object[] }} [options]
   *   dataSource: supplies rows for sql/rest sources. `ds` is the source definition, `params` the report
   *   parameters in effect (dates as ISO strings). Return an array of row objects, or throw to fail the render.
   */
  constructor(options = {}) {
    this.#handle = fn.engineNew();
    this.dataSource = options.dataSource ?? null;
  }

  /** Register a TrueType/OpenType font (Buffer/Uint8Array) for embedding (Bengali, Arabic, ...). */
  addFont(bytes, family = null) {
    const out = {};
    check(fn.addFont(this.#h(), bytes, bytes.length, family, out), out);
  }

  /**
   * @param {{ report: object|string, parameters?: object, data?: Record<string, object[]>,
   *           subreports?: Record<string, object|string>, now?: string|Date, tier?: string, grants?: string[] }} request
   * @returns {string} HTML
   */
  renderHtml(request) { return this.#render(request, 0).toString('utf8'); }
  /** @returns {Buffer} PDF bytes */
  renderPdf(request) { return this.#render(request, 1); }
  /** @returns {Buffer} Excel workbook (.xlsx) bytes */
  renderXlsx(request) { return this.#render(request, 2); }
  /** @returns {Buffer} Word document (.docx) bytes */
  renderDocx(request) { return this.#render(request, 3); }
  /** @returns {Buffer} ESC/POS bytes for a thermal receipt printer (code page 858; send them to the printer unchanged) */
  renderEscpos(request) { return this.#render(request, 5); }
  /** @returns {Buffer} Zebra ZPL II bytes for a label printer */
  renderZpl(request) { return this.#render(request, 7); }
  /** @returns {Buffer} Eltron/Zebra EPL2 bytes for a label printer */
  renderEpl(request) { return this.#render(request, 8); }
  /**
   * The value list of a query-backed or cascading parameter (`dynamicValues` in the report).
   * @param {object} request  the usual request; `parameters` holds the values chosen so far (the parents of a cascade)
   * @param {string} parameter  name of the parameter to list
   * @returns {{label: string, value: any}[]}
   */
  parameterOptions(request, parameter) { return JSON.parse(this.#render({ ...request, parameter }, 6).toString('utf8')); }
  /** @returns {string} CSV text (UTF-8, starts with a byte-order mark) */
  renderCsv(request) { return this.#render(request, 4).toString('utf8'); }

  close() { if (this.#handle) { fn.engineFree(this.#handle); this.#handle = null; } }
  [Symbol.dispose]() { this.close(); }

  #h() { if (!this.#handle) throw new ReportError('engine is closed'); return this.#handle; }

  #render(request, format) {
    const req = { ...request };
    if (typeof req.report === 'string') req.report = JSON.parse(req.report);
    if (req.subreports) req.subreports = Object.fromEntries(Object.entries(req.subreports).map(([k, v]) => [k, typeof v === 'string' ? JSON.parse(v) : v]));
    req.now = req.now instanceof Date ? req.now.toISOString() : (req.now ?? new Date().toISOString());
    const provider = this.dataSource;
    let cb = null;
    if (provider) {
      cb = koffi.register((_user, dsJson, paramsJson, sink) => {
        try {
          const rows = provider(JSON.parse(dsJson), JSON.parse(paramsJson));
          if (!Array.isArray(rows)) throw new Error('dataSource must return an array of rows');
          const b = Buffer.from(JSON.stringify(rows), 'utf8');
          fn.sinkWrite(sink, b, b.length);
          return 0;
        } catch (e) {
          const m = Buffer.from(String(e?.message ?? e), 'utf8');
          fn.sinkWrite(sink, m, m.length);
          return 1;
        }
      }, koffi.pointer(DataCb));
    }
    try {
      const out = {};
      const rc = fn.render(this.#h(), JSON.stringify(req), format, cb, null, out);
      return check(rc, out);
    } finally { if (cb) koffi.unregister(cb); }
  }
}

export { sqlProvider, bindNamed } from './sql.js';
export { restProvider } from './rest.js';
export { graphqlProvider } from './graphql.js';
