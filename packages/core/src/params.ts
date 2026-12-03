/**
 * Dynamic parameters: the value list of a query-backed or cascading parameter.
 * `dynamicValues.dependsOn` entries are parameter names ("Country") or "Param=Field" when the
 * source column has another name; rows are kept when the column equals the chosen parameter value.
 * Until every parent parameter has a value the list is empty.
 */
import type { ReportDef } from './schema.ts';
import { DefaultDataProvider, type DataProvider, type Row } from './data.ts';
import { compareValues } from './layout.ts';
import { str } from './expression.ts';

export interface ParameterOption { label: string; value: unknown; }

export interface ParameterOptionsInput {
  /** values chosen so far (the parent parameters of a cascade) */
  parameters?: Record<string, unknown>;
  dataProvider?: DataProvider;
  memoryData?: Record<string, Row[]>;
}

export async function parameterOptions(def: ReportDef, name: string, input: ParameterOptionsInput = {}): Promise<ParameterOption[]> {
  const p = def.parameters?.find((x) => x.name === name);
  if (!p) throw new Error(`parameter '${name}' is not defined`);
  if (!p.dynamicValues) return (p.values ?? []).map((v) => ({ label: v.label, value: v.value }));
  const dv = p.dynamicValues;
  const ds = def.dataSources.find((d) => d.name === dv.source);
  if (!ds) throw new Error(`parameter '${name}': data source '${dv.source}' not defined`);
  const params = input.parameters ?? {};
  const provider = input.dataProvider ?? new DefaultDataProvider(input.memoryData ?? {});
  const rows = await provider.load(ds, def, params);
  const parents = (dv.dependsOn ?? []).map((d) => { const i = d.indexOf('='); return i < 0 ? { param: d, field: d } : { param: d.slice(0, i), field: d.slice(i + 1) }; });
  for (const q of parents) { const v = params[q.param]; if (v == null || v === '') return []; }
  const out: ParameterOption[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!parents.every((q) => compareValues(row[q.field], params[q.param]) === 0)) continue;
    const value = row[dv.valueField];
    const label = row[dv.labelField];
    const text = label == null ? '' : str(label);
    const key = JSON.stringify([value ?? null, text]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label: text, value: value ?? null });
  }
  return out;
}
