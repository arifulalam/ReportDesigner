use rdnext_core::api::{features_used, render, Output};
use rdnext_core::fonts::FontRegistry;
use std::path::PathBuf;
use std::sync::Arc;

fn root() -> PathBuf { PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..") }

fn request(format: &str, extra: serde_json::Value) -> String {
    let sample = root().join("packages/sample");
    let load = |f: &str| -> serde_json::Value { serde_json::from_str(&std::fs::read_to_string(sample.join(f)).unwrap()).unwrap() };
    let layout_doc: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(root().join("conformance/layout.json")).unwrap()).unwrap();
    let mut r = serde_json::json!({
        "report": load("invoice.report.json"), "format": format,
        "parameters": { "MinAmount": 500, "Region": "" },
        "data": layout_doc["cases"][0]["memoryData"],
        "subreports": { "region-customers.subreport.json": load("region-customers.subreport.json") },
        "now": "2026-11-19T12:00:00Z"
    });
    for (k, v) in extra.as_object().unwrap() { r[k] = v.clone(); }
    r.to_string()
}

#[test]
fn json_api_reproduces_the_golden_files() {
    let golden_html = std::fs::read_to_string(root().join("packages/core/test/golden/invoice.html")).unwrap();
    let Output::Html(h) = render(&request("html", serde_json::json!({})), Arc::new(FontRegistry::new())).unwrap() else { panic!() };
    assert_eq!(h, golden_html);
    let golden_pdf = std::fs::read(root().join("packages/core/test/golden/invoice.pdf")).unwrap();
    let Output::Pdf(p) = render(&request("pdf", serde_json::json!({})), Arc::new(FontRegistry::new())).unwrap() else { panic!() };
    assert_eq!(p, golden_pdf);
}

#[test]
fn errors_are_plain_strings() {
    let f = || Arc::new(FontRegistry::new());
    assert!(render("{", f()).err().unwrap().starts_with("bad request"));
    assert!(render(&request("docx", serde_json::json!({})), f()).err().unwrap().contains("unknown format"));
    assert!(render(&request("html", serde_json::json!({ "now": "yesterday" })), f()).err().unwrap().contains("ISO-8601"));
}

#[test]
fn features_report_lists_used_keys() {
    let report = std::fs::read_to_string(root().join("packages/sample/invoice.report.json")).unwrap();
    let j: serde_json::Value = serde_json::from_str(&features_used(&report, None).unwrap()).unwrap();
    assert!(j["used"].as_array().unwrap().len() > 3);
    assert!(j["unlicensed"].as_array().unwrap().is_empty());
}
