/**
 * Band layout engine.
 *
 * Turns a ReportDef + data rows into a flat stream of materialized bands:
 * report header → for each group instance (header → details → footer) →
 * report footer, with page header/footer markers interleaved.
 *
 * Pagination is a renderer concern — this engine resolves data, grouping,
 * suppression, and per-item context only.
 */

import type { Item, ReportDef, Section, GroupDef, RunningTotalDef, SubreportItem } from './schema.ts';
import { evaluate, runScript, str, bucketValue, type EvalContext } from './expression.ts';
import type { DataProvider, Row } from './data.ts';
import { DefaultDataProvider, resolveRows } from './data.ts';
import { assertLicensed, type Entitlements } from './features.ts';

export interface MaterializedItem {
  item: Item;
  ctx: EvalContext;
  /** resolved nested report for subreport items */
  sub?: LayoutResult;
}

export interface Band {
  type:
    | 'reportHeader' | 'pageHeader'
    | 'groupHeader' | 'details' | 'groupFooter'
    | 'pageFooter' | 'reportFooter';
  section: Section;
  groupName?: string;
  groupValue?: unknown;
  groupLevel?: number;
  items: MaterializedItem[];
  ctx: EvalContext;
}

export interface RenderOptions {
  parameters?: Record<string, unknown>;
  dataProvider?: DataProvider;
  memoryData?: Record<string, Row[]>;
  /** resolve string subreport references (path/URI) to definitions */
  reportResolver?: (ref: string) => ReportDef | undefined;
  /** clock used by Today()/Now(); inject for reproducible output (tests, golden files) */
  now?: Date;
  /** when set, layout refuses reports that use features outside these entitlements */
  entitlements?: Entitlements;
  /** most rows one report or subreport may lay out (default 1,000,000) */
  maxRows?: number;
}

export const DEFAULT_MAX_ROWS = 1_000_000;

export interface LayoutResult {
  bands: Band[];
  parameters: Record<string, unknown>;
  rowCount: number;
  def: ReportDef;
}

function evalBool(expr: string | undefined, ctx: EvalContext): boolean {
  if (!expr) return false;
  const v = evaluate(expr, ctx);
  return v !== false && v != null && v !== 0 && v !== '';
}

/** type-aware ordering: numbers numerically, dates by time, nulls last (first when descending), else by UTF-16 code unit */
export function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : 1;
  if (a instanceof Date && b instanceof Date) return a.getTime() < b.getTime() ? -1 : a.getTime() > b.getTime() ? 1 : 0;
  const sa = str(a), sb = str(b);
  return sa === sb ? 0 : sa < sb ? -1 : 1;
}

function getPath(obj: any, path: string) {
  return path.split('.').reduce((o: any, k) => (o == null ? undefined : o[k]), obj);
}

const MAX_SUBREPORT_DEPTH = 8;

function materializeItems(
  section: Section,
  ctx: EvalContext,
  renderOpts?: RenderOptions,
  depth = 0,
): MaterializedItem[] {
  const out: MaterializedItem[] = [];
  for (const item of section.items ?? []) {
    const itemCtx = { ...ctx };
    if (evalBool(item.suppressIf, itemCtx)) continue;

    const mi: MaterializedItem = { item, ctx: itemCtx };

    // resolve subreports eagerly so pagination knows their heights
    if (item.type === 'subreport' && renderOpts && depth < MAX_SUBREPORT_DEPTH) {
      const sub = resolveSubreport(item as SubreportItem, itemCtx, renderOpts, depth);
      if (sub) mi.sub = sub;
    }

    out.push(mi);
  }
  return out;
}

function resolveSubreport(
  item: SubreportItem,
  ctx: EvalContext,
  renderOpts: RenderOptions,
  depth: number,
): LayoutResult | undefined {
  try {
    let subDef: ReportDef | undefined;
    if (typeof item.report === 'string') {
      subDef = renderOpts.reportResolver?.(item.report);
      if (!subDef) return undefined;
    } else {
      subDef = item.report;
    }

    // map linked expressions → subreport parameters
    const subParams: Record<string, unknown> = {};
    for (const link of item.links ?? []) {
      subParams[link.parameter] = evaluate(link.expression, ctx);
    }

    // synchronous layout: subreports use inline rows or an already-loaded
    // provider; async providers resolve via await inside layout() itself.
    const subOpts: RenderOptions = {
      parameters: subParams,
      dataProvider: renderOpts.dataProvider,
      memoryData: renderOpts.memoryData,
      reportResolver: renderOpts.reportResolver,
      now: renderOpts.now,
    };
    const subResult = layoutSync(subDef, subOpts, depth + 1);
    return subResult;
  } catch {
    return undefined; // a failed subreport renders as an empty placeholder
  }
}

/** synchronous variant of layout() for nested resolution (inline/memory providers only) */
function layoutSync(def: ReportDef, opts: RenderOptions, depth: number): LayoutResult | undefined {
  // If the data provider is async-only we can't resolve here; DefaultDataProvider
  // and inline sources are synchronous, which covers nested rendering.
  const provider = opts.dataProvider ?? new DefaultDataProvider(opts.memoryData);
  const dsName = def.dataSource ?? def.dataSources[0]?.name;
  const ds = def.dataSources.find(d => d.name === dsName);
  if (!ds) return undefined;

  let rows: Row[];
  try {
    const loaded = provider.load(ds, def, opts.parameters ?? {});
    if (loaded instanceof Promise) return undefined; // async source — skip in sync path
    rows = loaded;
  } catch {
    return undefined;
  }

  const parameters: Record<string, unknown> = { ...(opts.parameters ?? {}) };
  for (const p of def.parameters ?? []) {
    if (parameters[p.name] === undefined) parameters[p.name] = p.defaultValue;
  }

  // reuse the async layout for the rest (filter/sort/groups/bands) by
  // constructing it synchronously — layout() awaits resolveRows, which is
  // already resolved here, so call the shared band builder.
  return buildLayout(def, rows, parameters, opts, depth);
}

function* emitSection(
  type: Band['type'],
  section: Section | undefined,
  ctx: EvalContext,
  extra: Partial<Band> = {},
  renderOpts?: RenderOptions,
  depth = 0,
): Generator<Band> {
  if (!section) return;
  if (evalBool(section.suppressIf, ctx)) return;
  yield {
    type,
    section,
    ctx,
    items: materializeItems(section, ctx, renderOpts, depth),
    ...extra,
  };
}

interface GroupNode {
  def: GroupDef;
  value: unknown;
  rows: Row[];
  children: GroupNode[];
  /** index of this group's parent within previous level, for named scoping */
  name: string;
}

/** does any group in the list narrow its rows (selection or top-N)? */
const narrows = (groups: GroupDef[] | undefined): boolean => !!groups?.some(g => g.having || g.topN);

/** accumulators for the report's running totals, advanced in print order */
class RunningTotals {
  private acc = new Map<string, { sum: number; nums: number; count: number; min: number | null; max: number | null; set: Set<unknown> }>();
  private defs: RunningTotalDef[];
  private base: EvalContext;
  constructor(defs: RunningTotalDef[], base: EvalContext) { this.defs = defs; this.base = base; for (const d of defs) this.reset(d); }
  private reset(d: RunningTotalDef) { this.acc.set(d.name, { sum: 0, nums: 0, count: 0, min: null, max: null, set: new Set() }); }
  enterGroup(name: string) { for (const d of this.defs) if (d.resetGroup === name) this.reset(d); }
  /** advance every total for one printed row */
  row(row: Row, rows: Row[]) {
    const ctx: EvalContext = { ...this.base, row, rows };
    for (const d of this.defs) {
      if (d.resetWhen && evalBool(d.resetWhen, ctx)) this.reset(d);
      if (d.when && !evalBool(d.when, ctx)) continue;
      const v = d.value.includes('(') || d.value.includes(' ') ? evaluate(d.value, ctx) : getPath(row, d.value);
      const a = this.acc.get(d.name)!;
      const n = typeof v === 'number' ? v : v === null || v === undefined || v === '' ? NaN : Number(v);
      if (v !== null && v !== undefined) a.count++;
      if (!Number.isNaN(n)) { a.sum += n; a.nums++; a.min = a.min === null ? n : Math.min(a.min, n); a.max = a.max === null ? n : Math.max(a.max, n); }
      a.set.add(v instanceof Date ? v.getTime() : v);
    }
  }
  /** current value of every total, for EvalContext.running */
  snapshot(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const d of this.defs) {
      const a = this.acc.get(d.name)!;
      switch (d.op ?? 'sum') {
        case 'count': out[d.name] = a.count; break;
        case 'avg': out[d.name] = a.nums ? a.sum / a.nums : 0; break;
        case 'min': out[d.name] = a.min; break;
        case 'max': out[d.name] = a.max; break;
        case 'distinctcount': out[d.name] = a.set.size; break;
        default: out[d.name] = a.sum;
      }
    }
    return out;
  }
}

function buildGroups(rows: Row[], groups: GroupDef[] | undefined, base: EvalContext): GroupNode[] {
  if (!groups?.length) {
    return [{ def: { field: '' }, value: undefined, rows, children: [], name: 'details' }];
  }
  const [g, ...rest] = groups;
  const buckets = new Map<unknown, Row[]>();
  const order: unknown[] = [];
  for (const r of rows) {
    let key = g.field.includes('(') || g.field.includes(' ')
      ? evaluate(g.field, { row: r })
      : getPath(r, g.field);
    if (g.interval) key = bucketValue(key, g.interval);
    // Date keys are different objects for equal times: bucket on the time value, keep the Date for display
    const bk = key instanceof Date ? key.getTime() : key;
    if (!buckets.has(bk)) { buckets.set(bk, []); order.push(key); }
    buckets.get(bk)!.push(r);
  }
  const keys = [...order];
  if (g.sort) {
    keys.sort((a, b) => {
      const cmp = compareValues(a, b); // type-aware, like the detail sort
      return g.sort === 'desc' ? -cmp : cmp;
    });
  }
  const name = g.name ?? g.field;
  const mk = (value: unknown, sub: Row[]): GroupNode => {
    const children = rest.length ? buildGroups(sub, rest, base) : [];
    // selection / top-N below this level shrink this group's rows to what survived
    return { def: g, value, rows: rest.length && narrows(rest) ? children.flatMap(c => c.rows) : sub, children, name };
  };
  let nodes = keys.map(k => mk(k, buckets.get(k instanceof Date ? k.getTime() : k)!));
  if (!g.having && !g.sortBy && !g.topN) return nodes;

  const aggOf = (n: GroupNode, expr: string): unknown => evaluate(expr, {
    ...base, rows: n.rows, scopes: { ...base.scopes, [name]: n.rows }, groupValues: { [name]: n.value },
  });
  if (g.having) nodes = nodes.filter(n => evalBool(g.having!, { ...base, rows: n.rows, scopes: { ...base.scopes, [name]: n.rows }, groupValues: { [name]: n.value } }));
  let others: GroupNode | undefined;
  if (g.topN) {
    const n = Math.max(0, Math.floor(g.topN.n));
    const vals = new Map(nodes.map(x => [x, aggOf(x, g.topN!.aggregate)] as const));
    const ranked = [...nodes].sort((a, b) => -compareValues(vals.get(a), vals.get(b)));
    const keep = new Set(ranked.slice(0, n));
    const dropped = nodes.filter(x => !keep.has(x));
    if (g.topN.otherLabel !== undefined && dropped.length) {
      const merged = dropped.flatMap(x => x.rows);
      others = mk(g.topN.otherLabel, merged);
    }
    nodes = ranked.slice(0, n);
  }
  if (g.sortBy) {
    const vals = new Map(nodes.map(x => [x, aggOf(x, g.sortBy!.aggregate)] as const));
    const sign = g.sortBy.direction === 'desc' ? -1 : 1;
    nodes = [...nodes].sort((a, b) => sign * compareValues(vals.get(a), vals.get(b)));
  }
  if (others) nodes.push(others);
  return nodes;
}

export async function layout(def: ReportDef, opts: RenderOptions = {}): Promise<LayoutResult> {
  if (opts.entitlements) assertLicensed(def, opts.entitlements, opts.reportResolver);
  const provider = opts.dataProvider ?? new DefaultDataProvider(opts.memoryData);
  const parameters: Record<string, unknown> = { ...(opts.parameters ?? {}) };
  for (const p of def.parameters ?? []) {
    if (parameters[p.name] === undefined) parameters[p.name] = p.defaultValue;
    if (p.required && parameters[p.name] === undefined) {
      throw new Error(`Required parameter '${p.name}' not supplied`);
    }
  }

  let rows = await resolveRows(def, provider, parameters);
  return buildLayout(def, rows, parameters, opts, 0);
}

/** shared band builder — layout() after data resolution; also used by subreports */
function buildLayout(
  def: ReportDef,
  rowsIn: Row[],
  parameters: Record<string, unknown>,
  opts: RenderOptions,
  depth: number,
): LayoutResult {
  const maxRows = opts.maxRows ?? DEFAULT_MAX_ROWS;
  if (rowsIn.length > maxRows) throw new Error(`The data source returned ${rowsIn.length} rows; the limit is ${maxRows} (request limits.maxRows)`);
  // record selection filter
  let rows = rowsIn;
  if (def.filter) {
    const scopeCtx: EvalContext = { parameters };
    rows = rows.filter(r => evalBool(def.filter!, { ...scopeCtx, row: r }));
  }

  // sort details
  if (def.sort?.length) {
    const sorts = [...def.sort];
    rows = [...rows].sort((a, b) => {
      for (const s of sorts) {
        const av = getPath(a, s.field), bv = getPath(b, s.field);
        const cmp = compareValues(av, bv);
        if (cmp !== 0) return s.direction === 'desc' ? -cmp : cmp;
      }
      return 0;
    });
  }

  // one mutable "live" bag per report (or subreport) instance, read/written by script hooks via
  // SetVar/GetVar. Every band's own ctx gets a frozen *snapshot* of it (see `snap`, below) taken at the moment
  // that band is built, in print order — never this same live reference — so a band already laid out keeps
  // reading the values it saw at the time, however much later a hook or the renderer evaluates its items.
  const liveVars: Record<string, unknown> = { __reportName: def.name ?? '', __now: opts.now, __culture: def.culture };
  const snap = (c: EvalContext): EvalContext => ({ ...c, variables: { ...liveVars } });
  /** runs a script hook against the live bag itself, so SetVar persists for the bands that follow */
  const runHook = (script: string | undefined, ctxBase: EvalContext): void => {
    if (script) runScript(script, { ...ctxBase, variables: liveVars });
  };

  // groups are built first: selection and top-N narrow the report's rows to the groups that survive
  let tree: GroupNode[] = [];
  if (def.groups?.length) {
    const evalBase: EvalContext = {
      parameters, scopes: { report: rows },
      variables: { ...liveVars }, groupValues: {},
    };
    tree = buildGroups(rows, def.groups, evalBase);
    if (narrows(def.groups)) rows = tree.flatMap(n => n.rows);
  }

  const baseCtx: EvalContext = {
    parameters,
    scopes: { report: rows },
    variables: liveVars,
    groupValues: {},
  };

  const rt = def.runningTotals?.length ? new RunningTotals(def.runningTotals, baseCtx) : undefined;
  /** the context with the running totals as of now */
  const withRt = (c: EvalContext): EvalContext => (rt ? { ...c, running: rt.snapshot() } : c);

  const bands: Band[] = [];
  // report header/footer aggregate over the full (filtered) row set
  const reportScopeCtx: EvalContext = { ...baseCtx, rows };
  runHook(def.scripts?.onReportStart, reportScopeCtx);
  for (const b of emitSection('reportHeader', def.sections.reportHeader, withRt(snap(reportScopeCtx)), {}, opts, depth)) bands.push(b);

  if (!def.groups?.length) tree = buildGroups(rows, def.groups, baseCtx);

  function* walk(node: GroupNode, level: number, parentCtx: EvalContext): Generator<Band> {
    const scopes = { ...parentCtx.scopes, report: rows, [node.name]: node.rows };
    const groupValues = { ...parentCtx.groupValues, [node.name]: node.value };
    const ctx: EvalContext = { ...parentCtx, scopes, groupValues, rows: node.rows };

    if (level > 0) {
      rt?.enterGroup(node.name);
      yield* emitSection('groupHeader', node.def.header, withRt(snap(ctx)), {
        groupName: node.name, groupValue: node.value, groupLevel: level,
      }, opts, depth);
    }

    if (node.children.length) {
      for (const c of node.children) yield* walk(c, level + 1, ctx);
    } else {
      // leaf: emit a details band per row
      for (const row of node.rows) {
        rt?.row(row, node.rows);
        const rowCtx: EvalContext = { ...ctx, row, rows: node.rows };
        runHook(def.scripts?.onDetailFormat, rowCtx);
        const detailCtx: EvalContext = withRt(snap(rowCtx));
        yield* emitSection('details', def.sections.details, detailCtx, {}, opts, depth);
      }
    }

    if (level > 0) {
      yield* emitSection('groupFooter', node.def.footer, withRt(snap(ctx)), {
        groupName: node.name, groupValue: node.value, groupLevel: level,
      }, opts, depth);
    }
  }

  // when no groups defined the root node is a pseudo-node — just emit details
  if (!def.groups?.length) {
    for (const row of rows) {
      rt?.row(row, rows);
      const rowCtx: EvalContext = { ...baseCtx, row, rows };
      runHook(def.scripts?.onDetailFormat, rowCtx);
      const detailCtx: EvalContext = withRt(snap(rowCtx));
      for (const b of emitSection('details', def.sections.details, detailCtx, {}, opts, depth)) bands.push(b);
    }
  } else {
    for (const node of tree) {
      for (const b of walk(node, 1, baseCtx)) bands.push(b);
    }
  }

  runHook(def.scripts?.onReportEnd, reportScopeCtx);
  for (const b of emitSection('reportFooter', def.sections.reportFooter, withRt(snap(reportScopeCtx)), {}, opts, depth)) bands.push(b);

  suppressDuplicates(bands);
  return { bands, parameters, rowCount: rows.length, def };
}

/**
 * Field items with `suppressIfDuplicated` disappear when their value equals the value of the same item in the previous band of
 * the same section; every group header starts afresh (the value is shown again for a new group).
 */
function suppressDuplicates(bands: Band[]): void {
  const last = new Map<object, unknown>();
  for (const b of bands) {
    if (b.type === 'groupHeader') last.clear();
    if (!b.items.some(mi => mi.item.type === 'field' && mi.item.suppressIfDuplicated)) continue;
    b.items = b.items.filter(mi => {
      const it = mi.item;
      if (it.type !== 'field' || !it.suppressIfDuplicated) return true;
      let v: unknown;
      try { v = evaluate(it.value, mi.ctx); } catch { return true; }
      const had = last.has(it), prev = last.get(it);
      last.set(it, v);
      return !(had && ((prev == null && v == null) || compareValues(prev, v) === 0));
    });
  }
}
