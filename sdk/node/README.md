# @syncmachine/reportdesigner (Node.js)

Render **ReportDesigner** reports to PDF, HTML, Excel and Word from Node.js. Use it from Express, NestJS, Next.js route handlers, Fastify or plain scripts. The native Rust engine is bundled, so there is nothing to compile.

```
npm install @syncmachine/reportdesigner
```
Node 18 or newer. Prebuilt for Windows (x64, x86), Linux (x64, arm64) and macOS (Apple silicon, Intel). TypeScript types are included.

## Quick start

```js
import { readFileSync, writeFileSync } from 'node:fs';
import { ReportEngine } from '@syncmachine/reportdesigner';

const engine = new ReportEngine();                       // create one per process
const report = JSON.parse(readFileSync('invoice.report.json', 'utf8'));

const request = {
  report,
  parameters: { Region: 'EU', MinAmount: 500 },
  data: { invoices: rows },                              // rows: array of plain objects
};
writeFileSync('invoice.pdf', engine.renderPdf(request)); // Buffer
const html = engine.renderHtml(request);                 // string
const xlsx = engine.renderXlsx(request);                 // Buffer
const docx = engine.renderDocx(request);                 // Buffer
```
Errors are thrown as `ReportError`. Pass `now` (a `Date`) for fully reproducible output.

## Data

Pass rows you already loaded (any ORM, driver or API) in `data`, keyed by the data source name used in the report. For live SQL, a ready-made provider reads SQLite (`node:sqlite` or `better-sqlite3`) and runs the report's `@Name` queries with bound parameters:

```js
import { DatabaseSync } from 'node:sqlite';
import { ReportEngine, sqlProvider } from '@syncmachine/reportdesigner';
const engine = new ReportEngine({ dataSource: sqlProvider({ main: new DatabaseSync('sales.db') }) });
```
The engine renders synchronously, so for async drivers (SQL Server, PostgreSQL, MySQL, MongoDB) load the rows first and pass them in `data`. A custom synchronous callback is `new ReportEngine({ dataSource: (ds, params) => rows })`.

## Fonts

Built-in fonts cover Latin text. For other scripts (Bengali, Arabic, Hindi, CJK ...) add a font once at startup; text in the report then uses it, with automatic fallback between fonts:

```js
engine.addFont(readFileSync('NotoSansBengali-Regular.ttf'));
```

## What you get

- **Real report features:** bands and groups, running totals and summaries, parameters, expressions, subreports, cross-tabs, charts, barcodes and QR codes, sparklines, images, conditional formatting, page headers and footers.
- **Four outputs from one definition:** HTML, PDF, Excel (.xlsx) and Word (.docx).
- **Real-world text:** embedded subset fonts, Bengali / Arabic / Indic shaping, right-to-left and mixed-direction lines, font fallback.
- **Nothing else to install:** no browser, no LibreOffice, no system fonts, no network access. The engine does not read files; you pass data in.
- **Identical output everywhere:** HTML and PDF are byte-for-byte the same in every language (verified against golden files in CI).
- **Visual designer:** reports are JSON files created in the ReportDesigner designer (runs in any browser), or written by hand.

## Framework guides

Express, NestJS, Next.js and React/Angular/Vue front ends (call a small endpoint that renders the PDF): <https://github.com/arifulalam/ReportDesigner/blob/main/docs/node.md>.


## Other languages

The same engine is available for [.NET](https://www.nuget.org/packages/ReportDesigner), [Node.js](https://www.npmjs.com/package/@syncmachine/reportdesigner), [Python](https://pypi.org/project/reportdesigner/), [Rust](https://crates.io/crates/reportdesigner), Java and PHP, and for any other language through a small C interface. Guides for each language and its frameworks: <https://github.com/arifulalam/ReportDesigner/blob/main/docs>.

## Links

- Documentation: <https://github.com/arifulalam/ReportDesigner/blob/main/docs>
- Source and issues: <https://github.com/arifulalam/ReportDesigner>
- Changelog: <https://github.com/arifulalam/ReportDesigner/blob/main/CHANGELOG.md>

## Licence

Apache-2.0. See `LICENSE`.
