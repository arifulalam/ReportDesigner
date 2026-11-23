import type { ReportDef } from '@rdnext/core';
import { allSections, sectionLabel, type SectionPath } from './paths.ts';
import type { FieldInfo } from './fields.ts';

export interface Issue { severity: 'error' | 'warning'; message: string; section?: SectionPath; itemId?: string }

const FIELD_REF = /\{([A-Za-z_][\w.]*)\}/g;

/** Designer linting: things the engine would render oddly or reject. `fields` enables unknown-field checks. */
export function validate(def: ReportDef, fields?: FieldInfo[]): Issue[] {
  const out: Issue[] = [];
  if (!def.dataSources.length) out.push({ severity: 'warning', message: 'The report has no data source.' });
  if (def.dataSource && !def.dataSources.some((d) => d.name === def.dataSource)) out.push({ severity: 'error', message: `Data source '${def.dataSource}' is not defined.` });
  const names = new Set<string>();
  for (const d of def.dataSources) { if (names.has(d.name)) out.push({ severity: 'error', message: `Duplicate data source name '${d.name}'.` }); names.add(d.name); }
  const known = fields ? new Set(fields.map((f) => f.name.toLowerCase())) : undefined;
  const params = new Set((def.parameters ?? []).map((p) => p.name));
  def.groups?.forEach((g, i) => { if (!g.field) out.push({ severity: 'error', message: `Group ${i + 1} has no field.` }); });
  const pw = pageWidth(def), margins = def.pageSetup?.margins;
  const usable = pw - (margins?.left ?? 0) - (margins?.right ?? 0);
  const ids = new Set<string>();
  for (const { path, section } of allSections(def)) {
    const label = sectionLabel(def, path);
    if ((section.height ?? 0) <= 0) out.push({ severity: 'warning', message: `${label} has no height.`, section: path });
    for (const it of section.items) {
      const where = `${label}: ${it.type}`;
      if (it.id) { if (ids.has(it.id)) out.push({ severity: 'error', message: `Duplicate item id '${it.id}'.`, section: path, itemId: it.id }); ids.add(it.id); }
      const x = it.x ?? 0, y = it.y ?? 0, w = it.width ?? 0, h = it.height ?? 0;
      if (x < 0 || y < 0 || x + w > usable + 0.5) out.push({ severity: 'warning', message: `${where} extends beyond the page width.`, section: path, itemId: it.id });
      if (section.height && y + h > section.height + 0.5 && !section.canGrow) out.push({ severity: 'warning', message: `${where} is taller than its section.`, section: path, itemId: it.id });
      if (it.type === 'text' && !it.text.trim()) out.push({ severity: 'warning', message: `${where} is empty.`, section: path, itemId: it.id });
      const exprs = [it.type === 'field' || it.type === 'barcode' || it.type === 'qrcode' || it.type === 'checkbox' ? it.value : '', it.type === 'text' ? it.text : ''];
      if (known) for (const e of exprs) for (const m of e.matchAll(FIELD_REF)) {
        const root = m[1]!.split('.')[0]!;
        if (!known.has(root.toLowerCase()) && !params.has(root) && !/^(Param|Var|Parameters)$/i.test(root))
          out.push({ severity: 'warning', message: `${where} refers to unknown field '${m[1]}'.`, section: path, itemId: it.id });
      }
      if (it.type === 'field' && !it.value.trim()) out.push({ severity: 'error', message: `${where} has no value.`, section: path, itemId: it.id });
    }
  }
  return out;
}

export function pageWidth(def: ReportDef): number {
  const ps = def.pageSetup ?? {};
  const base = ps.size === 'Letter' || ps.size === 'Legal' ? 612 : ps.size === 'A3' ? 842 : ps.size === 'custom' ? ps.width ?? 595 : 595;
  const landscape = ps.orientation === 'landscape';
  if (ps.size === 'custom') return landscape ? ps.height ?? 842 : base;
  const other = ps.size === 'Letter' ? 792 : ps.size === 'Legal' ? 1008 : ps.size === 'A3' ? 1191 : 842;
  return landscape ? other : base;
}
