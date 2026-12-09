import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ReportEngine, ReportError, featuresUsed, nativeVersion } from '../src/index.js';

const fx = f => readFileSync(new URL(`../../fixtures/${f}`, import.meta.url));
const invoice = JSON.parse(fx('invoice-request.json'));
const sql = JSON.parse(fx('sql-request.json'));
const rest = JSON.parse(fx('rest-request.json'));
const gql = JSON.parse(fx('graphql-request.json'));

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

import { Worker } from 'node:worker_threads';
import { restProvider } from '../src/index.js';

// the restProvider test calls block this (main) thread synchronously (that's the point: the engine's
// dataSource callback is synchronous), so the mock server must run on its own thread with its own event
// loop, or the main thread blocking on its own request would deadlock against itself
function withServer(handle) {
  const workerCode = `
    const { createServer } = require('node:http');
    const { parentPort } = require('node:worker_threads');
    const handle = ${handle.toString()};
    const server = createServer((req, res) => {
      const { status, body } = handle(req.url);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(body);
    });
    server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
  `;
  const worker = new Worker(workerCode, { eval: true });
  return new Promise((resolve) => worker.once('message', (port) => resolve({ server: worker, url: `http://127.0.0.1:${port}/` })));
}

test('restProvider binds report parameters into the URL', async () => {
  const { server, url } = await withServer((u) => u.includes('region=EU')
    ? { status: 200, body: '[{"Name":"Ada"},{"Name":"Linus"}]' }
    : u.includes('region=US') ? { status: 200, body: '[{"Name":"Grace"}]' } : { status: 200, body: '[]' });
  try {
    const e = new ReportEngine({ dataSource: restProvider({ main: url }) });
    const html = e.renderHtml(rest);
    assert.match(html, /Ada/); assert.match(html, /Linus/); assert.doesNotMatch(html, /Grace/);
    assert.match(e.renderHtml({ ...rest, parameters: { Region: 'US' } }), /Grace/);
  } finally { await server.terminate(); }
});

test('restProvider unwraps a single array property and reports HTTP errors', async () => {
  const { server, url } = await withServer(() => ({ status: 200, body: '{"data":[{"Name":"Ada"}]}' }));
  try {
    const e = new ReportEngine({ dataSource: restProvider({ main: url }) });
    assert.match(e.renderHtml(rest), /Ada/);
  } finally { await server.terminate(); }
});

test('restProvider errors are clear', async () => {
  const { server, url } = await withServer(() => ({ status: 500, body: 'oops' }));
  try {
    const p = restProvider({ a: url });
    assert.throws(() => p({ name: 'q', type: 'rest', connection: 'zzz', query: 'x' }, {}), /"zzz" is not registered.*a/);
    assert.throws(() => p({ name: 'q', type: 'sql' }, {}), /only "rest"/);
    assert.throws(() => p({ name: 'q', type: 'rest', query: 'x' }, {}), /HTTP 500/);
  } finally { await server.terminate(); }
});

test('restProvider supports a custom synchronous fetch function', () => {
  const p = restProvider({ x: (url, params) => [{ url, region: params.Region }] });
  const rows = p({ name: 'q', type: 'rest', query: 'people?r=@Region' }, { Region: 'EU' });
  assert.deepEqual(rows, [{ url: 'people?r=EU', region: 'EU' }]);
});

import { graphqlProvider } from '../src/index.js';

// mirrors withServer above, but the handler sees the parsed POST body ({query, variables}) rather than the URL,
// since GraphQL always POSTs to one endpoint and discriminates behavior by body content
function withGraphqlServer(handle) {
  const workerCode = `
    const { createServer } = require('node:http');
    const { parentPort } = require('node:worker_threads');
    const handle = ${handle.toString()};
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const { status, body } = handle(JSON.parse(raw));
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(body);
      });
    });
    server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
  `;
  const worker = new Worker(workerCode, { eval: true });
  return new Promise((resolve) => worker.once('message', (port) => resolve({ server: worker, url: `http://127.0.0.1:${port}/` })));
}

test('graphqlProvider sends variables and returns the single list field', async () => {
  const { server, url } = await withGraphqlServer((b) => b.variables.Region === 'EU'
    ? { status: 200, body: '{"data":{"people":[{"Name":"Ada"},{"Name":"Linus"}]}}' }
    : b.variables.Region === 'US' ? { status: 200, body: '{"data":{"people":[{"Name":"Grace"}]}}' } : { status: 200, body: '{"data":{"people":[]}}' });
  try {
    const e = new ReportEngine({ dataSource: graphqlProvider({ main: url }) });
    const html = e.renderHtml(gql);
    assert.match(html, /Ada/); assert.match(html, /Linus/); assert.doesNotMatch(html, /Grace/);
    assert.match(e.renderHtml({ ...gql, parameters: { Region: 'US' } }), /Grace/);
  } finally { await server.terminate(); }
});

test('graphqlProvider unwraps a Relay-style nodes wrapper', async () => {
  const { server, url } = await withGraphqlServer(() => ({ status: 200, body: '{"data":{"people":{"nodes":[{"Name":"Ada"}]}}}' }));
  try {
    const e = new ReportEngine({ dataSource: graphqlProvider({ main: url }) });
    assert.match(e.renderHtml(gql), /Ada/);
  } finally { await server.terminate(); }
});

test('graphqlProvider surfaces GraphQL errors and HTTP errors', async () => {
  const { server, url } = await withGraphqlServer(() => ({ status: 200, body: '{"errors":[{"message":"bad field"}]}' }));
  try {
    const e = new ReportEngine({ dataSource: graphqlProvider({ main: url }) });
    assert.throws(() => e.renderHtml(gql), /bad field/);
  } finally { await server.terminate(); }
  const bad = await withGraphqlServer(() => ({ status: 500, body: 'oops' }));
  try {
    const p = graphqlProvider({ a: bad.url });
    assert.throws(() => p({ name: 'q', type: 'graphql', query: 'x' }, {}), /HTTP 500/);
  } finally { await bad.server.terminate(); }
});

test('graphqlProvider errors are clear', async () => {
  const { server, url } = await withGraphqlServer(() => ({ status: 200, body: '{"data":{"a":1,"b":2}}' }));
  try {
    const p = graphqlProvider({ a: url });
    assert.throws(() => p({ name: 'q', type: 'graphql', connection: 'zzz', query: 'x' }, {}), /"zzz" is not registered.*a/);
    assert.throws(() => p({ name: 'q', type: 'rest' }, {}), /only "graphql"/);
    assert.throws(() => p({ name: 'q', type: 'graphql' }, {}), /no query/);
    assert.throws(() => p({ name: 'q', type: 'graphql', query: 'x' }, {}), /exactly one field.*has 2/);
  } finally { await server.terminate(); }
});

test('graphqlProvider supports a custom synchronous fetch function', () => {
  const p = graphqlProvider({ x: (body) => ({ data: { people: [{ q: body.query, r: body.variables.Region }] } }) });
  const rows = p({ name: 'q', type: 'graphql', query: 'query($Region: String) { people(region: $Region) { Name } }' }, { Region: 'EU' });
  assert.deepEqual(rows, [{ q: 'query($Region: String) { people(region: $Region) { Name } }', r: 'EU' }]);
});
