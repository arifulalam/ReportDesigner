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
const IMGS: Record<string, string> = {"png_rgb": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAMElEQVR4Xu3QwQkAAAjDQHX/nXWHCnnl/qWQ3sp15evJb388xpgaY2qMqTGmxpgac2YwAieRH574AAAAAElFTkSuQmCC", "jpeg": "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAIBAQEBAQIBAQECAgICAgQDAgICAgUEBAMEBgUGBgYFBgYGBwkIBgcJBwYGCAsICQoKCgoKBggLDAsKDAkKCgr/2wBDAQICAgICAgUDAwUKBwYHCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgr/wAARCAAUACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD4vooor+Uz/fw8h/aq/wCYD/29f+0a8hr179qr/mA/9vX/ALRryGv9/voS/wDKMWQf9zX/AKm4k/xD+l9/ykTnf/ct/wComHCiiiv6qP5rPryiiiv+Vc/6UDyH9qr/AJgP/b1/7RryGiiv9/voS/8AKMWQf9zX/qbiT/EP6X3/ACkTnf8A3Lf+omHCiiiv6qP5rP/Z", "png_gray": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAAAAADaLSBnAAAAHklEQVR4XmP0YcAEF7GIMWERwwpGFeIFo8Ez5IMHAMLkAUXSRECOAAAAAElFTkSuQmCC", "png_pal": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUAQMAAADFiO34AAAABlBMVEX/AAAAAP9sof2OAAAAFElEQVR4XmNgYOD//5+JAQToSQIA9lQCNMW8RTQAAAAASUVORK5CYII=", "png_rgba": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAYAAAD/Rn+7AAAAOElEQVR4Xu3QwQ0AMAzCQNL9d06HMPn5BkDIs8mmaLpzecVvJzxIWZCyIGVByoKUBSkLUhakLEh9VT0DJl8121wAAAAASUVORK5CYII="};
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
    ] } },
  } as unknown as ReportDef,
  memoryData: { d: [{ PngRgb: IMGS.png_rgb, Jpeg: IMGS.jpeg, PngGray: IMGS.png_gray, PngPal: IMGS.png_pal, PngRgba: IMGS.png_rgba }] },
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
