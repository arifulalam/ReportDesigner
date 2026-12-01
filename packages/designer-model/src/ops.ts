import type { Item, ItemType, ReportDef, Section, Style } from '@rdnext/core';
import { ensureSection, findItem, getSection, newId, type ItemRef, type SectionPath } from './paths.ts';

/** All operations are pure: they return a new report and never mutate the input. */
const clone = <T,>(v: T): T => structuredClone(v);
const round = (n: number) => Math.round(n * 100) / 100;

export const DEFAULT_SIZES: Record<string, { width: number; height: number }> = {
  text: { width: 120, height: 16 }, field: { width: 120, height: 16 }, line: { width: 200, height: 1 }, box: { width: 120, height: 40 },
  image: { width: 80, height: 60 }, barcode: { width: 140, height: 40 }, qrcode: { width: 60, height: 60 }, chart: { width: 240, height: 140 },
  checkbox: { width: 14, height: 14 }, sparkline: { width: 100, height: 20 }, richtext: { width: 200, height: 60 },
  subreport: { width: 300, height: 80 }, crosstab: { width: 300, height: 100 }, pagebreak: { width: 200, height: 1 },
};

/** A new item with sensible defaults; `value` is the field name for field items. */
export function makeItem(type: ItemType, at: { x: number; y: number }, opts: { field?: string } = {}): Item {
  const size = DEFAULT_SIZES[type] ?? { width: 100, height: 20 };
  const base = { id: newId(), x: round(at.x), y: round(at.y), ...size };
  switch (type) {
    case 'text': return { ...base, type, text: 'Text', style: { fontSize: 10 } };
    case 'field': return { ...base, type, value: opts.field ? `{${opts.field}}` : '{Field}', style: { fontSize: 10 } };
    case 'line': return { ...base, type, direction: 'horizontal' };
    case 'box': return { ...base, type, style: { border: { style: 'solid', width: 1, color: '#000000' } } };
    case 'image': return { ...base, type, source: '', sizing: 'fitProportional' };
    case 'barcode': return { ...base, type, value: opts.field ? `{${opts.field}}` : '{Field}', symbology: 'code128' };
    case 'qrcode': return { ...base, type, value: opts.field ? `{${opts.field}}` : '{Field}', symbology: 'qr' };
    case 'chart': return { ...base, type, chartType: 'bar', categoryField: opts.field ?? '', valueExpression: 'Sum(Amount)', title: 'Chart' };
    case 'checkbox': return { ...base, type, value: opts.field ? `{${opts.field}}` : '{Field}' };
    case 'richtext': return { ...base, type, html: '<p>Rich text</p>' };
    case 'sparkline': return { ...base, type, valueField: opts.field ?? '' };
    case 'pagebreak': return { ...base, type };
    default: throw new Error(`cannot create '${type}' items from the toolbox yet`);
  }
}

export function addItem(def: ReportDef, section: SectionPath, item: Item): ReportDef {
  const r = clone(def);
  ensureSection(r, section).items.push({ ...clone(item), id: item.id ?? newId() });
  return r;
}

function mapItems(def: ReportDef, refs: ItemRef[], f: (it: Item, sectionHeight: number) => void): ReportDef {
  const r = clone(def);
  for (const ref of refs) {
    const s = getSection(r, ref.section);
    const it = s?.items.find((i) => i.id === ref.id);
    if (s && it) f(it, s.height ?? 0);
  }
  return r;
}

export function moveItems(def: ReportDef, refs: ItemRef[], dx: number, dy: number): ReportDef {
  return mapItems(def, refs, (it) => { it.x = round((it.x ?? 0) + dx); it.y = round((it.y ?? 0) + dy); });
}

export function setItemRect(def: ReportDef, ref: ItemRef, rect: Partial<{ x: number; y: number; width: number; height: number }>): ReportDef {
  return mapItems(def, [ref], (it) => {
    if (rect.x !== undefined) it.x = round(rect.x);
    if (rect.y !== undefined) it.y = round(rect.y);
    if (rect.width !== undefined) it.width = Math.max(1, round(rect.width));
    if (rect.height !== undefined) it.height = Math.max(1, round(rect.height));
  });
}

/** Shallow-merge `patch` into the item; `style` is merged key by key and undefined values remove a key. */
export function updateItem(def: ReportDef, ref: ItemRef, patch: Record<string, unknown>): ReportDef {
  return mapItems(def, [ref], (it) => {
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'style') {
        const st: Record<string, unknown> = { ...(it.style ?? {}) };
        for (const [sk, sv] of Object.entries(v as Style)) { if (sv === undefined || sv === '') delete st[sk]; else st[sk] = sv; }
        it.style = Object.keys(st).length ? (st as Style) : undefined;
      } else if (v === undefined) delete (it as unknown as Record<string, unknown>)[k];
      else (it as unknown as Record<string, unknown>)[k] = v;
    }
  });
}

export function deleteItems(def: ReportDef, refs: ItemRef[]): ReportDef {
  const r = clone(def);
  for (const ref of refs) { const s = getSection(r, ref.section); if (s) s.items = s.items.filter((i) => i.id !== ref.id); }
  return r;
}

/** Copies with new ids, offset by (dx,dy); returns the new report and the refs of the copies. */
export function duplicateItems(def: ReportDef, refs: ItemRef[], dx = 8, dy = 8): { def: ReportDef; refs: ItemRef[] } {
  const r = clone(def);
  const out: ItemRef[] = [];
  for (const ref of refs) {
    const s = getSection(r, ref.section);
    const it = s?.items.find((i) => i.id === ref.id);
    if (!s || !it) continue;
    const c = clone(it); c.id = newId(); c.x = round((c.x ?? 0) + dx); c.y = round((c.y ?? 0) + dy);
    s.items.push(c); out.push({ section: ref.section, id: c.id });
  }
  return { def: r, refs: out };
}

/** Move an item to another section (drag between bands), keeping its absolute position relative to the new band. */
export function moveToSection(def: ReportDef, ref: ItemRef, to: SectionPath, at: { x: number; y: number }): { def: ReportDef; ref: ItemRef } {
  if (ref.section === to) return { def: setItemRect(def, ref, at), ref };
  const r = clone(def);
  const from = getSection(r, ref.section);
  const it = from?.items.find((i) => i.id === ref.id);
  if (!from || !it) return { def, ref };
  from.items = from.items.filter((i) => i.id !== ref.id);
  it.x = round(at.x); it.y = round(at.y);
  ensureSection(r, to).items.push(it);
  return { def: r, ref: { section: to, id: ref.id } };
}

/** z-order inside a section = array order (last paints on top). */
export function reorder(def: ReportDef, ref: ItemRef, how: 'front' | 'back' | 'forward' | 'backward'): ReportDef {
  const r = clone(def);
  const s = getSection(r, ref.section);
  if (!s) return def;
  const i = s.items.findIndex((x) => x.id === ref.id);
  if (i < 0) return def;
  const [it] = s.items.splice(i, 1);
  const j = how === 'front' ? s.items.length : how === 'back' ? 0 : how === 'forward' ? Math.min(i + 1, s.items.length) : Math.max(i - 1, 0);
  s.items.splice(j, 0, it!);
  return r;
}

export type AlignMode = 'left' | 'centerH' | 'right' | 'top' | 'middle' | 'bottom';

/** Align items of the same section to each other (needs 2+). */
export function align(def: ReportDef, refs: ItemRef[], mode: AlignMode): ReportDef {
  const items = refs.map((r) => findItem(def, r)).filter(Boolean) as Item[];
  if (items.length < 2) return def;
  const L = Math.min(...items.map((i) => i.x ?? 0)), R = Math.max(...items.map((i) => (i.x ?? 0) + (i.width ?? 0)));
  const T = Math.min(...items.map((i) => i.y ?? 0)), B = Math.max(...items.map((i) => (i.y ?? 0) + (i.height ?? 0)));
  return mapItems(def, refs, (it) => {
    const w = it.width ?? 0, h = it.height ?? 0;
    if (mode === 'left') it.x = L; else if (mode === 'right') it.x = round(R - w); else if (mode === 'centerH') it.x = round((L + R) / 2 - w / 2);
    else if (mode === 'top') it.y = T; else if (mode === 'bottom') it.y = round(B - h); else it.y = round((T + B) / 2 - h / 2);
  });
}

/** Space items evenly between the outermost two (needs 3+). */
export function distribute(def: ReportDef, refs: ItemRef[], axis: 'horizontal' | 'vertical'): ReportDef {
  const items = refs.map((r) => ({ r, it: findItem(def, r)! })).filter((x) => x.it);
  if (items.length < 3) return def;
  const pos = (i: Item) => (axis === 'horizontal' ? i.x ?? 0 : i.y ?? 0);
  const size = (i: Item) => (axis === 'horizontal' ? i.width ?? 0 : i.height ?? 0);
  items.sort((a, b) => pos(a.it) - pos(b.it));
  const first = items[0]!.it, last = items[items.length - 1]!.it;
  const total = pos(last) + size(last) - pos(first);
  const gap = (total - items.reduce((s, x) => s + size(x.it), 0)) / (items.length - 1);
  let cur = pos(first);
  const target = new Map<string, number>();
  for (const x of items) { target.set(x.r.id, round(cur)); cur += size(x.it) + gap; }
  return mapItems(def, refs, (it) => { const t = target.get(it.id!); if (t !== undefined) { if (axis === 'horizontal') it.x = t; else it.y = t; } });
}

export function setSectionProps(def: ReportDef, section: SectionPath, patch: Record<string, unknown>): ReportDef {
  const r = clone(def);
  const s = ensureSection(r, section) as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) { if (v === undefined || v === '' || v === false) delete s[k]; else s[k] = k === 'height' || k === 'minHeight' ? Math.max(1, Number(v)) : v; }
  if (s.height === undefined) s.height = 16;
  return r;
}

/** Remove an optional section (not details, not group sections that are mandatory — those just empty). */
export function removeSection(def: ReportDef, section: SectionPath): ReportDef {
  if (section === 'details') return def;
  const r = clone(def);
  const m = /^group:(\d+):(header|footer)$/.exec(section);
  if (m) { const g = r.groups?.[Number(m[1])]; if (g) delete g[m[2] as 'header' | 'footer']; }
  else delete (r.sections as Record<string, unknown>)[section];
  return r;
}

export function addGroup(def: ReportDef, field: string): ReportDef {
  const r = clone(def);
  (r.groups ??= []).push({ field, name: field, sort: 'asc', header: { height: 20, items: [] }, footer: { height: 20, items: [] } });
  return r;
}

export function updateGroup(def: ReportDef, index: number, patch: Record<string, unknown>): ReportDef {
  const r = clone(def);
  const g = r.groups?.[index] as unknown as Record<string, unknown> | undefined;
  if (!g) return def;
  for (const [k, v] of Object.entries(patch)) { if (v === undefined || v === '') delete g[k]; else g[k] = v; }
  return r;
}

export function removeGroup(def: ReportDef, index: number): ReportDef {
  const r = clone(def);
  r.groups?.splice(index, 1);
  if (r.groups && !r.groups.length) delete r.groups;
  return r;
}

export function setReportProps(def: ReportDef, patch: Record<string, unknown>): ReportDef {
  const r = clone(def) as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) { if (v === undefined || v === '') delete r[k]; else r[k] = v; }
  return r as unknown as ReportDef;
}

export function setPageSetup(def: ReportDef, patch: Record<string, unknown>): ReportDef {
  const r = clone(def);
  const ps = { ...(r.pageSetup ?? {}) } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete ps[k]; else ps[k] = v; }
  r.pageSetup = ps as ReportDef['pageSetup'];
  return r;
}

/** Turn the "different first page" / "different even pages" header and footer on (empty copies of the plain ones' size) or off. */
export function setPageVariants(def: ReportDef, kind: 'first' | 'even', on: boolean): ReportDef {
  const r = clone(def);
  const s = r.sections as Record<string, Section | undefined>;
  for (const part of ['Header', 'Footer'] as const) {
    const key = `${kind}Page${part}`;
    if (!on) delete s[key];
    else s[key] ??= { height: s[`page${part}`]?.height ?? 24, items: [] };
  }
  return r;
}

/** A copied item together with the section it came from. */
export interface ClipItem { section: SectionPath; item: Item }

/** Snapshot the items for the clipboard (deep copies, original ids kept until pasted). */
export function copyItems(def: ReportDef, refs: ItemRef[]): ClipItem[] {
  const out: ClipItem[] = [];
  for (const ref of refs) { const it = findItem(def, ref); if (it) out.push({ section: ref.section, item: clone(it) }); }
  return out;
}

/** Paste into `target` (or each item's original section when null). Items get new ids and are offset by (dx,dy). */
export function pasteItems(def: ReportDef, clip: ClipItem[], target: SectionPath | null, dx = 10, dy = 10): { def: ReportDef; refs: ItemRef[] } {
  const r = clone(def);
  const refs: ItemRef[] = [];
  for (const c of clip) {
    const path = target ?? c.section;
    const sec = getSection(r, path) ?? (target === null ? undefined : ensureSection(r, path));
    if (!sec) continue;
    const it = clone(c.item); it.id = newId(); it.x = round((it.x ?? 0) + dx); it.y = round((it.y ?? 0) + dy);
    sec.items.push(it); refs.push({ section: path, id: it.id });
  }
  return { def: r, refs };
}

/** Conditional formatting rules of an item: replace the whole list (empty removes it). */
export function setConditional(def: ReportDef, ref: ItemRef, rules: { expression: string; style: Style }[]): ReportDef {
  return updateItem(def, ref, { conditional: rules.length ? rules : undefined });
}
