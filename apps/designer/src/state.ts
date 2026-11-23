import { commit, createHistory, ensureIds, redo, replace, undo, type History, type ItemRef, type SectionPath } from '@rdnext/designer-model';
import type { ReportDef } from '@rdnext/core';
import type { Rows } from './engine.ts';

export interface DocState {
  h: History<ReportDef>;
  /** history as it was when a drag started; null when no gesture is running */
  base: History<ReportDef> | null;
  sel: ItemRef[];
  band: SectionPath | null;
  zoom: number;
  snap: boolean;
  grid: boolean;
  tab: 'design' | 'preview';
  data: Record<string, Rows>;
  params: Record<string, unknown>;
  subreports: Record<string, ReportDef>;
  fileName: string;
  /** set while a subreport is open for editing: the parent document to return to */
  parent: { h: History<ReportDef>; key: string; fileName: string } | null;
}

export type Action =
  | { type: 'edit'; fn: (d: ReportDef) => ReportDef; key?: string }
  | { type: 'select'; refs: ItemRef[]; band?: SectionPath | null }
  | { type: 'undo' } | { type: 'redo' }
  | { type: 'openSub'; key: string } | { type: 'closeSub' }
  | { type: 'gestureStart' } | { type: 'gesturePreview'; def: ReportDef } | { type: 'gestureEnd' }
  | { type: 'set'; patch: Partial<Pick<DocState, 'zoom' | 'snap' | 'grid' | 'tab' | 'data' | 'params' | 'subreports' | 'fileName'>> }
  | { type: 'load'; report: ReportDef; data?: Record<string, Rows>; params?: Record<string, unknown>; subreports?: Record<string, ReportDef>; fileName?: string };

export const emptyReport = (): ReportDef => ({
  version: '1.0', name: 'New report', dataSources: [], pageSetup: { size: 'A4', orientation: 'portrait', margins: { top: 36, right: 36, bottom: 36, left: 36 } },
  sections: { reportHeader: { height: 40, items: [] }, pageHeader: { height: 24, items: [] }, details: { height: 18, items: [] }, pageFooter: { height: 24, items: [] } },
});

export function initialState(report: ReportDef = emptyReport(), extra: Partial<DocState> = {}): DocState {
  return { h: createHistory(ensureIds(report)), base: null, sel: [], band: null, zoom: 1, snap: true, grid: false, tab: 'design', data: {}, params: {}, subreports: {}, fileName: 'report.json', parent: null, ...extra };
}

export function reducer(s: DocState, a: Action): DocState {
  switch (a.type) {
    case 'edit': {
      const next = a.fn(s.h.present);
      return next === s.h.present ? s : { ...s, h: commit(s.h, next, a.key) };
    }
    case 'select': return { ...s, sel: a.refs, band: a.band === undefined ? (a.refs[0]?.section ?? s.band) : a.band };
    case 'undo': { const h = undo(s.h); return { ...s, h, sel: pruneSel(s.sel, h.present) }; }
    case 'redo': { const h = redo(s.h); return { ...s, h, sel: pruneSel(s.sel, h.present) }; }
    case 'openSub': {
      const sub = s.subreports[a.key];
      if (!sub || s.parent) return s;
      return { ...s, parent: { h: s.h, key: a.key, fileName: s.fileName }, h: createHistory(ensureIds(structuredClone(sub))), base: null, sel: [], band: null, tab: 'design', fileName: a.key };
    }
    case 'closeSub': {
      if (!s.parent) return s;
      return { ...s, subreports: { ...s.subreports, [s.parent.key]: s.h.present }, h: s.parent.h, base: null, sel: [], band: null, fileName: s.parent.fileName, parent: null };
    }
    case 'gestureStart': return { ...s, base: s.h };
    case 'gesturePreview': return s.base ? { ...s, h: replace(s.base, a.def) } : s;
    case 'gestureEnd': {
      if (!s.base) return s;
      const base = s.base;
      return { ...s, base: null, h: s.h.present === base.present ? base : commit(base, s.h.present) };
    }
    case 'set': return { ...s, ...a.patch };
    case 'load': return initialState(a.report, { data: a.data ?? {}, params: a.params ?? {}, subreports: a.subreports ?? {}, fileName: a.fileName ?? 'report.json', zoom: s.zoom, snap: s.snap, grid: s.grid });
  }
}

function pruneSel(sel: ItemRef[], d: ReportDef): ItemRef[] {
  const has = (r: ItemRef) => {
    const m = /^group:(\d+):(header|footer)$/.exec(r.section);
    const sec = m ? d.groups?.[Number(m[1])]?.[m[2] as 'header' | 'footer'] : d.sections[r.section as keyof ReportDef['sections']];
    return !!sec?.items.some((i) => i.id === r.id);
  };
  return sel.filter(has);
}
