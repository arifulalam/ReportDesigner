# Node.js (and the JavaScript front ends that talk to it)

Package `@syncmachine/reportdesigner` (Node 18+, uses the prebuilt native library through `koffi`; no compiler needed).
Works from CommonJS and ESM, with bundled TypeScript types.

```
npm install @syncmachine/reportdesigner
```

## Minimal use

```js
import { readFileSync, writeFileSync } from 'node:fs';
import { ReportEngine } from '@syncmachine/reportdesigner';

const engine = new ReportEngine();                 // one per process
const report = JSON.parse(readFileSync('invoice.report.json', 'utf8'));

const request = {
  report,
  parameters: { Region: 'EU', MinAmount: 500 },
  data: { invoices: rows },                        // rows for `memory` sources: array of plain objects
  now: new Date(),                                 // optional; pass a fixed value for reproducible output
};
writeFileSync('invoice.pdf', engine.renderPdf(request));      // Buffer
const html = engine.renderHtml(request);                      // string
const xlsx = engine.renderXlsx(request);                      // Buffer
const docx = engine.renderDocx(request);                      // Buffer
```

CommonJS: `const { ReportEngine } = require("@syncmachine/reportdesigner")` works on Node 22.12+; on older Node use
`const { ReportEngine } = await import('@syncmachine/reportdesigner')`.

Errors are `ReportError` (extends `Error`) with the engine's message.

## Data from a database

The callback is **synchronous** (the engine renders synchronously), so use a synchronous driver for live queries, or load
the rows yourself first and pass them in `data`. Both are fine; the second works with every async driver.

```js
// 1. SQLite with the ready-made provider (node:sqlite on Node 22+, or better-sqlite3)
import { DatabaseSync } from 'node:sqlite';
import { ReportEngine, sqlProvider } from '@syncmachine/reportdesigner';
const engine = new ReportEngine({ dataSource: sqlProvider({ main: new DatabaseSync('sales.db') }) });

// 2. any database, loaded before rendering (PostgreSQL, SQL Server, MySQL, Mongo ... async is fine here)
const { recordset } = await pool.request().input('region', region).query('select * from Invoices where Region = @region');   // mssql
const pdf = engine.renderPdf({ report, parameters: { Region: region }, data: { invoices: recordset } });
```
For a custom sync source: `new ReportEngine({ dataSource: (ds, params) => rows })`, where `ds` is `{ name, type, connection, query }`.
`sqlProvider` also accepts a plain function `(sql, values) => rows` as a connection (`@Name` is rewritten to `?`).

Ready-made REST source:

```js
import { ReportEngine, restProvider } from '@syncmachine/reportdesigner';
const engine = new ReportEngine({ dataSource: restProvider({ main: 'https://api.example.com/' }) });
```
`query` is a path joined onto the base URL (or a full URL), with `@Name` tokens replaced by the URL-encoded report
parameter `Name` (missing -> empty string). The response body must be JSON: an array, or an object with exactly one
array-valued property (so `{"data": [...]}` works too). The built-in GET shells out to `curl` (present on every
supported OS) since the engine's callback is synchronous; pass a plain function `(url, params) => rows` as a
connection instead for auth headers, another method, pagination, or a mock in tests.

Ready-made GraphQL source:

```js
import { ReportEngine, graphqlProvider } from '@syncmachine/reportdesigner';
const engine = new ReportEngine({ dataSource: graphqlProvider({ main: 'https://api.example.com/graphql' }) });
```
`query` is the GraphQL query text itself (not a URL); report parameters are sent as GraphQL `variables`, matched by
name. The response must be `{"data": {...}}` with no (or an empty) top-level `errors` array; `data` must have
exactly one field (the query's result), which must be an array, or an object with exactly one array-valued property
(one level deep, for Relay-style `{"people": {"nodes": [...]}}` wrappers). The built-in POST shells out to `curl` for
the same synchronous-callback reason as `restProvider`; pass a plain function `(body) => response` as a connection
instead for auth headers or a mock in tests.

## Fonts

```js
engine.addFont(readFileSync('NotoSansBengali-Regular.ttf'));
engine.addFont(readFileSync('NotoSans-Regular.ttf'));
```
Do this once at startup.

## Express  (tested: `docs/examples/node-express`)

```js
import express from 'express';
const app = express();
app.get('/invoice.pdf', (req, res) => {
  const pdf = engine.renderPdf({ report, parameters: { Region: String(req.query.region ?? '') }, data });
  res.type('application/pdf').send(pdf);                                  // inline; add .attachment('invoice.pdf') to download
});
app.get('/invoice.xlsx', (req, res) =>
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').attachment('invoice.xlsx').send(engine.renderXlsx({ report, data })));
```

## Fastify

```js
fastify.get('/invoice.pdf', async (req, reply) =>
  reply.type('application/pdf').header('Content-Disposition', 'inline; filename="invoice.pdf"')
       .send(engine.renderPdf({ report, parameters: { Region: req.query.region ?? '' }, data })));
```

## NestJS

```ts
// reports.service.ts
@Injectable()
export class ReportsService implements OnModuleDestroy {
  private readonly engine = new ReportEngine();
  private readonly report = JSON.parse(readFileSync(join(__dirname, 'invoice.report.json'), 'utf8'));
  invoicePdf(region: string, rows: object[]): Buffer {
    return this.engine.renderPdf({ report: this.report, parameters: { Region: region }, data: { invoices: rows } });
  }
  onModuleDestroy() { this.engine.close(); }
}

// reports.controller.ts
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService, private readonly invoices: InvoicesService) {}
  @Get('invoice.pdf')
  async invoice(@Query('region') region = ''): Promise<StreamableFile> {
    const pdf = this.reports.invoicePdf(region, await this.invoices.byRegion(region));
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: 'inline; filename="invoice.pdf"' });
  }
}
```
Copy `invoice.report.json` into `dist` with `nest-cli.json` → `"assets": ["**/*.report.json"]`.

## Next.js (App Router, Node runtime)

```ts
// app/api/invoice/route.ts
import { ReportEngine } from '@syncmachine/reportdesigner';
import report from '@/reports/invoice.report.json';

export const runtime = 'nodejs';            // not 'edge': the engine is a native library
const engine = new ReportEngine();

export async function GET(req: Request) {
  const region = new URL(req.url).searchParams.get('region') ?? '';
  const pdf = engine.renderPdf({ report, parameters: { Region: region }, data: { invoices: await loadInvoices(region) } });
  return new Response(pdf, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="invoice.pdf"' } });
}
```
Keep the native packages out of the bundle in `next.config.js`:

```js
module.exports = { serverExternalPackages: ['@syncmachine/reportdesigner', 'koffi'] };      // Next 15
// Next 13/14: experimental: { serverComponentsExternalPackages: ['@syncmachine/reportdesigner', 'koffi'] }
```
On Vercel the Linux x64 library is included automatically (it is in the package); keep the function on the Node runtime.

## AWS Lambda / serverless

Use the Node 18/20/22 runtime on **x86_64 or arm64 (Amazon Linux 2023)**; both libraries are in the package. Create the engine
outside the handler so warm invocations reuse it. Bundlers: mark `koffi` and `@syncmachine/reportdesigner` as external and ship
`node_modules`, or copy `node_modules/@syncmachine/reportdesigner/native` and `node_modules/koffi` into the zip/layer.

```js
const engine = new ReportEngine();
export const handler = async (event) => ({
  statusCode: 200, isBase64Encoded: true,
  headers: { 'Content-Type': 'application/pdf' },
  body: engine.renderPdf({ report, data }).toString('base64'),
});
```

## Electron

Render in the **main process** (or a utility process) and send the bytes to the window; add the native packages to the asar
unpack list: `"asarUnpack": ["**/node_modules/koffi/**", "**/node_modules/@syncmachine/reportdesigner/native/**"]`.

## React, Angular, Vue (front ends)

The engine lives on a back end (any language on these pages) or in the browser via WebAssembly ([Browser](browser.md)).
The front end just downloads or displays the result:

```js
// React: open the PDF in a new tab
const url = URL.createObjectURL(await (await fetch(`/api/invoice.pdf?region=${region}`)).blob());
window.open(url);
// or: <iframe src={`/api/invoice.pdf?region=${region}`} style={{ width: '100%', height: 600 }} />
// or fetch /api/invoice.html and inject it with an iframe's srcdoc (do not use innerHTML on your page)
```
Angular: `this.http.get(url, { responseType: 'blob' })` then `URL.createObjectURL(blob)`. Vue: the same with `fetch`/axios
(`responseType: 'blob'`).

## Scripts and CLIs

The same code works in plain scripts and cron jobs; see the first example. TypeScript types ship with the package
(`ReportRequest`, `DataSourceFn`, `SqlConnection`).

## Troubleshooting

- `Cannot find module 'koffi'` or a native load error in a bundle: mark `koffi` as external (see Next.js/Lambda above).
- Alpine images: not supported (glibc only); use `node:22-slim`.
- Long reports block the event loop; run them in a `worker_threads` Worker, or a queue worker.
