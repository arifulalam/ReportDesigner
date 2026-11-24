import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ReportEngine, ReportError, featuresUsed, nativeVersion } from '../src/index.js';

const fx = f => readFileSync(new URL(`../../fixtures/${f}`, import.meta.url));
const invoice = JSON.parse(fx('invoice-request.json'));
const sql = JSON.parse(fx('sql-request.json'));

test('invoice HTML is byte-identical to the golden file', () => {
  const e = new ReportEngine();
  assert.equal(e.renderHtml(invoice), fx('invoice.golden.html').toString('utf8'));
  e.close();
});

test('invoice PDF is byte-identical to the golden file', () => {
  const e = new ReportEngine();
  assert.ok(e.renderPdf(invoice).equals(fx('invoice.golden.pdf')));
  e.close();
});

test('sql data source callback receives definition and defaulted parameters', () => {
  const seen = [];
  const e = new ReportEngine({ dataSource: (ds, params) => { seen.push({ ds, params }); return [{ Name: 'Ada' }, { Name: 'Grace' }]; } });
  const html = e.renderHtml(sql);
  assert.match(html, /Ada/); assert.match(html, /Grace/);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].ds.connection, 'main');
  assert.equal(seen[0].params.Region, 'EU');
  e.close();
});

test('callback errors surface as ReportError with the message', () => {
  const e = new ReportEngine({ dataSource: () => { throw new Error('database offline'); } });
  assert.throws(() => e.renderHtml(sql), err => err instanceof ReportError && /database offline/.test(err.message));
  e.close();
});

test('missing callback, bad request and closed engine are clear errors', () => {
  const e = new ReportEngine();
  assert.throws(() => e.renderHtml(sql), /host provider/);
  assert.throws(() => e.renderHtml({ report: {} }), ReportError);
  e.close();
  assert.throws(() => e.renderHtml(sql), /closed/);
});

test('featuresUsed and nativeVersion', () => {
  assert.ok(featuresUsed(invoice.report).used.length > 3);
  assert.match(nativeVersion(), /^\d+\.\d+\.\d+/);
});

test('Excel and Word export produce Office packages', () => {
  const e = new ReportEngine();
  const xlsx = e.renderXlsx(invoice), docx = e.renderDocx(invoice);
  assert.equal(xlsx.subarray(0, 2).toString(), 'PK');
  assert.ok(xlsx.includes('xl/worksheets/sheet1.xml'));
  assert.equal(docx.subarray(0, 2).toString(), 'PK');
  assert.ok(docx.includes('word/document.xml'));
  e.close();
});

test('many renders do not leak or crash', () => {
  const e = new ReportEngine();
  for (let i = 0; i < 200; i++) e.renderHtml(invoice);
  e.close();
});
