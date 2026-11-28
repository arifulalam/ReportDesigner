import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluate, layout, compareValues, validateReport, subreportHeight, paginate,
  type ReportDef,
} from '../src/index.ts';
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
