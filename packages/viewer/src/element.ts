import type { ParameterDef } from '@rdnext/core';
import { createDefaultEngine } from './engine.ts';
import type { ParameterOption, RenderErrorDetail, RenderRequest, ViewerEngine } from './types.ts';

const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2];

/**
 * `<rdnext-viewer>` — a framework-agnostic report viewer: page navigation, zoom, print and export, plus an
 * auto-generated parameter prompt — over an `<iframe>` that renders the same HTML every other host renders (WinForms,
 * WPF, Swing, a server, an exported PDF...). Shadow DOM, so it never leaks styles into or out of your page.
 *
 * ```html
 * <rdnext-viewer id="v" style="width:100%;height:80vh"></rdnext-viewer>
 * <script type="module">
 *   import '@rdnext/viewer/define';
 *   const viewer = document.getElementById('v');
 *   await viewer.load({ report, parameters: { Region: 'EU' }, data: { invoices: rows } });
 * </script>
 * ```
 *
 * If `report.parameters` is set, `load()` opens a `<dialog>` built from that schema before rendering — text, number
 * and date inputs, checkboxes, and a `<select>`/checkbox list for a static `values` list or a query-backed
 * `dynamicValues` one (cascading lists refresh automatically as their `dependsOn` parents change, via the engine's
 * own `parameterOptions`). Pass `{ promptForParameters: false }` to skip it and render with whatever is already in
 * `request.parameters`.
 *
 * Without an `.engine` of your own, the element lazily loads the WebAssembly engine (see `wasm-base`/`wasmBase`),
 * falling back to the pure-TypeScript reference engine if that build isn't there — so it renders out of the box,
 * no server and no WASM build required, while still upgrading itself automatically once you add one.
 */
export class RdnextViewerElement extends HTMLElement {
  static get observedAttributes() { return ['wasm-base']; }

  #engine: ViewerEngine | null = null;
  #engineInit: Promise<ViewerEngine> | null = null;
  #wasmBase: string | undefined;
  #request: RenderRequest | null = null;
  #pageCount = 0;
  #currentPage = 1;
  #zoom = 1;

  #root: ShadowRoot;
  #iframe: HTMLIFrameElement;
  #viewport: HTMLDivElement;
  #dialog: HTMLDialogElement;
  #dialogBody: HTMLDivElement;
  #btnParams: HTMLButtonElement;
  #btnPrev: HTMLButtonElement;
  #btnNext: HTMLButtonElement;
  #pageInput: HTMLInputElement;
  #pageCountLabel: HTMLSpanElement;
  #zoomSelect: HTMLSelectElement;
  #btnPrint: HTMLButtonElement;
  #exportSelect: HTMLSelectElement;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    this.#root.innerHTML = `
      <style>
        :host { display: flex; flex-direction: column; border: 1px solid #d0d0d0; font: 13px -apple-system, Segoe UI, Roboto, sans-serif; color: #1a1a1a; }
        .toolbar { display: flex; align-items: center; gap: 6px; padding: 6px 8px; background: #f5f5f5; border-bottom: 1px solid #d0d0d0; flex-wrap: wrap; }
        .toolbar button, .toolbar select, .toolbar input { font: inherit; padding: 4px 8px; border: 1px solid #c0c0c0; border-radius: 4px; background: #fff; }
        .toolbar button:disabled { opacity: .5; }
        .toolbar .sep { width: 1px; align-self: stretch; background: #d0d0d0; margin: 0 4px; }
        .page-input { width: 3.5em; text-align: center; }
        .viewport { flex: 1; overflow: auto; background: #808080; padding: 16px; }
        iframe { display: block; border: 0; background: #fff; width: 100%; height: 1200px; transform-origin: top left; }
        dialog { border: 1px solid #c0c0c0; border-radius: 6px; padding: 0; min-width: 320px; max-width: 90vw; max-height: 85vh; }
        dialog::backdrop { background: rgba(0,0,0,.3); }
        .dlg-header { padding: 10px 16px; font-weight: 600; border-bottom: 1px solid #e0e0e0; }
        .dlg-body { padding: 12px 16px; overflow: auto; max-height: 60vh; display: grid; grid-template-columns: auto 1fr; gap: 10px 12px; align-items: center; }
        .dlg-footer { padding: 10px 16px; border-top: 1px solid #e0e0e0; display: flex; justify-content: flex-end; gap: 8px; }
        .check-list { display: flex; flex-direction: column; gap: 4px; max-height: 140px; overflow: auto; border: 1px solid #d0d0d0; border-radius: 4px; padding: 6px; }
        label.field-label { font-weight: 500; }
      </style>
      <div class="toolbar" part="toolbar">
        <button type="button" data-a="params" title="Parameters">Parameters…</button>
        <button type="button" data-a="refresh" title="Refresh">⟳</button>
        <span class="sep"></span>
        <button type="button" data-a="prev" title="Previous page">◀</button>
        <input class="page-input" type="number" min="1" value="1" />
        <span data-a="count">/ 1</span>
        <button type="button" data-a="next" title="Next page">▶</button>
        <span class="sep"></span>
        <select data-a="zoom"></select>
        <span class="sep"></span>
        <button type="button" data-a="print" title="Print">Print</button>
        <select data-a="export"><option value="">Export…</option></select>
      </div>
      <div class="viewport" part="viewport"><iframe sandbox="allow-same-origin"></iframe></div>
      <dialog part="dialog"><div class="dlg-header">Parameters</div><div class="dlg-body"></div>
        <div class="dlg-footer"><button type="button" data-a="dlg-cancel">Cancel</button><button type="button" data-a="dlg-ok">OK</button></div>
      </dialog>`;

    this.#viewport = this.#root.querySelector('.viewport')!;
    this.#iframe = this.#root.querySelector('iframe')!;
    this.#dialog = this.#root.querySelector('dialog')!;
    this.#dialogBody = this.#root.querySelector('.dlg-body')!;
    this.#btnParams = this.#root.querySelector('[data-a="params"]')!;
    this.#btnPrev = this.#root.querySelector('[data-a="prev"]')!;
    this.#btnNext = this.#root.querySelector('[data-a="next"]')!;
    this.#pageInput = this.#root.querySelector('.page-input')!;
    this.#pageCountLabel = this.#root.querySelector('[data-a="count"]')!;
    this.#zoomSelect = this.#root.querySelector('[data-a="zoom"]')!;
    this.#btnPrint = this.#root.querySelector('[data-a="print"]')!;
    this.#exportSelect = this.#root.querySelector('[data-a="export"]')!;

    for (const z of ZOOM_PRESETS) {
      const o = document.createElement('option');
      o.value = String(z); o.textContent = `${Math.round(z * 100)}%`; if (z === 1) o.selected = true;
      this.#zoomSelect.append(o);
    }

    this.#btnParams.addEventListener('click', () => this.#guard('load', () => this.editParameters()));
    this.#root.querySelector('[data-a="refresh"]')!.addEventListener('click', () => this.#guard('refresh', () => this.refresh()));
    this.#btnPrev.addEventListener('click', () => this.#guard('load', () => this.goToPage(this.#currentPage - 1)));
    this.#btnNext.addEventListener('click', () => this.#guard('load', () => this.goToPage(this.#currentPage + 1)));
    this.#pageInput.addEventListener('change', () => this.#guard('load', () => this.goToPage(Number(this.#pageInput.value) || 1)));
    this.#zoomSelect.addEventListener('change', () => { this.zoom = Number(this.#zoomSelect.value); });
    this.#btnPrint.addEventListener('click', () => this.#guard('print', () => this.print()));
    this.#exportSelect.addEventListener('change', () => {
      const format = this.#exportSelect.value as 'pdf' | 'xlsx' | 'docx' | 'csv';
      this.#exportSelect.value = '';
      if (format) this.#guard('export', () => this.export(format));
    });
  }

  attributeChangedCallback(name: string, _old: string | null, value: string | null) {
    if (name === 'wasm-base') this.#wasmBase = value ?? undefined;
  }

  // -- engine --------------------------------------------------------------

  get engine(): ViewerEngine | null { return this.#engine; }
  set engine(e: ViewerEngine | null) { this.#engine = e; this.#engineInit = null; }

  get wasmBase(): string | undefined { return this.#wasmBase; }
  set wasmBase(v: string | undefined) { this.#wasmBase = v; if (v) this.setAttribute('wasm-base', v); else this.removeAttribute('wasm-base'); }

  async #resolveEngine(): Promise<ViewerEngine> {
    if (this.#engine) return this.#engine;
    this.#engineInit ??= createDefaultEngine(this.#wasmBase).then((e) => (this.#engine = e));
    return this.#engineInit;
  }

  // -- public API ------------------------------------------------------------

  get pageCount() { return this.#pageCount; }
  get currentPage() { return this.#currentPage; }

  get zoom() { return this.#zoom; }
  set zoom(v: number) {
    this.#zoom = v > 0 ? v : 1;
    this.#iframe.style.transform = `scale(${this.#zoom})`;
    this.#iframe.style.width = `${100 / this.#zoom}%`;
    const preset = ZOOM_PRESETS.find((z) => Math.abs(z - this.#zoom) < 0.001);
    this.#zoomSelect.value = preset !== undefined ? String(preset) : '';
  }

  /** Loads a report, prompting for parameters first unless `promptForParameters` is `false`. Resolves `false` if the
   * dialog was cancelled, `true` otherwise (including when there was no dialog to show). */
  async load(request: RenderRequest, promptForParameters = true): Promise<boolean> {
    this.#request = { ...request, parameters: { ...request.parameters } };
    const params = request.report.parameters ?? [];
    if (promptForParameters && params.length > 0) {
      const ok = await this.#promptParameters();
      if (!ok) return false;
    }
    await this.#render();
    return true;
  }

  /** Re-renders the last request — e.g. after you changed `request.parameters` yourself. */
  async refresh(): Promise<void> { if (this.#request) await this.#render(); }

  /** Reopens the parameter dialog pre-filled with the current values, then re-renders on OK. Resolves `false` if cancelled. */
  async editParameters(): Promise<boolean> {
    if (!this.#request) return false;
    const ok = await this.#promptParameters();
    if (ok) await this.#render();
    return ok;
  }

  async goToPage(page: number): Promise<void> {
    const n = Math.min(Math.max(1, Math.round(page)), Math.max(1, this.#pageCount));
    this.#currentPage = n;
    this.#pageInput.value = String(n);
    this.#scrollToPage(n);
  }

  async print(): Promise<void> {
    this.#iframe.contentWindow?.focus();
    this.#iframe.contentWindow?.print();
  }

  /** Renders the current request in another format and returns it as a `Blob`. Also triggers a browser download
   * unless you pass `download: false` (there's no local filesystem to "save to a path" in a browser). */
  async export(format: 'pdf' | 'xlsx' | 'docx' | 'csv', opts: { download?: boolean; filename?: string } = {}): Promise<Blob> {
    if (!this.#request) throw new Error('<rdnext-viewer>: nothing loaded yet');
    const engine = await this.#resolveEngine();
    const json = this.#requestJson();
    // Blob's own lib.dom.d.ts wants an ArrayBufferView<ArrayBuffer>; a wasm-bindgen Uint8Array is typed over the
    // looser ArrayBufferLike, so it needs an explicit cast here even though it works fine at runtime.
    const part = (bytes: Uint8Array) => bytes as unknown as BlobPart;
    let blob: Blob;
    if (format === 'pdf') blob = new Blob([part(await engine.renderPdf(json))], { type: 'application/pdf' });
    else if (format === 'xlsx') {
      if (!engine.renderXlsx) throw new Error(`${engine.name ?? 'this engine'} cannot export XLSX`);
      blob = new Blob([part(await engine.renderXlsx(json))], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    } else if (format === 'docx') {
      if (!engine.renderDocx) throw new Error(`${engine.name ?? 'this engine'} cannot export DOCX`);
      blob = new Blob([part(await engine.renderDocx(json))], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    } else {
      if (!engine.renderCsv) throw new Error(`${engine.name ?? 'this engine'} cannot export CSV`);
      blob = new Blob([await engine.renderCsv(json)], { type: 'text/csv' });
    }
    if (opts.download ?? true) this.#download(blob, opts.filename ?? `report.${format}`);
    return blob;
  }

  // -- rendering -------------------------------------------------------------

  #requestJson(extra?: Record<string, unknown>): string {
    const r = this.#request!;
    return JSON.stringify({ report: r.report, parameters: r.parameters ?? {}, data: r.data ?? {}, subreports: r.subreports ?? {}, now: r.now ?? new Date().toISOString(), ...extra });
  }

  async #render(): Promise<void> {
    const engine = await this.#resolveEngine();
    const html = await engine.renderHtml(this.#requestJson());
    this.#iframe.srcdoc = html;
    await new Promise<void>((resolve) => { this.#iframe.onload = () => resolve(); });
    const doc = this.#iframe.contentDocument;
    this.#pageCount = doc ? doc.querySelectorAll('.rdn-page').length : 1;
    this.#currentPage = 1;
    this.#pageInput.value = '1';
    this.#pageCountLabel.textContent = `/ ${Math.max(1, this.#pageCount)}`;
    this.#updateExportOptions(engine);
    this.dispatchEvent(new CustomEvent('rdnext-load', { detail: { pageCount: this.#pageCount } }));
  }

  #updateExportOptions(engine: ViewerEngine) {
    const base = [['pdf', 'PDF']] as const;
    const extra: [string, string][] = [];
    if (engine.renderXlsx) extra.push(['xlsx', 'Excel (.xlsx)']);
    if (engine.renderDocx) extra.push(['docx', 'Word (.docx)']);
    if (engine.renderCsv) extra.push(['csv', 'CSV']);
    this.#exportSelect.innerHTML = '<option value="">Export…</option>';
    for (const [value, label] of [...base, ...extra]) {
      const o = document.createElement('option'); o.value = value; o.textContent = label; this.#exportSelect.append(o);
    }
  }

  #scrollToPage(n: number) {
    const doc = this.#iframe.contentDocument;
    const el = doc?.querySelectorAll('.rdn-page')[n - 1] as HTMLElement | undefined;
    if (el) el.scrollIntoView({ block: 'start' });
  }

  #download(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  #guard(action: RenderErrorDetail['action'], fn: () => Promise<unknown>) {
    fn().catch((error) => this.dispatchEvent(new CustomEvent<RenderErrorDetail>('rdnext-error', { detail: { action, error } })));
  }

  // -- parameter dialog --------------------------------------------------------

  async #promptParameters(): Promise<boolean> {
    const params = this.#request!.report.parameters ?? [];
    const rows = new Map<string, ParamRow>();
    this.#dialogBody.innerHTML = '';
    for (const p of params) rows.set(p.name, this.#buildField(p, rows));
    await Promise.all(params.filter((p) => p.dynamicValues).map((p) => this.#refreshDynamicOptions(p, rows)));

    return new Promise<boolean>((resolve) => {
      const onOk = () => { finish(true); };
      const onCancel = () => { finish(false); };
      const finish = (ok: boolean) => {
        this.#dialog.close();
        this.#dialog.removeEventListener('cancel', onCancel);
        okBtn.removeEventListener('click', okHandler);
        cancelBtn.removeEventListener('click', onCancel);
        if (ok) {
          const values: Record<string, unknown> = { ...this.#request!.parameters };
          for (const [name, row] of rows) values[name] = row.read();
          this.#request!.parameters = values;
        }
        resolve(ok);
      };
      const okHandler = () => onOk();
      const okBtn = this.#root.querySelector('[data-a="dlg-ok"]') as HTMLButtonElement;
      const cancelBtn = this.#root.querySelector('[data-a="dlg-cancel"]') as HTMLButtonElement;
      okBtn.addEventListener('click', okHandler);
      cancelBtn.addEventListener('click', onCancel);
      this.#dialog.addEventListener('cancel', onCancel);
      this.#dialog.showModal();
    });
  }

  #buildField(p: ParameterDef, rows: Map<string, ParamRow>): ParamRow {
    const label = document.createElement('label');
    label.className = 'field-label';
    label.textContent = (p.prompt ?? p.name) + (p.required ? ' *' : '');
    this.#dialogBody.append(label);

    const current = (this.#request!.parameters ?? {})[p.name] ?? p.defaultValue;
    let row: ParamRow;

    if (p.dynamicValues || p.values) {
      if (p.multiValue) {
        const box = document.createElement('div');
        box.className = 'check-list';
        const selected = new Set(Array.isArray(current) ? current : current != null ? [current] : []);
        row = {
          read: () => [...box.querySelectorAll('input:checked')].map((i) => JSON.parse((i as HTMLInputElement).value)),
          setOptions: (opts) => {
            box.innerHTML = '';
            for (const o of opts) {
              const id = `${p.name}-${Math.random().toString(36).slice(2)}`;
              const wrap = document.createElement('div');
              const cb = document.createElement('input'); cb.type = 'checkbox'; cb.id = id; cb.value = JSON.stringify(o.value);
              cb.checked = selected.has(o.value as never);
              cb.addEventListener('change', () => this.#notifyChanged(p.name, rows));
              const lbl = document.createElement('label'); lbl.htmlFor = id; lbl.textContent = o.label;
              wrap.append(cb, lbl); box.append(wrap);
            }
          },
        };
        this.#dialogBody.append(box);
      } else {
        const select = document.createElement('select');
        select.addEventListener('change', () => this.#notifyChanged(p.name, rows));
        row = {
          read: () => select.value ? JSON.parse(select.value) : null,
          setOptions: (opts) => {
            select.innerHTML = '';
            for (const o of opts) {
              const opt = document.createElement('option'); opt.value = JSON.stringify(o.value); opt.textContent = o.label;
              if (o.value === current) opt.selected = true;
              select.append(opt);
            }
          },
        };
        this.#dialogBody.append(select);
      }
      if (p.values) row.setOptions(p.values.map((v) => ({ label: v.label, value: v.value }))); // static list: no engine round trip needed
    } else if (p.type === 'boolean') {
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = Boolean(current);
      row = { read: () => cb.checked, setOptions: () => {} };
      this.#dialogBody.append(cb);
    } else {
      const input = document.createElement('input');
      input.type = p.type === 'date' ? 'date' : p.type === 'datetime' ? 'datetime-local' : (p.type === 'number' || p.type === 'integer' || p.type === 'currency') ? 'number' : 'text';
      if (p.type === 'integer') input.step = '1';
      if (current != null) input.value = String(current);
      input.addEventListener('change', () => this.#notifyChanged(p.name, rows));
      row = {
        read: () => {
          if (input.value === '') return null;
          if (input.type === 'number') return Number(input.value);
          if (input.type === 'date') return input.value;
          if (input.type === 'datetime-local') return `${input.value}:00Z`;
          return input.value;
        },
        setOptions: () => {},
      };
      this.#dialogBody.append(input);
    }
    return row;
  }

  async #notifyChanged(changedName: string, rows: Map<string, ParamRow>) {
    const params = this.#request!.report.parameters ?? [];
    for (const p of params) {
      if (p.dynamicValues && (p.dynamicValues.dependsOn ?? []).some((d) => (d.includes('=') ? d.slice(0, d.indexOf('=')) : d) === changedName)) {
        await this.#refreshDynamicOptions(p, rows);
      }
    }
  }

  async #refreshDynamicOptions(p: ParameterDef, rows: Map<string, ParamRow>) {
    const engine = await this.#resolveEngine();
    if (!engine.parameterOptions) { rows.get(p.name)?.setOptions([]); return; }
    const values: Record<string, unknown> = {};
    for (const [name, row] of rows) values[name] = row.read();
    const json = JSON.stringify({ report: this.#request!.report, data: this.#request!.data ?? {}, parameters: values, parameter: p.name });
    try {
      const raw = await engine.parameterOptions(json);
      rows.get(p.name)?.setOptions(JSON.parse(raw) as ParameterOption[]);
    } catch (error) {
      this.dispatchEvent(new CustomEvent<RenderErrorDetail>('rdnext-error', { detail: { action: 'parameterOptions', error } }));
    }
  }
}

interface ParamRow {
  read(): unknown;
  setOptions(opts: ParameterOption[]): void;
}
