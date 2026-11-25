import { useRef, useState, type Dispatch, type DragEvent, type PointerEvent as RPointerEvent } from 'react';
import { chartSvg, crosstabHtml, qrSvg, type Item, type ReportDef } from '@rdnext/core';
import {
  addItem, findItem, getSection, itemsInRect, makeItem, moveItems, moveToSection, pageWidth, sectionLabel, sectionOrder, setItemRect, setSectionProps, snapRect,
  type Guide, type ItemRef, type SectionPath, type Rect,
} from '@rdnext/designer-model';
import type { Action, DocState } from './state.ts';

type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const OPTIONAL: SectionPath[] = ['reportHeader', 'pageHeader', 'reportFooter', 'pageFooter'];
export const DRAG_MIME = 'application/x-rd-item';

const rectOf = (i: Item): Rect => ({ x: i.x ?? 0, y: i.y ?? 0, width: i.width ?? 0, height: i.height ?? 0 });

export function Canvas({ s, dispatch }: { s: DocState; dispatch: Dispatch<Action> }) {
  const def = s.h.present;
  const z = s.zoom;
  const sRef = useRef(s); sRef.current = s;
  const [marquee, setMarquee] = useState<{ section: SectionPath; x: number; y: number; width: number; height: number } | null>(null);
  const [guides, setGuides] = useState<{ section: SectionPath; list: Guide[] } | null>(null);
  const pageW = pageWidth(def);
  const m = def.pageSetup?.margins ?? { top: 36, right: 36, bottom: 36, left: 36 };
  const usable = pageW - m.left - m.right;
  const isSel = (section: SectionPath, id?: string) => s.sel.some((r) => r.section === section && r.id === id);

  // ---- gestures -------------------------------------------------------------------------------------------------
  function track(onMove: (ev: PointerEvent) => void, onUp: (ev: PointerEvent) => void) {
    dispatch({ type: 'gestureStart' });
    const move = (ev: PointerEvent) => onMove(ev);
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
      onUp(ev); setGuides(null); dispatch({ type: 'gestureEnd' });
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  }

  /** Drag on an empty part of a section to select the items it touches (Shift adds to the selection). */
  function startMarquee(e: RPointerEvent, path: SectionPath) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const r0 = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const z0 = sRef.current.zoom, sx = e.clientX, sy = e.clientY;
    const base = e.shiftKey ? sRef.current.sel : [];
    dispatch({ type: 'select', refs: base, band: path });
    let moved = false;
    const local = (cx: number, cy: number) => ({ x: (cx - r0.left) / z0, y: (cy - r0.top) / z0 });
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
      moved = true;
      const a = local(sx, sy), b = local(ev.clientX, ev.clientY);
      setMarquee({ section: path, x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });
      const items = (getSection(sRef.current.h.present, path)?.items ?? []).map((i) => ({ ...rectOf(i), id: i.id }));
      const ids = itemsInRect(items, a, b).filter((id) => !base.some((r) => r.section === path && r.id === id));
      dispatch({ type: 'select', refs: [...base, ...ids.map((id) => ({ section: path, id }))], band: path });
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); setMarquee(null); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  }

  function startMove(e: RPointerEvent, ref: ItemRef) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const st = sRef.current;
    let refs = st.sel;
    const already = refs.some((r) => r.id === ref.id);
    if (e.shiftKey) { dispatch({ type: 'select', refs: already ? refs.filter((r) => r.id !== ref.id) : [...refs, ref] }); return; }
    if (!already) { refs = [ref]; dispatch({ type: 'select', refs }); }
    const snapshot = st.h.present;
    const sx = e.clientX, sy = e.clientY;
    const el = e.currentTarget as HTMLElement;
    const r0 = el.getBoundingClientRect();
    const grab = { x: (sx - r0.left) / st.zoom, y: (sy - r0.top) / st.zoom };
    const sameSection = refs.every((r) => r.section === ref.section);
    const secH = getSection(snapshot, ref.section)?.height ?? 0;
    const moving = refs.map((r) => findItem(snapshot, r)).filter(Boolean).map((i) => rectOf(i!));
    const box: Rect = {
      x: Math.min(...moving.map((r) => r.x)), y: Math.min(...moving.map((r) => r.y)),
      width: Math.max(...moving.map((r) => r.x + r.width)) - Math.min(...moving.map((r) => r.x)),
      height: Math.max(...moving.map((r) => r.y + r.height)) - Math.min(...moving.map((r) => r.y)),
    };
    const others = sameSection ? (getSection(snapshot, ref.section)?.items ?? []).filter((i) => !refs.some((r) => r.id === i.id)).map(rectOf) : [];
    let moved = false;
    track((ev) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
      moved = true;
      const zz = sRef.current.zoom;
      let dx = (ev.clientX - sx) / zz, dy = (ev.clientY - sy) / zz;
      if (sameSection && (sRef.current.snap || sRef.current.grid) && !ev.altKey) {
        const r = snapRect({ ...box, x: box.x + dx, y: box.y + dy }, others, { width: usable, height: secH }, { threshold: 6 / zz, grid: sRef.current.grid ? 5 : undefined });
        dx = r.x - box.x; dy = r.y - box.y;
        setGuides({ section: ref.section, list: r.guides });
      }
      dispatch({ type: 'gesturePreview', def: moveItems(snapshot, refs, dx, dy) });
    }, (ev) => {
      if (!moved || refs.length !== 1) return;
      const body = document.elementsFromPoint(ev.clientX, ev.clientY).find((n): n is HTMLElement => n instanceof HTMLElement && n.dataset.body !== undefined);
      const target = body?.dataset.section as SectionPath | undefined;
      if (!body || !target || target === ref.section) return;
      const br = body.getBoundingClientRect(), zz = sRef.current.zoom;
      const out = moveToSection(snapshot, ref, target, { x: Math.max(0, (ev.clientX - br.left) / zz - grab.x), y: Math.max(0, (ev.clientY - br.top) / zz - grab.y) });
      dispatch({ type: 'gesturePreview', def: out.def });
      dispatch({ type: 'select', refs: [out.ref] });
    });
  }

  function startResize(e: RPointerEvent, ref: ItemRef, handle: Handle) {
    e.stopPropagation(); e.preventDefault();
    const snapshot = sRef.current.h.present;
    const it = findItem(snapshot, ref); if (!it) return;
    const r0 = rectOf(it), sx = e.clientX, sy = e.clientY;
    track((ev) => {
      const zz = sRef.current.zoom, snap = sRef.current.snap;
      const q = (v: number) => (snap ? Math.round(v) : Math.round(v * 10) / 10);
      const dx = (ev.clientX - sx) / zz, dy = (ev.clientY - sy) / zz;
      let { x, y, width, height } = r0;
      if (handle.includes('e')) width = r0.width + dx;
      if (handle.includes('s')) height = r0.height + dy;
      if (handle.includes('w')) { x = r0.x + dx; width = r0.width - dx; }
      if (handle.includes('n')) { y = r0.y + dy; height = r0.height - dy; }
      if (width < 1) { if (handle.includes('w')) x = r0.x + r0.width - 1; width = 1; }
      if (height < 1) { if (handle.includes('n')) y = r0.y + r0.height - 1; height = 1; }
      dispatch({ type: 'gesturePreview', def: setItemRect(snapshot, ref, { x: q(x), y: q(y), width: q(width), height: q(height) }) });
    }, () => undefined);
  }

  function startBandResize(e: RPointerEvent, path: SectionPath) {
    e.stopPropagation(); e.preventDefault();
    const snapshot = sRef.current.h.present;
    const h0 = getSection(snapshot, path)?.height ?? 16, sy = e.clientY;
    dispatch({ type: 'select', refs: [], band: path });
    track((ev) => {
      const next = Math.max(4, Math.round(h0 + (ev.clientY - sy) / sRef.current.zoom));
      dispatch({ type: 'gesturePreview', def: setSectionProps(snapshot, path, { height: next }) });
    }, () => undefined);
  }

  // ---- drops from the toolbox / field explorer --------------------------------------------------------------------
  function onDrop(e: DragEvent, path: SectionPath) {
    const raw = e.dataTransfer.getData(DRAG_MIME);
    if (!raw) return;
    e.preventDefault();
    const { type, field } = JSON.parse(raw) as { type: Parameters<typeof makeItem>[0]; field?: string };
    const br = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = Math.max(0, Math.round((e.clientX - br.left) / z)), y = Math.max(0, Math.round((e.clientY - br.top) / z));
    const item = makeItem(type, { x, y }, { field });
    dispatch({ type: 'edit', fn: (d) => addItem(d, path, item) });
    dispatch({ type: 'select', refs: [{ section: path, id: item.id! }] });
  }

  // ---- rendering --------------------------------------------------------------------------------------------------
  const order = sectionOrder(def);
  const ticks = Array.from({ length: Math.floor(usable / 50) + 1 }, (_, i) => i * 50);
  return (
    <div className="canvas-scroll" data-testid="canvas" onPointerDown={() => dispatch({ type: 'select', refs: [], band: null })}>
      <div className="page" style={{ width: pageW * z, padding: `${m.top * z}px ${m.right * z}px ${m.bottom * z}px ${m.left * z}px` }}>
        <div className="ruler" style={{ width: usable * z }}>
          {ticks.map((t) => <span key={t} style={{ left: t * z }}>{t}</span>)}
        </div>
        {order.map((path) => {
          const section = getSection(def, path);
          const label = sectionLabel(def, path);
          if (!section) {
            const addable = OPTIONAL.includes(path) || /^group:/.test(path);
            return addable ? (
              <button key={path} className="band-add" style={{ width: usable * z }} onPointerDown={(e) => e.stopPropagation()}
                onClick={() => { dispatch({ type: 'edit', fn: (d) => setSectionProps(d, path, { height: 24 }) }); dispatch({ type: 'select', refs: [], band: path }); }}>
                + Add {label}
              </button>
            ) : null;
          }
          const h = (section.height ?? 16) * z;
          const bandSel = s.band === path && s.sel.length === 0;
          return (
            <div key={path} className={`band${bandSel ? ' band-selected' : ''}`} style={{ width: usable * z }}>
              <div className="band-label" data-testid={`band-label-${path}`} onPointerDown={(e) => { e.stopPropagation(); dispatch({ type: 'select', refs: [], band: path }); }}>{label}</div>
              <div className="band-body" data-body="" data-section={path} data-testid={`band-${path}`} style={{ height: h }}
                onPointerDown={(e) => startMarquee(e, path)}
                onDragOver={(e) => { if (e.dataTransfer.types.includes(DRAG_MIME)) e.preventDefault(); }}
                onDrop={(e) => onDrop(e, path)}>
                {section.items.map((it) => (
                  <ItemView key={it.id} item={it} z={z} rows={s.data[def.dataSource ?? ''] as Row[] | undefined} selected={isSel(path, it.id)}
                    onPointerDown={(e) => startMove(e, { section: path, id: it.id! })} />
                ))}
                {s.sel.length === 1 && s.sel[0]!.section === path && (() => {
                  const it = section.items.find((i) => i.id === s.sel[0]!.id);
                  if (!it) return null;
                  return HANDLES.map((hd) => <Grip key={hd} handle={hd} item={it} z={z} onPointerDown={(e) => startResize(e, s.sel[0]!, hd)} />);
                })()}
                {marquee?.section === path && <div className="marquee" data-testid="marquee" style={{ left: marquee.x * z, top: marquee.y * z, width: marquee.width * z, height: marquee.height * z }} />}
                {guides?.section === path && guides.list.map((g, i) => (
                  <div key={i} className="guide" style={g.axis === 'x' ? { left: g.at * z, top: 0, bottom: 0, width: 1 } : { top: g.at * z, left: 0, right: 0, height: 1 }} />
                ))}
                <div className="band-grip" data-testid={`band-grip-${path}`} title="Drag to change the section height" onPointerDown={(e) => startBandResize(e, path)} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Grip({ handle, item, z, onPointerDown }: { handle: Handle; item: Item; z: number; onPointerDown: (e: RPointerEvent) => void }) {
  const x = item.x ?? 0, y = item.y ?? 0, w = item.width ?? 0, h = item.height ?? 0;
  const cx = handle.includes('w') ? x : handle.includes('e') ? x + w : x + w / 2;
  const cy = handle.includes('n') ? y : handle.includes('s') ? y + h : y + h / 2;
  const cursor = handle === 'n' || handle === 's' ? 'ns-resize' : handle === 'e' || handle === 'w' ? 'ew-resize' : handle === 'nw' || handle === 'se' ? 'nwse-resize' : 'nesw-resize';
  return <div className="handle" data-handle={handle} style={{ left: cx * z - 4, top: cy * z - 4, cursor }} onPointerDown={onPointerDown} />;
}

/** a `data:` URI, or bare base64 of a PNG/JPEG; anything else (URL, {Field}, path) cannot be previewed */
function imageSrc(source: string | undefined): string | null {
  const t = (source ?? '').trim();
  if (/^data:image\/(png|jpeg|jpg|gif|webp);base64,/i.test(t)) return t;
  if (t.length > 20 && /^[A-Za-z0-9+/=\s]+$/.test(t)) {
    if (t.startsWith('/9j/')) return `data:image/jpeg;base64,${t}`;
    if (t.startsWith('iVBOR')) return `data:image/png;base64,${t}`;
  }
  return null;
}

type Row = Record<string, unknown>;

function ItemView({ item, z, rows, selected, onPointerDown }: { item: Item; z: number; rows?: Row[]; selected: boolean; onPointerDown: (e: RPointerEvent) => void }) {
  const st = item.style ?? {};
  const border = st.border && typeof st.border === 'object' && !('top' in st.border) ? (st.border as { style?: string; width?: number; color?: string }) : undefined;
  const css: React.CSSProperties = {
    left: (item.x ?? 0) * z, top: (item.y ?? 0) * z, width: (item.width ?? 0) * z, height: (item.height ?? 0) * z,
    fontFamily: st.fontFamily, fontSize: (st.fontSize ?? 10) * z, fontWeight: st.fontWeight as never, fontStyle: st.fontStyle,
    textDecoration: st.textDecoration, color: st.color, background: st.backgroundColor, textAlign: st.horizontalAlign as never,
    display: 'flex', alignItems: st.verticalAlign === 'bottom' ? 'flex-end' : st.verticalAlign === 'middle' ? 'center' : 'flex-start',
    justifyContent: st.horizontalAlign === 'right' ? 'flex-end' : st.horizontalAlign === 'center' ? 'center' : 'flex-start',
    border: border ? `${Math.max(1, (border.width ?? 1) * z)}px ${border.style === 'none' ? 'solid transparent' : border.style ?? 'solid'} ${border.color ?? '#000'}` : undefined,
  };
  let body: React.ReactNode = null;
  let cls = 'item';
  switch (item.type) {
    case 'text': body = <span className="txt">{item.text}</span>; break;
    case 'field': body = <span className="txt field">{item.value}</span>; cls += ' item-field'; break;
    case 'line': css.borderTop = item.direction === 'vertical' ? undefined : `${Math.max(1, z)}px solid ${st.color ?? '#000'}`; if (item.direction === 'vertical') css.borderLeft = `${Math.max(1, z)}px solid ${st.color ?? '#000'}`; break;
    case 'box': break;
    case 'image': {
      const src = imageSrc(item.source);
      if (src) { body = <img className="item-img" src={src} alt="" draggable={false} style={{ objectFit: item.sizing === 'stretch' ? 'fill' : item.sizing === 'fit' ? 'contain' : 'cover' }} />; }
      else { body = <span className="ph">▣ image</span>; cls += ' item-ph'; }
      break;
    }
    case 'qrcode': {
      const lit = /^\s*(["'])(.*)\1\s*$/s.exec(item.value ?? '');
      const svg = qrSvg(lit ? lit[2]! : (item.value ?? ''), 60);
      if (svg) { body = <span className="item-qr" data-testid="qr-preview" dangerouslySetInnerHTML={{ __html: svg }} />; if (!lit) cls += ' item-sample'; break; }
      body = <span className="ph">▦ QR {item.value}</span>; cls += ' item-ph'; break;
    }
    case 'barcode': body = <span className="ph">||| barcode {item.value}</span>; cls += ' item-ph'; break;
    case 'chart': {
      let svg = '';
      if (rows?.length) { try { svg = chartSvg(item, { rows, scopes: { report: rows } }, { width: item.width ?? 240, height: item.height ?? 140 }); } catch { svg = ''; } }
      if (svg) { body = <span className="item-chart" data-testid="chart-preview" dangerouslySetInnerHTML={{ __html: svg }} />; break; }
      body = <span className="ph">▥ {item.chartType} chart{item.title ? ` · ${item.title}` : ''}</span>; cls += ' item-ph'; break;
    }
    case 'subreport': body = <span className="ph">⧉ subreport</span>; cls += ' item-ph'; break;
    case 'crosstab': {
      let html = '';
      if (rows?.length) { try { html = crosstabHtml(item, { rows, scopes: { report: rows } }); } catch { html = ''; } }
      if (html) { body = <div className="item-xt" data-testid="crosstab-preview" style={{ zoom: z }} dangerouslySetInnerHTML={{ __html: html }} />; break; }
      body = <span className="ph">▦ cross-tab</span>; cls += ' item-ph'; break;
    }
    case 'checkbox': body = <span className="ph">☐</span>; break;
    case 'richtext': body = <span className="ph">¶ rich text</span>; cls += ' item-ph'; break;
    case 'sparkline': {
      const w = Math.max(10, (item.width ?? 100) * z), h = Math.max(6, (item.height ?? 20) * z);
      const vals = [3, 5, 4, 7, 6, 9, 8];
      const pts = vals.map((v, i) => `${(2 + i * (w - 4) / (vals.length - 1)).toFixed(1)},${(h - 2 - (v - 3) / 6 * (h - 4)).toFixed(1)}`).join(' ');
      body = <svg className="item-spark" data-testid="spark-preview" width={w} height={h} viewBox={`0 0 ${w} ${h}`}>{item.sparkType === 'bar' || item.sparkType === 'winloss'
        ? vals.map((v, i) => { const bw = (w - 4) / vals.length; const bh = item.sparkType === 'winloss' ? (h - 4) / 2 : (v - 2) / 7 * (h - 4); const y = item.sparkType === 'winloss' ? (i % 3 === 2 ? h / 2 : h / 2 - bh) : h - 2 - bh; return <rect key={i} x={2 + i * bw + 1} y={y} width={Math.max(1, bw - 2)} height={bh} fill="#4a6cf7" />; })
        : <polyline points={pts} fill="none" stroke="#4a6cf7" strokeWidth={1.2} />}</svg>;
      cls += ' item-sample'; break;
    }
    case 'pagebreak': body = <span className="ph">— page break —</span>; break;
  }
  return <div className={`${cls}${selected ? ' item-selected' : ''}`} data-testid={`item-${item.id}`} data-type={item.type} style={css} onPointerDown={onPointerDown}>{body}</div>;
}

export type { ReportDef };
