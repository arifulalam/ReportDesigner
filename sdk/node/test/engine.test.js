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

test('CSV export is text with a byte-order mark', () => {
  const e = new ReportEngine();
  const csv = e.renderCsv(invoice);
  assert.equal(typeof csv, 'string');
  assert.ok(csv.startsWith('\ufeff') && csv.includes('\r\n'));
  e.close();
});

test('ESC/POS export starts with init and ends with a cut', () => {
  const e = new ReportEngine();
  const b = e.renderEscpos(invoice);
  assert.ok(Buffer.isBuffer(b));
  assert.deepEqual([...b.subarray(0, 5)], [0x1b, 0x40, 0x1b, 0x74, 19]);
  assert.deepEqual([...b.subarray(b.length - 4)], [0x1d, 0x56, 66, 0]);
  e.close();
});

test('cascading parameter options', () => {
  const e = new ReportEngine();
  const report = {
    version: '1.0', dataSource: 'd', dataSources: [{ name: 'd', type: 'memory' }, { name: 'cities', type: 'memory' }],
    parameters: [{ name: 'City', type: 'string', dynamicValues: { source: 'cities', labelField: 'Name', valueField: 'Id', dependsOn: ['Country=CountryCode'] } }],
    sections: { details: { height: 10, items: [] } },
  };
  const data = { cities: [{ Id: 1, Name: 'Dhaka', CountryCode: 'BD' }, { Id: 3, Name: 'London', CountryCode: 'GB' }] };
  assert.deepEqual(e.parameterOptions({ report, data }, 'City'), []);
  assert.deepEqual(e.parameterOptions({ report, data, parameters: { Country: 'BD' } }, 'City'), [{ label: 'Dhaka', value: 1 }]);
  assert.throws(() => e.parameterOptions({ report, data }, 'Nope'), /not defined/);
  e.close();
});

test('many renders do not leak or crash', () => {
  const e = new ReportEngine();
  for (let i = 0; i < 200; i++) e.renderHtml(invoice);
  e.close();
});

import { DatabaseSync } from 'node:sqlite';
import { sqlProvider, bindNamed } from '../src/index.js';

test('bindNamed skips strings, identifiers, comments and @@vars', () => {
  const r = bindNamed("select '@no', \"@no\", [@no], @@ROWCOUNT, @A, @b_2 -- @c\n from t /* @d */ where x=@A");
  assert.deepEqual(r.names, ['A', 'b_2', 'A']);
  assert.equal(r.text, "select '@no', \"@no\", [@no], @@ROWCOUNT, ?, ? -- @c\n from t /* @d */ where x=?");
});

test('sqlProvider runs SQLite queries with bound report parameters', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("create table t(Name text, r text, n integer); insert into t values ('Ada','EU',9007199254740993),('Grace','US',2),('Linus','EU',3)");
  const e = new ReportEngine({ dataSource: sqlProvider({ main: db }) });
  const html = e.renderHtml(sql);
  assert.match(html, /Ada/); assert.match(html, /Linus/); assert.doesNotMatch(html, /Grace/);
  assert.match(e.renderHtml({ ...sql, parameters: { Region: 'US' } }), /Grace/);
});

test('sqlProvider errors are clear', () => {
  const db = new DatabaseSync(':memory:');
  const p = sqlProvider({ a: db });
  assert.throws(() => p({ name: 'q', type: 'sql', connection: 'zzz', query: 'select 1' }, {}), /"zzz" is not registered.*a/);
  assert.throws(() => p({ name: 'q', type: 'rest' }, {}), /only "sql"/);
  const f = sqlProvider({ x: (text, values, names) => [{ text, values, names, big: 5n }] });
  const rows = f({ name: 'q', type: 'sql', query: 'select @A' }, { A: true });
  assert.deepEqual(rows[0].values, [1]); assert.equal(rows[0].big, 5);
});
