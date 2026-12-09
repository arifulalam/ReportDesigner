//! ReportDesigner for Rust.
//!
//! ```no_run
//! use reportdesigner::{Engine, Request};
//! # fn main() -> Result<(), reportdesigner::Error> {
//! let report: serde_json::Value = serde_json::from_str(&std::fs::read_to_string("invoice.report.json").unwrap()).unwrap();
//! let request = Request::new(report)
//!     .parameter("Region", "EU")
//!     .data("invoices", vec![serde_json::json!({ "InvoiceNo": "A-1", "Amount": 120.5 })])
//!     .now("2026-01-01T00:00:00Z");
//! let engine = Engine::new();
//! std::fs::write("invoice.pdf", engine.render_pdf(&request)?).unwrap();
//! # Ok(()) }
//! ```
//!
//! The engine is synchronous and does no I/O of its own: data comes from the request (`data`) or from the
//! data-source callback you register with [`Engine::data_source`]; fonts are bytes you hand to
//! [`Engine::add_font`]. HTML and PDF output is byte-identical to every other ReportDesigner SDK.
mod sql;
#[cfg(feature = "sqlite")]
mod sqlite;
#[cfg(feature = "rest")]
mod rest;
#[cfg(feature = "graphql")]
mod graphql;

pub use rdnext_core as core;
pub use sql::bind_named;
#[cfg(feature = "sqlite")]
pub use sqlite::SqliteProvider;
#[cfg(feature = "rest")]
pub use rest::RestProvider;
#[cfg(feature = "graphql")]
pub use graphql::GraphqlProvider;

use indexmap::IndexMap;
use rdnext_core::api::{self, Output};
use rdnext_core::fonts::FontRegistry;
use serde_json::{json, Map, Value as Json};
use std::fmt;
use std::sync::Arc;

/// Error from the engine or from your data-source callback.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error(pub String);
impl fmt::Display for Error { fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str(&self.0) } }
impl std::error::Error for Error {}
impl From<String> for Error { fn from(s: String) -> Self { Error(s) } }
impl From<&str> for Error { fn from(s: &str) -> Self { Error(s.to_string()) } }

/// What the engine asks your data-source callback for.
#[derive(Debug, Clone)]
pub struct SourceCall {
    /// the data source's name in the report
    pub name: String,
    /// `"sql"`, `"rest"`, `"csv"`, ... as written in the report
    pub kind: String,
    /// host-registered connection name (SQL), if the report names one
    pub connection: Option<String>,
    pub query: Option<String>,
    /// report parameters in effect (defaults applied), as JSON (dates are ISO-8601 UTC strings)
    pub parameters: Map<String, Json>,
}

type DataFn = dyn Fn(&SourceCall) -> Result<Vec<Json>, Error> + Send + Sync;

/// One render request: the report definition plus parameters and data.
#[derive(Debug, Clone)]
pub struct Request {
    doc: Map<String, Json>,
}

impl Request {
    /// `report` is the report definition JSON (the file the designer saves).
    pub fn new(report: Json) -> Self {
        let mut doc = Map::new();
        doc.insert("report".into(), report);
        Request { doc }
    }

    /// Parse a complete request document (`{ report, parameters, data, ... }`).
    pub fn from_json(text: &str) -> Result<Self, Error> {
        match serde_json::from_str::<Json>(text) {
            Ok(Json::Object(doc)) => Ok(Request { doc }),
            Ok(_) => Err("request must be a JSON object".into()),
            Err(e) => Err(Error(format!("bad request: {e}"))),
        }
    }

    fn section(&mut self, key: &str) -> &mut Map<String, Json> {
        let e = self.doc.entry(key.to_string()).or_insert_with(|| Json::Object(Map::new()));
        if !e.is_object() { *e = Json::Object(Map::new()); }
        e.as_object_mut().expect("object")
    }

    /// A report parameter (`?Name` in expressions).
    pub fn parameter(mut self, name: &str, value: impl Into<Json>) -> Self {
        self.section("parameters").insert(name.to_string(), value.into());
        self
    }

    /// Rows for an inline/memory data source named `source`.
    pub fn data(mut self, source: &str, rows: Vec<Json>) -> Self {
        self.section("data").insert(source.to_string(), Json::Array(rows));
        self
    }

    /// A subreport definition, keyed by the path the report refers to.
    pub fn subreport(mut self, path: &str, report: Json) -> Self {
        self.section("subreports").insert(path.to_string(), report);
        self
    }

    /// "Now" as ISO-8601 UTC. Set it for reproducible output (dates in headers/footers).
    pub fn now(mut self, iso_utc: &str) -> Self {
        self.doc.insert("now".into(), json!(iso_utc));
        self
    }

    /// Licence tier to check the report against (`"community"`, `"pro"`, `"enterprise"`); omit to skip checks.
    pub fn tier(mut self, tier: &str) -> Self {
        self.doc.insert("tier".into(), json!(tier));
        self
    }

    /// An extra feature grant (see `features_used`).
    pub fn grant(mut self, feature: &str) -> Self {
        let g = self.doc.entry("grants").or_insert_with(|| json!([]));
        if let Some(a) = g.as_array_mut() { a.push(json!(feature)); }
        self
    }

    /// The request as a JSON document (what the other SDKs send).
    pub fn to_json(&self) -> String { Json::Object(self.doc.clone()).to_string() }

    fn with_format(&self, format: &str) -> String {
        let mut d = self.doc.clone();
        d.insert("format".into(), json!(format));
        Json::Object(d).to_string()
    }
}

/// The report engine. Cheap to create; keep one per process if you register fonts.
pub struct Engine {
    fonts: Arc<FontRegistry>,
    data: Option<Box<DataFn>>,
}

impl Default for Engine { fn default() -> Self { Self::new() } }

impl Engine {
    pub fn new() -> Self { Engine { fonts: Arc::new(FontRegistry::new()), data: None } }

    /// Register a TrueType/OpenType font (bytes of a `.ttf`/`.otf`/`.ttc` face). Without
    /// `family`/`bold`/`italic` they are read from the font. Fonts are subset into the PDF; Bengali, Arabic
    /// and other complex scripts are shaped, mixed-direction lines are reordered, and characters missing from a
    /// face fall back to another registered face.
    pub fn add_font(&mut self, bytes: Vec<u8>, family: Option<&str>, bold: Option<bool>, italic: Option<bool>) -> Result<&mut Self, Error> {
        let reg = Arc::get_mut(&mut self.fonts).ok_or_else(|| Error("fonts cannot be added while a render is running".into()))?;
        reg.add(bytes, family, bold, italic).map_err(Error)?;
        Ok(self)
    }

    /// Callback that supplies rows for `sql`, `rest`, ... sources (inline and memory sources are served by the engine).
    pub fn data_source<F>(&mut self, f: F) -> &mut Self
    where F: Fn(&SourceCall) -> Result<Vec<Json>, Error> + Send + Sync + 'static {
        self.data = Some(Box::new(f));
        self
    }

    fn run(&self, request: &Request, format: &str) -> Result<Output, Error> {
        let text = request.with_format(format);
        let out = match &self.data {
            None => api::render(&text, self.fonts.clone()),
            Some(cb) => {
                let host = move |ds: &rdnext_core::schema::DataSourceDef, params: &IndexMap<String, rdnext_core::value::Value>| -> Result<Vec<Json>, String> {
                    let parameters: Map<String, Json> = params.iter().map(|(k, v)| (k.clone(), api::value_to_json(v))).collect();
                    let kind = serde_json::to_value(&ds.kind).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
                    let call = SourceCall { name: ds.name.clone(), kind, connection: ds.connection.clone(), query: ds.query.clone(), parameters };
                    cb(&call).map_err(|e| e.0)
                };
                api::render_with(&text, self.fonts.clone(), Some(&host))
            }
        };
        out.map_err(Error)
    }

    pub fn render_html(&self, request: &Request) -> Result<String, Error> {
        match self.run(request, "html")? { Output::Html(h) => Ok(h), _ => Err("engine returned the wrong format".into()) }
    }
    pub fn render_pdf(&self, request: &Request) -> Result<Vec<u8>, Error> {
        match self.run(request, "pdf")? { Output::Pdf(b) => Ok(b), _ => Err("engine returned the wrong format".into()) }
    }
    /// Excel workbook (`.xlsx`).
    pub fn render_xlsx(&self, request: &Request) -> Result<Vec<u8>, Error> {
        match self.run(request, "xlsx")? { Output::Xlsx(b) => Ok(b), _ => Err("engine returned the wrong format".into()) }
    }
    /// ESC/POS bytes for a thermal receipt printer (code page 858; send them to the printer as they are).
    pub fn render_escpos(&self, request: &Request) -> Result<Vec<u8>, Error> {
        match self.run(request, "escpos")? { Output::Escpos(b) => Ok(b), _ => Err("engine returned the wrong format".into()) }
    }
    /// Zebra ZPL II bytes for a label printer (one `^XA`...`^XZ` block per page).
    pub fn render_zpl(&self, request: &Request) -> Result<Vec<u8>, Error> {
        match self.run(request, "zpl")? { Output::Zpl(b) => Ok(b), _ => Err("engine returned the wrong format".into()) }
    }
    /// Eltron/Zebra EPL2 bytes for a label printer (one `N`...`P1` block per page).
    pub fn render_epl(&self, request: &Request) -> Result<Vec<u8>, Error> {
        match self.run(request, "epl")? { Output::Epl(b) => Ok(b), _ => Err("engine returned the wrong format".into()) }
    }

    /// The value list of a query-backed or cascading parameter (`[{"label":..,"value":..}]`); the request's parameters are the values chosen so far.
    pub fn parameter_options(&self, request: &Request, parameter: &str) -> Result<Vec<Json>, Error> {
        let mut doc = request.doc.clone();
        doc.insert("parameter".into(), json!(parameter));
        match self.run(&Request { doc }, "options")? {
            Output::Json(s) => serde_json::from_str::<Vec<Json>>(&s).map_err(|e| Error(e.to_string())),
            _ => Err("engine returned the wrong format".into()),
        }
    }

    /// CSV text (UTF-8 with a byte-order mark), numbers raw and dates ISO-8601.
    pub fn render_csv(&self, request: &Request) -> Result<String, Error> {
        match self.run(request, "csv")? { Output::Csv(s) => Ok(s), _ => Err("engine returned the wrong format".into()) }
    }
    /// Word document (`.docx`).
    pub fn render_docx(&self, request: &Request) -> Result<Vec<u8>, Error> {
        match self.run(request, "docx")? { Output::Docx(b) => Ok(b), _ => Err("engine returned the wrong format".into()) }
    }
}

/// Features a report uses and which of them need a higher tier than `tier` (default `"community"`), as JSON:
/// `{ "used": [...], "unlicensed": [{ "feature": "...", "tier": "pro" }] }`.
pub fn features_used(report: &Json, tier: Option<&str>) -> Result<Json, Error> {
    let text = api::features_used(&report.to_string(), tier).map_err(Error)?;
    serde_json::from_str(&text).map_err(|e| Error(e.to_string()))
}
