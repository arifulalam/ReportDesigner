/**
 * Generates conformance/layout.json: layout + pagination traces from the TypeScript reference.
 * The Rust engine must reproduce every trace exactly:  npm run conformance
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { layout, type Band, type LayoutResult, type MaterializedItem } from '../packages/core/src/layout.ts';
import { paginate, estimateBandHeight } from '../packages/core/src/paginate.ts';
import { renderHtml } from '../packages/core/src/render-html.ts';
import { renderPdf } from '../packages/core/src/render-pdf.ts';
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
cases.push({
  name: 'suppress-if-duplicated',
  report: {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    sort: [{ field: 'Dept', direction: 'asc' }, { field: 'Year', direction: 'asc' }],
    groups: [{ field: 'Dept', name: 'D', header: { height: 14, items: [t('Dept {Groups.D}'), f('Year', 120, { suppressIfDuplicated: true })] } }],
    sections: { details: { height: 12, items: [f('Dept', 0, { suppressIfDuplicated: true }), f('Year', 60, { suppressIfDuplicated: true }), f('Name', 120), f('Score', 180, { suppressIfDuplicated: true })] } },
  } as unknown as ReportDef,
  memoryData: { d: [...rowsMixed, { Dept: 'B', Year: 2025, N: 4, Name: 'q', Score: 0 }, { Dept: 'B', Year: 2025, N: 5, Name: 'r', Score: null }, { Dept: 'B', Year: 2025, N: 6, Name: 's', Score: undefined }] },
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
const spans = Array.from({ length: 90 }, (_, i) => ({ Region: i < 50 ? 'North' : 'South', City: 'C' + (i % 9), N: i, Name: 'Row ' + i }));
cases.push({
  name: 'repeat-group-header',
  report: {
    version: '1.0', name: 'Repeat', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 } },
    sections: {
      pageHeader: { height: 20, items: [t('Page {PageNum()}/{TotalPages()}')] },
      details: { height: 14, items: [f('Name'), f('N', 120)] },
    },
    groups: [
      { field: 'Region', name: 'R', repeatHeader: true, header: { height: 18, items: [t('Region {Groups.R}')] }, footer: { height: 16, items: [t('end region')] } },
      { field: 'City', name: 'C', repeatHeader: true, header: { height: 14, items: [t('  City {Groups.C}')] } },
    ],
  } as unknown as ReportDef,
  memoryData: { d: spans },
});
cases.push({
  name: 'print-at-bottom',
  report: {
    version: '1.0', name: 'Bottom', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 } },
    sections: {
      pageHeader: { height: 20, items: [t('Page {PageNum()}/{TotalPages()}')] },
      pageFooter: { height: 18, items: [t('footer')] },
      details: { height: 14, items: [f('Name'), f('N', 120)] },
      reportFooter: { height: 40, printAtBottom: true, items: [t('Grand total {Sum(N)}')] },
    },
    groups: [{ field: 'Region', name: 'R', header: { height: 16, items: [t('{Groups.R}')] }, footer: { height: 24, printAtBottom: true, items: [t('subtotal {Sum(N)}')] } }],
  } as unknown as ReportDef,
  memoryData: { d: [...Array.from({ length: 12 }, (_, i) => ({ Region: 'East', N: i, Name: 'e' + i })), ...Array.from({ length: 5 }, (_, i) => ({ Region: 'West', N: i, Name: 'w' + i }))] },
});
cases.push({
  name: 'columns-labels',
  report: {
    version: '1.0', name: 'Labels', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 }, columns: { count: 3, gap: 10 } },
    sections: {
      pageHeader: { height: 20, items: [t('Labels {PageNum()}/{TotalPages()}')] },
      details: { height: 80, canGrow: false, style: { borderColor: '#999' }, items: [f('Name'), f('N', 0, 20)] },
      reportFooter: { height: 20, items: [t('count {Count(N)}')] },
    },
  } as unknown as ReportDef,
  memoryData: { d: Array.from({ length: 29 }, (_, i) => ({ N: i, Name: 'label ' + i })) },
});
cases.push({
  name: 'columns-down',
  report: {
    version: '1.0', name: 'Newspaper', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 }, columns: { count: 3, gap: 14, direction: 'down' } },
    sections: {
      pageHeader: { height: 20, items: [t('News {PageNum()}/{TotalPages()}')] },
      details: { height: 90, items: [f('Name'), f('N', 100)] },
      reportFooter: { height: 20, items: [t('count {Count(N)}')] },
    },
    groups: [{ field: 'Region', name: 'R', repeatHeader: true, header: { height: 16, items: [t('{Groups.R}')] } }],
  } as unknown as ReportDef,
  memoryData: { d: [...Array.from({ length: 40 }, (_, i) => ({ Region: 'East', N: i, Name: 'e' + i })), ...Array.from({ length: 9 }, (_, i) => ({ Region: 'West', N: i, Name: 'w' + i }))] },
});
const intervalDates = ['2026-01-05', '2026-01-11', '2026-01-12', '2026-02-01', '2026-02-28', '2026-03-31', '2026-04-01', '2025-12-31', '2026-05-17T13:45:00Z', 'not a date', null];
cases.push({
  name: 'group-intervals',
  report: {
    version: '1.0', name: 'Intervals', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    sections: { details: { height: 14, items: [f('D'), f('Amount', 120), f('Name', 200)] } },
    groups: [
      { field: 'D', name: 'M', interval: { unit: 'month' }, header: { height: 14, items: [t('Month {FormatDate(Groups.M, "yyyy-MM")} = {Groups.M}')] }, footer: { height: 12, items: [t('M total {Sum(Amount)}')] } },
      { field: 'Amount', name: 'A', interval: { size: 50 }, header: { height: 14, items: [t('Range from {Groups.A}')] } },
    ],
  } as unknown as ReportDef,
  memoryData: { d: intervalDates.map((D, i) => ({ D, Amount: [10, 49.5, 50, 99, 100, 120, 7, 0.1, -5, 75, 30][i], Name: 'x' + i })) },
});
cases.push({
  name: 'group-intervals-week-alpha',
  report: {
    version: '1.0', name: 'Weeks', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    sections: { details: { height: 14, items: [f('D'), f('Name', 120)] } },
    groups: [
      { field: 'Name', name: 'L', interval: { chars: 1 }, header: { height: 14, items: [t('Letter {Groups.L}')] } },
      { field: 'D', name: 'W', sort: 'desc', interval: { unit: 'week' }, header: { height: 14, items: [t('Week of {FormatDate(Groups.W, "yyyy-MM-dd")}')] } },
    ],
  } as unknown as ReportDef,
  memoryData: { d: ['2026-01-04', '2026-01-05', '2026-01-11', '2026-01-12', '2026-03-01', '2024-02-29', '2026-06-30T23:59:59Z'].flatMap((D, i) => [{ D, Name: ['apple', 'Avocado', 'banana', 'Éclair', 'beet', 'Apricot', 'cherry'][i] }]) },
});
const salesRows = [
  ['East', 'pen', 10], ['West', 'ink', 300], ['East', 'ink', 25], ['North', 'pen', 5], ['West', 'pen', 120], ['South', 'ink', 40],
  ['North', 'ink', 8], ['South', 'pen', 60], ['East', 'pad', 15], ['Central', 'pad', 1], ['West', 'pad', 30], ['Central', 'pen', 2],
].map(([Region, Item, Amount]) => ({ Region, Item, Amount }));
const salesReport = (groups: unknown[]) => ({
  version: '1.0', name: 'Sales', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
  sections: {
    reportFooter: { height: 14, items: [t('Report total {Sum(Amount)} over {Count()}')] },
    details: { height: 12, items: [f('Item'), f('Amount', 100)] },
  },
  groups,
}) as unknown as ReportDef;
const gHead = (name: string) => ({ height: 14, items: [t('{Groups.' + name + '} total {Sum(Amount)}')] });
cases.push({
  name: 'group-sort-by-aggregate',
  report: salesReport([
    { field: 'Region', name: 'R', sortBy: { aggregate: 'Sum(Amount)', direction: 'desc' }, header: gHead('R'),
      footer: { height: 12, items: [t('end {Groups.R}')] } },
    { field: 'Item', name: 'I', sortBy: { aggregate: 'Count()' }, header: gHead('I') },
  ]),
  memoryData: { d: salesRows },
});
cases.push({
  name: 'group-selection',
  report: salesReport([
    { field: 'Region', name: 'R', sort: 'asc', having: 'Sum(Amount) >= 40', header: gHead('R') },
    { field: 'Item', name: 'I', having: 'Sum(Amount) > 20', header: gHead('I') },
  ]),
  memoryData: { d: salesRows },
});
cases.push({
  name: 'group-top-n',
  report: salesReport([
    { field: 'Region', name: 'R', topN: { n: 2, aggregate: 'Sum(Amount)', otherLabel: 'All others' }, header: gHead('R') },
    { field: 'Item', name: 'I', sort: 'asc', header: gHead('I') },
  ]),
  memoryData: { d: salesRows },
});
cases.push({
  name: 'group-top-n-dropped',
  report: salesReport([
    { field: 'Region', name: 'R', topN: { n: 3, aggregate: 'Sum(Amount)' }, sortBy: { aggregate: 'Sum(Amount)' }, header: gHead('R') },
  ]),
  memoryData: { d: salesRows },
});
cases.push({
  name: 'running-totals',
  report: {
    version: '1.0', name: 'Running', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    runningTotals: [
      { name: 'all', value: 'Amount' },
      { name: 'perRegion', value: 'Amount', resetGroup: 'R' },
      { name: 'big', value: 'Amount', op: 'count', when: 'Amount >= 20', resetGroup: 'R' },
      { name: 'avg', value: 'Amount * 2', op: 'avg', resetGroup: 'R' },
      { name: 'hi', value: 'Amount', op: 'max' },
      { name: 'lo', value: 'Amount', op: 'min', resetWhen: 'Amount > 100' },
      { name: 'items', value: 'Item', op: 'distinctcount' },
    ],
    sections: {
      reportHeader: { height: 14, items: [t('start {RunningTotal("all")}')] },
      details: { height: 12, items: [f('Item'), f('Amount', 60), t('{RunningTotal("all")} {RunningTotal("perRegion")} {RunningTotal("big")} {RunningTotal("avg")} {RunningTotal("hi")} {RunningTotal("lo")} {RunningTotal("items")} {RunningSum(Amount)} {RunningCount()} {RunningAvg(Amount)}', 120)] },
      reportFooter: { height: 14, items: [t('end {RunningTotal("all")} {RunningTotal("items")}')] },
    },
    groups: [{ field: 'Region', name: 'R', header: { height: 14, items: [t('{Groups.R} {RunningTotal("perRegion")}')] }, footer: { height: 12, items: [t('R {RunningTotal("perRegion")} {RunningTotal("big")} {Sum(Amount)}')] } }],
  } as unknown as ReportDef,
  memoryData: { d: salesRows },
});
cases.push({
  name: 'hyperlinks',
  report: {
    version: '1.0', name: 'Links', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 } },
    sections: {
      pageHeader: { height: 20, items: [{ ...t('Home page'), link: 'https://example.com/?a=1&b=<x>' }] },
      details: { height: 16, items: [
        { ...f('Name'), link: 'https://example.com/orders/{Id}?q=({Name})' },
        { ...f('Email', 150), link: 'mailto:{Email}' },
        { type: 'box', x: 300, y: 0, width: 40, height: 12, link: 'https://example.com/box/{Id}' },
        { ...f('Name', 360), link: '{Missing}' },
        { ...t('no link', 440), link: '' },
        { ...f('Name', 480), link: 'https://exämple.com/ü ber/{Name}' },
      ] },
    },
  } as unknown as ReportDef,
  memoryData: { d: [{ Id: 7, Name: 'Ada Lovelace', Email: 'ada@example.com' }, { Id: 8, Name: 'Grace "Amazing" Hopper', Email: 'grace@example.com' }] },
});
cases.push({
  name: 'bookmarks',
  report: {
    version: '1.0', name: 'Bookmarks', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 } },
    sections: {
      reportHeader: { height: 30, bookmark: 'Contents (start)', items: [{ ...t('Jump to Ünïcode'), link: '#Ünïcode' }, { ...t('and to North', 160), link: '#North' }] },
      details: { height: 16, bookmark: '{Name}', items: [f('Name'), { ...f('Region', 150), link: '#{Region}' }] },
    },
    groups: [
      { field: 'Region', name: 'R', newPageBefore: false, header: { height: 18, bookmark: '{Groups.R}', newPageBefore: true, items: [t('{Groups.R}')] } },
    ],
  } as unknown as ReportDef,
  memoryData: { d: [['East', 'a'], ['East', 'b'], ['Ünïcode', 'c'], ['North', 'd'], ['North', 'e'], ['West', 'f']].map(([Region, Name]) => ({ Region, Name })) },
});
cases.push({
  name: 'page-variants',
  report: {
    version: '1.0', name: 'Variants', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 20, bottom: 40, left: 50 }, mirrorMargins: true },
    sections: {
      pageHeader: { height: 20, items: [t('Odd header {PageNum()}')] },
      firstPageHeader: { height: 90, items: [t('LETTERHEAD', 0, { height: 40, style: { fontSize: 30 } })] },
      evenPageHeader: { height: 36, items: [t('Even header {PageNum()} of {TotalPages()}')] },
      pageFooter: { height: 18, items: [t('Odd footer {PageNum()}')] },
      firstPageFooter: { height: 0, items: [] },
      evenPageFooter: { height: 30, items: [t('Even footer {PageNum()}')] },
      details: { height: 16, items: [f('Name'), f('N', 100)] },
    },
  } as unknown as ReportDef,
  memoryData: { d: Array.from({ length: 140 }, (_, i) => ({ N: i, Name: 'row' + i })) },
});
cases.push({
  name: 'page-variants-only-even',
  report: {
    version: '1.0', name: 'Variants 2', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'Letter', orientation: 'landscape', columns: { count: 2, gap: 10 } },
    sections: {
      pageHeader: { height: 24, items: [t('Plain {PageNum()}')] },
      evenPageHeader: { height: 12, items: [t('E')] },
      firstPageFooter: { height: 40, items: [t('First footer')] },
      details: { height: 16, items: [f('Name')] },
    },
  } as unknown as ReportDef,
  memoryData: { d: Array.from({ length: 150 }, (_, i) => ({ N: i, Name: 'row' + i })) },
});
cases.push({
  name: 'underlay',
  report: {
    version: '1.0', name: 'Underlay', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 } },
    sections: {
      pageHeader: { height: 700, underlayFollowing: true, items: [t('DRAFT', 300, { x: 150, height: 40, style: { fontSize: 40, color: '#dddddd' } })] },
      pageFooter: { height: 18, underlayFollowing: true, items: [t('Page {PageNum()}')] },
      reportHeader: { height: 24, items: [t('Report')] },
      details: { height: 16, items: [f('Name'), f('N', 100)] },
    },
    groups: [{ field: 'Region', name: 'R', header: { height: 20, underlayFollowing: true, style: { backgroundColor: '#eeeeee' }, items: [t('{Groups.R}')] } }],
  } as unknown as ReportDef,
  memoryData: { d: [...Array.from({ length: 60 }, (_, i) => ({ Region: 'East', N: i, Name: 'e' + i })), ...Array.from({ length: 30 }, (_, i) => ({ Region: 'West', N: i, Name: 'w' + i }))] },
});
cases.push({
  name: 'drill-through',
  report: {
    version: '1.0', name: 'Drill', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 } },
    sections: {
      details: { height: 16, items: [
        f('Customer', 0, { drill: { report: 'orders', parameters: { Customer: '{Customer}', Year: '2026' } } }),
        f('Customer', 160, { drill: { report: 'Order Detail', base: '/viewer/{report}.html?lang=bn', parameters: { Id: '{Id}' } } }),
        f('Customer', 320, { drill: { report: 'x', base: 'javascript:alert(1)' } }),
        f('Customer', 440, { link: 'https://x.test/{Id}', drill: { report: 'ignored' } }),
      ] },
    },
  } as unknown as ReportDef,
  memoryData: { d: [{ Customer: 'Acme & Sons', Id: 7 }, { Customer: 'বাংলা', Id: 8 }] },
});
cases.push({
  name: 'toggle-visibility',
  report: {
    version: '1.0', name: 'Toggle', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 } },
    sections: {
      details: { height: 30, items: [
        f('Customer', 0, { toggle: { target: 'note' } }),
        f('Note', 160, { id: 'note' }),
        f('Customer', 300, { toggle: { target: 'open', startHidden: false } }),
        f('Note', 440, { id: 'open' }),
      ] },
    },
  } as unknown as ReportDef,
  memoryData: { d: [{ Customer: 'Acme', Note: 'late payer' }, { Customer: 'Globex', Note: 'VIP' }] },
});
// the shipped templates (templates/*.report.json) must render identically in both engines
for (const t of JSON.parse(readFileSync(new URL('../templates/index.json', import.meta.url), 'utf8')) as { id: string; file: string }[]) {
  cases.push({ name: `template-${t.id}`, report: JSON.parse(readFileSync(new URL(`../templates/${t.file}`, import.meta.url), 'utf8')) as ReportDef });
}
cases.push({
  name: 'culture',
  report: {
    version: '1.0', name: 'Culture', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    culture: { locale: 'bn', currency: 'BDT', timeZone: 'Asia/Dhaka' },
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 } },
    sections: {
      reportHeader: { height: 20, items: [t('Printed {FormatDate(Now(), "dddd d MMMM yyyy, h:mm tt")}')] },
      details: { height: 16, items: [
        f('FormatCurrency(N * 1000.5)'), f('N', 140, { style: { format: '#,##0.00' } }), f('D', 220, { style: { format: 'd MMM yyyy' } }),
        f('FormatDate(ToTimeZone(Now(), "America/New_York"), "yyyy-MM-dd HH:mm", "en")', 300),
      ] },
    },
  } as unknown as ReportDef,
  memoryData: { d: [{ N: 1234567, D: '2026-03-05' }, { N: 12, D: '2026-12-25T10:00:00Z' }, { N: 987654.321, D: null }] },
});
cases.push({
  name: 'columns-grouped',
  report: {
    version: '1.0', name: 'ColGroups', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 }, columns: { count: 2, gap: 12 } },
    sections: { details: { height: 30, items: [f('Name'), f('N', 100)] } },
    groups: [{ field: 'Region', name: 'R', header: { height: 16, items: [t('{Groups.R}')] } }],
  } as unknown as ReportDef,
  memoryData: { d: [...Array.from({ length: 5 }, (_, i) => ({ Region: 'East', N: i, Name: 'e' + i })), ...Array.from({ length: 4 }, (_, i) => ({ Region: 'West', N: i, Name: 'w' + i }))] },
});
cases.push({
  name: 'reset-page-number',
  report: {
    version: '1.0', name: 'Reset', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 } },
    sections: {
      pageFooter: { height: 18, items: [t('Page {PageNum()} of {TotalPages()}')] },
      details: { height: 14, items: [f('Name'), f('N', 120)] },
    },
    groups: [{ field: 'Region', name: 'R', resetPageNumber: true, header: { height: 16, items: [t('{Groups.R}')] } }],
  } as unknown as ReportDef,
  memoryData: { d: [...Array.from({ length: 70 }, (_, i) => ({ Region: 'East', N: i, Name: 'e' + i })), ...Array.from({ length: 10 }, (_, i) => ({ Region: 'West', N: i, Name: 'w' + i })), ...Array.from({ length: 60 }, (_, i) => ({ Region: 'North', N: i, Name: 'n' + i }))] },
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
const sales = [
  { Region: 'North', Q: 'Q1', Amt: 120.5, Flag: true, Img: 'a&b.png', Code: 'AB-12' },
  { Region: 'South', Q: 'Q1', Amt: 80, Flag: false, Img: 'x.png', Code: 'CD-34' },
  { Region: 'North', Q: 'Q2', Amt: 2300, Flag: true, Img: 'y.png', Code: 'EF-56' },
  { Region: 'East <1>', Q: 'Q2', Amt: 1500000, Flag: false, Img: 'z.png', Code: 'GH-78' },
  { Region: 'South', Q: 'Q3', Amt: 45.25, Flag: true, Img: 'q.png', Code: 'IJ-90' },
  { Region: 'West', Q: 'Q3', Amt: 0, Flag: false, Img: 'r.png', Code: 'KL-11' },
  { Region: 'West', Q: 'Q4', Amt: 987654.321, Flag: true, Img: 's.png', Code: 'MN-22' },
  { Region: 'a', Q: 'Q4', Amt: 1, Flag: true, Img: 't.png', Code: 'OP-33' },
];
const chart = (chartType: string, extra: object = {}) => ({ type: 'chart', chartType, x: 0, y: 0, width: 220, height: 130, categoryField: 'Region', valueExpression: 'Sum(Amt)', title: 'T & <' + chartType + '>', ...extra });
cases.push({
  name: 'charts-radar-funnel-gauge',
  report: {
    version: '1.0', name: 'Charts', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', orientation: 'landscape', margins: { top: 20, right: 20, bottom: 20, left: 20 } },
    sections: {
      reportHeader: { height: 290, items: [
        chart('radar', { seriesField: 'Q' }), { ...chart('radar', { categoryField: 'Q' }), x: 230 }, { ...chart('radar', { valueExpression: 'Sum(Missing)' }), x: 460 },
        { ...chart('funnel', { categoryField: 'Q', valueExpression: 'Count()' }), x: 0, y: 140 }, { ...chart('funnel'), x: 230, y: 140 }, { ...chart('funnel', { valueExpression: 'Sum(Missing)' }), x: 460, y: 140 },
        { ...chart('gauge', { categoryField: 'Q', valueExpression: 'Count()' }), x: 690 }, { ...chart('gauge', { valueExpression: 'Sum(Amt)', min: 0, max: 2000000, title: undefined }), x: 690, y: 140 },
        { ...chart('gauge', { valueExpression: 'Sum(Amt)', max: 100 }), x: 460, y: 280, height: 100 }, { ...chart('gauge', { valueExpression: 'Sum(Amt)', min: 5, max: 5 }), x: 230, y: 280, height: 100 },
      ] },
      details: { height: 16, items: [f('Region'), f('Amt', 100)] },
    },
  } as unknown as ReportDef,
  memoryData: { d: sales },
});
cases.push({
  name: 'charts-waterfall-heatmap-treemap',
  report: {
    version: '1.0', name: 'Charts 2', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', orientation: 'landscape', margins: { top: 20, right: 20, bottom: 20, left: 20 } },
    sections: {
      reportHeader: { height: 290, items: [
        chart('waterfall', { valueExpression: 'Sum(Amt) - 500000' }), { ...chart('waterfall', { categoryField: 'Q', valueExpression: 'Sum(Amt)' }), x: 230 }, { ...chart('waterfall', { valueExpression: 'Sum(Missing)' }), x: 460 },
        { ...chart('heatmap', { seriesField: 'Q' }), x: 0, y: 140 }, { ...chart('heatmap', { categoryField: 'Q' }), x: 230, y: 140 }, { ...chart('heatmap', { valueExpression: 'Sum(Missing)', title: undefined }), x: 460, y: 140 },
        { ...chart('treemap'), x: 690 }, { ...chart('treemap', { categoryField: 'Q', valueExpression: 'Count()' }), x: 690, y: 140 }, { ...chart('treemap', { valueExpression: 'Sum(Missing)' }), x: 460, y: 280, height: 40 },
        { ...chart('treemap', { categoryField: 'Code', valueExpression: 'Sum(Amt)', title: undefined }), x: 230, y: 280, height: 100 },
      ] },
      details: { height: 16, items: [f('Region'), f('Amt', 100)] },
    },
  } as unknown as ReportDef,
  memoryData: { d: sales },
});
const d0 = Date.UTC(2026, 0, 5);
cases.push({
  name: 'charts-gantt-sankey',
  report: {
    version: '1.0', name: 'Charts 3', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', orientation: 'landscape', margins: { top: 20, right: 20, bottom: 20, left: 20 } },
    sections: {
      reportHeader: { height: 290, items: [
        chart('gantt', { categoryField: 'Task', valueExpression: 'Min(Start)', endExpression: 'Max(End)' }),
        { ...chart('gantt', { categoryField: 'Task', valueExpression: 'Min(Day)', endExpression: 'Max(Day) + 3', title: undefined }), x: 230 },
        { ...chart('gantt', { categoryField: 'Task', valueExpression: 'Min(Start)' }), x: 460 },
        { ...chart('gantt', { categoryField: 'Task', valueExpression: 'Sum(Missing)', endExpression: 'Sum(Missing)' }), x: 690 },
        { ...chart('sankey', { categoryField: 'Src', targetField: 'Dst', valueExpression: 'Sum(Amt)' }), x: 0, y: 140, width: 330 },
        { ...chart('sankey', { categoryField: 'Src', targetField: 'Dst', valueExpression: 'Amt', title: undefined }), x: 340, y: 140, width: 330 },
        { ...chart('sankey', { categoryField: 'Src', targetField: 'Task', valueExpression: 'Sum(Missing)' }), x: 690, y: 140 },
        { ...chart('sankey', { categoryField: 'Src', targetField: 'Src', valueExpression: 'Sum(Amt)' }), x: 460, y: 280, height: 60 },
      ] },
      details: { height: 16, items: [f('Task'), f('Src', 100), f('Dst', 200), f('Amt', 300)] },
    },
  } as unknown as ReportDef,
  memoryData: { d: [
    { Task: 'Design', Start: d0, End: d0 + 6 * 864e5, Day: 1, Src: 'Ads', Dst: 'Site', Amt: 120 },
    { Task: 'Build', Start: d0 + 5 * 864e5, End: d0 + 20 * 864e5, Day: 4, Src: 'Search', Dst: 'Site', Amt: 200 },
    { Task: 'Test', Start: d0 + 18 * 864e5, End: d0 + 26 * 864e5, Day: 9, Src: 'Site', Dst: 'Cart', Amt: 150.5 },
    { Task: 'Launch', Start: d0 + 27 * 864e5, End: d0 + 28 * 864e5, Day: 12, Src: 'Site', Dst: 'Exit', Amt: 169.5 },
    { Task: 'Design', Start: d0 + 1 * 864e5, End: d0 + 9 * 864e5, Day: 2, Src: 'Cart', Dst: 'Paid', Amt: 90 },
    { Task: 'Review', Start: d0 + 8 * 864e5, End: d0 + 12 * 864e5, Day: 7, Src: 'Cart', Dst: 'Site', Amt: 20 },
    { Task: 'Review', Start: d0 + 9 * 864e5, End: d0 + 11 * 864e5, Day: 8, Src: 'Ads', Dst: 'Site', Amt: -5 },
  ] },
});
cases.push({
  name: 'charts-scatter-histogram',
  report: {
    version: '1.0', name: 'Charts 3', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', orientation: 'landscape', margins: { top: 20, right: 20, bottom: 20, left: 20 } },
    sections: {
      reportHeader: { height: 290, items: [
        chart('scatter', { categoryField: 'X', valueExpression: 'Sum(Y)' }), { ...chart('scatter', { categoryField: 'X', seriesField: 'G', valueExpression: 'Sum(Y)' }), x: 230 },
        { ...chart('scatter', { categoryField: 'Name', valueExpression: 'Sum(Y)' }), x: 460 }, { ...chart('scatter', { categoryField: 'X', valueExpression: 'Sum(Missing)', title: undefined }), x: 690 },
        { ...chart('histogram', { categoryField: 'Name', valueExpression: 'Sum(Y)' }), y: 140 }, { ...chart('histogram', { categoryField: 'X', valueExpression: 'Sum(Z)' }), x: 230, y: 140 },
        { ...chart('histogram', { categoryField: 'G', valueExpression: 'Sum(Y)', title: undefined }), x: 460, y: 140 }, { ...chart('histogram', { categoryField: 'Name', valueExpression: 'Sum(Missing)' }), x: 690, y: 140 },
      ] },
      details: { height: 16, items: [f('Name'), f('Y', 100)] },
    },
  } as unknown as ReportDef,
  memoryData: { d: Array.from({ length: 23 }, (_, i) => ({ Name: 'n' + i, X: i * 2.5 - 10, Y: ((i * 37) % 19) * 13.7 - 40, Z: 5, G: i % 3 === 0 ? 'a' : 'b' })) },
});
cases.push({
  name: 'all-item-types-html',
  report: {
    version: '1.0', name: 'All <items> & "quotes"', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A3', orientation: 'portrait', margins: { top: 20, right: 25, bottom: 30, left: 35 } },
    sections: {
      reportHeader: { height: 150, style: { backgroundColor: '#eef', padding: [1, 2, 3, 4], border: { top: { style: 'solid', width: 2, color: '#f00' }, bottom: { style: 'none' }, left: { width: 0.5 } } }, items: [
        chart('bar'), { ...chart('bar', { seriesField: 'Q', title: undefined }), x: 230 }, { ...chart('line', { seriesField: 'Q', categoryField: 'Q' }), x: 460 },
        { ...chart('area'), x: 690 }, { ...chart('pie', { categoryField: 'Q' }), y: 140 }, { ...chart('donut'), x: 230, y: 140 }, { ...chart('radar'), x: 460, y: 140 },
        { ...chart('funnel', { title: undefined }), x: 690, y: 140 }, { ...chart('pie', { valueExpression: 'Sum(Missing)' }), y: 280 },
        { ...chart('bar', { categoryField: 'Region', valueExpression: 'Amt' }), x: 230, y: 280 },
        { ...chart('line', { categoryField: 'Q', valueExpression: 'Avg(Amt)' }), x: 460, y: 280 },
      ] },
      details: { height: 18, items: [
        t('Row {Region} / {Q} \u2014 \u09ac\u09be\u0982\u09b2\u09be', 0, { style: { fontFamily: 'Arial', fontSize: 11, fontWeight: 700, fontStyle: 'italic', textDecoration: 'underline', color: '#123', backgroundColor: '#ffe', horizontalAlign: 'justify', verticalAlign: 'middle', padding: 2 } }),
        f('Amt', 210, { style: { format: '#,##0.00', horizontalAlign: 'right', verticalAlign: 'bottom', border: { style: 'dashed', width: 1.5, color: '#0a0' } } }),
        f('Flag', 300), f('Missing', 330), f('Amt', 360, { style: { format: 'yyyy-MM-dd' } }),
        { type: 'line', x: 0, y: 14, width: 100, style: { color: '#f0f' } }, { type: 'line', direction: 'vertical', x: 110, y: 0, height: 14 },
        { type: 'box', x: 120, y: 0, width: 20, height: 10 }, { type: 'box', x: 150, y: 0, width: 20, height: 10, style: { border: { style: 'dotted', width: 1, color: '#00f' } } },
        { type: 'box', x: 180, y: 0, width: 20, height: 10, style: { border: { width: 3 } } },
        { type: 'image', x: 400, y: 0, width: 20, height: 10, source: '{Img}', sizing: 'fit' }, { type: 'image', x: 430, y: 0, width: 20, height: 10, source: 'static "q".png', sizing: 'stretch' },
        { type: 'image', x: 460, y: 0, width: 20, height: 10, source: '{Missing}' },
        { type: 'checkbox', x: 490, y: 0, width: 12, height: 12, value: 'Flag' }, { type: 'checkbox', x: 505, y: 0, width: 12, height: 12, value: 'Amt' },
        { type: 'barcode', x: 520, y: 0, width: 80, height: 14, value: 'Code' }, { type: 'qrcode', x: 610, y: 0, width: 40, height: 14, value: 'Code + "<&>"' },
        { type: 'richtext', x: 660, y: 0, width: 50, height: 14, html: '<b>bold</b> & <i>it</i>' }, { type: 'sparkline', x: 720, y: 0, width: 30, height: 10, valueField: 'Amt' },
        { type: 'pagebreak', x: 0, y: 0 },
        { ...f('Amt', 760, { width: 0, height: 0 }), conditional: [{ expression: 'Amt > 1000', style: { color: '#c00', fontWeight: 'bold', border: { bottom: { style: 'solid', width: 1, color: '#000' } } } }, { expression: 'Amt == 0', style: { backgroundColor: '#ddd' } }] },
      ] },
      reportFooter: { height: 90, items: [
        { type: 'crosstab', x: 0, y: 0, width: 300, height: 80, rows: [{ field: 'Region', label: 'Reg <ion>' }], columns: [{ field: 'Q' }], values: [{ expression: 'Sum(Amt)' }] },
        { type: 'crosstab', x: 320, y: 0, width: 300, height: 80, rows: [{ field: 'Q' }], columns: [{ field: 'Region' }], values: [{ expression: 'Avg(Amt)', label: 'Avg' }] },
        { type: 'crosstab', x: 640, y: 0, width: 200, height: 80, rows: [{ field: 'Region' }], columns: [{ field: 'Q' }], values: [] },
      ] },
    },
    groups: [{ field: 'Region', header: { height: 14, items: [t('G {Groups.Region}')] } }],
  } as unknown as ReportDef,
  memoryData: { d: sales },
});

// ---- embedded images in the PDF (JPEG and PNG pass-through, placeholder otherwise) ----
const IMGS: Record<string, string> = {"png_rgb": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAMElEQVR4Xu3QwQkAAAjDQHX/nXWHCnnl/qWQ3sp15evJb388xpgaY2qMqTGmxpgac2YwAieRH574AAAAAElFTkSuQmCC", "jpeg": "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAIBAQEBAQIBAQECAgICAgQDAgICAgUEBAMEBgUGBgYFBgYGBwkIBgcJBwYGCAsICQoKCgoKBggLDAsKDAkKCgr/2wBDAQICAgICAgUDAwUKBwYHCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgr/wAARCAAUACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD4vooor+Uz/fw8h/aq/wCYD/29f+0a8hr179qr/mA/9vX/ALRryGv9/voS/wDKMWQf9zX/AKm4k/xD+l9/ykTnf/ct/wComHCiiiv6qP5rPryiiiv+Vc/6UDyH9qr/AJgP/b1/7RryGiiv9/voS/8AKMWQf9zX/qbiT/EP6X3/ACkTnf8A3Lf+omHCiiiv6qP5rP/Z", "png_gray": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAAAAADaLSBnAAAAHklEQVR4XmP0YcAEF7GIMWERwwpGFeIFo8Ez5IMHAMLkAUXSRECOAAAAAElFTkSuQmCC", "png_pal": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUAQMAAADFiO34AAAABlBMVEX/AAAAAP9sof2OAAAAFElEQVR4XmNgYOD//5+JAQToSQIA9lQCNMW8RTQAAAAASUVORK5CYII=", "png_rgba": "data:image/png;base64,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", "png_la": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAQAAABVT7cwAAAAJ0lEQVR4XmNkYGDjoSZkYqAyGDWQcjAahpSD0TCkHIyGIeVg8IchAG35AuYTbRLeAAAAAElFTkSuQmCC"};
cases.push({
  name: 'images-pdf',
  report: {
    version: '1.0', name: 'Images', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    sections: { details: { height: 70, items: [
      { type: 'image', x: 0, y: 0, width: 60, height: 40, source: '{PngRgb}' },
      { type: 'image', x: 70, y: 0, width: 60, height: 40, source: '{Jpeg}', sizing: 'fit' },
      { type: 'image', x: 140, y: 0, width: 60, height: 40, source: '{PngGray}', sizing: 'stretch' },
      { type: 'image', x: 210, y: 0, width: 60, height: 40, source: '{PngPal}', sizing: 'fit' },
      { type: 'image', x: 280, y: 0, width: 60, height: 40, source: '{PngRgba}' },
      { type: 'image', x: 350, y: 0, width: 60, height: 40, source: '{PngRgb}', sizing: 'fit' },
      { type: 'image', x: 420, y: 0, width: 60, height: 40, source: 'data:image/png;base64,AAAA' },
      { type: 'image', x: 490, y: 0, width: 60, height: 40, source: '{PngLa}', sizing: 'stretch' },
      { type: 'image', x: 560, y: 0, width: 60, height: 40, source: '{PngRgba}', sizing: 'fit' },
    ] } },
  } as unknown as ReportDef,
  memoryData: { d: [{ PngRgb: IMGS.png_rgb, Jpeg: IMGS.jpeg, PngGray: IMGS.png_gray, PngPal: IMGS.png_pal, PngRgba: IMGS.png_rgba, PngLa: IMGS.png_la }] },
});

// ---- sparklines (HTML SVG + PDF vectors) ----
cases.push({
  name: 'sparklines',
  report: {
    version: '1.0', name: 'Spark', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    sections: { reportFooter: { height: 60, items: [
      { type: 'sparkline', x: 0, y: 0, width: 80, height: 16, valueField: 'V' },
      { type: 'sparkline', x: 90, y: 0, width: 80, height: 16, valueField: 'V', sparkType: 'bar' },
      { type: 'sparkline', x: 180, y: 0, width: 80, height: 16, valueField: 'W', sparkType: 'bar' },
      { type: 'sparkline', x: 270, y: 0, width: 80, height: 16, valueField: 'W', sparkType: 'winloss' },
      { type: 'sparkline', x: 360, y: 0, width: 80, height: 16, valueField: 'Flat' },
      { type: 'sparkline', x: 450, y: 0, width: 80, height: 16, valueField: 'Missing' },
      { type: 'sparkline', x: 540, y: 0, width: 80, height: 16, valueField: 'Sum(V)' },
      { type: 'sparkline', x: 0, y: 20, width: 80, height: 16, valueField: 'V', sparkType: 'winloss' },
    ] }, details: { height: 5, items: [] } },
  } as unknown as ReportDef,
  memoryData: { d: [{ V: 3, W: -2, Flat: 5 }, { V: 9, W: 4, Flat: 5 }, { V: 4, W: 0, Flat: 5 }, { V: 12, W: -7, Flat: 5 }, { V: '7', W: 3, Flat: 5 }, { V: null, W: 1, Flat: 5 }] },
});
cases.push({
  name: 'errors-barcode-empty',
  report: { version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'inline', rows: [{ A: 'ok' }, { A: '' }] }], sections: { details: { height: 10, items: [{ type: 'barcode', x: 0, y: 0, width: 50, height: 10, value: 'A' }] } } } as unknown as ReportDef,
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
  let html: string | null = null;
  let pdf: string | null = null;
  try {
    const result = await layout(c.report, {
      parameters: c.parameters, memoryData: c.memoryData as any, now: new Date(NOW),
      reportResolver: ref => c.reports?.[ref],
    });
    expected = layoutTrace(result, true);
    try { html = renderHtml(result); } catch { html = null; }
    try { pdf = Buffer.from(renderPdf(result)).toString('latin1'); } catch { pdf = null; }
  } catch { expected = { error: true }; }
  out.push({ name: c.name, report: c.report, reports: c.reports ?? {}, memoryData: c.memoryData ?? {}, parameters: c.parameters ?? {}, now: NOW, expected, html, pdf });
}
writeFileSync(join(here, 'layout.json'), JSON.stringify({ _comment: 'Generated by conformance/layout.ts from the TypeScript reference. Do not edit by hand.', cases: out }, null, 1) + '\n');
console.log(`${out.length} layout cases written (${out.filter((o: any) => o.expected.error).length} expected errors)`);
