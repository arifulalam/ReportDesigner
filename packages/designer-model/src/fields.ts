import type { ReportDef } from '@rdnext/core';

export interface FieldInfo { name: string; type: 'string' | 'number' | 'boolean' | 'date' | 'object' | 'unknown'; sample?: unknown }

const ISO = /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/;

function kind(v: unknown): FieldInfo['type'] {
  if (v === null || v === undefined) return 'unknown';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'boolean') return 'boolean';
  if (typeof v === 'string') return ISO.test(v) ? 'date' : 'string';
  return 'object';
}

/** Field list for the explorer: columns seen across rows (first non-null value decides the type). */
export function inferFields(rows: Record<string, unknown>[]): FieldInfo[] {
  const seen = new Map<string, FieldInfo>();
  for (const row of rows.slice(0, 200)) {
    for (const [name, v] of Object.entries(row ?? {})) {
      const cur = seen.get(name);
      if (!cur) seen.set(name, { name, type: kind(v), sample: v });
      else if (cur.type === 'unknown' && v != null) { cur.type = kind(v); cur.sample = v; }
    }
  }
  return [...seen.values()];
}

/** Rows to infer fields from: inline rows of the report's data source, else supplied sample data. */
export function fieldsFor(def: ReportDef, sample: Record<string, Record<string, unknown>[]> = {}): FieldInfo[] {
  const name = def.dataSource ?? def.dataSources[0]?.name;
  const ds = def.dataSources.find((d) => d.name === name);
  return inferFields(ds?.rows ?? (name ? sample[name] : undefined) ?? []);
}
