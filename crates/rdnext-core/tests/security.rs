use rdnext_core::api::{render, Output};
use rdnext_core::expression::safe_link;
use rdnext_core::fonts::FontRegistry;
use std::sync::Arc;

fn req(format: &str, extra: serde_json::Value) -> String {
    let mut r = serde_json::json!({
        "report": {
            "version": "1.0", "dataSource": "d", "dataSources": [{ "name": "d", "type": "memory" }],
            "sections": { "details": { "height": 20, "items": [{
                "type": "text", "text": "x", "x": 0, "y": 0, "width": 80, "height": 14,
                "link": "javascript:alert(1)",
                "style": { "color": "red;background:url(http://evil/x)", "fontFamily": "a\"};</style><script>alert(1)</script>" }
            }] } }
        },
        "format": format, "data": { "d": [{ "N": 1 }, { "N": 2 }, { "N": 3 }] }, "now": "2026-11-19T12:00:00Z"
    });
    for (k, v) in extra.as_object().unwrap() { r[k] = v.clone(); }
    r.to_string()
}

fn run(format: &str, extra: serde_json::Value) -> Result<Output, String> {
    render(&req(format, extra), Arc::new(FontRegistry::new()))
}

#[test]
fn hostile_links_and_styles_never_reach_html_or_pdf() {
    let Output::Html(h) = run("html", serde_json::json!({})).unwrap() else { panic!() };
    assert!(!h.to_lowercase().contains("javascript:"));
    assert!(!h.contains("url("));
    assert!(!h.contains("<script"));
    let Output::Pdf(p) = run("pdf", serde_json::json!({})).unwrap() else { panic!() };
    assert!(!String::from_utf8_lossy(&p).to_lowercase().contains("javascript:"));
}

#[test]
fn link_allowlist() {
    for bad in ["javascript:alert(1)", " JaVa\tScRiPt:alert(1)", "java\nscript:x", "data:text/html,<b>", "vbscript:x", "file:///etc/passwd"] {
        assert_eq!(safe_link(bad), "", "{bad}");
    }
    for ok in ["https://x.test/a", "http://x.test", "mailto:a@b.c", "tel:+8801", "#East", "page.html", "/rel/path"] {
        assert_eq!(safe_link(ok), ok);
    }
}

#[test]
fn row_limit_comes_from_request_limits() {
    let e = run("html", serde_json::json!({ "limits": { "maxRows": 2 } })).err().unwrap();
    assert!(e.contains("limit is 2"), "{e}");
    assert!(run("html", serde_json::json!({ "limits": { "maxRows": 3 } })).is_ok());
}

#[test]
fn deep_expressions_return_errors_not_crashes() {
    let deep = format!("{}1{}", "(".repeat(100_000), ")".repeat(100_000));
    let mut r: serde_json::Value = serde_json::from_str(&req("html", serde_json::json!({}))).unwrap();
    r["report"]["sections"]["details"]["items"][0]["text"] = serde_json::json!("{=" .to_string() + &deep + "}");
    r["report"]["sections"]["details"]["items"][0]["type"] = serde_json::json!("field");
    r["report"]["sections"]["details"]["items"][0]["value"] = serde_json::json!(deep);
    // must return (Ok with an error cell, or Err) — the point is that it does not overflow the stack
    let _ = render(&r.to_string(), Arc::new(FontRegistry::new()));
}

#[test]
fn drill_through_links_are_encoded_and_checked() {
    let mut r: serde_json::Value = serde_json::from_str(&req("html", serde_json::json!({}))).unwrap();
    r["report"]["sections"]["details"]["items"][0] = serde_json::json!({
        "type": "text", "text": "x", "x": 0, "y": 0, "width": 80, "height": 14,
        "drill": { "report": "Order Detail", "base": "/v/{report}?x=1", "parameters": { "Id": "{N}", "A": "a&b" } }
    });
    let Output::Html(h) = render(&r.to_string(), Arc::new(FontRegistry::new())).unwrap() else { panic!() };
    assert!(h.contains("href=\"/v/Order%20Detail?x=1&amp;A=a%26b&amp;Id=1\""), "{h}");
    r["report"]["sections"]["details"]["items"][0]["drill"]["base"] = serde_json::json!("javascript:alert(1)");
    let Output::Html(h) = render(&r.to_string(), Arc::new(FontRegistry::new())).unwrap() else { panic!() };
    assert!(!h.contains("<a href"));
}

#[test]
fn toggle_switch_collapses_target_in_html_and_pdf() {
    let mut r: serde_json::Value = serde_json::from_str(&req("html", serde_json::json!({}))).unwrap();
    r["report"]["sections"]["details"]["items"] = serde_json::json!([
        { "type": "text", "text": "SWITCH", "x": 0, "y": 0, "width": 50, "height": 12, "toggle": { "target": "n" } },
        { "type": "text", "text": "SECRET", "x": 60, "y": 0, "width": 50, "height": 12, "id": "n" },
        { "type": "text", "text": "SHOWN", "x": 120, "y": 0, "width": 50, "height": 12 }
    ]);
    let Output::Html(h) = render(&r.to_string(), Arc::new(FontRegistry::new())).unwrap() else { panic!() };
    assert!(h.contains("class=\"rdn-tgc\" data-i=\"0\" style=\"display:none\""));
    assert!(h.contains(".rdn-tgc[data-i=\"0\"]:not(:checked)"));
    r["format"] = serde_json::json!("pdf");
    let Output::Pdf(p) = render(&r.to_string(), Arc::new(FontRegistry::new())).unwrap() else { panic!() };
    let s = String::from_utf8_lossy(&p);
    assert!(s.contains("SWITCH") && s.contains("SHOWN") && !s.contains("SECRET"));
}

fn options(parameter: &str, parameters: serde_json::Value) -> Result<String, String> {
    let r = serde_json::json!({
        "format": "options", "parameter": parameter, "parameters": parameters,
        "report": {
            "version": "1.0", "dataSource": "d", "dataSources": [{ "name": "d", "type": "memory" }, { "name": "countries", "type": "memory" }, { "name": "cities", "type": "memory" }],
            "parameters": [
                { "name": "Country", "type": "string", "dynamicValues": { "source": "countries", "labelField": "Name", "valueField": "Code" } },
                { "name": "City", "type": "string", "dynamicValues": { "source": "cities", "labelField": "Name", "valueField": "Id", "dependsOn": ["Country=CountryCode"] } },
                { "name": "Kind", "type": "string", "values": [{ "label": "One", "value": 1 }] }
            ],
            "sections": { "details": { "height": 10, "items": [] } }
        },
        "data": {
            "countries": [{ "Code": "BD", "Name": "Bangladesh" }, { "Code": "GB", "Name": "United Kingdom" }, { "Code": "BD", "Name": "Bangladesh" }],
            "cities": [{ "Id": 1, "Name": "Dhaka", "CountryCode": "BD" }, { "Id": 2, "Name": "Chittagong", "CountryCode": "BD" }, { "Id": 3, "Name": "London", "CountryCode": "GB" }]
        }
    });
    match render(&r.to_string(), Arc::new(FontRegistry::new()))? { Output::Json(j) => Ok(j), _ => Err("wrong output".into()) }
}

#[test]
fn parameter_options_match_the_typescript_engine() {
    assert_eq!(options("Country", serde_json::json!({})).unwrap(), r#"[{"label":"Bangladesh","value":"BD"},{"label":"United Kingdom","value":"GB"}]"#);
    assert_eq!(options("City", serde_json::json!({})).unwrap(), "[]");
    assert_eq!(options("City", serde_json::json!({ "Country": "BD" })).unwrap(), r#"[{"label":"Dhaka","value":1},{"label":"Chittagong","value":2}]"#);
    assert_eq!(options("City", serde_json::json!({ "Country": "GB" })).unwrap(), r#"[{"label":"London","value":3}]"#);
    assert_eq!(options("Kind", serde_json::json!({})).unwrap(), r#"[{"label":"One","value":1}]"#);
    assert!(options("Nope", serde_json::json!({})).unwrap_err().contains("not defined"));
}

#[test]
fn every_template_renders_to_every_format() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../templates");
    let index: Vec<serde_json::Value> = serde_json::from_str(&std::fs::read_to_string(dir.join("index.json")).unwrap()).unwrap();
    assert_eq!(index.len(), 5);
    for t in &index {
        let report = std::fs::read_to_string(dir.join(t["file"].as_str().unwrap())).unwrap();
        for format in ["html", "pdf", "xlsx", "docx", "csv", "escpos"] {
            let r = format!(r#"{{"report":{report},"format":"{format}","now":"2026-11-19T12:00:00Z"}}"#);
            assert!(render(&r, Arc::new(FontRegistry::new())).is_ok(), "{} as {format}", t["id"]);
        }
    }
}
