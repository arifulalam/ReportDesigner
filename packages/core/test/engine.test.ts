import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chartSvg, parameterOptions, evaluate, runScript, safeLink, drillHref, itemLink, MAX_EXPRESSION_LENGTH, layout, compareValues, validateReport, subreportHeight, paginate, columnSpec, renderHtml, renderPdf,
  type ReportDef,
} from '../src/index.ts';
import { mergedStyle, fieldDisplayText } from '../src/draw.ts';
import { loadReport, invoiceRows, reportResolver, FIXED_NOW } from './helpers.ts';

// ---------- expressions ----------

test('arithmetic and precedence', () => {
  assert.equal(evaluate('1 + 2 * 3', {}), 7);
  assert.equal(evaluate('(1 + 2) * 3', {}), 9);
});

test('string literals are not subtraction', () => {
  assert.equal(evaluate("'RDNX-2026-Q1'", {}), 'RDNX-2026-Q1');
  assert.ok(Number.isNaN(evaluate('RDNX-2026-Q1', {})), 'bare identifiers are fields/arithmetic');
});

test('aggregates over the current scope', () => {
  const rows = [{ A: 10 }, { A: 20 }, { A: 30 }];
  assert.equal(evaluate('Sum(A)', { rows }), 60);
  assert.equal(evaluate('Count()', { rows }), 3);
  assert.equal(evaluate('Avg(A)', { rows }), 20);
  assert.equal(evaluate('Max(A)', { rows }), 30);
});

test('IIf and parameters', () => {
  assert.equal(evaluate('IIf({?Min} > 5, "big", "small")', { parameters: { Min: 9 } }), 'big');
});

test('Today()/Now() use the injected clock', () => {
  const ctx = { variables: { __now: FIXED_NOW } };
  assert.equal(evaluate('Year(Today())', ctx), 2026);
  assert.equal(evaluate('Month(Today())', ctx), 11);
  assert.equal(evaluate('Day(Today())', ctx), 19);
});

// ---------- script hooks (SetVar/GetVar/runScript) ----------

test('SetVar writes to the shared variables bag and returns its value; GetVar reads it back', () => {
  const ctx: Record<string, unknown> = { variables: {} };
  assert.equal(evaluate('SetVar("Total", 41 + 1)', ctx), 42);
  assert.equal(evaluate('GetVar("Total")', ctx), 42);
  assert.equal(evaluate('Variables.Total', ctx), 42); // existing dotted-access path still works
});

test('GetVar falls back to its second argument, then null, when unset', () => {
  const ctx = { variables: {} };
  assert.equal(evaluate('GetVar("Nope", 7)', ctx), 7);
  assert.equal(evaluate('GetVar("Nope")', ctx), null);
});

test('SetVar creates the variables bag lazily when the context has none yet', () => {
  const ctx: Record<string, unknown> = {};
  assert.equal(evaluate('SetVar("X", "hi")', ctx), 'hi');
  assert.equal(evaluate('GetVar("X")', ctx), 'hi');
});

test('runScript runs ;-separated statements in order and returns the last one', () => {
  const ctx: Record<string, unknown> = { variables: {} };
  const result = runScript('SetVar("A", 1); SetVar("B", GetVar("A") + 1); GetVar("B")', ctx);
  assert.equal(result, 2);
  assert.equal((ctx.variables as Record<string, unknown>).A, 1);
  assert.equal((ctx.variables as Record<string, unknown>).B, 2);
});

test('runScript splits on top-level ; only — not inside strings, {fields} or calls', () => {
  const ctx: Record<string, unknown> = { variables: {} };
  // the string literal contains a ';' and the Format() call contains a ',' — neither should split a statement
  runScript('SetVar("Label", "a;b"); SetVar("N", Format(3.14159, "0.00"))', ctx);
  assert.equal((ctx.variables as Record<string, unknown>).Label, 'a;b');
  assert.equal((ctx.variables as Record<string, unknown>).N, '3.14');
});

test('runScript rejects a script with too many statements', () => {
  const many = Array.from({ length: 51 }, (_, i) => `SetVar("v${i}", ${i})`).join('; ');
  assert.throws(() => runScript(many, { variables: {} }), /too many statements/);
});

test('runScript on undefined/empty is a no-op', () => {
  assert.equal(runScript(undefined, {}), undefined);
  assert.equal(runScript('', {}), undefined);
});

// ---------- ordering ----------

test('compareValues orders numbers numerically, not as strings', () => {
  assert.ok(compareValues(524, 4908) < 0);
  assert.ok(compareValues(12450, 875.25) > 0);
  assert.ok(compareValues(null, 1) > 0, 'nulls sort last');
  assert.ok(compareValues('a', 'b') < 0);
  assert.equal(compareValues(3, 3), 0);
});

// ---------- validation ----------

test('sample definitions validate', () => {
  assert.deepEqual(validateReport(loadReport('invoice.report.json')), []);
  assert.deepEqual(validateReport(loadReport('region-customers.subreport.json')), []);
});

test('invalid definitions are rejected with paths', () => {
  const errs = validateReport({ version: '2.0', dataSources: [] });
  const paths = errs.map(e => e.path);
  assert.ok(paths.includes('version'));
  assert.ok(paths.includes('dataSources'));
});

// ---------- layout ----------

async function layoutInvoice(def: ReportDef = loadReport('invoice.report.json')) {
  const { invoices, customers } = invoiceRows();
  return layout(def, {
    parameters: { MinAmount: 500, Region: '' },
    memoryData: { invoices, customers },
    reportResolver,
    now: FIXED_NOW,
  });
}

test('invoice layout: record selection drops rows below MinAmount', async () => {
  const r = await layoutInvoice();
  const { invoices } = invoiceRows();
  const expected = invoices.filter(i => (i.Amount as number) >= 500).length;
  assert.equal(r.rowCount, expected);
});

test('invoice layout: one group header and footer per region, sorted', async () => {
  const r = await layoutInvoice();
  const headers = r.bands.filter(b => b.type === 'groupHeader').map(b => b.groupValue);
  assert.deepEqual(headers, ['East', 'North', 'South', 'West']);
  assert.equal(r.bands.filter(b => b.type === 'groupFooter').length, 4);
});

test('subreport rows are sorted by Amount descending (numeric)', async () => {
  const r = await layoutInvoice();
  const header = r.bands.find(b => b.type === 'groupHeader')!;
  const sub = header.items.find(mi => mi.sub)!.sub!;
  const amounts = sub.bands.filter(b => b.type === 'details').map(b => b.ctx.row!.Amount as number);
  assert.ok(amounts.length > 1);
  for (let i = 1; i < amounts.length; i++) assert.ok(amounts[i - 1] >= amounts[i], `row ${i}: ${amounts[i - 1]} < ${amounts[i]}`);
});

test('subreport height is 1:1 — sum of band heights, never scaled', async () => {
  const r = await layoutInvoice();
  const header = r.bands.find(b => b.type === 'groupHeader')!;
  const sub = header.items.find(mi => mi.sub)!.sub!;
  const details = sub.bands.filter(b => b.type === 'details').length;
  assert.equal(subreportHeight(sub), details * 13);
});

test('pagination: pages are numbered and totals are consistent', async () => {
  const r = await layoutInvoice();
  const p = paginate(r);
  assert.ok(p.totalPages >= 2);
  assert.equal(p.pages.length, p.totalPages);
  p.pages.forEach((pg, i) => assert.equal(pg.number, i + 1));
});

test('suppressIfDuplicated hides repeated values and starts afresh at every group header', async () => {
  const rows = [
    { G: 'a', V: 1, N: 'x' }, { G: 'a', V: 1, N: 'y' }, { G: 'a', V: 2, N: 'z' },
    { G: 'b', V: 2, N: 'p' }, { G: 'b', V: 2, N: 'q' }, { G: 'b', V: null, N: 'r' }, { G: 'b', V: undefined, N: 's' },
  ];
  const def = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    groups: [{ field: 'G', header: { height: 10, items: [] } }],
    sections: { details: { height: 12, items: [
      { type: 'field', value: 'V', x: 0, y: 0, width: 40, height: 12, suppressIfDuplicated: true },
      { type: 'field', value: 'N', x: 50, y: 0, width: 40, height: 12 },
    ] } },
  } as unknown as ReportDef;
  const r = await layout(def, { memoryData: { d: rows } });
  const shown = r.bands.filter(b => b.type === 'details').map(b => b.items.map(mi => (mi.item as { value: string }).value).join(','));
  // a: 1 shown, 1 hidden, 2 shown | b (group header resets): 2 shown, 2 hidden, null shown, undefined hidden (null == undefined)
  assert.deepEqual(shown, ['V,N', 'N', 'V,N', 'V,N', 'N', 'V,N', 'N']);
});

test('script hooks: onReportStart seeds a variable, onDetailFormat accumulates it per row, onReportEnd finalizes it', async () => {
  const rows = [{ N: 1 }, { N: 2 }, { N: 3 }, { N: 4 }];
  const def = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    scripts: {
      onReportStart: 'SetVar("RowsSeen", 0); SetVar("Total", 0)',
      onDetailFormat: 'SetVar("RowsSeen", GetVar("RowsSeen") + 1); SetVar("Total", GetVar("Total") + N)',
      onReportEnd: 'SetVar("Summary", GetVar("RowsSeen") + " rows, total " + GetVar("Total"))',
    },
    sections: {
      reportHeader: { height: 10, items: [{ type: 'field', value: 'GetVar("RowsSeen")', x: 0, y: 0, width: 40, height: 10 }] },
      details: { height: 12, items: [{ type: 'field', value: 'GetVar("RowsSeen")', x: 0, y: 0, width: 40, height: 12 }] },
      reportFooter: { height: 12, items: [{ type: 'field', value: 'GetVar("Summary")', x: 0, y: 0, width: 80, height: 12 }] },
    },
  } as unknown as ReportDef;
  const r = await layout(def, { memoryData: { d: rows } });
  const val = (mi: unknown) => { const m = mi as { item: { value: string }; ctx: Record<string, unknown> }; return evaluate(m.item.value, m.ctx); };

  // onReportStart ran before the report header was materialized
  const header = r.bands.find(b => b.type === 'reportHeader')!;
  assert.equal(val(header.items[0]), 0);

  // onDetailFormat ran once per row, in row order, and later rows see earlier rows' updates
  const details = r.bands.filter(b => b.type === 'details');
  assert.deepEqual(details.map(d => val(d.items[0])), [1, 2, 3, 4]);

  // onReportEnd ran after every detail row but before the report footer was materialized
  const footer = r.bands.find(b => b.type === 'reportFooter')!;
  assert.equal(val(footer.items[0]), '4 rows, total 10');
});

test('script hooks: a subreport gets its own isolated variables bag', async () => {
  const sub: ReportDef = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    scripts: { onReportStart: 'SetVar("X", "sub")' },
    sections: { details: { height: 10, items: [{ type: 'field', value: 'GetVar("X")', x: 0, y: 0, width: 40, height: 10 }] } },
  } as unknown as ReportDef;
  const def = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    scripts: { onReportStart: 'SetVar("X", "main")' },
    sections: {
      details: {
        height: 40,
        items: [
          { type: 'field', value: 'GetVar("X")', x: 0, y: 0, width: 40, height: 10 },
          { type: 'subreport', report: sub, x: 0, y: 10, width: 100, height: 30 },
        ],
      },
    },
  } as unknown as ReportDef;
  const r = await layout(def, { memoryData: { d: [{}] } });
  const details = r.bands.filter(b => b.type === 'details')[0];
  assert.equal(evaluate((details.items[0].item as { value: string }).value, details.items[0].ctx), 'main');
  const subResult = details.items[1].sub!;
  const subDetail = subResult.bands.find(b => b.type === 'details')!;
  assert.equal(evaluate((subDetail.items[0].item as { value: string }).value, subDetail.items[0].ctx), 'sub');
});

test('repeatHeader prints the group header again on every page the group continues onto', async () => {
  const rows = Array.from({ length: 120 }, (_, i) => ({ G: i < 70 ? 'a' : 'b', N: i }));
  const def = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 } },
    sections: { details: { height: 14, items: [{ type: 'field', value: 'N', x: 0, y: 0, width: 50, height: 14 }] } },
    groups: [{ field: 'G', name: 'G', repeatHeader: true, header: { height: 16, items: [{ type: 'text', text: 'H', x: 0, y: 0, width: 20, height: 16 }] } }],
  } as unknown as ReportDef;
  const pages = paginate(await layout(def, { memoryData: { d: rows } })).pages;
  assert.ok(pages.length >= 3);
  // group a continues across pages 1-2 (and maybe 3): every page that holds a's rows starts with its header
  assert.equal(pages[0].bands[0].type, 'groupHeader');
  assert.equal(pages[1].bands[0].type, 'groupHeader');
  assert.equal(pages[1].bands[0].groupValue, 'a');
  // page 2 holds the repeated header of a, then b's own header: each group header at most once per page
  for (const p of pages) { const v = p.bands.filter(b => b.type === 'groupHeader').map(b => b.groupValue); assert.equal(new Set(v).size, v.length); }
  assert.deepEqual(pages[1].bands.filter(b => b.type === 'groupHeader').map(b => b.groupValue), ['a', 'b']);
  assert.equal(pages[2].bands[0].groupValue, 'b');
  const off = { ...def, groups: [{ ...def.groups![0], repeatHeader: false }] } as unknown as ReportDef;
  assert.equal(paginate(await layout(off, { memoryData: { d: rows } })).pages[1].bands[0].type, 'details');
});

test('printAtBottom pushes a section to the bottom of its page and ends the page', async () => {
  const rows = [{ N: 1 }, { N: 2 }, { N: 3 }];
  const def = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 } },
    sections: {
      pageFooter: { height: 20, items: [] },
      details: { height: 14, items: [{ type: 'field', value: 'N', x: 0, y: 0, width: 50, height: 14 }] },
      reportFooter: { height: 40, printAtBottom: true, items: [{ type: 'text', text: 'T', x: 0, y: 0, width: 50, height: 40 }] },
    },
  } as unknown as ReportDef;
  const pg = paginate(await layout(def, { memoryData: { d: rows } }));
  assert.equal(pg.pages.length, 1);
  // usable = 842 - 60 - 20 = 762; used = 3*14 + 40 = 82 -> gap 680
  assert.equal(pg.pages[0].gap, 680);
  assert.equal(pg.pages[0].bands.at(-1)!.type, 'reportFooter');
  const plain = { ...def, sections: { ...def.sections, reportFooter: { ...def.sections.reportFooter!, printAtBottom: false } } } as unknown as ReportDef;
  assert.equal(paginate(await layout(plain, { memoryData: { d: rows } })).pages[0].gap, undefined);
});

test('underlay sections take no room and are drawn behind what follows', async () => {
  const def = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 } },
    sections: {
      pageHeader: { height: 700, underlayFollowing: true, items: [{ type: 'text', text: 'WATERMARK', x: 100, y: 300, width: 200, height: 40 }] },
      pageFooter: { height: 20, items: [] },
      details: { height: 14, items: [{ type: 'field', value: 'N', x: 0, y: 0, width: 50, height: 14 }] },
    },
  } as unknown as ReportDef;
  const rows = Array.from({ length: 5 }, (_, i) => ({ N: i }));
  const res = await layout(def, { memoryData: { d: rows } });
  assert.equal(paginate(res).pages.length, 1);
  // a 700pt header that reserved room would leave 762 - 700 = 62pt, i.e. 4 rows, and spill onto page 2
  const plain = { ...def, sections: { ...def.sections, pageHeader: { ...def.sections.pageHeader!, underlayFollowing: false } } } as unknown as ReportDef;
  const plainRes = await layout(plain, { memoryData: { d: rows } });
  assert.equal(paginate(plainRes).pages.length, 2);
  const html = renderHtml(res);
  assert.ok(html.includes('class="rdn-underlay rdn-page-header"') && html.includes('isolation:isolate'));
  assert.ok(!renderHtml(plainRes).includes('rdn-underlay'));
  // a body band: zero height, followed by the next band at its top edge
  const body = { ...def, sections: { pageFooter: def.sections.pageFooter, details: def.sections.details, reportHeader: { height: 30, underlayFollowing: true, items: [{ type: 'text', text: 'U', x: 0, y: 0, width: 50, height: 30 }] } } } as unknown as ReportDef;
  const bres = await layout(body, { memoryData: { d: rows } });
  assert.equal(paginate(bres).pages[0].bands[0].type, 'reportHeader');
  assert.ok(Buffer.from(renderPdf(bres)).toString('latin1').startsWith('%PDF'));
});

test('columns pack consecutive details bands into rows; headers stay full width', async () => {
  const def = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 }, columns: { count: 3, gap: 10 } },
    sections: { details: { height: 100, items: [{ type: 'field', value: 'N', x: 0, y: 0, width: 50, height: 14 }] } },
    groups: [{ field: 'G', name: 'G', header: { height: 16, items: [] } }],
  } as unknown as ReportDef;
  const rows = [...[1, 2, 3, 4].map(N => ({ G: 'a', N })), ...[5, 6].map(N => ({ G: 'b', N }))];
  const res = await layout(def, { memoryData: { d: rows } });
  const pg = paginate(res);
  assert.equal(pg.pages.length, 1);
  // header(1) + 3 + 1 details, header(1) + 2 details
  assert.deepEqual(pg.pages[0].units, [[1], [1, 1, 1], [1], [1], [1, 1]]);
  const cs = columnSpec(def, 595 - 60);
  assert.equal(cs.width, (535 - 20) / 3);
  const html = renderHtml(res);
  assert.equal((html.match(/class="rdn-row"/g) ?? []).length, 3);
  // 5 rows of height... two column rows of 100 each use 3 rows * 100; a page holds many; check height math with many rows
  const many = await layout(def, { memoryData: { d: Array.from({ length: 31 }, (_, N) => ({ G: 'a', N })) } });
  const pm = paginate(many);
  // usable 782 -> header 16 + 7 rows (700) = 716; 8th row (800) does not fit
  assert.equal(pm.pages[0].units!.flat().reduce((a, b) => a + b, 0), pm.pages[0].bands.length);
  assert.equal(pm.pages[0].bands.length, 1 + 7 * 3);
  const flat = paginate(await layout({ ...def, pageSetup: { ...def.pageSetup, columns: undefined } } as unknown as ReportDef, { memoryData: { d: rows } }));
  assert.equal(flat.pages[0].units, undefined);
});

test('resetPageNumber restarts PageNum/TotalPages for each group instance', async () => {
  const def = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 } },
    sections: { details: { height: 14, items: [{ type: 'field', value: 'N', x: 0, y: 0, width: 50, height: 14 }] } },
    groups: [{ field: 'G', name: 'G', resetPageNumber: true, header: { height: 16, items: [] } }],
  } as unknown as ReportDef;
  const rows = [...Array.from({ length: 100 }, (_, N) => ({ G: 'a', N })), ...Array.from({ length: 5 }, (_, N) => ({ G: 'b', N }))];
  const pg = paginate(await layout(def, { memoryData: { d: rows } }));
  // usable 782 -> 54 rows per page: group a = 2 pages, group b starts a new page
  assert.equal(pg.pages.length, 3);
  assert.deepEqual(pg.pages.map(p => [p.pageNum, p.pageTotal]), [[1, 2], [2, 2], [1, 1]]);
  assert.equal(pg.totalPages, 3);
  const off = { ...def, groups: [{ ...def.groups![0], resetPageNumber: undefined }] } as unknown as ReportDef;
  assert.deepEqual(paginate(await layout(off, { memoryData: { d: rows } })).pages.map(p => [p.pageNum, p.pageTotal]), [[1, 2], [2, 2]]);
});

test('bookmarks give HTML ids, PDF named destinations and a nested outline', async () => {
  const def = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    sections: { details: { height: 20, bookmark: 'row {N}', items: [{ type: 'text', text: 'go', x: 0, y: 0, width: 40, height: 12, link: '#East' }] } },
    groups: [{ field: 'G', name: 'G', header: { height: 16, bookmark: '{Groups.G}', newPageBefore: true, items: [] } }],
  } as unknown as ReportDef;
  const res = await layout(def, { memoryData: { d: [{ G: 'East', N: 1 }, { G: 'West', N: 2 }] } });
  const html = renderHtml(res);
  assert.ok(html.includes('id="rdn-bm-East"') && html.includes('id="rdn-bm-row%201"') && html.includes('href="#rdn-bm-East"'));
  const pdf = Buffer.from(renderPdf(res)).toString('latin1');
  assert.ok(pdf.includes('/Type /Outlines') && pdf.includes('/PageMode /UseOutlines'));
  assert.ok(pdf.includes('(East) [') && pdf.includes('/Dest (East)'));
  // East/West are top level, the row bookmarks are their children
  assert.ok(pdf.includes('/Count 4'));
  assert.ok(!Buffer.from(renderPdf(await layout({ ...def, sections: { details: { height: 20, items: [] } }, groups: undefined } as unknown as ReportDef, { memoryData: { d: [{ N: 1 }] } }))).toString('latin1').includes('/Outlines'));
});

test('item links become HTML anchors and PDF link annotations', async () => {
  const def = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    sections: { details: { height: 20, items: [{ type: 'field', value: 'N', x: 0, y: 0, width: 80, height: 14, link: 'https://x.test/{N}/a b' }] } },
  } as unknown as ReportDef;
  const res = await layout(def, { memoryData: { d: [{ N: 'ä' }, { N: 2 }] } });
  const html = renderHtml(res);
  assert.equal((html.match(/<a href=/g) ?? []).length, 2);
  assert.ok(html.includes('href="https://x.test/ä/a b"'));
  const pdf = Buffer.from(renderPdf(res)).toString('latin1');
  assert.equal((pdf.match(/\/Subtype \/Link/g) ?? []).length, 2);
  assert.ok(pdf.includes('/URI (https://x.test/%C3%A4/a%20b)'));
  const plain = renderPdf(await layout({ ...def, sections: { details: { height: 20, items: [] } } } as unknown as ReportDef, { memoryData: { d: [{ N: 1 }] } }));
  assert.ok(!Buffer.from(plain).toString('latin1').includes('/Annots'));
});

test('running totals accumulate in print order and reset on group or condition', async () => {
  const rows = [['a', 'p', 10], ['a', 'q', 20], ['b', 'p', 5], ['b', 'p', 7], ['b', 'q', 200]].map(([G, I, A]) => ({ G, I, A }));
  const res = await layout({
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    runningTotals: [
      { name: 'run', value: 'A' }, { name: 'grp', value: 'A', resetGroup: 'G' }, { name: 'n', value: 'A', op: 'count', when: 'A > 6' },
      { name: 'lo', value: 'A', op: 'min', resetWhen: 'A > 100' }, { name: 'd', value: 'I', op: 'distinctcount' },
    ],
    sections: { details: { height: 10, items: [] } },
    groups: [{ field: 'G', name: 'G', header: { height: 10, items: [] }, footer: { height: 10, items: [] } }],
  } as unknown as ReportDef, { memoryData: { d: rows } });
  const at = (type: string) => res.bands.filter(b => b.type === type).map(b => b.ctx.running);
  assert.deepEqual(at('details').map(r => [r!.run, r!.grp, r!.n, r!.lo, r!.d]), [[10, 10, 1, 10, 1], [30, 30, 2, 10, 2], [35, 5, 2, 5, 2], [42, 12, 3, 5, 2], [242, 212, 4, 200, 2]]);
  assert.deepEqual(at('groupHeader').map(r => r!.grp), [0, 0]);
  assert.deepEqual(at('groupFooter').map(r => r!.grp), [30, 212]);
  // the built-in running aggregates are cumulative within their scope as well
  const rs = (await layout({
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    sections: { details: { height: 10, items: [] } },
  } as unknown as ReportDef, { memoryData: { d: rows } }));
  const { evaluate } = await import('../src/expression.ts');
  assert.deepEqual(rs.bands.map(b => evaluate('RunningSum(A)', b.ctx)), [10, 30, 35, 42, 242]);
  assert.deepEqual(rs.bands.map(b => evaluate('RunningCount()', b.ctx)), [1, 2, 3, 4, 5]);
  assert.equal(evaluate('RunningAvg(A)', rs.bands[1].ctx), 15);
});

test('groups can be selected, sorted by an aggregate and cut to the top N', async () => {
  const rows = [['E', 10], ['W', 300], ['E', 25], ['N', 5], ['W', 120], ['S', 40]].map(([R, A]) => ({ R, A }));
  const run = async (g: Record<string, unknown>, footerExpr = 'Sum(A)') => {
    const r = await layout({
      version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
      sections: { details: { height: 10, items: [] }, reportFooter: { height: 10, items: [{ type: 'text', value: '{' + footerExpr + '}', x: 0, y: 0, width: 80, height: 10 }] } },
      groups: [{ field: 'R', name: 'G', header: { height: 10, items: [] }, ...g }],
    } as unknown as ReportDef, { memoryData: { d: rows } });
    return { groups: r.bands.filter(b => b.type === 'groupHeader').map(b => b.groupValue), total: r.bands.find(b => b.type === 'reportFooter')!.items[0] };
  };
  assert.deepEqual((await run({ sortBy: { aggregate: 'Sum(A)', direction: 'desc' } })).groups, ['W', 'S', 'E', 'N']);
  assert.deepEqual((await run({ sortBy: { aggregate: 'Sum(A)' } })).groups, ['N', 'E', 'S', 'W']);
  const sel = await run({ having: 'Sum(A) >= 40' });
  assert.deepEqual(sel.groups, ['W', 'S']);
  // report totals cover the selected groups only
  assert.equal(((sel.total as unknown as { ctx: { rows: { A: number }[] } }).ctx.rows).reduce((a, r) => a + r.A, 0), 460);
  assert.deepEqual((await run({ topN: { n: 2, aggregate: 'Sum(A)' } })).groups, ['W', 'S']);
  assert.deepEqual((await run({ topN: { n: 1, aggregate: 'Sum(A)', otherLabel: 'Rest' } })).groups, ['W', 'Rest']);
  assert.deepEqual((await run({ topN: { n: 2, aggregate: 'Sum(A)' }, sortBy: { aggregate: 'Sum(A)' } })).groups, ['S', 'W']);
});

test('group intervals bucket dates, numbers and text', async () => {
  const mk = (interval: unknown, field: string, rows: Record<string, unknown>[]) => layout({
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    sections: { details: { height: 10, items: [] } },
    groups: [{ field, name: 'G', interval, header: { height: 10, items: [] } }],
  } as unknown as ReportDef, { memoryData: { d: rows } });
  const vals = (r: Awaited<ReturnType<typeof layout>>) => r.bands.filter(b => b.type === 'groupHeader').map(b => b.groupValue instanceof Date ? b.groupValue.toISOString().slice(0, 10) : b.groupValue);
  assert.deepEqual(vals(await mk({ unit: 'month' }, 'D', [{ D: '2026-01-31' }, { D: '2026-02-01' }, { D: '2026-01-02T10:00:00Z' }])), ['2026-01-01', '2026-02-01']);
  assert.deepEqual(vals(await mk({ unit: 'week' }, 'D', [{ D: '2026-01-04' }, { D: '2026-01-05' }, { D: '2026-01-11' }])), ['2025-12-29', '2026-01-05']);
  assert.deepEqual(vals(await mk({ unit: 'quarter' }, 'D', [{ D: '2026-05-01' }, { D: '2026-06-30' }, { D: '2026-07-01' }])), ['2026-04-01', '2026-07-01']);
  assert.deepEqual(vals(await mk({ size: 100 }, 'N', [{ N: 5 }, { N: 99.9 }, { N: 100 }, { N: -1 }])), [0, 100, -100]);
  assert.deepEqual(vals(await mk({ chars: 1 }, 'S', [{ S: 'apple' }, { S: 'Avocado' }, { S: 'beet' }])), ['A', 'B']);
});

test('column direction down fills each column to the page height before the next', async () => {
  const def = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 }, columns: { count: 3, gap: 10, direction: 'down' } },
    sections: { details: { height: 100, items: [{ type: 'field', value: 'N', x: 0, y: 0, width: 50, height: 14 }] } },
  } as unknown as ReportDef;
  const mk = (n: number) => ({ d: Array.from({ length: n }, (_, N) => ({ N })) });
  // usable 782 -> 7 bands of 100 per column
  assert.deepEqual(paginate(await layout(def, { memoryData: mk(20) })).pages.map(p => p.units), [[[7, 7, 6]]]);
  assert.deepEqual(paginate(await layout(def, { memoryData: mk(50) })).pages.map(p => p.units), [[[7, 7, 7]], [[7, 7, 7]], [[7, 1]]]);
  assert.deepEqual(paginate(await layout(def, { memoryData: mk(3) })).pages.map(p => p.units), [[[3]]]);
});

test('culture: locale numbers and dates, currency and time zone', async () => {
  const { evaluate } = await import('../src/index.ts');
  const ctx = (culture: unknown, now = '2026-12-01T20:30:00Z') => ({ rows: [], variables: { __culture: culture, __now: new Date(now) } }) as any;
  const dhaka = ctx({ locale: 'bn', currency: 'BDT', timeZone: 'Asia/Dhaka' });
  assert.equal(evaluate('FormatCurrency(1234567.5)', dhaka), '৳১২,৩৪,৫৬৭.৫০');
  assert.equal(evaluate('FormatDate(Now(), "yyyy-MM-dd HH:mm", "en")', dhaka), '2026-12-02 02:30');
  assert.equal(evaluate('FormatNumber(1234567.891, "#,##0.00", "en-IN")', ctx(undefined)), '12,34,567.89');
  assert.equal(evaluate('FormatNumber(1234567.5, "#,##0.00", "de")', ctx(undefined)), '1.234.567,50');
  assert.equal(evaluate('FormatDate("2026-03-05", "dddd d MMMM yyyy", "fr")', ctx(undefined)), 'jeudi 5 mars 2026');
  assert.equal(evaluate('FormatDate("2026-03-05", "dd/MM/yyyy")', ctx(undefined)), '05/03/2026');   // date-only is never shifted
  // daylight saving edges
  const f = (d: string, z: string) => evaluate(`FormatDate(ToTimeZone("${d}", "${z}"), "HH:mm")`, ctx(undefined));
  assert.equal(f('2026-03-08T06:59:00Z', 'America/New_York'), '01:59');
  assert.equal(f('2026-03-08T07:00:00Z', 'America/New_York'), '03:00');
  assert.equal(f('2026-07-15T12:00:00Z', 'Europe/London'), '13:00');
  assert.equal(f('2026-01-15T12:00:00Z', 'UTC+5:30'), '17:30');
  assert.equal(f('2026-01-15T12:00:00Z', 'Nope/Zone'), 'Invalid Date');
});

test('culture on the report reaches field formats and Now()', async () => {
  const def = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    culture: { locale: 'en-IN', currency: 'INR', timeZone: 'Asia/Kolkata' },
    sections: { details: { height: 12, items: [
      { type: 'field', value: 'N', x: 0, y: 0, width: 80, height: 12, style: { format: '#,##0.00' } },
      { type: 'field', value: 'FormatCurrency(N)', x: 90, y: 0, width: 80, height: 12 },
      { type: 'field', value: 'FormatDate(Now(), "HH:mm")', x: 180, y: 0, width: 40, height: 12 },
    ] } },
  } as unknown as ReportDef;
  const r = await layout(def, { memoryData: { d: [{ N: 1234567.5 }] }, now: new Date(Date.UTC(2026, 10, 19, 12, 0, 0)) });
  const texts = r.bands.filter(b => b.type === 'details')[0].items.map(mi => fieldDisplayText(mi.item as any, mi.ctx, mergedStyle(mi.item, mi.ctx)));
  assert.deepEqual(texts, ['12,34,567.50', '₹12,34,567.50', '17:30']);
});

test('scatter and histogram charts draw data instead of a placeholder', async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ X: i, Y: i * i }));
  const ctx = { rows } as any;
  const base = { type: 'chart', x: 0, y: 0, width: 200, height: 120, categoryField: 'X', valueExpression: 'Sum(Y)' } as any;
  const sc = chartSvg({ ...base, chartType: 'scatter' }, ctx, { width: 200, height: 120 });
  assert.equal((sc.match(/<circle/g) ?? []).length, 10);
  const hi = chartSvg({ ...base, chartType: 'histogram' }, ctx, { width: 200, height: 120 });
  assert.equal((hi.match(/<rect/g) ?? []).length, 5);          // 10 values -> 1 + ceil(log2 10) = 5 bins
  assert.ok(!sc.includes('roadmap') && !hi.includes('roadmap'));
});

test('page variants: first and even headers/footers reserve their own room', async () => {
  const mk = (extra: Record<string, unknown>) => ({
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    pageSetup: { size: 'A4', margins: { top: 30, right: 30, bottom: 30, left: 30 } },
    sections: { pageHeader: { height: 20, items: [] }, details: { height: 16, items: [{ type: 'field', value: 'N', x: 0, y: 0, width: 50, height: 16 }] }, ...extra },
  }) as unknown as ReportDef;
  const rows = Array.from({ length: 200 }, (_, i) => ({ N: i }));
  const run = async (d: ReportDef) => paginate(await layout(d, { memoryData: { d: rows } })).pages;
  const plain = await run(mk({}));
  const v = await run(mk({ firstPageHeader: { height: 100, items: [] }, evenPageHeader: { height: 50, items: [] } }));
  const heights = v.map(p => p.pageHeader!.section.height);
  assert.deepEqual(heights.slice(0, 4), [100, 50, 20, 50]);
  // the tall letterhead takes room from page 1 only
  const rowsOn = (ps: typeof plain, i: number) => ps[i]!.bands.filter(b => b.type === 'details').length;
  assert.equal(rowsOn(plain, 0) - rowsOn(v, 0), Math.ceil(80 / 16));
  assert.equal(rowsOn(plain, 2), rowsOn(v, 2));
  // a variant without its own definition falls back to the plain section; an empty one prints nothing
  const f = await run(mk({ firstPageFooter: { height: 0, items: [] } }));
  assert.equal(f[0]!.pageFooter?.section.height, 0);
  assert.equal(f[1]!.pageFooter, undefined);
});

// ---------- security hardening (step 63) ----------

test('hostile expressions fail cleanly instead of overflowing the stack', () => {
  assert.equal(evaluate('('.repeat(90) + '1' + ')'.repeat(90), {}), 1);
  assert.throws(() => evaluate('('.repeat(150) + '1' + ')'.repeat(150), {}));
  assert.throws(() => evaluate('-'.repeat(250) + '1', {}));
  assert.throws(() => evaluate(Array(600).fill('1').join('+'), {}));
  assert.equal(evaluate(Array(400).fill('1').join('+'), {}), 400);
  assert.throws(() => evaluate('1'.repeat(MAX_EXPRESSION_LENGTH + 1), {}));
});

test('Replace cannot be used to exhaust memory', () => {
  let e = '"a"';
  for (let i = 0; i < 8; i++) e = `Replace(${e},"a","aaaaaaaaaa")`;
  assert.throws(() => evaluate(`Len(${e})`, {}));
  assert.equal(evaluate('Replace("a-b-c","-","+")', {}), 'a+b+c');
});

test('link allowlist drops script-capable URLs and keeps safe ones', () => {
  for (const bad of ['javascript:alert(1)', ' JaVa\tScRiPt:alert(1)', 'java\nscript:x', 'data:text/html,<b>', 'vbscript:x', 'file:///etc/passwd'])
    assert.equal(safeLink(bad), '', bad);
  for (const ok of ['https://x.test/a', 'http://x.test', 'mailto:a@b.c', 'tel:+8801', '#East', 'page.html', '/rel/path'])
    assert.equal(safeLink(ok), ok);
});

test('hostile link and style values never reach the output', async () => {
  const def = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    sections: { details: { height: 20, items: [{ type: 'text', text: 'x', x: 0, y: 0, width: 80, height: 14,
      link: 'javascript:alert(1)',
      style: { color: 'red;background:url(http://evil/x)', fontFamily: 'a"};</style><script>alert(1)</script>' } }] } },
  } as unknown as ReportDef;
  const html = renderHtml(await layout(def, { memoryData: { d: [{ N: 1 }] } }));
  assert.ok(!/javascript:/i.test(html));
  assert.ok(!html.includes('url('));
  assert.ok(!html.includes('<script'));
  const pdf = Buffer.from(renderPdf(await layout(def, { memoryData: { d: [{ N: 1 }] } }))).toString('latin1');
  assert.ok(!/javascript:/i.test(pdf));
});

test('maxRows limits the data source size', async () => {
  const def = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    sections: { details: { height: 10, items: [] } },
  } as unknown as ReportDef;
  const rows = [{ N: 1 }, { N: 2 }, { N: 3 }];
  await assert.rejects(layout(def, { memoryData: { d: rows }, maxRows: 2 }), /limit is 2/);
  await layout(def, { memoryData: { d: rows }, maxRows: 3 });
});

// ---------- drill-through (step 64) ----------

test('drill-through builds an encoded, sorted query link and link wins over drill', () => {
  const ctx = { row: { C: 'A & B', Id: 7 } };
  assert.equal(drillHref({ report: 'orders', parameters: { Year: '2026', C: '{C}' } }, ctx), '?report=orders&C=A%20%26%20B&Year=2026');
  assert.equal(drillHref({ report: 'Order Detail', base: '/v/{report}?x=1', parameters: { Id: '{Id}' } }, ctx), '/v/Order%20Detail?x=1&Id=7');
  assert.equal(drillHref({ report: 'r', base: '/v/{report}' }, ctx), '/v/r');
  assert.equal(itemLink({ drill: { report: 'x', base: 'javascript:alert(1)' } }, ctx), '');
  assert.equal(itemLink({ link: 'https://a.test', drill: { report: 'x' } }, ctx), 'https://a.test');
});

// ---------- toggle visibility (step 65) ----------

test('a switch item collapses its target: CSS toggle in HTML, initial state in PDF', async () => {
  const def = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }],
    sections: { details: { height: 20, items: [
      { type: 'text', text: 'SWITCH', x: 0, y: 0, width: 50, height: 12, toggle: { target: 'n' } },
      { type: 'text', text: 'SECRET', x: 60, y: 0, width: 50, height: 12, id: 'n' },
      { type: 'text', text: 'SHOWN', x: 120, y: 0, width: 50, height: 12 },
    ] } },
  } as unknown as ReportDef;
  const res = await layout(def, { memoryData: { d: [{ N: 1 }] } });
  const html = renderHtml(res);
  assert.ok(html.includes('class="rdn-tgc" data-i="0" style="display:none"'));
  assert.ok(html.includes('.rdn-tgc[data-i="0"]:not(:checked)'));
  const pdf = Buffer.from(renderPdf(res)).toString('latin1');
  assert.ok(pdf.includes('SWITCH') && pdf.includes('SHOWN') && !pdf.includes('SECRET'));
  const open = renderHtml(await layout({ ...def, sections: { details: { height: 20, items: [{ ...def.sections.details!.items[0]!, toggle: { target: 'n', startHidden: false } }, def.sections.details!.items[1]!] } } } as unknown as ReportDef, { memoryData: { d: [{ N: 1 }] } }));
  assert.ok(open.includes('data-i="0" checked'));
});

// ---------- dynamic parameters (step 66) ----------

const cascadeDef = {
  version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }, { name: 'countries', type: 'memory' }, { name: 'cities', type: 'memory' }],
  parameters: [
    { name: 'Country', type: 'string', dynamicValues: { source: 'countries', labelField: 'Name', valueField: 'Code' } },
    { name: 'City', type: 'string', dynamicValues: { source: 'cities', labelField: 'Name', valueField: 'Id', dependsOn: ['Country=CountryCode'] } },
    { name: 'Kind', type: 'string', values: [{ label: 'One', value: 1 }] },
  ],
  sections: { details: { height: 10, items: [] } },
} as unknown as ReportDef;
const cascadeData = {
  countries: [{ Code: 'BD', Name: 'Bangladesh' }, { Code: 'GB', Name: 'United Kingdom' }, { Code: 'BD', Name: 'Bangladesh' }],
  cities: [{ Id: 1, Name: 'Dhaka', CountryCode: 'BD' }, { Id: 2, Name: 'Chittagong', CountryCode: 'BD' }, { Id: 3, Name: 'London', CountryCode: 'GB' }],
};

test('query-backed and cascading parameters list their values', async () => {
  const opts = (parameters: Record<string, unknown>) => parameterOptions(cascadeDef, 'City', { parameters, memoryData: cascadeData });
  assert.deepEqual(await parameterOptions(cascadeDef, 'Country', { memoryData: cascadeData }), [{ label: 'Bangladesh', value: 'BD' }, { label: 'United Kingdom', value: 'GB' }]);
  assert.deepEqual(await opts({}), []);
  assert.deepEqual(await opts({ Country: 'BD' }), [{ label: 'Dhaka', value: 1 }, { label: 'Chittagong', value: 2 }]);
  assert.deepEqual(await opts({ Country: 'GB' }), [{ label: 'London', value: 3 }]);
  assert.deepEqual(await parameterOptions(cascadeDef, 'Kind'), [{ label: 'One', value: 1 }]);
  await assert.rejects(parameterOptions(cascadeDef, 'Nope'), /not defined/);
});

// ---------- template gallery (step 67) ----------

test('every shipped template validates and renders to HTML and PDF with its own sample rows', async () => {
  const dir = new URL('../../../templates/', import.meta.url);
  const index = JSON.parse(readFileSync(new URL('index.json', dir), 'utf8')) as { id: string; file: string; name: string; description: string }[];
  assert.deepEqual(index.map((t) => t.id), ['invoice', 'receipt', 'payslip', 'certificate', 'id-card']);
  for (const t of index) {
    const def = JSON.parse(readFileSync(new URL(t.file, dir), 'utf8')) as ReportDef;
    assert.deepEqual(validateReport(def), [], t.id);
    assert.ok(t.name && t.description);
    const res = await layout(def, { now: FIXED_NOW });
    assert.ok(res.rowCount > 0, `${t.id} has sample rows`);
    assert.ok(renderHtml(res).includes('<div class="rdn-page"'), t.id);
    assert.ok(Buffer.from(renderPdf(res)).toString('latin1').startsWith('%PDF'), t.id);
  }
});

// ---------- gantt and sankey charts (step 68) ----------

const flowRows = [
  { T: 'A', S: 10, E: 20, Src: 'Ads', Dst: 'Site', V: 5 }, { T: 'B', S: 15, E: 40, Src: 'Site', Dst: 'Cart', V: 3 },
  { T: 'C', S: 30, E: 35, Src: 'Ads', Dst: 'Site', V: 2 }, { T: 'D', S: 0, E: 0, Src: 'X', Dst: 'X', V: 9 },
];
const chartAt = (extra: object) => ({ type: 'chart', x: 0, y: 0, width: 300, height: 150, categoryField: 'T', valueExpression: 'Sum(S)', ...extra }) as never;

test('gantt draws one bar per task between its start and end', () => {
  const svg = chartSvg(chartAt({ chartType: 'gantt', endExpression: 'Sum(E)' }), { rows: flowRows } as never, { width: 300, height: 150 });
  assert.equal((svg.match(/<rect /g) ?? []).length, 4);
  assert.ok(svg.includes('>A</text>') && svg.includes('>D</text>'));
  const dates = chartSvg(chartAt({ chartType: 'gantt', valueExpression: 'Sum(D0)', endExpression: 'Sum(D1)' }),
    { rows: [{ T: 'A', D0: Date.UTC(2026, 0, 1), D1: Date.UTC(2026, 0, 9) }] } as never, { width: 300, height: 150 });
  assert.ok(dates.includes('2026-01-01') && dates.includes('2026-01-09'));
});

test('sankey merges repeated flows, skips self-loops and non-positive values, and survives cycles', () => {
  const opts = { width: 300, height: 150 };
  const svg = chartSvg(chartAt({ chartType: 'sankey', categoryField: 'Src', targetField: 'Dst', valueExpression: 'V' }), { rows: flowRows } as never, opts);
  assert.equal((svg.match(/<path /g) ?? []).length, 2); // Ads->Site (merged) and Site->Cart; X->X skipped
  assert.equal((svg.match(/<rect /g) ?? []).length, 3);
  const cyc = chartSvg(chartAt({ chartType: 'sankey', categoryField: 'Src', targetField: 'Dst', valueExpression: 'V' }),
    { rows: [{ Src: 'a', Dst: 'b', V: 1 }, { Src: 'b', Dst: 'a', V: 1 }] } as never, opts);
  assert.equal((cyc.match(/<path /g) ?? []).length, 2);
  const none = chartSvg(chartAt({ chartType: 'sankey', categoryField: 'Src', targetField: 'Dst', valueExpression: 'V' }), { rows: [] } as never, opts);
  assert.ok(!none.includes('<path'));
});
