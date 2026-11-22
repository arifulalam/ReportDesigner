use indexmap::IndexMap;
use rdnext_core::dates;
use rdnext_core::layout::{layout, RenderOptions};
use rdnext_core::render_html::render_html;
use rdnext_core::schema::ReportDef;
use rdnext_core::Value;
use serde_json::Value as J;
use std::path::PathBuf;
use std::sync::Arc;

fn root() -> PathBuf { PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..") }

#[test]
fn invoice_html_matches_golden_byte_for_byte() {
    let sample = root().join("packages/sample");
    let load = |f: &str| -> ReportDef { serde_json::from_str(&std::fs::read_to_string(sample.join(f)).unwrap()).unwrap() };
    let layout_doc: J = serde_json::from_str(&std::fs::read_to_string(root().join("conformance/layout.json")).unwrap()).unwrap();
    // same deterministic invoice rows the TypeScript golden test uses
    let mem = &layout_doc["cases"][0]["memoryData"];
    let memory_data: IndexMap<String, Arc<Vec<Value>>> = mem.as_object().unwrap().iter().map(|(k, v)| (k.clone(), Arc::new(v.as_array().unwrap().iter().map(Value::from_json).collect()))).collect();
    let mut reports: IndexMap<String, Arc<ReportDef>> = IndexMap::new();
    reports.insert("region-customers.subreport.json".into(), Arc::new(load("region-customers.subreport.json")));
    let resolver = |r: &str| reports.get(r).cloned();
    let opts = RenderOptions {
        parameters: [("MinAmount".to_string(), Value::Num(500.0)), ("Region".to_string(), Value::str(""))].into_iter().collect(),
        memory_data, resolver: Some(&resolver), now: Some(dates::parse_iso("2026-11-19T12:00:00Z")), entitlements: None,
    };
    let result = layout(Arc::new(load("invoice.report.json")), &opts).unwrap();
    let html = render_html(&result).unwrap();
    let golden = std::fs::read_to_string(root().join("packages/core/test/golden/invoice.html")).unwrap();
    if html != golden {
        let at = html.bytes().zip(golden.bytes()).position(|(a, b)| a != b).unwrap_or(html.len().min(golden.len()));
        let ctx = |s: &str| s.chars().skip(at.saturating_sub(80)).take(200).collect::<String>();
        panic!("HTML differs from golden at byte {at} (rust {} bytes, golden {} bytes)\n--- rust ---\n{}\n--- golden ---\n{}", html.len(), golden.len(), ctx(&html), ctx(&golden));
    }
}
