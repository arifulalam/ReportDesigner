import type { Item, ReportDef, Section } from '@rdnext/core';

/** Where a section lives in the report. Group sections are addressed by index: "group:0:header". */
export type SectionPath =
  | 'reportHeader' | 'pageHeader' | 'details' | 'pageFooter' | 'reportFooter'
  | 'firstPageHeader' | 'firstPageFooter' | 'evenPageHeader' | 'evenPageFooter'
  | `group:${number}:header` | `group:${number}:footer`;

export const FIXED_PATHS = ['reportHeader', 'pageHeader', 'details', 'pageFooter', 'reportFooter'] as const;

/** Top-to-bottom order the designer shows bands in (Crystal order: report footer above page footer). */
export function sectionOrder(def: ReportDef): SectionPath[] {
  const n = def.groups?.length ?? 0;
  const out: SectionPath[] = ['reportHeader', 'pageHeader'];
  // page-header/footer variants are listed next to their plain section, once they exist
  if (def.sections.firstPageHeader) out.push('firstPageHeader');
  if (def.sections.evenPageHeader) out.push('evenPageHeader');
  for (let i = 0; i < n; i++) out.push(`group:${i}:header`);
  out.push('details');
  for (let i = n - 1; i >= 0; i--) out.push(`group:${i}:footer`);
  out.push('reportFooter', 'pageFooter');
  if (def.sections.firstPageFooter) out.push('firstPageFooter');
  if (def.sections.evenPageFooter) out.push('evenPageFooter');
  return out;
}

export function sectionLabel(def: ReportDef, p: SectionPath): string {
  const m = /^group:(\d+):(header|footer)$/.exec(p);
  if (!m) return { reportHeader: 'Report Header', pageHeader: 'Page Header', details: 'Details', pageFooter: 'Page Footer', reportFooter: 'Report Footer', firstPageHeader: 'First Page Header', firstPageFooter: 'First Page Footer', evenPageHeader: 'Even Page Header', evenPageFooter: 'Even Page Footer' }[p as string]!;
  const g = def.groups?.[Number(m[1])];
  return `Group ${m[2] === 'header' ? 'Header' : 'Footer'} · ${g?.name ?? g?.field ?? Number(m[1]) + 1}`;
}

export function getSection(def: ReportDef, p: SectionPath): Section | undefined {
  const m = /^group:(\d+):(header|footer)$/.exec(p);
  if (m) return def.groups?.[Number(m[1])]?.[m[2] as 'header' | 'footer'];
  return def.sections[p as keyof ReportDef['sections']];
}

/** Section for writing: creates it (empty, 24pt) when missing. */
export function ensureSection(def: ReportDef, p: SectionPath): Section {
  const m = /^group:(\d+):(header|footer)$/.exec(p);
  if (m) {
    const g = def.groups![Number(m[1])]!;
    return (g[m[2] as 'header' | 'footer'] ??= { height: 24, items: [] });
  }
  const s = def.sections as Record<string, Section | undefined>;
  return (s[p] ??= { height: p === 'details' ? 16 : 24, items: [] });
}

export interface ItemRef { section: SectionPath; id: string }

export function findItem(def: ReportDef, ref: ItemRef): Item | undefined {
  return getSection(def, ref.section)?.items.find((i) => i.id === ref.id);
}

export function allSections(def: ReportDef): { path: SectionPath; section: Section }[] {
  return sectionOrder(def).flatMap((path) => { const section = getSection(def, path); return section ? [{ path, section }] : []; });
}

let counter = 0;
export function newId(prefix = 'i'): string {
  counter = (counter + 1) % 1e9;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

/** Give every item an id (ids are saved in the file so selection/undo stay stable across reloads). */
export function ensureIds(def: ReportDef): ReportDef {
  for (const { section } of allSections(def)) for (const it of section.items) it.id ??= newId();
  return def;
}
