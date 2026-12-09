# Rust

Crate `reportdesigner`: a safe, synchronous API over the same engine every other SDK wraps (no FFI involved: it *is* the
engine). HTML and PDF output is byte-identical to the other languages.

```toml
[dependencies]
reportdesigner = "0.4"
serde_json = "1"
# reportdesigner = { version = "0.4", features = ["sqlite"] }     # ready-made SQLite data source (bundles SQLite)
```

Both crates are on crates.io (`rdnext-core` is the engine; depend on `reportdesigner`).

## Minimal use

```rust
use reportdesigner::{Engine, Request};
use serde_json::json;

fn main() -> Result<(), reportdesigner::Error> {
    let report: serde_json::Value = serde_json::from_str(&std::fs::read_to_string("invoice.report.json").unwrap()).unwrap();

    let request = Request::new(report)
        .parameter("Region", "EU")
        .parameter("MinAmount", 500)
        .data("invoices", vec![json!({ "InvoiceNo": "A-1", "Amount": 120.5 })])      // rows for `memory` sources
        .now("2026-11-26T09:00:00Z");                                               // optional: reproducible output

    let engine = Engine::new();
    std::fs::write("invoice.pdf", engine.render_pdf(&request)?).unwrap();           // Vec<u8>
    let html: String = engine.render_html(&request)?;
    let xlsx: Vec<u8> = engine.render_xlsx(&request)?;
    let docx: Vec<u8> = engine.render_docx(&request)?;
    Ok(())
}
```
A complete request document (the JSON the other SDKs send) loads with `Request::from_json(&text)?`. The runnable example
`crates/reportdesigner/examples/invoice.rs` renders any request file to `.pdf`, `.html`, `.xlsx` or `.docx`:

```
cargo run -p reportdesigner --example invoice -- sdk/fixtures/invoice-request.json out.pdf
```

## Data from a database

The engine calls your closure for every `sql` / `rest` source, with the report parameters already defaulted:

```rust
let mut engine = Engine::new();
engine.data_source(|call| {
    // call.name, call.kind ("sql"), call.connection, call.query, call.parameters (serde_json::Map)
    let (sql, names) = reportdesigner::bind_named(call.query.as_deref().unwrap_or(""));   // "@Region" -> "?"
    let values: Vec<_> = names.iter().map(|n| call.parameters.get(n)).collect();
    my_query(&sql, &values).map_err(|e| reportdesigner::Error(e.to_string()))             // -> Result<Vec<serde_json::Value>, Error>
});
```

Ready-made SQLite source (feature `sqlite`):

```rust
use reportdesigner::{Engine, SqliteProvider};
let mut engine = Engine::new();
engine.data_source(SqliteProvider::new().path("main", "sales.db").into_data_source());
```
The report's `connection` picks the entry (empty = the first); `@Name` binds the report parameter `Name` (missing = NULL).

**SQL Server / PostgreSQL / MySQL**: use your usual crate inside the closure (`tiberius`, `sqlx`, `tokio-postgres`, `odbc-api`, ...).
The engine is synchronous, so from async code either load the rows first and pass them with `Request::data` (simplest), or call
`tokio::runtime::Handle::current().block_on(...)` inside `tokio::task::block_in_place` / `spawn_blocking`.

Ready-made REST source (feature `rest`, a blocking HTTP GET):

```rust
use reportdesigner::{Engine, RestProvider};
let mut engine = Engine::new();
engine.data_source(RestProvider::new().base("main", "https://api.example.com/").into_data_source());
```
The report's `connection` picks the entry (empty = the first); `query` is a path joined onto the base URL (or a full
URL), with `@Name` tokens replaced by the URL-encoded report parameter `Name` (missing = empty string). The response
body must be JSON: an array, or an object with exactly one array-valued property (so `{"data": [...]}` works too).
For auth headers, another HTTP method, pagination, or a mock in tests, register a closure instead of a URL with
`.custom("main", |url, _headers| { ... })`.

Ready-made GraphQL source (feature `graphql`, a blocking HTTP POST):

```rust
use reportdesigner::{Engine, GraphqlProvider};
let mut engine = Engine::new();
engine.data_source(GraphqlProvider::new().endpoint("main", "https://api.example.com/graphql").into_data_source());
```
The report's `connection` picks the entry (empty = the first); `query` is the GraphQL query text itself (not a URL).
Report parameters are sent as GraphQL `variables`, matched by name. The response must be `{"data": {...}}` with no
(or an empty) top-level `errors` array; `data` must have exactly one field (the query's result), which must be an
array, or an object with exactly one array-valued property (one level deep, for Relay-style
`{"people": {"nodes": [...]}}` wrappers). For auth headers or a mock in tests, register a closure instead of a URL
with `.custom("main", |body| { ... })`.

## Fonts

```rust
engine.add_font(std::fs::read("NotoSansBengali-Regular.ttf").unwrap(), None, None, None)?;
engine.add_font(std::fs::read("NotoSans-Regular.ttf").unwrap(), None, None, None)?;
```
`family`, `bold` and `italic` default to what the font file says. `add_font` needs `&mut Engine`: configure the engine
first, then share it (`Arc<Engine>`); rendering takes `&self` and is thread-safe.

## axum

```rust
use axum::{extract::{Query, State}, http::header, response::IntoResponse, routing::get, Router};
use std::{collections::HashMap, sync::Arc};

struct App { engine: Engine, report: serde_json::Value }

async fn invoice(State(app): State<Arc<App>>, Query(q): Query<HashMap<String, String>>) -> impl IntoResponse {
    let region = q.get("region").cloned().unwrap_or_default();
    let rows = load_rows(&region).await;                                  // your async data access
    let pdf = tokio::task::spawn_blocking(move || {
        let request = Request::new(app.report.clone()).parameter("Region", region).data("invoices", rows);
        app.engine.render_pdf(&request)
    }).await.unwrap();
    match pdf {
        Ok(bytes) => ([(header::CONTENT_TYPE, "application/pdf")], bytes).into_response(),
        Err(e) => (axum::http::StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[tokio::main]
async fn main() {
    let mut engine = Engine::new();
    engine.add_font(std::fs::read("fonts/NotoSans-Regular.ttf").unwrap(), None, None, None).unwrap();
    let app = Arc::new(App { engine, report: serde_json::from_str(include_str!("../reports/invoice.report.json")).unwrap() });
    let router = Router::new().route("/invoice.pdf", get(invoice)).with_state(app);
    axum::serve(tokio::net::TcpListener::bind("0.0.0.0:3000").await.unwrap(), router).await.unwrap();
}
```

## actix-web

```rust
async fn invoice(app: web::Data<App>, q: web::Query<HashMap<String, String>>) -> actix_web::Result<HttpResponse> {
    let region = q.get("region").cloned().unwrap_or_default();
    let rows = load_rows(&region).await;
    let pdf = web::block(move || app.engine.render_pdf(&Request::new(app.report.clone()).parameter("Region", region).data("invoices", rows)))
        .await.map_err(actix_web::error::ErrorInternalServerError)?
        .map_err(actix_web::error::ErrorInternalServerError)?;
    Ok(HttpResponse::Ok().content_type("application/pdf").body(pdf))
}
// App { engine: Engine, report: Value } registered with web::Data::new(...) (Engine is Send + Sync)
```

## CLI tools, batch jobs

Everything above works in plain `main`: read the report and data, call `render_*`, write the bytes. Use a fixed `.now(...)`
in tests and snapshot the PDF or HTML.

## Lower-level crates

`reportdesigner` re-exports the engine as `reportdesigner::core` (crate `rdnext-core`: parsing, expression language, layout,
renderers). Use it directly if you need the layout/scene model; the `Engine`/`Request` API above is the stable surface.
`rdnext-wasm` and `rdnext-capi` are the WebAssembly and C ABI wrappers of the same engine and are not published to crates.io.

## Troubleshooting

- `fonts cannot be added while a render is running`: call `add_font` before sharing the engine across threads/tasks.
- Build time: the `sqlite` feature compiles SQLite from C (needs a C compiler); leave it off if you do not need it.
