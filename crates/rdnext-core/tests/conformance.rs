use indexmap::IndexMap;
use rdnext_core::dates;
use rdnext_core::expression::{evaluate, interpolate, EvalContext};
use rdnext_core::Value;
use serde_json::Value as J;
use std::collections::HashMap;
use std::sync::Arc;

fn rows_of(j: &J) -> Arc<Vec<Value>> {
    Arc::new(j.as_array().unwrap().iter().map(Value::from_json).collect())
}

fn make_ctx(c: &J) -> EvalContext {
    let mut ctx = EvalContext::default();
    if let Some(r) = c.get("row") { ctx.row = Some(Value::from_json(r)); }
    if let Some(r) = c.get("rows") { ctx.rows = Some(rows_of(r)); }
    // the JSON fixture cannot say that `row` is one of `rows` (the reference compares by identity): restore that link
    if let (Some(row), Some(rows)) = (c.get("row"), c.get("rows").and_then(|r| r.as_array())) {
        if let Some(i) = rows.iter().position(|r| r == row) { ctx.row = ctx.rows.as_ref().map(|rs| rs[i].clone()); }
    }
    if let Some(s) = c.get("scopes") {
        let m: IndexMap<String, Arc<Vec<Value>>> = s.as_object().unwrap().iter().map(|(k, v)| (k.clone(), rows_of(v))).collect();
        ctx.scopes = Some(Arc::new(m));
    }
    if let Some(p) = c.get("parameters") { ctx.parameters = Some(Value::from_json(p)); }
    if let Some(g) = c.get("groupValues") { ctx.group_values = Some(Value::from_json(g)); }
    let mut vars = match c.get("variables").map(Value::from_json) { Some(Value::Object(m)) => (*m).clone(), _ => Default::default() };
    if let Some(n) = c.get("now").and_then(|n| n.as_str()) { vars.insert("__now".into(), Value::Date(dates::parse_iso(n))); }
    ctx.variables = Some(Value::Object(Arc::new(vars)));
    ctx
}

fn encode(v: &Value) -> (String, String) {
    match v {
        Value::Undefined => ("undefined".into(), String::new()),
        Value::Null => ("null".into(), String::new()),
        Value::Bool(b) => ("bool".into(), b.to_string()),
        Value::Num(n) => ("number".into(), if *n == 0.0 && n.is_sign_negative() { "-0".into() } else { rdnext_core::value::number_to_string(*n) }),
        Value::Str(s) => ("string".into(), s.to_string()),
        Value::Date(t) => ("date".into(), if t.is_nan() { "Invalid Date".into() } else { dates::iso_string(*t) }),
        Value::Array(a) => ("array".into(), a.len().to_string()),
        Value::Object(o) => ("object".into(), o.keys().cloned().collect::<Vec<_>>().join(",")),
    }
}

#[test]
fn expression_conformance() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../conformance/expressions.json");
    let doc: J = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let ctxs: HashMap<String, EvalContext> = doc["contexts"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), make_ctx(v))).collect();
    let cases = doc["cases"].as_array().unwrap();
    assert!(cases.len() >= 600, "vectors missing");
    let mut fails = vec![];
    for c in cases {
        let expr = c["expr"].as_str().unwrap();
        let ctx = &ctxs[c["ctx"].as_str().unwrap()];
        let want_t = c["expected"]["t"].as_str().unwrap();
        let want_v = match &c["expected"]["v"] { J::String(s) => s.clone(), J::Bool(b) => b.to_string(), _ => String::new() };
        let got = if c.get("kind").and_then(|k| k.as_str()) == Some("interpolate") {
            interpolate(expr, ctx).map(|s| Value::str(&s))
        } else { evaluate(expr, ctx) };
        let (gt, gv) = match &got { Ok(v) => encode(v), Err(_) => ("error".into(), String::new()) };
        if gt != want_t || (want_t != "undefined" && want_t != "null" && want_t != "error" && gv != want_v) {
            fails.push(format!("{:<48} want {}:{:?}  got {}:{:?}", expr, want_t, want_v, gt, gv));
        }
    }
    if !fails.is_empty() {
        panic!("{} of {} conformance cases differ:\n{}", fails.len(), cases.len(), fails.join("\n"));
    }
}
