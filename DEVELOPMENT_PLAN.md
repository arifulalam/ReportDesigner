# Modern Report Designer — Development Plan

A cross-platform report design and rendering engine covering the full Crystal Reports feature set plus modern capabilities it lacks.

---

## 1. Vision & Goals

Build a report engine with:

- **Pixel-perfect paginated output** (Crystal/SSRS strength) AND **HTML-native responsive output** (modern requirement)
- **A browser-based designer** that also runs embedded in desktop apps
- **A text-based, Git-friendly report format** (JSON/XML, not binary .rpt)
- **Multi-runtime SDKs**: .NET (WinForms/WPF/ASP.NET/Blazor), Node.js, PHP, Java, Rust, Python
- **Any data source**: SQL, NoSQL, REST, GraphQL, files, in-memory objects

---

## 2. Architecture Overview

```
┌─────────────────────────────────────────────────────────┐
│                    DESIGNERS                             │
│  Web Designer (React)  │  Desktop (Electron/Tauri/WebView)│
│  Embedded Widget (JS)  │  VS Code Extension               │
└────────────────────────┬────────────────────────────────┘
                         │ Report Definition (JSON)
┌────────────────────────▼────────────────────────────────┐
│                 REPORT ENGINE CORE                       │
│  Parser → Data Resolver → Layout Engine → Renderers      │
│  (Written in Rust — single core, bindings everywhere)    │
└──────┬──────────┬──────────┬──────────┬─────────────────┘
       │          │          │          │
   PDF/Print   HTML/JS    Excel/Word   Image/SVG
       │          │          │          │
┌──────▼──────────▼──────────▼──────────▼─────────────────┐
│              RUNTIME SDKs / BINDINGS                     │
│  .NET (C#/VB) │ Node │ PHP │ Java │ Rust │ Python       │
└─────────────────────────────────────────────────────────┘
         ▲                        ▲
         │                        │
┌────────┴───────────┐  ┌─────────┴──────────────┐
│  DATA CONNECTORS   │  │  REPORT SERVER (opt.)  │
│  SQL/NoSQL/REST/   │  │  Scheduling, bursting, │
│  GraphQL/files     │  │  versioning, security  │
└────────────────────┘  └────────────────────────┘
```

**Key architectural decision (final)**: Write the layout/rendering core **once in Rust**, expose via C ABI + WASM. Every SDK becomes a thin wrapper — this is the only realistic way to guarantee identical output across .NET (including .NET Framework 4.x), Java, Node, PHP, Python and the browser. Rust also gives mature font parsing, subsetting and complex-script shaping (Bengali, Arabic, RTL).

The TypeScript code in `packages/core` is the **reference prototype / executable spec**, not the product. It defines the JSON schema, the expression semantics and the golden fixtures (`packages/core/test/golden`) that the Rust core must reproduce byte for byte before it replaces the prototype.

**Pure core, data outside**: the core takes `report definition + data (JSON) + parameters` and returns PDF/HTML/image bytes. It contains no database drivers. Each SDK reads rows through its host language's own drivers (ADO.NET, JDBC, PDO, DB-API, Node drivers) behind a `DataProvider` interface and passes them in. This keeps the C ABI to a few functions and gives every platform the same database support.

---

## 3. Report Definition Format (RDL-Next)

JSON-based, human-readable, diffable:

```json
{
  "version": "1.0",
  "dataSources": [{ "name": "main", "type": "sql", "connection": "{{env.DB_MAIN}}", "query": "..." }],
  "parameters": [{ "name": "FromDate", "type": "date", "cascade": {...} }],
  "sections": {
    "reportHeader": { "height": 40, "items": [...] },
    "groups": [{ "field": "Region", "header": {...}, "footer": {...} }],
    "details": { "items": [...] },
    "reportFooter": {...}
  },
  "styles": {...},
  "scripts": { "onDetailFormat": "..." }
}
```

- JSON Schema published; validates in designer and CI
- Import converters: `.rpt` (via OLE/COM extraction — hard, offer "best effort" importer), `.rdl`, `.jrxml`, `.frx`

---

## 3a. Editions & Feature Tiers (open core)

Licence: **Apache-2.0** for the public core. Community is free; Pro and Enterprise add paid features. **Any feature must be movable between tiers at any time**, so tiering is data, not code.

**Mechanism**
- `packages/core/src/features.manifest.json` is the single source of truth: every feature has a stable key (`item.barcode`, `chart.sankey`, `export.pdfa`, `server.scheduling`), a `tier` (`community | pro | enterprise`), a `module` (`core` = public repo, `pro` = private repo) and a `status`. The Rust core and every SDK read the same file.
- Every schema construct (item type, chart type, data source type, group/conditional/script/underlay features) maps to a feature key in `features.ts`; the mappings are typed so a new construct cannot ship without a key and a tier.
- `featuresUsedBy(report)` lists the features a definition needs. `Entitlements` (a whole tier and/or per-feature grants, later from a signed licence key verified offline, Ed25519) decide what is allowed. The engine fails with a clear `FeatureNotLicensedError` naming each feature and tier; the designer greys out unlicensed items.
- The report file format is never gated: any definition can be opened, diffed and stored by anyone.
- Extension points (`Exporter`, `Renderer`, `DataProvider`, chart type) are interfaces in the public core; premium modules in the private repo implement the same interfaces and register themselves.

**Enforced rule**: tier `community` requires `module: core`; `pro`/`enterprise` require `module: pro`. A runtime check on public code cannot be enforced, so premium code is physically absent from the public build. `validateManifest` and CI fail on a mismatch.

**Moving a feature**
- *Premium → free*: change the tier, move the module to the public repo. Always safe.
- *Free → premium*: change the tier and move the module to the private repo. Safe for features not yet released. For a released free feature, the old versions stay Apache-2.0 forever, so the paid tier applies to new versions only. Prefer shipping new advanced features as Pro first and opening them later.
- Every tier change is recorded in an ADR and in `CHANGELOG.md`; contributors sign a CLA so relicensing stays possible.
- Tests (`packages/core/test/features.test.ts`) prove both directions work with no code change.

**Packages**: public `RdNext` / `rdnext` crates and packages; private `RdNext.Pro` and equivalents layered on top.

---

## 4. Feature Checklist

### 4.1 Layout & Design (Crystal parity)
- [ ] Sections: Report Header/Footer, Page Header/Footer, Group H/F (unlimited nesting), Details
- [ ] Multiple sub-sections per band with conditional suppression
- [ ] Items: Text, Field, Line, Box, Image (embedded/URL/file/DB blob), Barcode (all symbologies native — not font hacks), QR, Chart, Subreport, Cross-Tab, Rich Text, Checkbox, Shape, Sparkline, Table/grid element
- [ ] Conditional formatting on every property via expressions
- [ ] Keep-together, page-break-before/after, can-grow/can-shrink, underlay-following-sections (watermarks)
- [ ] Snapping, guides, rulers, zoom, multi-select, align/distribute, layers/z-order
- [ ] Master reports / report templates / style sheets (shared style libraries)
- [ ] Report parts library — save reusable fragments (header block, KPI card) to a palette

### 4.2 Data
- [ ] Connectors: SQL Server, Oracle, MySQL, PostgreSQL, SQLite, DB2, ODBC, OLE DB — plus MongoDB, Redis, Elasticsearch, Cassandra
- [ ] REST/JSON, GraphQL, gRPC, OData as first-class sources
- [ ] Files: CSV, Excel, JSON, XML, Parquet
- [ ] In-memory: POCO/DataTable (.NET), JS objects, PHP arrays, Java collections
- [ ] Multi-source reports with cross-source joins (federation engine in core)
- [ ] Custom SQL, stored procedures, parameterized queries
- [ ] Semantic layer: named datasets + relationships + measures (self-service friendly)
- [ ] Data preview inside designer with sample/live data toggle

### 4.3 Expressions & Scripting
- [ ] Expression language (Crystal-syntax-inspired, PLUS JavaScript-compatible mode)
- [ ] Full script hooks per section/item (JS via embedded QuickJS/V8 isolate in core)
- [ ] Aggregates: all Crystal summary types + custom aggregate functions
- [ ] Running totals, group/total scoping
- [ ] Variables: global/shared/local; subreport value passing
- [ ] User function library (reusable, versioned packages)

### 4.4 Parameters & Interactivity
- [ ] Static, dynamic (query-backed), cascading, multi-value, range, optional
- [ ] Interactive sort, drill-down, drill-through (to another report or URL)
- [ ] Report alerts, bookmarks, TOC/document map
- [ ] Viewer search, parameters panel with validation

### 4.5 Charts & Visualization
- [ ] Full set: bar/line/area/pie/donut/scatter/bubble/radar/funnel/gauge/Gantt/stock/box/histogram/heatmap/treemap/sankey/waterfall/sparkline/KPI card
- [ ] Vector (SVG) charts in PDF, canvas/SVG in HTML
- [ ] Geo maps (GeoJSON layers, no external tile dependency optional)

### 4.6 Output & Rendering
- [ ] PDF/A, PDF/UA (accessibility), tagged PDF — embedded fonts, subsetting
- [ ] Excel (data + formatted), Word/DOCX, PowerPoint, CSV, XML, JSON, TXT
- [ ] HTML: paginated AND continuous-scroll responsive modes
- [ ] Image/SVG per page; print via browser print or direct printer API
- [ ] Streaming render for very large reports (page-by-page, low memory)

### 4.7 Modern Gaps Filled
- [ ] **Web-native designer**: drag-drop in browser, embeddable as a JS web component in customer apps (end-user report design!)
- [ ] **REST API**: render report → POST definition + params → PDF/URL. SDKs all call this too.
- [ ] **Real-time/live data**: WebSocket-backed datasets, auto-refresh in HTML viewer
- [ ] **Report-as-code**: build definitions programmatically in any SDK; full testability
- [ ] **Multi-tenant embedding**: row-level security rules, per-tenant data source routing
- [ ] **AI-assisted authoring** (phase 3): natural language → report draft
- [ ] **Accessibility**: WCAG-compliant HTML output, screen-reader tagged PDF
- [ ] **i18n**: RTL support, per-locale resource strings in report
- [ ] **Dark mode / theming** for HTML output

### 4.8 Server (optional product tier)
- [ ] Scheduling (cron, event-driven), distribution (email/webhook/file/FTP), bursting
- [ ] Report catalog, versioning, rollback, permissions, audit log
- [ ] Cached snapshots, saved-data reports
- [ ] Horizontal scale-out render workers

### 4.9 Gap audit (November 2026)

A feature audit against Crystal Reports, SSRS, JasperReports, List & Label and similar engines found 158 features: 11 in the prototype, 42 in plan, 33 partial, **72 missing from this plan**. The full table with tiers lives in the "Feature inventory" tab of the ReportDesigner doc. The must-have additions, in priority order:

- [ ] Page control: multi-column layout, label sheets, page numbers that reset per group  (done: suppress-if-duplicated step 40, repeat group header step 43, print-at-bottom step 44)
- [ ] Grouping depth: group on date intervals and ranges, group selection (after-grouping filter), sort groups by aggregate, running totals with reset rules
- [ ] Regional formatting: locale-aware currency and digit grouping (including 12,34,567), native digits, time zones, number-to-words
- [ ] Navigation: hyperlinks, bookmarks, drill-through, toggle visibility
- [ ] Text engine: embedded fonts, complex-script shaping (Bengali, Arabic), RTL, bidi
- [ ] Importers: Crystal `.rpt` (likely via Crystal's own runtime on Windows), SSRS `.rdl`, JasperReports `.jrxml`, FastReport `.frx`
- [ ] PDF security, digital signatures, attachments (ZUGFeRD / Factur-X e-invoices)
- [ ] Point-of-sale output: ESC/POS thermal, ZPL/EPL labels, dot-matrix text mode
- [ ] Native viewers: WinForms, WPF, Java, Blazor, React, Angular, Vue
- [ ] Designer basics: field explorer, undo/redo, wizards, validation/linting
- [ ] Security hardening: SSRF and path-traversal guards, render limits, script sandbox, fuzzing
- [ ] Template gallery: invoice, receipt, payslip, certificate, ID card, statement

Each of these has a `planned` key in `packages/core/src/features.manifest.json` with a suggested tier.

---

## 5. Phased Roadmap

**Phase 0 — Foundations (Months 0–3)**
- [x] Step 1 — Freeze the contract (TypeScript reference): `tsc` clean, real test suite (27 tests), golden HTML/PDF fixtures, injectable clock, numeric sort fix, subreport 1:1 contract, feature manifest and entitlements
- [x] Step 2 — Rust core reaches parity with the TypeScript reference: expression language (698 vectors), data binding, sort, groups, pagination, HTML and PDF renderers (golden invoice HTML/PDF byte-identical, 16 conformance cases)
- [x] Step 2b — Fonts (Rust): host-registered TrueType/OpenType fonts, subsetted and embedded as CID fonts, OpenType shaping (rustybuzz) for Bengali/Arabic/Indic, real metrics for wrapping and alignment, ActualText for copy/search. Base-14 output unchanged when no font is needed (goldens identical). Open follow-ups: per-character fallback inside one line, bidi for mixed LTR/RTL lines, HTML renderer font embedding (@font-face), bundling an OFL font (Noto) for CI
- [x] Step 3 — WASM build and browser preview: `rdnext_core::api` JSON request → HTML/PDF, `crates/rdnext-wasm`, `apps/preview`; compiled to `.wasm` by CI (artifact `rdnext-wasm`).
- [x] Step 4 — C ABI and .NET SDK: `crates/rdnext-capi` (`include/rdnext.h`, ABI v1, panic-safe, host data callback) and `dotnet/` (`netstandard2.0`, ADO.NET `DbDataSourceProvider`, x86/x64 loader, NuGet package). CI green on net8.0 and net48 on Windows x86/x64, Linux and macOS.
- [x] Step 5 — Node (koffi), Python (ctypes), PHP (ext-ffi) and Java (JNA, Java 8+) SDKs: all pass the shared fixtures in CI (golden HTML/PDF byte-identical, data callback, errors). Packaging: `release` workflow builds six platforms, bundles the libraries into the npm, PyPI (universal wheel), NuGet, Java and PHP packages and verifies the installed packages on Linux/Windows/macOS (`RELEASING.md`). Not done yet: Maven Central signing/namespace, per-platform manylinux wheels, first real tag.
- Milestone: hand-written JSON → identical PDF in .NET and browser

- [x] Step 6 — Designer MVP: `packages/designer-model` (immutable operations, undo/redo with coalescing, snapping, field inference, validation; 13 tests) and `apps/designer` (React: canvas with bands, drag/resize/nudge, toolbox, field explorer, property grid, grouping/sorting, data and parameter panels, JSON panel, live preview from the WASM engine or the TypeScript reference, PDF download). Verified by a Playwright end-to-end test in CI. Added since: copy/cut/paste, marquee select, conditional-formatting editor, browser test against both the TypeScript and the Rust WebAssembly engine. Subreport editor (links, create, open for editing and back), crosstab and sparkline editors. Not done: multi-section selection, page-level undo across subreport switches, bidi/per-character font fallback in the preview

- [x] Step 7 — Excel and Word export: `format: "xlsx"` (typed cells, number/date formats, one row per report line, columns from the layout) and `format: "docx"` (every page as positioned, editable text boxes, lines and boxes) from the Rust core; C ABI `RD_FORMAT_XLSX/DOCX` (no ABI bump), WASM `renderXlsx/renderDocx`, all five SDKs, designer Excel/Word buttons. Limits: charts, images, crosstabs and QR codes appear as labelled placeholders (the PDF now draws charts and crosstabs, see step 8); the Excel export leaves out page footers and repeated page headers; no TypeScript-reference equivalent (Rust-only formats)

- [x] Step 8 — Real charts and crosstabs in the PDF: charts are drawn as vectors (bars, lines, areas, pies and donuts with béziers, rotated labels) through a small SVG→PDF converter (`svgdraw.ts` / `svgdraw.rs`) so the geometry exists once, in the chart generators; crosstabs are drawn as a ruled table. New `PdfDoc.path` and rotated text. Rust output is byte-identical to the TypeScript reference. Still placeholders: images, sparklines, QR codes, and charts/crosstabs inside the Excel and Word exports

- [x] Step 9 — QR codes: own encoder (byte mode, level M, versions 1–10, up to 213 UTF-8 bytes; `qr.ts` / `qr.rs`, identical output), drawn as vector modules in HTML (inline SVG), PDF and the Word export. Verified by decoding the rendered PDF. Longer payloads and other levels/modes are not supported (the labelled placeholder is kept for those). Remaining placeholders: images, sparklines

- [x] Step 10 — Images in the PDF: JPEG (grey/RGB) and non-interlaced PNG without alpha (grey, RGB, palette) from data URIs or bare base64 are embedded without decoding (DCTDecode / FlateDecode + PNG predictor), with `fit`, `stretch` and cover/clip sizing and de-duplication. Not yet: PNG with alpha, CMYK/16-bit JPEG, URLs and file paths (the core does no I/O), images in Excel/Word. Unsupported sources keep the labelled placeholder. Conformance PDFs are now compared as raw bytes

- [x] Step 11 — Sparklines: `line` (with end-point dot), `bar` and `winloss`, drawn over the rows in scope from `valueField` (a field or an aggregate expression); inline SVG in HTML, vectors in PDF; same output from TypeScript and Rust. Not yet in Excel/Word

- [x] Step 12 — Vector content in Word and Excel: charts, sparklines and QR codes are exported to Word as native shapes (rectangles, lines, freeform polygons, rotated labels), crosstabs as ruled text cells; in Excel the crosstab becomes numeric cells and charts/sparklines/QR leave a one-line note (chart-internal labels are Word-only). Images still appear as labelled placeholders in both. `svgdraw` gained a shape parser (`svg_shapes`) shared with the scene builder

- [x] Step 13 — PNG transparency in the PDF: 8-bit RGBA and grey+alpha PNGs are decoded (own inflate + PNG unfilter in TypeScript, miniz_oxide in Rust), split into colour and alpha planes and embedded with a soft mask; both sides re-encode with stored zlib blocks so output stays byte-identical. Still placeholders: interlaced PNG, 16-bit alpha PNG, PNG with `tRNS`, CMYK JPEG, URLs/paths

- [x] Step 14 — Images in Word: the original PNG/JPEG bytes are embedded as media parts (de-duplicated per source) with fit, stretch and cover (cropped) sizing; PNG transparency is kept by Word itself. In Excel an image leaves a short note. Placeholders remain only for sources the core cannot read (URLs, file paths, unsupported formats)

- [x] Step 15 — Ready-made SQL providers: Node `sqlProvider`, Python `SqlProvider` and PHP `SqlProvider` (PDO) mirror the .NET `DbDataSourceProvider` — connection registry, `@Name` parameter binding with a quote/comment-aware tokenizer, tested against SQLite. SQL Server works through pyodbc/pymssql, pdo_sqlsrv and ADO.NET; Node needs a synchronous driver. Java: `JdbcDataSourceProvider` (JDBC)

- [x] Step 16 — Designer previews: QR, image and sparkline items draw on the canvas; image file picker (data: URI); Sparkline added to the toolbox; end-to-end test extended. Charts and cross-tabs draw with the real rows on the canvas too (step 17 note: subreports, rich text and barcodes keep labelled placeholders)

- [x] Step 17 — Text engine: bidi reordering (`unicode-bidi`) and per-character font fallback across registered faces for embedded fonts in PDF; mixed Arabic/Bengali/Latin/digit lines tested and checked visually. Latin and other WinAnsi characters missing from every registered face fall back to the base-14 font (step 18). Brackets are mirrored in RTL runs by the shaper (verified by a test)

- [x] Step 19 — Rust SDK (`crates/reportdesigner`) and the `docs/` integration guides (every language and its frameworks, C ABI, adding a binding), README, crates.io release job

**Phase 1 — MVP Designer + Core Renderers (Months 3–8)**
- React designer: canvas, toolbox, property grid, section editor, undo/redo
- Data connectors: SQL Server, Postgres, MySQL, SQLite, CSV, JSON, REST
- Formulas, grouping, sorting, parameters (static + dynamic)
- Charts (top 8 types), subreports, cross-tabs
- Renderers: PDF, HTML, Excel, image
- .NET + Node SDKs; JS web-component viewer with parameters/drill-down
- Milestone: design + preview + export a grouped invoice report end-to-end

**Phase 2 — Parity Push (Months 8–14)**
- Cascading params, running totals, alerts, document map
- Word/PPTX/CSV/XML exports; PDF/A + tagged PDF
- Remaining connectors (Oracle, ODBC, Mongo, GraphQL, Excel, Parquet)
- Java + PHP + Rust + Python SDKs (all thin wrappers on core/REST)
- Desktop designer shell (Tauri), VS Code extension (JSON edit + preview)
- Barcodes/QR, maps, remaining chart types, conditional everything
- Importers: .rdl and .jrxml (best-effort), .rpt extractor
- Report parts library, templates, i18n/RTL

**Phase 3 — Server & Intelligence (Months 14–20)**
- Report Server: catalog, scheduling, bursting, auth, snapshots
- Row-level security + multi-tenant routing
- Live data / WebSocket datasets
- AI authoring assistant; natural-language parameter filters
- Horizontal render farm; usage analytics
- GA hardening: docs, migration guides, sample report library

---

## 6. Tech Stack

| Layer | Choice | Rationale |
|---|---|---|
| Core engine | Rust | Single codebase → native + WASM, fast PDF/layout |
| PDF | Custom over `printpdf`/`typst` subset or genpdf | Control over pagination precision |
| Scripting | QuickJS embedded | Sandboxed JS expressions everywhere |
| Designer | React + TypeScript, custom canvas (not DOM drag) | Embeddable web component |
| Desktop | Tauri (Rust shell, reuses core) | Not Electron — shares core natively |
| .NET SDK | C# P/Invoke → core; also pure-managed render path optional | C#/VB/WinForms/WPF/ASP.NET |
| Server | ASP.NET Core or Node (both ship; same core) | Cover both enterprise camps |
| Schema | JSON Schema + TS types generated | Single source of truth |

## 7. Risks

- **Cross-runtime fidelity** — mitigated by single Rust core (never port layout logic)
- **.rpt import completeness** — position as "best-effort migration tool," not full parity
- **Scope** — ~2 years to parity; MVP should ship at month 8 and gather feedback
- **Designer UX complexity** — study Crystal/SSRS pain points; hire UX early


## 8. Decisions

Decided:
- **Core language**: Rust, one core for native + WASM. TypeScript is the reference prototype only.
- **.NET Framework 4.x** must be supported (NuGet `netstandard2.0`, 32-bit and 64-bit native libraries, static C runtime, `net48` test app in CI).
- **Databases**: first providers SQL Server and SQLite; then MySQL, PostgreSQL, Oracle, MS Access (ODBC/OLE DB), MongoDB, Firebase. Connectors live in the SDKs, not in the core.
- **Licensing**: open core, Apache-2.0, with movable free/premium tiers (section 3a).

Still open:
- Exact first premium set (the manifest lists suggested defaults: Word/PowerPoint export, PDF/A, tagged PDF, white-label designer, AI authoring, row-level security, report server).
- OEM licence terms for the white-label designer.
- Where the private `pro` repository and licence-key issuing live.
- [x] Step 40 — Suppress if duplicated (field items), engine and designer; embed API and cheaper CI (steps 39); publishing fixes (steps 33-38)
- [x] Step 43 — Repeat group header on each page
- [x] Step 44 — Print at bottom of page
- [x] Step 45 — Columns and label sheets (`pageSetup.columns`, across order)
- [x] Step 46 — Page numbers that restart per group (`resetPageNumber`); 
- [x] Step 47 — Newspaper column order (`columns.direction: "down"`); page-control list complete
- [x] Step 48 — Group on date intervals, numeric ranges and first letters (`group.interval`); fixed duplicate `layout.page-number-reset` manifest key
- [x] Step 62 — ESC/POS thermal receipt output (`format: "escpos"`, `pos`)
- [x] Step 63 — Security hardening (expression/AST limits, link and CSS allowlists, row limit)
- [x] Step 64 — Drill-through links to other reports (`drill`)
- [x] Step 65 — Toggle visibility (`toggle`, `id`)
- [x] Step 66 — Dynamic parameters (query-backed and cascading value lists, `format: "options"`)
- [x] Step 67 — Template gallery (`templates/`: invoice, receipt, payslip, certificate, ID card) and designer Templates menu
- [x] Step 68 — Gantt and Sankey charts (`endExpression`, `targetField`)
- [x] Step 85 — Report, cross-tab, chart and label wizards (`packages/designer-model/src/wizards.ts`: `buildTabularReport`/`buildCrosstabReport`/`buildChartReport`/`buildLabelReport`; designer Wizards menu, two-step modal built from a pasted sample row); designer.wizards flipped planned → implemented
- [x] Step 84 — Web Components viewer (`@rdnext/viewer`: `<rdnext-viewer>` custom element + React wrapper, Shadow DOM, `<dialog>`-based cascading parameter prompt, lazy WASM-then-TypeScript-reference engine, Playwright e2e test); Angular/Vue/Blazor usage documented; viewer.web-components flipped planned → implemented
- [x] Step 83 — Java Swing viewer control (`reportdesigner-viewer-swing`: `ReportViewer` JPanel + auto-generated `ParameterPromptDialog`, JavaFX `WebView` hosted in a `JFXPanel`, page navigation/zoom/print/export); viewer.java flipped planned → implemented
- [x] Step 82 — WPF viewer control (`ReportDesigner.Wpf`: `ReportViewer` UserControl + auto-generated `ParameterPromptWindow`, WebView2-based HTML rendering, page navigation/zoom/print/export); viewer.wpf flipped planned → implemented
- [x] Step 81 — WinForms viewer control (`ReportDesigner.WinForms`: `ReportViewer` UserControl + auto-generated `ParameterPromptDialog`, WebView2-based HTML rendering, page navigation/zoom/print/export); viewer.winforms flipped planned → implemented
- [x] Step 80 — Script hooks (`report.scripts.onReportStart`/`onDetailFormat`/`onReportEnd`, `SetVar`/`GetVar` over the sandboxed expression language, per-band snapshot semantics); script.hooks flipped planned → implemented
- [x] Step 79 — Ready-made GraphQL data source provider in every SDK (GraphqlProvider/graphqlProvider/GraphqlDataSourceProvider); datasource.graphql flipped planned → implemented
- [x] Step 78 — Fixed: sdk/fixtures/rest-request.json (shared by the Rust/Node/Python/PHP REST provider tests) was missing from the step 75 delivery; added, no code changed
- [x] Step 77 — CI: cache Maven dependencies (`actions/setup-java` `cache: maven`) so Java jobs stop re-downloading from Central every run, which caused a transient 429
- [x] Step 76 — Fixed: Java/.NET REST provider tests used an invalid empty query (CI caught it); no production code changed
- [x] Step 75 — Ready-made REST data source provider in every SDK (RestProvider/restProvider/RestDataSourceProvider/HttpDataSourceProvider); fixed datasource.sql/datasource.rest manifest mislabeling (both already implemented)
- [x] Step 74 — Fixed: designer Templates menu was clipped/hidden by the toolbar's own scroll overflow; now portaled to the document body
- [x] Step 73 — Rust SDK gained render_zpl/render_epl; examples/ refreshed (hyperlinks, receipt-printer formats, version bumps)
- [x] Step 72 — JPEG pictures in ESC/POS and label (ZPL/EPL) raster output
- [x] Step 71 — Label printer output: Zebra ZPL II and Eltron/Zebra EPL2 (`format: "zpl"`/`"epl"`, `label.dpi`)
- [x] Step 70 — Hyperlinks (`link`, `drill`) in Excel and Word exports
- [x] Step 69 — ESC/POS raster mode: Bangla text, QR/barcodes, charts and PNG pictures as `GS v 0` bitmaps (`pos.raster`)
- [x] Step 61 — Page variants: first/even headers and footers, mirrored margins
- [x] Step 60 — Scatter and histogram charts; exact JSON float parsing in Rust
- [x] Step 59 — Locale, currency and time-zone formatting (`culture`, `ToTimeZone`)
- [x] Step 58 — Runnable examples for Node, Python, PHP, Java, C#, VB.NET and Rust (`examples/`); CSV numbers drop float noise
- [x] Step 57 — Waterfall, heat map and treemap charts
- [x] Step 56 — Radar, funnel and gauge charts
- [x] Step 55 — CSV export (`format: "csv"`) through core, C ABI, WASM and every SDK
- [x] Step 54 — Amounts in words (`NumberToWords`: English, lakh/crore, Bangla)
- [x] Step 53 — Underlay sections for watermarks and backgrounds (`underlayFollowing`)
- [x] Step 52 — Bookmarks, internal links and the PDF document map (`bookmark`, `link: "#name"`)
- [x] Step 51 — Hyperlinks on items (`link`; HTML and PDF)
- [x] Step 50 — Running totals (`runningTotals`, `RunningTotal()`), cumulative `RunningSum/Avg/Count`
- [x] Step 49 — Group selection (`having`), sort by aggregate (`sortBy`) and top-N groups with Others (`topN`)
