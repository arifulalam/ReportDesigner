//! JSON-in / bytes-out API shared by every host binding (WASM now, C ABI next).
//! Hosts never touch the engine's internal types: they send one request document and get a string or bytes.
//!
//! ```json
//! { "report": { ... }, "format": "html" | "pdf",
//!   "parameters": { "Region": "EU" }, "data": { "invoices": [ {...} ] },
//!   "subreports": { "region.subreport.json": { ... } },
//!   "now": "2026-11-22T09:00:00Z", "tier": "community" | "pro" | "enterprise", "grants": ["feature.key"] }
//! ```
use crate::dates;
use crate::features::{default_manifest, features_used_by, Entitlements, Tier};
use crate::fonts::FontRegistry;
use crate::layout::{layout, RenderOptions};
use crate::render_html::render_html;
use crate::render_pdf::render_pdf_with_fonts;
use crate::schema::ReportDef;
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
}

pub enum Output { Html(String), Pdf(Vec<u8>) }

fn parse(req: &str) -> Result<Request, String> { serde_json::from_str(req).map_err(|e| format!("bad request: {e}")) }

fn run(req: Request, as_pdf: bool, fonts: Arc<FontRegistry>) -> Result<Output, String> {
    let Request { report, parameters, data, subreports, now, tier, grants } = req;
    let subs: HashMap<String, Arc<ReportDef>> = subreports.into_iter().map(|(k, v)| (k, Arc::new(v))).collect();
    let resolver = |r: &str| subs.get(r).cloned();
    let ent = tier.map(|t| Entitlements::new(t, grants, default_manifest()));
    let now_ms = match now { Some(s) => { let t = dates::parse_iso(&s); if t.is_nan() { return Err(format!("bad request: 'now' is not an ISO-8601 date: {s}")); } Some(t) } None => None };
    let opts = RenderOptions {
        parameters: parameters.iter().map(|(k, v)| (k.clone(), Value::from_json(v))).collect(),
        memory_data: data.iter().map(|(k, rows)| (k.clone(), Arc::new(rows.iter().map(Value::from_json).collect()))).collect(),
        resolver: Some(&resolver), now: now_ms, entitlements: ent.as_ref(),
    };
    let result = layout(Arc::new(report), &opts).map_err(|e| e.to_string())?;
    if as_pdf { render_pdf_with_fonts(&result, fonts).map(Output::Pdf).map_err(|e| e.0) } else { render_html(&result).map(Output::Html).map_err(|e| e.0) }
}

/// Render per the request's `format` (default html).
pub fn render(req_json: &str, fonts: Arc<FontRegistry>) -> Result<Output, String> {
    let v: serde_json::Value = serde_json::from_str(req_json).map_err(|e| format!("bad request: {e}"))?;
    let pdf = match v.get("format").and_then(|f| f.as_str()) { None | Some("html") => false, Some("pdf") => true, Some(o) => return Err(format!("bad request: unknown format '{o}'")) };
    run(parse(req_json)?, pdf, fonts)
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
