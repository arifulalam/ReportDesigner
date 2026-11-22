/**
 * Generates conformance/layout.json: layout + pagination traces from the TypeScript reference.
 * The Rust engine must reproduce every trace exactly:  npm run conformance
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { layout, type Band, type LayoutResult, type MaterializedItem } from '../packages/core/src/layout.ts';
import { paginate, estimateBandHeight } from '../packages/core/src/paginate.ts';
import { mergedStyle, textDisplayText, fieldDisplayText } from '../packages/core/src/draw.ts';
import { evaluate } from '../packages/core/src/expression.ts';
import type { ReportDef } from '../packages/core/src/schema.ts';
import { invoiceRows } from '../packages/core/test/helpers.ts';

const here = dirname(fileURLToPath(import.meta.url));
const sampleDir = join(here, '..', 'packages', 'sample');
const loadSample = (f: string): ReportDef => JSON.parse(readFileSync(join(sampleDir, f), 'utf8'));

function enc(x: unknown): Record<string, unknown> {
  if (x === undefined) return { t: 'undefined' };
  if (x === null) return { t: 'null' };
  if (typeof x === 'boolean') return { t: 'bool', v: x };
  if (typeof x === 'number') return { t: 'number', v: Object.is(x, -0) ? '-0' : String(x) };
  if (typeof x === 'string') return { t: 'string', v: x };
  if (x instanceof Date) return { t: 'date', v: isNaN(x.getTime()) ? 'Invalid Date' : x.toISOString() };
  if (Array.isArray(x)) return { t: 'array', v: String(x.length) };
  return { t: 'object', v: Object.keys(x as object).join(',') };
}

function itemTrace(mi: MaterializedItem, items: MaterializedItem['item'][]): Record<string, unknown> {
  const it = mi.item;
  const o: Record<string, unknown> = { index: items.indexOf(it), type: it.type };
  try {
    const st = mergedStyle(it, mi.ctx);
    o.style = st ?? null;
    if (it.type === 'text') o.text = textDisplayText(it, mi.ctx);
    else if (it.type === 'field') o.text = fieldDisplayText(it, mi.ctx, st);
    else if (it.type === 'barcode' || it.type === 'qrcode' || it.type === 'checkbox') o.value = enc(evaluate(it.value, mi.ctx));
  } catch { o.error = true; }
  if (mi.sub) o.sub = layoutTrace(mi.sub, false);
  return o;
}

function bandTrace(b: Band, report: unknown[] | undefined): Record<string, unknown> {
  const o: Record<string, unknown> = { type: b.type };
  if (b.groupName !== undefined) { o.groupName = b.groupName; o.groupValue = enc(b.groupValue); o.groupLevel = b.groupLevel; }
  o.scopeRows = b.ctx.rows ? b.ctx.rows.length : null;
  o.rowIndex = b.ctx.row && report ? report.indexOf(b.ctx.row) : null;
  o.height = String(estimateBandHeight(b));
  o.items = b.items.map(mi => itemTrace(mi, b.section.items));
  return o;
}

function layoutTrace(r: LayoutResult, withPages: boolean): Record<string, unknown> {
  const report = r.bands[0]?.ctx.scopes?.report;
  const out: Record<string, unknown> = {
    rowCount: r.rowCount,
    parameters: Object.fromEntries(Object.entries(r.parameters).filter(([, v]) => v !== undefined)),
    bands: r.bands.map(b => bandTrace(b, report)),
  };
  if (withPages) {
    const p = paginate(r);
    out.totalPages = p.totalPages;
    out.pages = p.pages.map(pg => ({
      number: pg.number,
      bands: pg.bands.map(b => r.bands.indexOf(b)),
      pageHeader: pg.pageHeader ? pg.pageHeader.items.map(mi => itemTrace(mi, pg.pageHeader!.section.items)) : null,
      pageFooter: pg.pageFooter ? pg.pageFooter.items.map(mi => itemTrace(mi, pg.pageFooter!.section.items)) : null,
    }));
  }
  return out;
}

// ---------- case definitions ----------
const NOW = '2026-11-19T12:00:00.000Z';
interface Case {
  name: string; report: ReportDef; reports?: Record<string, ReportDef>;
  memoryData?: Record<string, unknown[]>; parameters?: Record<string, unknown>;
}
const cases: Case[] = [];
const { invoices, customers } = invoiceRows();
const invoiceReports = { 'region-customers.subreport.json': loadSample('region-customers.subreport.json') };

cases.push({ name: 'invoice-default', report: loadSample('invoice.report.json'), reports: invoiceReports, memoryData: { invoices, customers }, parameters: { Region: '' } });
cases.push({ name: 'invoice-filtered', report: loadSample('invoice.report.json'), reports: invoiceReports, memoryData: { invoices, customers }, parameters: { MinAmount: 5000, Region: 'North' } });
cases.push({ name: 'invoice-no-rows', report: loadSample('invoice.report.json'), reports: invoiceReports, memoryData: { invoices: [], customers: [] }, parameters: { Region: '' } });

const t = (text: string, y = 0, extra: object = {}) => ({ type: 'text', text, x: 0, y, width: 200, height: 12, ...extra });
const f = (value: string, x = 0, extra: object = {}) => ({ type: 'field', value, x, y: 0, width: 80, height: 12, ...extra });
const rowsMixed = [
  { Dept: 'B', Year: 2025, N: 10, Name: 'x', Score: 5 },
  { Dept: 'A', Year: 2026, N: 9, Name: 'y', Score: null },
  { Dept: 'B', Year: 999, N: '10', Name: 'z', Score: 7.5 },
  { Dept: 'A', Year: 2026, N: 2, Name: null, Score: 7.5 },
  { Dept: null, Year: 1000, N: 100, Name: 'w', Score: 'abc' },
  { Dept: 'B', Year: 2025, N: 1, Name: 'v', Score: 0 },
  { Dept: 'C', Year: 12, N: 3, Name: 'u' },
];
cases.push({
  name: 'groups-nested-numeric-desc',
  report: {
    version: '1.0', name: 'Groups', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    sections: {
      reportHeader: { height: 20, items: [t('Rows: {Count()}'), f('Sum(N)', 100)] },
      pageHeader: { height: 14, items: [t('Page {PageNum()} of {TotalPages()} {ReportName()}'), f('{Dept}', 150)] },
      pageFooter: { height: 14, items: [t('Footer {PageNum()}')] },
      details: { height: 12, items: [f('{Name}'), f('N', 90, { style: { format: '#,##0.0' }, conditional: [{ expression: 'N > 5', style: { color: '#f00', format: '0' } }] }), f('Score', 150, { suppressIf: 'IsNull(Score, "") == ""' })] },
      reportFooter: { height: 16, suppressIf: 'Count() > 100', items: [t('Total {Sum(N)} avg {Avg(Score)}'), f('PercentOf(Sum(N), "report")', 100)] },
    },
    groups: [
      { field: 'Year', name: 'Y', sort: 'desc', header: { height: 14, items: [t('Year {Groups.Y}'), f('Count()', 100)] }, footer: { height: 14, items: [t('Y total {Sum(N)} {PercentOf(Sum(N), "report")}')] } },
      { field: 'Dept', sort: 'asc', keepTogether: true, header: { height: 14, newPageBefore: false, items: [t('Dept {Groups.Dept} in {Groups.Y}')] }, footer: { height: 12, items: [t('D {Count()}')] } },
    ],
  } as unknown as ReportDef,
  memoryData: { d: rowsMixed },
});
cases.push({
  name: 'sort-filter-mixed',
  report: {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    filter: 'Year > 100 and Dept != "C"',
    sort: [{ field: 'Score', direction: 'desc' }, { field: 'N', direction: 'asc' }],
    sections: { details: { height: 12, items: [f('Name'), f('Score', 90), f('N', 160)] } },
  } as unknown as ReportDef,
  memoryData: { d: rowsMixed },
});
cases.push({
  name: 'sort-numbers-as-numbers',
  report: {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    sort: [{ field: 'Year', direction: 'asc' }, { field: 'Name', direction: 'desc' }],
    groups: [{ field: 'Year', header: { height: 10, items: [t('{Groups.Year}')] } }],
    sections: { details: { height: 12, items: [f('Year'), f('Name', 60)] } },
  } as unknown as ReportDef,
  memoryData: { d: rowsMixed },
});
const many = Array.from({ length: 140 }, (_, i) => ({ G: 'g' + (i % 5), V: (i * 37) % 101, Name: 'Item ' + i }));
cases.push({
  name: 'pagination-many-rows',
  report: {
    version: '1.0', name: 'Long', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'Letter', orientation: 'landscape', margins: { top: 30, right: 30, bottom: 30, left: 30 } },
    sections: {
      pageHeader: { height: 20, items: [t('Header p{PageNum()}/{TotalPages()}')] },
      pageFooter: { height: 18, items: [t('Footer p{PageNum()}')] },
      details: { height: 14, items: [f('Name'), f('V', 100)] },
      reportFooter: { height: 30, newPageBefore: true, items: [t('End {Count()}')] },
    },
    groups: [{ field: 'G', keepTogether: true, header: { height: 16, items: [t('{Groups.G}')] }, footer: { height: 16, newPageAfter: false, items: [t('sum {Sum(V)}')] } }],
  } as unknown as ReportDef,
  memoryData: { d: many },
});
cases.push({
  name: 'text-growth-padding',
  report: {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'inline', rows: [{ A: 'one' }, { A: 'two' }] }],
    sections: {
      details: { height: 10, style: { padding: [2, 3, 4, 5] }, items: [
        { type: 'text', text: 'long long long long long long long long long long long long text {A}', x: 0, y: 2, width: 90, style: { fontSize: 12 } },
        { type: 'text', text: 'x', x: 0, y: 40, style: { fontSize: 6 } },
        { type: 'field', value: 'A', x: 100, y: 3, width: 40 },
      ] },
      reportFooter: { height: 10, style: { padding: 3 }, newPageAfter: true, items: [t('end')] },
    },
  } as unknown as ReportDef,
});
cases.push({
  name: 'subreports',
  report: {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    parameters: [{ name: 'Min', type: 'number', defaultValue: 2 }],
    sections: { details: { height: 20, items: [
      f('Name'),
      { type: 'subreport', x: 100, y: 0, width: 150, height: 30, report: 'sub.json', links: [{ parameter: 'G', expression: 'Dept' }, { parameter: 'Min', expression: 'Parameters.Min' }] },
      { type: 'subreport', x: 260, y: 0, width: 100, height: 20, report: 'missing.json' },
      { type: 'subreport', x: 370, y: 0, width: 100, height: 20, report: { version: '1.0', dataSource: 'i', dataSources: [{ name: 'i', type: 'inline', rows: [{ Q: 1 }, { Q: 2 }, { Q: 3 }] }], sections: { details: { height: 8, items: [f('Q')] } } } },
    ] } },
  } as unknown as ReportDef,
  reports: { 'sub.json': {
    version: '1.0', dataSource: 's', dataSources: [{ name: 's', type: 'memory' }], parameters: [{ name: 'G', type: 'string' }, { name: 'Min', type: 'number', defaultValue: 0 }],
    filter: 'Dept == {?G} and N >= {?Min}',
    sections: { reportHeader: { height: 10, items: [t('G={?G}')] }, details: { height: 9, items: [f('N')] }, reportFooter: { height: 8, items: [f('Sum(N)')] } },
  } as unknown as ReportDef },
  memoryData: { d: rowsMixed.slice(0, 3), s: rowsMixed },
});
cases.push({
  name: 'errors-required-param',
  report: { version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }], parameters: [{ name: 'Must', type: 'string', required: true }], sections: { details: { height: 10, items: [] } } } as unknown as ReportDef,
  memoryData: { d: [] },
});
cases.push({
  name: 'errors-missing-memory-data',
  report: { version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }], sections: { details: { height: 10, items: [] } } } as unknown as ReportDef,
});
cases.push({
  name: 'errors-bad-expression',
  report: { version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }], filter: 'Nope(', sections: { details: { height: 10, items: [] } } } as unknown as ReportDef,
  memoryData: { d: [{ A: 1 }] },
});
cases.push({
  name: 'errors-sql-needs-provider',
  report: { version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'sql', query: 'select 1' }], sections: { details: { height: 10, items: [] } } } as unknown as ReportDef,
});
cases.push({
  name: 'errors-no-datasource',
  report: { version: '1.0', dataSources: [], sections: { details: { height: 10, items: [] } } } as unknown as ReportDef,
});

const out: unknown[] = [];
for (const c of cases) {
  let expected: Record<string, unknown>;
  try {
    const result = await layout(c.report, {
      parameters: c.parameters, memoryData: c.memoryData as any, now: new Date(NOW),
      reportResolver: ref => c.reports?.[ref],
    });
    expected = layoutTrace(result, true);
  } catch { expected = { error: true }; }
  out.push({ name: c.name, report: c.report, reports: c.reports ?? {}, memoryData: c.memoryData ?? {}, parameters: c.parameters ?? {}, now: NOW, expected });
}
writeFileSync(join(here, 'layout.json'), JSON.stringify({ _comment: 'Generated by conformance/layout.ts from the TypeScript reference. Do not edit by hand.', cases: out }, null, 1) + '\n');
console.log(`${out.length} layout cases written (${out.filter((o: any) => o.expected.error).length} expected errors)`);
