//! JSON-in / bytes-out API shared by every host binding (WASM now, C ABI next).
//! Hosts never touch the engine's internal types: they send one request document and get a string or bytes.
//!
//! ```json
//! { "report": { ... }, "format": "html" | "pdf",
//!   "parameters": { "Region": "EU" }, "data": { "invoices": [ {...} ] },
//!   "subreports": { "region.subreport.json": { ... } },
//!   "now": "2026-11-22T09:00:00Z", "tier": "community" | "pro" | "enterprise", "grants": ["feature.key"] }
//! ```
use crate::data::{DataProvider, DefaultDataProvider, Rows};
use crate::dates;
use crate::features::{default_manifest, features_used_by, Entitlements, Tier};
use crate::fonts::FontRegistry;
use crate::layout::{layout, RenderOptions};
use crate::render_html::render_html;
use crate::render_pdf::render_pdf_with_fonts;
use crate::schema::{DataSourceDef, DataSourceType, ReportDef};
use crate::value::Value;
use indexmap::IndexMap;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    report: ReportDef,
    #[serde(default)]
    parameters: IndexMap<String, serde_json::Value>,
    #[serde(default)]
    data: IndexMap<String, Vec<serde_json::Value>>,
    #[serde(default)]
    subreports: HashMap<String, ReportDef>,
    /// ISO-8601 UTC; strongly recommended (required on WASM, which has no wall clock)
    now: Option<String>,
    /// omit to skip licence checks
    tier: Option<Tier>,
    #[serde(default)]
    grants: Vec<String>,
    /// render limits for untrusted reports and data; see [`Limits`]
    limits: Option<Limits>,
    /// `format: "options"` only: the parameter whose value list to return
    parameter: Option<String>,
}

/// Request-level render limits (all optional): the most rows one report or subreport may lay out (default 1,000,000)
#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct Limits { max_rows: Option<usize> }

pub enum Output { Html(String), Pdf(Vec<u8>), Xlsx(Vec<u8>), Docx(Vec<u8>), Csv(String), Escpos(Vec<u8>), Zpl(Vec<u8>), Epl(Vec<u8>), Json(String) }

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Format { Html, Pdf, Xlsx, Docx, Csv, Escpos, Zpl, Epl, Options }

fn parse(req: &str) -> Result<Request, String> { serde_json::from_str(req).map_err(|e| format!("bad request: {e}")) }

/// Host callback that fetches rows for a non-inline source (SQL, REST, …) given the report parameters in effect.
pub type HostData<'a> = &'a dyn Fn(&DataSourceDef, &IndexMap<String, Value>) -> Result<Vec<serde_json::Value>, String>;

struct Composite<'a> { default: DefaultDataProvider, host: HostData<'a> }
impl DataProvider for Composite<'_> {
    fn load(&self, ds: &DataSourceDef, def: &ReportDef, params: &IndexMap<String, Value>) -> Result<Rows, String> {
        match ds.kind {
            DataSourceType::Inline | DataSourceType::Memory => self.default.load(ds, def, params),
            _ => (self.host)(ds, params).map(|rows| Arc::new(rows.iter().map(Value::from_json).collect())),
        }
    }
}

/// Parameter values as JSON, for host callbacks (dates become ISO-8601 UTC strings, undefined becomes null).
pub fn value_to_json(v: &Value) -> serde_json::Value {
    use serde_json::Value as J;
    match v {
        Value::Undefined | Value::Null => J::Null,
        Value::Bool(b) => J::Bool(*b),
        Value::Num(n) => serde_json::Number::from_f64(*n).map_or(J::Null, J::Number),
        Value::Str(s) => J::String(s.to_string()),
        Value::Date(t) => J::String(dates::iso_string(*t)),
        Value::Array(a) => J::Array(a.iter().map(value_to_json).collect()),
        Value::Object(m) => J::Object(m.iter().map(|(k, v)| (k.clone(), value_to_json(v))).collect()),
    }
}

/// The manifest feature id that licenses producing this output format itself (distinct from
/// whatever report-content features a given report happens to use). `None` for `Options`,
/// which isn't an export.
fn format_feature(format: Format) -> Option<&'static str> {
    match format {
        Format::Pdf => Some("export.pdf"),
        Format::Html => Some("export.html"),
        Format::Xlsx => Some("export.xlsx"),
        Format::Docx => Some("export.docx"),
        Format::Csv => Some("export.csv"),
        Format::Escpos => Some("export.pos-escpos"),
        Format::Zpl | Format::Epl => Some("export.label-printers"),
        Format::Options => None,
    }
}

fn run(req: Request, format: Format, fonts: Arc<FontRegistry>, host: Option<HostData>) -> Result<Output, String> {
    let Request { report, parameters, data, subreports, now, tier, grants, limits, parameter } = req;
    let subs: HashMap<String, Arc<ReportDef>> = subreports.into_iter().map(|(k, v)| (k, Arc::new(v))).collect();
    let resolver = |r: &str| subs.get(r).cloned();
    let ent = tier.map(|t| Entitlements::new(t, grants, default_manifest()));
    if let (Some(e), Some(key)) = (&ent, format_feature(format)) {
        if !e.has(key) { return Err(format!("format '{key}' requires a higher edition")); }
    }
    let now_ms = match now { Some(s) => { let t = dates::parse_iso(&s); if t.is_nan() { return Err(format!("bad request: 'now' is not an ISO-8601 date: {s}")); } Some(t) } None => None };
    let memory_data: IndexMap<String, Rows> = data.iter().map(|(k, rows)| (k.clone(), Arc::new(rows.iter().map(Value::from_json).collect()))).collect();
    let composite = host.map(|h| Composite { default: DefaultDataProvider { memory_data: memory_data.clone() }, host: h });
    let opts = RenderOptions {
        parameters: parameters.iter().map(|(k, v)| (k.clone(), Value::from_json(v))).collect(),
        memory_data,
        resolver: Some(&resolver), now: now_ms, entitlements: ent.as_ref(), provider: composite.as_ref().map(|c| c as &dyn DataProvider),
        max_rows: limits.and_then(|l| l.max_rows),
    };
    if format == Format::Options {
        let name = parameter.ok_or("bad request: format 'options' needs a 'parameter' name")?;
        return crate::params::parameter_options(&report, &name, &opts.parameters, opts.provider.unwrap_or(&DefaultDataProvider { memory_data: opts.memory_data.clone() })).map(Output::Json);
    }
    let result = layout(Arc::new(report), &opts).map_err(|e| e.to_string())?;
    match format {
        Format::Pdf => render_pdf_with_fonts(&result, fonts).map(Output::Pdf).map_err(|e| e.0),
        Format::Html => render_html(&result).map(Output::Html).map_err(|e| e.0),
        Format::Xlsx => crate::export_xlsx::render_xlsx(&result).map(Output::Xlsx),
        Format::Docx => crate::export_docx::render_docx(&result).map(Output::Docx),
        Format::Csv => crate::export_csv::render_csv(&result).map(Output::Csv),
        Format::Escpos => crate::export_escpos::render_escpos(&result, &fonts).map(Output::Escpos),
        Format::Zpl => crate::export_label::render_zpl(&result, &fonts).map(Output::Zpl),
        Format::Epl => crate::export_label::render_epl(&result, &fonts).map(Output::Epl),
        Format::Options => unreachable!(),
    }
}

/// Render per the request's `format` (default html).
pub fn render(req_json: &str, fonts: Arc<FontRegistry>) -> Result<Output, String> { render_with(req_json, fonts, None) }

/// Like [`render`], with a host callback that supplies rows for SQL/REST/… data sources.
pub fn render_with(req_json: &str, fonts: Arc<FontRegistry>, host: Option<HostData>) -> Result<Output, String> {
    let v: serde_json::Value = serde_json::from_str(req_json).map_err(|e| format!("bad request: {e}"))?;
    let format = match v.get("format").and_then(|f| f.as_str()) {
        None | Some("html") => Format::Html, Some("pdf") => Format::Pdf, Some("xlsx") => Format::Xlsx, Some("docx") => Format::Docx, Some("csv") => Format::Csv, Some("escpos") => Format::Escpos, Some("zpl") => Format::Zpl, Some("epl") => Format::Epl, Some("options") => Format::Options,
        Some(o) => return Err(format!("bad request: unknown format '{o}'")),
    };
    run(parse(req_json)?, format, fonts, host)
}

/// Feature keys a report uses and which of them need a higher tier than `tier` (default community), as JSON.
pub fn features_used(report_json: &str, tier: Option<&str>) -> Result<String, String> {
    let def: ReportDef = serde_json::from_str(report_json).map_err(|e| format!("bad report: {e}"))?;
    let t: Tier = match tier { Some(t) => serde_json::from_value(serde_json::Value::String(t.into())).map_err(|_| format!("unknown tier '{t}'"))?, None => Tier::Community };
    let used = features_used_by(&def, None);
    let ent = Entitlements::new(t, [], default_manifest());
    let unl: Vec<serde_json::Value> = ent.unlicensed(&def, None).into_iter().map(|(k, tier)| serde_json::json!({ "feature": k, "tier": format!("{tier:?}").to_lowercase() })).collect();
    Ok(serde_json::json!({ "used": used, "unlicensed": unl }).to_string())
}

#[cfg(test)]
mod format_feature_tests {
    use super::*;
    #[test]
    fn every_non_options_format_maps_to_a_manifest_feature() {
        for f in [Format::Pdf, Format::Html, Format::Xlsx, Format::Docx, Format::Csv, Format::Escpos, Format::Zpl, Format::Epl] {
            let key = format_feature(f).unwrap_or_else(|| panic!("{f:?} has no feature mapping"));
            assert!(default_manifest().features.contains_key(key), "'{key}' (for {f:?}) is not in the manifest");
        }
        assert_eq!(format_feature(Format::Options), None);
    }
}
