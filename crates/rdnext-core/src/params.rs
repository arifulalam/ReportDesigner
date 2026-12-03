//! Dynamic parameters: the value list of a query-backed or cascading parameter (mirrors `params.ts`).
use crate::data::DataProvider;
use crate::layout::compare_values;
use crate::schema::ReportDef;
use crate::value::Value;
use indexmap::IndexMap;

fn json_of(v: &Value) -> serde_json::Value {
    match v {
        Value::Num(n) if n.fract() == 0.0 && n.abs() < 1e15 => serde_json::Value::from(*n as i64),
        other => crate::api::value_to_json(other),
    }
}

pub fn parameter_options(def: &ReportDef, name: &str, params: &IndexMap<String, Value>, provider: &dyn DataProvider) -> Result<String, String> {
    let p = def.parameters.iter().flatten().find(|x| x.name == name).ok_or_else(|| format!("parameter '{name}' is not defined"))?;
    let mut out: Vec<serde_json::Value> = vec![];
    let Some(dv) = &p.dynamic_values else {
        for v in p.values.iter().flatten() { out.push(serde_json::json!({ "label": v.label, "value": v.value })); }
        return Ok(serde_json::Value::Array(out).to_string());
    };
    let ds = def.data_sources.iter().find(|d| d.name == dv.source).ok_or_else(|| format!("parameter '{name}': data source '{}' not defined", dv.source))?;
    let rows = provider.load(ds, def, params)?;
    let parents: Vec<(String, String)> = dv.depends_on.iter().flatten().map(|d| match d.split_once('=') { Some((a, b)) => (a.to_string(), b.to_string()), None => (d.clone(), d.clone()) }).collect();
    for (param, _) in &parents {
        match params.get(param) { None | Some(Value::Undefined | Value::Null) => return Ok("[]".into()), Some(Value::Str(s)) if s.is_empty() => return Ok("[]".into()), _ => {} }
    }
    let mut seen = std::collections::HashSet::new();
    for row in rows.iter() {
        let Value::Object(m) = row else { continue };
        let field = |k: &str| m.get(k).cloned().unwrap_or(Value::Undefined);
        if !parents.iter().all(|(param, f)| compare_values(&field(f), params.get(param).unwrap_or(&Value::Undefined)) == 0) { continue; }
        let (value, label) = (json_of(&field(&dv.value_field)), field(&dv.label_field));
        let label = if label.is_nullish() { String::new() } else { label.to_js_string() };
        let value = if value.is_null() { serde_json::Value::Null } else { value };
        if !seen.insert(serde_json::json!([value, label]).to_string()) { continue; }
        out.push(serde_json::json!({ "label": label, "value": value }));
    }
    Ok(serde_json::Value::Array(out).to_string())
}
