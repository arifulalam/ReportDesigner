# ReportDesigner

Nov 19, 2026 · @Ariful Alam

## What the project is

rdnext is a Crystal Reports-class report engine: JSON report definitions are rendered to paginated PDF and HTML. It is an npm-workspaces monorepo (Node 22, TypeScript run with `--experimental-strip-types`, no build step).

`DEVELOPMENT_PLAN.md` describes a far larger vision than the code:

- A Rust core with WASM and C-ABI bindings, plus SDKs for .NET, Java, PHP, Python and Node.
- A React designer, a Tauri desktop shell and an optional report server.
- A roughly 20-month, four-phase roadmap. Every feature checkbox is still unticked.
- Open decisions: Rust versus TypeScript, open-source versus commercial, and OEM licensing.

What exists is a TypeScript prototype of Phase 0/1, about 3,700 lines. It departs from the plan's "single Rust core" decision: it is the "TS core for web" alternative the plan mentions.

## What's in packages/

The pipeline works end to end: `npm test` renders 49 rows into 59 bands and a 3-page PDF.

| Package | Contents |
| --- | --- |
| `@rdnext/core` | Schema types; hand-written validator and JSON Schema (`schema-json.ts`); expression parser and evaluator (478 lines); band layout with groups, sorting, filters and subreports; pagination with two-pass page totals; HTML renderer; hand-rolled PDF writer (base-14 fonts only); SVG charts and crosstab data; Code 128 barcodes |
| `@rdnext/sample` | Invoice report definition with a region subreport, generated JSON Schema, and a render script producing `invoice-output.html` and `invoice-output.pdf` |

## Gaps found

Eight issues stand between the prototype and the Phase 1 milestone.

1. **PDF placeholders.** Charts, crosstabs, sparklines and images draw as grey `[bar chart]` boxes in the PDF; QR codes and rich text are stubs. Only the HTML renderer draws charts.
2. **Subreport layout bug.** In the PDF, the subreport inside each group header renders as overlapping, cramped text.
3. **No Unicode.** The PDF is ASCII-only and transliterates text, which rules out Bengali, Arabic and RTL until fonts are embedded.
4. **Type errors.** `tsc` fails with 4 errors, in `render-pdf.ts` (the `Border` union) and `charts.ts` (an undefined string). `noEmit` is set, so the `build` script builds nothing. `data.ts` imports `./schema.js` while every other file uses `.ts`.
5. **Heuristic heights.** Band heights are estimated (text width guessed at 0.55 × font size) and field values are assumed to fit, so pagination is approximate.
6. **Data sources.** Only `inline` and `memory` work; SQL, REST and GraphQL throw.
7. **Not started.** Designer UI, Excel and Word export, running totals, parameters UI, drill-down, and the Rust core.
8. **Testing.** `npm test` only runs the sample and checks that it doesn't crash. There are no assertions or golden files.

## Decision: a Rust core, not TypeScript

Build the engine once in Rust and ship it as a native library (C ABI) and as WebAssembly. Every SDK becomes a thin wrapper, so C#/VB.NET, Node, PHP, Python, Java and the browser all produce identical output. The existing TypeScript code stays as the executable spec and golden fixtures to port against.

- **Same engine in the designer.** The React designer previews with the WASM build, so preview matches print.
- **Text quality.** Rust has mature font parsing, subsetting and complex-script shaping (`rustybuzz`), which Bengali, Arabic and RTL need.
- **No JavaScript runtime in host apps.** A TypeScript core would force WinForms, PHP, Java and Python apps to embed V8 or QuickJS, or call a Node sidecar.
- **Cheapest time to switch.** The prototype is about 3,700 lines.

Costs: a few weeks to the first demo instead of days; PHP FFI is often disabled on shared hosting, so PHP needs a REST/CLI fallback; JavaScript scripting hooks (QuickJS) become optional and later.

### How each platform consumes the core

| Platform | Route |
| --- | --- |
| Browser, React, Angular, Vue, Next | WASM |
| Node.js | WASM or native addon |
| C#/VB.NET desktop (WinForms, WPF) | P/Invoke to the native DLL, packaged as NuGet |
| ASP.NET WebForms, MVC, Core | Same NuGet package |
| Java | JNA or the Foreign Function API |
| Python | `pyo3` wheel |
| PHP | PHP FFI, or REST/CLI fallback |

The core stays pure: report definition + data as JSON in, PDF/HTML/image bytes out. That keeps the C ABI to a few functions.

### Proposed order

1. **Freeze the contract.** Lock the JSON Schema and turn the TypeScript prototype's sample report and its PDF/HTML output into golden fixtures. Fix the type errors and the subreport bug while doing so.
2. **Rust core.** Expression evaluator, grouping and band layout, pagination with real font metrics, then PDF with embedded fonts and Unicode shaping. Check every step against the fixtures.
3. **WASM and designer preview.** Compile the core to WebAssembly and run the HTML/PDF preview in the browser.
4. **C ABI and .NET SDK.** P/Invoke wrapper with the `DataProvider` interface and the first database providers (below), for WinForms, WPF and ASP.NET.
5. **Node, Python and Java SDKs.** Same wrapper pattern; PHP via FFI with a REST/CLI fallback.
6. **Designer MVP.** React canvas, property grid and live preview, driven by the JSON Schema.
7. **Output and features.** Charts, crosstabs, QR and images in PDF; Excel and CSV export; running totals, cascading parameters and conditional formatting.

Work would go in small, tested steps, with a rendered page shown after each one.

## Database support

Every database must work, so connectors live outside the core. Each SDK reads rows through its host language's own drivers and hands them to the core as JSON, which avoids bundling database drivers in Rust and keeps all platforms equal. The report definition names a data source and a query; the SDK runs it with bound parameters.

| Database | How rows reach the core |
| --- | --- |
| MS SQL Server, MySQL, PostgreSQL, Oracle, SQLite | Native driver of the host language (ADO.NET, JDBC, PDO, Python DB-API, Node drivers) |
| MS Access | ODBC or OLE DB (ACE driver) on Windows, mind 32/64-bit; UCanAccess on Java |
| MongoDB | Official driver per language; the query is a JSON filter or pipeline, nested documents via `childrenField` |
| Firebase (Firestore, Realtime Database) | Firebase SDK or REST API in the host app; documents become rows |
| Anything else with ODBC, JDBC or ADO.NET | Generic provider, no core change |

Each SDK ships a `DataProvider` interface with built-in providers for the databases above, so apps can also pass in-memory objects or DataTables. A hosted REST render service can run the same providers for languages without a native SDK. Cross-source joins run in the core on the returned rows.

## Decisions and licensing

Decided with Ariful:

- .NET Framework 4.x must be supported.
- First database providers: SQL Server and SQLite.
- Open-source for now, with premium paid features possible later.

**.NET Framework 4.x.** Ship the NuGet package as `netstandard2.0`, which runs on .NET Framework 4.6.1+ and on .NET 6+. Build the native library for both x86 and x64 with the C runtime linked statically, because Framework apps are often 32-bit. Add a `net48` WinForms and WebForms test app to CI.

**Licensing suggestion: open core.**

- **Open (Apache-2.0):** Rust core, JSON Schema, all SDKs, PDF/HTML/CSV output, the base designer, and the SQL Server, SQLite and other basic connectors. Apache-2.0 lets companies embed the engine in proprietary C#, Java and PHP apps, which is the adoption you want. Avoid AGPL for the core: it would block exactly those embedders.
- **Paid later:** the report server (scheduling, bursting, versioning, audit, SSO), row-level security and multi-tenant routing, PDF/A and tagged PDF, Word/PowerPoint export, AI authoring, white-label embedded designer (OEM licence), hosted rendering, and support.

Two things to settle early. Anything released under Apache-2.0 cannot be taken back, so keep the premium code in a separate private repository from day one. Also require a contributor agreement (CLA) from outside contributors so you can relicense later, and bundle only open-licensed fonts (OFL). This is a business view, not legal advice, so have a lawyer check the final licence terms.

## Free and premium tiers that can move

Tier is data, not code: any feature can move between Community, Pro and Enterprise by editing one line in a shared manifest.

- **Manifest.** `features.manifest.json` lists every feature with a stable key (such as `item.barcode`, `export.pdfa`, `server.scheduling`), its tier, the module that holds its code (public `core` or private `pro`), and its status. The Rust core and every SDK read the same file.
- **Entitlements.** A licence grants a whole tier and/or individual features. A report that uses a feature outside the licence fails with a clear error naming the feature and tier, and the designer greys out those items. The report file format itself is never gated.
- **Enforced rule.** Community features must live in the public repository, and Pro and Enterprise features in the private one, because a runtime check on public code cannot be enforced. Tests fail if the two disagree.

| Move | What it takes | Caveat |
| --- | --- | --- |
| Premium to free | Change the tier, move the code to the public repository | None, always safe |
| Free to premium | Change the tier, move the code to the private repository | Versions already released stay Apache-2.0 forever, so the paid tier applies to new versions only |

Practical advice: ship new advanced features as Pro first and open them later. Record every tier change in `CHANGELOG.md`, and require a contributor agreement (CLA).

## Progress: step 1 done

Step 1 (freeze the contract, in the TypeScript reference) is complete. The project is delivered with the updated `DEVELOPMENT_PLAN.md`.

- `tsc` now passes (it failed with 4 errors) and runs as part of `npm test`.
- A 27-test suite checks expressions, validation, layout, pagination, tier moves in both directions, and golden HTML/PDF files. I confirmed it fails when the bugs below are reintroduced.
- **Fixed: sort.** Numbers were sorted as text, so 7,305.60 came before 524.00 in a descending list.
- **Fixed: subreport.** PDF scaled positions but not fonts, which caused the overlapping text. Subreports now draw 1:1 in the item box in both PDF and HTML.
- **Fixed: barcode.** The sample's barcode value was an unquoted expression and printed `NaN`.
- **Added:** an injectable clock, so `Today()` no longer changes golden files each day.

Next is step 2, the Rust core, which must reproduce the golden files.

Full feature inventory (158 features from Crystal Reports and other engines, 72 missing from the plan): Feature inventory
