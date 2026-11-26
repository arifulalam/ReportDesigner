# reportdesigner

Crystal-Reports-class reports for Rust: design a report once (JSON, saved by the ReportDesigner designer), render it to
**HTML, PDF, Excel and Word** from your data. No I/O, no system fonts, no runtime dependencies on other tools.

```toml
[dependencies]
reportdesigner = "0.3"
# reportdesigner = { version = "0.3", features = ["sqlite"] }   # ready-made SQLite data source
```

```rust
use reportdesigner::{Engine, Request};

let report: serde_json::Value = serde_json::from_str(&std::fs::read_to_string("invoice.report.json")?)?;
let request = Request::new(report)
    .parameter("Region", "EU")
    .data("invoices", rows)               // Vec<serde_json::Value>
    .now("2026-01-01T00:00:00Z");         // fixed time = reproducible output

let mut engine = Engine::new();
engine.add_font(std::fs::read("NotoSansBengali-Regular.ttf")?, None, None, None)?;   // optional, for non-Latin text
let pdf = engine.render_pdf(&request)?;
```

Data from a database: register a callback; the engine calls it for every `sql`/`rest` source with the report parameters
already defaulted.

```rust
engine.data_source(|call| {
    // call.name, call.kind ("sql"), call.connection, call.query, call.parameters
    let (sql, names) = reportdesigner::bind_named(call.query.as_deref().unwrap_or(""));   // @Region -> ?
    let values: Vec<_> = names.iter().map(|n| call.parameters.get(n)).collect();
    run_query(&sql, &values).map_err(|e| reportdesigner::Error(e.to_string()))
});
```

With the `sqlite` feature, `SqliteProvider::new().path("main", "sales.db").into_data_source()` does this for you. For SQL Server use
`tiberius` (or `odbc-api`) inside the callback; the engine is synchronous, so use `tokio::runtime::Handle::block_on` or
`block_in_place` from async code, or fetch rows first and pass them with `Request::data`.

Output is identical, byte for byte, to the .NET, Node, Python, Java and PHP SDKs and the browser (WASM) build.
Docs: <https://github.com/arifulalam/ReportDesigner/tree/main/docs>. Licence: Apache-2.0.
