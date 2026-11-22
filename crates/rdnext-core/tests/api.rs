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

#[test]
fn host_callback_supplies_sql_rows_with_defaulted_parameters() {
    use rdnext_core::api::render_with;
    let report = serde_json::json!({
        "version": "1.0", "name": "sql", "dataSource": "q",
        "dataSources": [{ "name": "q", "type": "sql", "connection": "main", "query": "select * from t where r = @Region" }],
        "parameters": [{ "name": "Region", "type": "string", "defaultValue": "EU" }],
        "pageSetup": { "size": "A4", "orientation": "portrait", "margins": { "top": 20, "right": 20, "bottom": 20, "left": 20 } },
        "sections": { "reportHeader": { "height": 0, "items": [] }, "pageHeader": { "height": 0, "items": [] },
          "details": { "height": 14, "items": [ { "type": "field", "x": 0, "y": 0, "width": 200, "height": 14, "value": "{Name}" } ] },
          "pageFooter": { "height": 0, "items": [] }, "reportFooter": { "height": 0, "items": [] } }
    });
    let req = serde_json::json!({ "report": report, "format": "html", "now": "2026-01-01T00:00:00Z" }).to_string();
    let seen = std::cell::RefCell::new(vec![]);
    let host = |ds: &rdnext_core::schema::DataSourceDef, p: &indexmap::IndexMap<String, rdnext_core::Value>| {
        seen.borrow_mut().push((ds.connection.clone(), ds.query.clone(), rdnext_core::api::value_to_json(&p["Region"])));
        Ok(vec![serde_json::json!({ "Name": "Ada" }), serde_json::json!({ "Name": "Grace" })])
    };
    let Output::Html(h) = render_with(&req, Arc::new(FontRegistry::new()), Some(&host)).unwrap() else { panic!() };
    assert!(h.contains("Ada") && h.contains("Grace"));
    let s = seen.borrow();
    assert_eq!(s.len(), 1);
    assert_eq!(s[0].0.as_deref(), Some("main"));
    assert_eq!(s[0].2, serde_json::json!("EU"), "default parameter value reaches the provider");
    // without a host, SQL sources fail clearly
    assert!(render(&req, Arc::new(FontRegistry::new())).err().unwrap().contains("needs a host provider"));
}
