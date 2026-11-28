# ReportDesigner

An open-source (Apache-2.0) report engine and visual designer in the spirit of Crystal Reports. Design a report once, then render it
from **C#/VB.NET, Node.js, Python, PHP, Java, Rust, the browser, or any language that can call C** to **HTML, PDF, Excel and Word**.
SQL Server and SQLite are the first databases; any other source works through your own rows or a small callback.

- **One engine, every language.** A Rust core is wrapped by thin SDKs; HTML and PDF come out **byte-identical** in all of them.
- **Real report features.** Bands and groups, running totals and summaries, parameters, expressions, subreports, cross-tabs, charts,
  barcodes and QR codes, sparklines, images, conditional formatting, page headers/footers.
- **Real-world text.** Embedded subset fonts, Bengali/Arabic/Indic shaping, right-to-left and mixed-direction lines, font fallback.
- **No moving parts.** No browser, no LibreOffice, no system fonts, no network, no files read by the engine.
- **Visual designer** (React, runs in any browser) that saves the report as a JSON file.

## Quick start

| Language | Install | Render |
|---|---|---|
| C# / VB.NET (.NET Framework 4.6.1+ and .NET 6+) | `dotnet add package ReportDesigner` | `new ReportEngine().RenderPdf(ReportRequest.FromFile("invoice.report.json"))` |
| Node.js | `npm i @syncmachine/reportdesigner` | `new ReportEngine().renderPdf({ report, data })` |
| Python | `pip install reportdesigner` | `ReportEngine().render_pdf(report, data={...})` |
| PHP | `composer require reportdesigner/reportdesigner` | `(new ReportEngine())->renderPdf($request)` |
| Java / Kotlin | `io.github.arifulalam:reportdesigner` | `new ReportEngine().renderPdf(requestJson)` |
| Rust | `cargo add reportdesigner` | `Engine::new().render_pdf(&request)?` |

Packages appear on each registry with the first release; until then use the artifacts of the GitHub release or build from source.

## Documentation

Start at **[docs/README.md](docs/README.md)**: concepts, then one page per language with its frameworks (ASP.NET, WinForms/WPF,
Express, NestJS, Next.js, Django, Flask, FastAPI, Laravel, Symfony, CodeIgniter, WordPress, Spring Boot, axum, actix, React/Angular/Vue
and more), the C ABI for every other language, and how to add a new language or framework binding.

Also: [CHANGELOG](CHANGELOG.md) · [development plan](DEVELOPMENT_PLAN.md) · [release guide](RELEASING.md) · [SDK overview](sdk/README.md).

## Repository layout

| Path | What |
|---|---|
| `crates/rdnext-core` | the engine (Rust) |
| `crates/reportdesigner` | the Rust SDK |
| `crates/rdnext-capi`, `crates/rdnext-wasm` | C ABI and WebAssembly wrappers |
| `packages/core` | TypeScript reference implementation: the specification and the source of the golden test files |
| `apps/designer`, `apps/preview` | the visual designer and the WASM preview page |
| `dotnet`, `sdk/node`, `sdk/python`, `sdk/php`, `sdk/java` | language SDKs |
| `conformance`, `sdk/fixtures` | cross-implementation test data |
| `docs` | integration guides and runnable examples |

## Build and test

```
cargo test                       # engine, Rust SDK, conformance against the TypeScript output
npm ci && npm test               # TypeScript reference engine
npm run build -w @rdnext/designer && npm run test:e2e -w @rdnext/designer     # designer
```
Each SDK has its own suite (see `sdk/README.md`); CI runs all of them on Linux, Windows and macOS.

## Licence

Apache-2.0.
