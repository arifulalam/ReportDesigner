# reportdesigner (Rust)

Render **ReportDesigner** reports to PDF, HTML, Excel and Word from Rust. A safe, synchronous API over the engine itself (no FFI).

```toml
[dependencies]
reportdesigner = "0.4"
serde_json = "1"
# reportdesigner = { version = "0.4", features = ["sqlite"] }   # ready-made SQLite data source (bundles SQLite)
```

## Quick start

```rust
use reportdesigner::{Engine, Request};
use serde_json::json;

fn main() -> Result<(), reportdesigner::Error> {
    let report: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string("invoice.report.json").unwrap()).unwrap();

    let request = Request::new(report)
        .parameter("Region", "EU")
        .data("invoices", vec![json!({ "InvoiceNo": "A-1", "Amount": 120.5 })])
        .now("2026-11-26T09:00:00Z");                    // optional: reproducible output

    let engine = Engine::new();
    std::fs::write("invoice.pdf", engine.render_pdf(&request)?).unwrap();
    let html: String = engine.render_html(&request)?;
    let xlsx: Vec<u8> = engine.render_xlsx(&request)?;
    let docx: Vec<u8> = engine.render_docx(&request)?;
    Ok(())
}
```
`Request::from_json(&text)?` loads a complete request document. Runnable example: `cargo run -p reportdesigner --example invoice` in the repository.

## Data

Register a callback; the engine calls it for every `sql` / `rest` data source with the report parameters already defaulted:

```rust
let mut engine = Engine::new();
engine.data_source(|call| {
    let (sql, names) = reportdesigner::bind_named(call.query.as_deref().unwrap_or(""));   // "@Region" -> "?"
    let values: Vec<_> = names.iter().map(|n| call.parameters.get(n)).collect();
    my_query(&sql, &values).map_err(|e| reportdesigner::Error(e.to_string()))
});
```
With the `sqlite` feature, `SqliteProvider::new().path("main", "sales.db").into_data_source()` does this for you. For other databases fetch rows first and pass them with `Request::data`.

## Fonts

Built-in fonts cover Latin text. For other scripts (Bengali, Arabic, Hindi, CJK ...) add a font once at startup; text in the report then uses it, with automatic fallback between fonts:

```rust
engine.add_font(std::fs::read("NotoSansBengali-Regular.ttf")?, None, None, None)?;
```

## What you get

- **Real report features:** bands and groups, running totals and summaries, parameters, expressions, subreports, cross-tabs, charts, barcodes and QR codes, sparklines, images, conditional formatting, page headers and footers.
- **Four outputs from one definition:** HTML, PDF, Excel (.xlsx) and Word (.docx).
- **Real-world text:** embedded subset fonts, Bengali / Arabic / Indic shaping, right-to-left and mixed-direction lines, font fallback.
- **Nothing else to install:** no browser, no LibreOffice, no system fonts, no network access. The engine does not read files; you pass data in.
- **Identical output everywhere:** HTML and PDF are byte-for-byte the same in every language (verified against golden files in CI).
- **Visual designer:** reports are JSON files created in the ReportDesigner designer (runs in any browser), or written by hand.

## Framework guides

axum, actix-web and command-line examples: <https://github.com/arifulalam/ReportDesigner/blob/main/docs/rust.md>.


## Other languages

The same engine is available for [.NET](https://www.nuget.org/packages/ReportDesigner), [Node.js](https://www.npmjs.com/package/@syncmachine/reportdesigner), [Python](https://pypi.org/project/reportdesigner/), [Rust](https://crates.io/crates/reportdesigner), Java and PHP, and for any other language through a small C interface. Guides for each language and its frameworks: <https://github.com/arifulalam/ReportDesigner/blob/main/docs>.

## Links

- Documentation: <https://github.com/arifulalam/ReportDesigner/blob/main/docs>
- Source and issues: <https://github.com/arifulalam/ReportDesigner>
- Changelog: <https://github.com/arifulalam/ReportDesigner/blob/main/CHANGELOG.md>

## Licence

Apache-2.0. See `LICENSE`.
