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
    assert!(render(&request("rtf", serde_json::json!({})), f()).err().unwrap().contains("unknown format"));
    assert!(render(&request("html", serde_json::json!({ "now": "yesterday" })), f()).err().unwrap().contains("ISO-8601"));
}

#[test]
fn community_tier_can_still_use_every_public_format() {
    // Regression for the format-level entitlement gate: every format this crate ships is
    // community-tier in the manifest, so an explicit tier:"community" must not block any of them.
    let f = || Arc::new(FontRegistry::new());
    for format in ["html", "pdf", "xlsx", "docx", "csv"] {
        let out = render(&request(format, serde_json::json!({ "tier": "community" })), f());
        assert!(out.is_ok(), "community tier should be able to render '{format}': {:?}", out.err());
    }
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

fn report_with_scripts() -> serde_json::Value {
    serde_json::json!({
        "version": "1.0", "name": "scripted", "dataSource": "rows",
        "dataSources": [{ "name": "rows", "type": "memory" }],
        "scripts": {
            "onReportStart": "SetVar('RowsSeen', 0)",
            "onDetailFormat": "SetVar('RowsSeen', GetVar('RowsSeen') + 1)",
            "onReportEnd": "SetVar('Summary', GetVar('RowsSeen') + ' rows, total ' + GetVar('Total', 0))"
        },
        "pageSetup": { "size": "A4", "orientation": "portrait", "margins": { "top": 20, "right": 20, "bottom": 20, "left": 20 } },
        "sections": {
            "reportHeader": { "height": 14, "items": [ { "type": "field", "x": 0, "y": 0, "width": 200, "height": 14, "value": "GetVar('RowsSeen')" } ] },
            "pageHeader": { "height": 0, "items": [] },
            "details": { "height": 14, "items": [ { "type": "field", "x": 0, "y": 0, "width": 200, "height": 14, "value": "GetVar('RowsSeen')" } ] },
            "pageFooter": { "height": 0, "items": [] },
            "reportFooter": { "height": 14, "items": [ { "type": "field", "x": 0, "y": 0, "width": 200, "height": 14, "value": "GetVar('Summary')" } ] }
        }
    })
}

#[test]
fn script_hooks_seed_accumulate_and_finalize_a_variable() {
    let report = report_with_scripts();
    let data = serde_json::json!({ "rows": [ {"n": 1}, {"n": 2}, {"n": 3}, {"n": 4} ] });
    let req = serde_json::json!({ "report": report, "format": "html", "data": data, "now": "2026-01-01T00:00:00Z" }).to_string();
    let Output::Html(h) = render(&req, Arc::new(FontRegistry::new())).unwrap() else { panic!() };
    // report header is built (and its hook run) before any detail row, so it must see the seeded 0 — not the
    // final post-loop value — even though every band is fully built, and every hook has already fully run,
    // before any of this HTML is produced (rendering walks the finished bands lazily)
    assert!(h.contains("rdn-report-header\" style=\"position:relative;width:555pt;min-height:14pt;\">\n      <div style=\"position:absolute;left:0pt;top:0pt;width:200pt;min-height:14pt;\">0<"), "report header must see RowsSeen as 0, not the final post-loop value; html was:\n{h}");
    // each detail row must see the running count as of its own position, in order — not all showing the same
    // (final) value, which is exactly the staleness bug a shared mutable context would reintroduce
    let detail_values: Vec<&str> = h.split("rdn-band rdn-details\"").skip(1)
        .map(|chunk| { let after = &chunk[chunk.find('>').unwrap() + 1..]; after[after.find('>').unwrap() + 1..].split('<').next().unwrap() })
        .collect();
    assert_eq!(detail_values, vec!["1", "2", "3", "4"], "detail rows should see the running count in order; html was:\n{h}");
    // report footer's onReportEnd hook sees the fully-accumulated final state
    assert!(h.contains(">4 rows, total 0<"), "report footer should see the finalized summary; html was:\n{h}");
}

#[test]
fn subreport_gets_its_own_isolated_script_variables() {
    let mut parent = report_with_scripts();
    parent["scripts"]["onReportStart"] = serde_json::json!("SetVar('RowsSeen', 100)");
    parent["sections"]["reportHeader"]["items"][0]["value"] = serde_json::json!("GetVar('RowsSeen')");
    parent["sections"]["reportFooter"]["items"] = serde_json::json!([
        { "type": "field", "x": 0, "y": 0, "width": 200, "height": 14, "value": "GetVar('RowsSeen')" }
    ]);
    parent["sections"]["details"]["items"].as_array_mut().unwrap().push(serde_json::json!({
        "type": "subreport", "x": 210, "y": 0, "width": 200, "height": 14, "report": "child.subreport.json"
    }));

    let mut child = report_with_scripts();
    child["scripts"]["onReportStart"] = serde_json::json!("SetVar('RowsSeen', 999)");
    child["dataSources"] = serde_json::json!([{ "name": "rows", "type": "memory" }]);

    let data = serde_json::json!({ "rows": [ {"n": 1}, {"n": 2} ] });
    let req = serde_json::json!({
        "report": parent, "format": "html", "data": data,
        "subreports": { "child.subreport.json": child },
        "now": "2026-01-01T00:00:00Z"
    }).to_string();
    let Output::Html(h) = render(&req, Arc::new(FontRegistry::new())).unwrap() else { panic!() };
    // the parent's own RowsSeen (starting at 100, isolated from whatever the child subreport does with the
    // same variable name) must still read back correctly in the parent's report footer
    assert!(h.contains("102 rows") || h.contains(">102<"), "parent variables must not be clobbered by the subreport's own 'RowsSeen'; html was:\n{h}");
}
