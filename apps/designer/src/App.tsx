import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { ReportDef } from '@rdnext/core';
import { canRedo, canUndo, copyItems, deleteItems, duplicateItems, fieldsFor, getSection, moveItems, pasteItems, type ClipItem, type ItemRef, type SectionPath } from '@rdnext/designer-model';
import { Canvas } from './Canvas.tsx';
import { DataPanel, FieldExplorer, JsonPanel, Problems, Toolbox } from './Panels.tsx';
import { Preview } from './Preview.tsx';
import { Properties } from './Properties.tsx';
import { loadEngine, type Engine } from './engine.ts';
import { PROTOCOL, createPeer, isEmbedded, type Brand, type ConfigureMsg, type Footer, type Peer } from './embed.ts';
import { SAMPLE } from './sample.ts';
import { TEMPLATES, templateReport } from './templates.ts';
import { WizardDialog, WizardMenuButton, type WizardKind } from './Wizards.tsx';
import { emptyReport, initialState, reducer } from './state.ts';

function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function parseReport(j: any): { report: ReportDef; data?: any; params?: any; subreports?: any } {
  // accept a bare report definition or a render request ({report, data, parameters, subreports})
  const isReq = j && typeof j === 'object' && j.report && typeof j.report === 'object';
  const report = (isReq ? j.report : j) as ReportDef;
  if (!report?.sections || !Array.isArray(report.dataSources)) throw new Error('not a report definition');
  return { report, data: isReq ? j.data : undefined, params: isReq ? j.parameters : undefined, subreports: isReq ? j.subreports : undefined };
}

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);

export default function App() {
  const [s, dispatch] = useReducer(reducer, undefined, () => initialState(structuredClone(SAMPLE.report), { data: SAMPLE.data, params: SAMPLE.parameters, subreports: SAMPLE.subreports, fileName: 'invoice.report.json' }));
  const [engine, setEngine] = useState<Engine | null>(null);
  const [side, setSide] = useState<'props' | 'data' | 'json'>('props');
  const [tplOpen, setTplOpen] = useState(false);
  const tplBtnRef = useRef<HTMLButtonElement | null>(null);
  const [tplPos, setTplPos] = useState({ top: 0, left: 0 });
  const [wizard, setWizard] = useState<WizardKind | null>(null);
  const [note, setNote] = useState('');
  const sRef = useRef(s); sRef.current = s;
  const clip = useRef<{ items: ClipItem[]; n: number }>({ items: [], n: 0 });
  const def = s.h.present;
  const fields = useMemo(() => fieldsFor(def, s.data), [def, s.data]);

  useEffect(() => { loadEngine().then(setEngine); }, []);

  // ---- embedding (iframe + postMessage); inert when the designer runs as a normal page ----
  const embedded = useMemo(isEmbedded, []);
  const [hide, setHide] = useState<Set<string>>(new Set());
  const show = (k: string) => !hide.has(k);
  const [brand, setBrand] = useState<Brand>({});
  const [theme, setTheme] = useState<Record<string, string>>({});
  const [icons, setIcons] = useState<Record<string, string>>({});
  const [footer, setFooter] = useState<Footer | null>(null);
  const themeStyle = useMemo(() => Object.fromEntries(Object.entries(theme).map(([k, v]) => [`--${k}`, v])), [theme]) as CSSProperties;
  const brandName = brand.name ?? 'ReportDesigner';
  const peer = useRef<Peer | null>(null);
  const engineRef = useRef<Engine | null>(null); engineRef.current = engine;
  const skipNext = useRef(false);   // set while applying a host rd:load, so it is not echoed back as a change
  const snapshot = () => { const c = sRef.current; return { report: c.h.present, data: c.data, parameters: c.params, subreports: c.subreports, fileName: c.fileName }; };
  useEffect(() => {
    if (!embedded) return;
    const p = createPeer((m: any) => {
      try {
        if (m.type === 'rd:load') {
          const r = parseReport(m);
          skipNext.current = true;
          dispatch({ type: 'load', report: r.report, data: r.data, params: r.params, subreports: r.subreports, fileName: typeof m.fileName === 'string' ? m.fileName : undefined });
        } else if (m.type === 'rd:get') p.post('rd:result', { id: m.id, ...snapshot() });
        else if (m.type === 'rd:configure') {
          const cfg = m as ConfigureMsg;
          if (cfg.hide !== undefined) setHide(new Set(Array.isArray(cfg.hide) ? cfg.hide.map(String) : []));
          if (cfg.brand !== undefined) setBrand(cfg.brand && typeof cfg.brand === 'object' ? cfg.brand : {});
          if (cfg.theme !== undefined) setTheme(cfg.theme && typeof cfg.theme === 'object' ? cfg.theme : {});
          if (cfg.icons !== undefined) setIcons(cfg.icons && typeof cfg.icons === 'object' ? cfg.icons : {});
          if (cfg.footer !== undefined) setFooter(cfg.footer && typeof cfg.footer === 'object' ? cfg.footer : null);
        }
        else if (m.type === 'rd:font' && m.bytes instanceof ArrayBuffer) engineRef.current?.addFont(new Uint8Array(m.bytes));
      } catch (e) { p.post('rd:error', { id: m.id, message: (e as Error).message }); }
    });
    peer.current = p;
    p.post('rd:ready', { protocol: PROTOCOL });
    return () => { p.dispose(); peer.current = null; };
  }, [embedded]);
  const lastSent = useRef<ReportDef | null>(null);
  useEffect(() => {
    if (!embedded || !peer.current) return;
    if (lastSent.current === null) { lastSent.current = def; return; }   // first render: nothing to report
    if (lastSent.current === def) return;
    lastSent.current = def;
    if (skipNext.current) { skipNext.current = false; return; }
    const t = setTimeout(() => peer.current?.post('rd:change', { report: def, dirty: canUndo(sRef.current.h) }), 150);
    return () => clearTimeout(t);
  }, [def, embedded]);
  useEffect(() => { document.title = `${def.name ?? 'Report'} — ${brandName}`; }, [def.name, brandName]);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(''), 4000); return () => clearTimeout(t); }, [note]);
  useEffect(() => { if (side === 'json' && hide.has('json')) setSide('props'); }, [side, hide]);

  const onKey = useCallback((e: KeyboardEvent) => {
    const st = sRef.current;
    if (typing(e.target) || st.tab !== 'design') return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'z') { e.preventDefault(); dispatch({ type: e.shiftKey ? 'redo' : 'undo' }); return; }
    if (mod && key === 'y') { e.preventDefault(); dispatch({ type: 'redo' }); return; }
    if (mod && key === 'd' && st.sel.length) { e.preventDefault(); const r = duplicateItems(st.h.present, st.sel); dispatch({ type: 'edit', fn: () => r.def }); dispatch({ type: 'select', refs: r.refs }); return; }
    if (mod && (key === 'c' || key === 'x') && st.sel.length) {
      e.preventDefault();
      clip.current = { items: copyItems(st.h.present, st.sel), n: 0 };
      if (key === 'x') { const refs = st.sel; dispatch({ type: 'edit', fn: (d) => deleteItems(d, refs) }); dispatch({ type: 'select', refs: [] }); }
      return;
    }
    if (mod && key === 'v' && clip.current.items.length) {
      e.preventDefault();
      const c = clip.current; c.n += 1;
      const r = pasteItems(st.h.present, c.items, st.band, 10 * c.n, 10 * c.n);
      dispatch({ type: 'edit', fn: () => r.def }); dispatch({ type: 'select', refs: r.refs });
      return;
    }
    if (mod && key === 'a') {
      e.preventDefault();
      const path: SectionPath = st.band ?? st.sel[0]?.section ?? 'details';
      const refs: ItemRef[] = (getSection(st.h.present, path)?.items ?? []).map((i) => ({ section: path, id: i.id! }));
      dispatch({ type: 'select', refs, band: path }); return;
    }
    if ((key === 'delete' || key === 'backspace') && st.sel.length) { e.preventDefault(); const refs = st.sel; dispatch({ type: 'edit', fn: (d) => deleteItems(d, refs) }); dispatch({ type: 'select', refs: [] }); return; }
    if (key === 'escape') { dispatch({ type: 'select', refs: [], band: null }); return; }
    const step = e.shiftKey ? 10 : 1;
    const dir = { arrowleft: [-step, 0], arrowright: [step, 0], arrowup: [0, -step], arrowdown: [0, step] }[key];
    if (dir && st.sel.length) { e.preventDefault(); const refs = st.sel; dispatch({ type: 'edit', fn: (d) => moveItems(d, refs, dir[0]!, dir[1]!), key: 'nudge' }); }
  }, []);
  useEffect(() => { window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [onKey]);
  useEffect(() => {
    if (!tplOpen) return;
    // the menu is portaled to <body> so the toolbar's own overflow can't clip it; keep it pinned under the button.
    const place = () => { const r = tplBtnRef.current?.getBoundingClientRect(); if (r) setTplPos({ top: r.bottom, left: r.left }); };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [tplOpen]);

  function openFile(file: File) {
    file.text().then((text) => {
      try {
        const p = parseReport(JSON.parse(text));
        dispatch({ type: 'load', report: p.report, data: p.data, params: p.params, subreports: p.subreports, fileName: file.name });
        setNote(`Opened ${file.name}`);
      } catch (e) { setNote(`Cannot open ${file.name}: ${(e as Error).message}`); }
    });
  }

  async function exportOffice(kind: 'xlsx' | 'docx') {
    if (!engine?.[kind]) return;
    const mime = kind === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    try { download(`${(def.name ?? 'report').replace(/[^\w-]+/g, '_')}.${kind}`, new Uint8Array(await engine[kind]!({ report: def, data: s.data, parameters: s.params, subreports: s.subreports })), mime); }
    catch (e) { setNote(`${kind === 'xlsx' ? 'Excel' : 'Word'} export failed: ${(e as Error).message}`); }
  }

  async function pdf() {
    if (!engine) return;
    try { download(`${(def.name ?? 'report').replace(/[^\w-]+/g, '_')}.pdf`, new Uint8Array(await engine.pdf({ report: def, data: s.data, parameters: s.params, subreports: s.subreports })), 'application/pdf'); }
    catch (e) { setNote(`PDF failed: ${(e as Error).message}`); }
  }

  return (
    <div className="app" style={themeStyle}>
      <header className="top">
        {brand.logoUrl && <img className="brand-logo" src={brand.logoUrl} alt="" />}
        <strong className="brand">{brandName}</strong>
        <span className="file" data-testid="filename">{def.name ?? s.fileName}</span>
        <span className="grow" />
        {show('new') && <button data-testid="new" onClick={() => { if (!canUndo(s.h) || confirm('Discard the current report?')) dispatch({ type: 'load', report: emptyReport() }); }}>New</button>}
        {show('templates') && <span className="tplwrap">
          <button ref={tplBtnRef} data-testid="templates" aria-expanded={tplOpen} onClick={() => setTplOpen((o) => !o)}>Templates</button>
          {tplOpen && createPortal(<div className="tplmenu" role="menu" data-testid="tpl-menu" style={{ position: 'fixed', top: tplPos.top, left: tplPos.left }}>
            {TEMPLATES.map((t) => <button key={t.id} role="menuitem" data-testid={`tpl-${t.id}`} onClick={() => { setTplOpen(false); if (!canUndo(s.h) || confirm('Discard the current report?')) dispatch({ type: 'load', report: templateReport(t) }); }}>
              <strong>{t.name}</strong> <em>{t.size}</em><span>{t.description}</span></button>)}
          </div>, document.body)}
        </span>}
        {show('wizards') && <WizardMenuButton onPick={setWizard} />}
        {show('open') && <label className="btn">Open<input type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) openFile(f); e.target.value = ''; }} /></label>}
        {show('save') && <button data-testid="save" onClick={() => { if (embedded && peer.current) peer.current.post('rd:save', snapshot()); else download(s.fileName.endsWith('.json') ? s.fileName : `${s.fileName}.json`, JSON.stringify(def, null, 2), 'application/json'); }}>Save</button>}
        <span className="sep" />
        <button data-testid="undo" disabled={!canUndo(s.h)} onClick={() => dispatch({ type: 'undo' })} title="Undo (Ctrl+Z)">↶</button>
        <button data-testid="redo" disabled={!canRedo(s.h)} onClick={() => dispatch({ type: 'redo' })} title="Redo (Ctrl+Y)">↷</button>
        <span className="sep" />
        <button onClick={() => dispatch({ type: 'set', patch: { zoom: Math.max(0.25, Math.round((s.zoom - 0.25) * 100) / 100) } })} title="Zoom out">−</button>
        <span className="zoom" data-testid="zoom">{Math.round(s.zoom * 100)}%</span>
        <button onClick={() => dispatch({ type: 'set', patch: { zoom: Math.min(3, Math.round((s.zoom + 0.25) * 100) / 100) } })} title="Zoom in">+</button>
        <label className="chk" title="Snap to other items and section edges (hold Alt to bypass)"><input type="checkbox" checked={s.snap} onChange={(e) => dispatch({ type: 'set', patch: { snap: e.target.checked } })} />Snap</label>
        <label className="chk" title="Snap to a 5 pt grid"><input type="checkbox" checked={s.grid} onChange={(e) => dispatch({ type: 'set', patch: { grid: e.target.checked } })} />Grid</label>
        <span className="sep" />
        <div className="seg" role="tablist">
          <button role="tab" data-testid="tab-design" aria-selected={s.tab === 'design'} className={s.tab === 'design' ? 'on' : ''} onClick={() => dispatch({ type: 'set', patch: { tab: 'design' } })}>Design</button>
          <button role="tab" data-testid="tab-preview" aria-selected={s.tab === 'preview'} className={s.tab === 'preview' ? 'on' : ''} onClick={() => dispatch({ type: 'set', patch: { tab: 'preview' } })}>Preview</button>
        </div>
        {show('pdf') && <button data-testid="pdf" onClick={pdf} disabled={!engine}>PDF</button>}
        {show('xlsx') && <button data-testid="xlsx" onClick={() => exportOffice('xlsx')} disabled={!engine?.xlsx} title={engine?.xlsx ? 'Export to Excel (.xlsx)' : 'Excel export needs the WebAssembly engine (npm run wasm)'}>Excel</button>}
        {show('docx') && <button data-testid="docx" onClick={() => exportOffice('docx')} disabled={!engine?.docx} title={engine?.docx ? 'Export to Word (.docx)' : 'Word export needs the WebAssembly engine (npm run wasm)'}>Word</button>}
        {show('font') && <label className="btn" title="Embed a font in PDFs (needs the WebAssembly engine)">Font<input type="file" accept=".ttf,.otf" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f && engine) { engine.addFont(new Uint8Array(await f.arrayBuffer())); setNote(engine.name === 'Rust (WebAssembly)' ? `Font ${f.name} added` : 'Embedded fonts need the WebAssembly engine (npm run wasm)'); } e.target.value = ''; }} /></label>}
      </header>
      <aside className="left">
        <Toolbox s={s} dispatch={dispatch} icons={icons} />
        <FieldExplorer s={s} dispatch={dispatch} fields={fields} />
      </aside>
      <main className="center">
        {s.parent && (
          <div className="subbar" data-testid="subbar">
            Editing subreport <b>{s.parent.key}</b>
            <button data-testid="back-to-parent" onClick={() => dispatch({ type: 'closeSub' })}>← Back to report</button>
          </div>
        )}
        {s.tab === 'design' ? <Canvas s={s} dispatch={dispatch} /> : <Preview s={s} engine={engine} />}
      </main>
      <aside className="right">
        <div className="seg tabs" role="tablist">
          {(['props', 'data', 'json'] as const).filter((t) => t !== 'json' || show('json')).map((t) => <button key={t} role="tab" data-testid={`side-${t}`} aria-selected={side === t} className={side === t ? 'on' : ''} onClick={() => setSide(t)}>{t === 'props' ? 'Properties' : t === 'data' ? 'Data' : 'JSON'}</button>)}
        </div>
        {side === 'props' && <Properties s={s} dispatch={dispatch} fields={fields} />}
        {side === 'data' && <DataPanel s={s} dispatch={dispatch} />}
        {side === 'json' && <JsonPanel s={s} dispatch={dispatch} />}
      </aside>
      <footer className="bottom">
        <Problems s={s} fields={fields} />
        <span className="grow" />
        {note && <span className="note" data-testid="note">{note}</span>}
        <span className="eng" data-testid="engine">{engine ? `Engine: ${engine.name}` : 'Engine: loading…'}</span>
        {footer && (footer.url
          ? <a className="footer-link" data-testid="footer-link" href={footer.url} target="_blank" rel="noreferrer">{footer.text}</a>
          : <span className="footer-link" data-testid="footer-link">{footer.text}</span>)}
      </footer>
      {wizard && <WizardDialog kind={wizard} onClose={() => setWizard(null)} onCreate={(report, data, fileName) => {
        setWizard(null);
        if (!canUndo(s.h) || confirm('Discard the current report?')) dispatch({ type: 'load', report, data, fileName });
      }} />}
    </div>
  );
}
