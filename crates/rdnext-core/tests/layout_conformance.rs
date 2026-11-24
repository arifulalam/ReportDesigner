use indexmap::IndexMap;
use rdnext_core::dates;
use rdnext_core::draw::{field_display_text, merged_style, text_display_text};
use rdnext_core::expression::evaluate;
use rdnext_core::layout::{layout, Band, LayoutResult, MaterializedItem, RenderOptions};
use rdnext_core::paginate::{estimate_band_height, paginate};
use rdnext_core::render_html::render_html;
use rdnext_core::render_pdf::render_pdf;
use rdnext_core::schema::{Item, ReportDef};
use rdnext_core::value::number_to_string;
use rdnext_core::Value;
use serde_json::{json, Value as J};
use std::sync::Arc;

fn norm(v: J) -> J {
    match v {
        J::Number(n) => match n.as_f64() { Some(f) if f.fract() == 0.0 && f.abs() < 9e15 => J::from(f as i64), _ => J::Number(n) },
        J::Array(a) => J::Array(a.into_iter().map(norm).collect()),
        J::Object(o) => J::Object(o.into_iter().map(|(k, v)| (k, norm(v))).collect()),
        o => o,
    }
}

fn enc(v: &Value) -> J {
    match v {
        Value::Undefined => json!({"t":"undefined"}),
        Value::Null => json!({"t":"null"}),
        Value::Bool(b) => json!({"t":"bool","v":b}),
        Value::Num(n) => json!({"t":"number","v": if *n == 0.0 && n.is_sign_negative() { "-0".to_string() } else { number_to_string(*n) }}),
        Value::Str(s) => json!({"t":"string","v":&**s}),
        Value::Date(t) => json!({"t":"date","v": if t.is_nan() { "Invalid Date".to_string() } else { dates::iso_string(*t) }}),
        Value::Array(a) => json!({"t":"array","v":a.len().to_string()}),
        Value::Object(o) => json!({"t":"object","v":o.keys().cloned().collect::<Vec<_>>().join(",")}),
    }
}

fn to_json(v: &Value) -> J {
    match v {
        Value::Undefined | Value::Null => J::Null,
        Value::Bool(b) => J::Bool(*b),
        Value::Num(n) => serde_json::Number::from_f64(*n).map_or(J::Null, J::Number),
        Value::Str(s) => J::String(s.to_string()),
        Value::Date(t) => J::String(dates::iso_string(*t)),
        Value::Array(a) => J::Array(a.iter().map(to_json).collect()),
        Value::Object(o) => J::Object(o.iter().map(|(k, v)| (k.clone(), to_json(v))).collect()),
    }
}

fn item_trace(result: &LayoutResult, band: &Band, mi: &MaterializedItem) -> J {
    let it: &Item = result.item(band, mi).unwrap();
    let mut o = serde_json::Map::new();
    o.insert("index".into(), json!(mi.index));
    o.insert("type".into(), json!(it.type_name()));
    let run = |o: &mut serde_json::Map<String, J>| -> Result<(), rdnext_core::EvalError> {
        let st = merged_style(it, &mi.ctx)?;
        o.insert("style".into(), st.as_ref().map_or(J::Null, |s| serde_json::to_value(s).unwrap()));
        match it {
            Item::Text { text, .. } => { o.insert("text".into(), json!(text_display_text(text, &mi.ctx)?)); }
            Item::Field { value, .. } => { o.insert("text".into(), json!(field_display_text(value, &mi.ctx, st.as_ref())?)); }
            Item::Barcode(b) | Item::Qrcode(b) => { o.insert("value".into(), enc(&evaluate(&b.value, &mi.ctx)?)); }
            Item::Checkbox { value, .. } => { o.insert("value".into(), enc(&evaluate(value, &mi.ctx)?)); }
            _ => {}
        }
        Ok(())
    };
    if run(&mut o).is_err() { o.insert("error".into(), json!(true)); }
    if let Some(sub) = &mi.sub { o.insert("sub".into(), layout_trace(sub, false)); }
    J::Object(o)
}

fn band_trace(result: &LayoutResult, b: &Band) -> J {
    let mut o = serde_json::Map::new();
    o.insert("type".into(), json!(b.kind.as_str()));
    if let Some(n) = &b.group_name {
        o.insert("groupName".into(), json!(n));
        o.insert("groupValue".into(), enc(b.group_value.as_ref().unwrap()));
        o.insert("groupLevel".into(), json!(b.group_level));
    }
    o.insert("scopeRows".into(), b.ctx.rows.as_ref().map_or(J::Null, |r| json!(r.len())));
    o.insert("rowIndex".into(), json!(b.row_index));
    o.insert("height".into(), json!(number_to_string(estimate_band_height(result, b))));
    o.insert("items".into(), J::Array(b.items.iter().map(|mi| item_trace(result, b, mi)).collect()));
    J::Object(o)
}

fn layout_trace(r: &LayoutResult, with_pages: bool) -> J {
    let params: serde_json::Map<String, J> = r.parameters.iter().filter(|(_, v)| !matches!(v, Value::Undefined)).map(|(k, v)| (k.clone(), to_json(v))).collect();
    let mut o = serde_json::Map::new();
    o.insert("rowCount".into(), json!(r.row_count));
    o.insert("parameters".into(), J::Object(params));
    o.insert("bands".into(), J::Array(r.bands.iter().map(|b| band_trace(r, b)).collect()));
    if with_pages {
        let p = paginate(r);
        o.insert("totalPages".into(), json!(p.total_pages));
        let band_items = |b: &Option<Band>| b.as_ref().map_or(J::Null, |b| J::Array(b.items.iter().map(|mi| item_trace(r, b, mi)).collect()));
        o.insert("pages".into(), J::Array(p.pages.iter().map(|pg| json!({
            "number": pg.number, "bands": pg.bands, "pageHeader": band_items(&pg.page_header), "pageFooter": band_items(&pg.page_footer),
        })).collect()));
    }
    J::Object(o)
}

#[test]
fn layout_conformance() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../conformance/layout.json");
    let doc: J = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut fails = vec![];
    let cases = doc["cases"].as_array().unwrap();
    assert!(cases.len() >= 10);
    for c in cases {
        let name = c["name"].as_str().unwrap();
        let def: ReportDef = serde_json::from_value(c["report"].clone()).unwrap_or_else(|e| panic!("{name}: {e}"));
        let reports: IndexMap<String, Arc<ReportDef>> = c["reports"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), Arc::new(serde_json::from_value(v.clone()).unwrap()))).collect();
        let resolver = |r: &str| reports.get(r).cloned();
        let mut opts = RenderOptions { parameters: c["parameters"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), Value::from_json(v))).collect(), ..Default::default() };
        opts.memory_data = c["memoryData"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), Arc::new(v.as_array().unwrap().iter().map(Value::from_json).collect()))).collect();
        opts.resolver = Some(&resolver);
        opts.now = Some(dates::parse_iso(c["now"].as_str().unwrap()));
        let laid = layout(Arc::new(def), &opts);
        if let Ok(r) = &laid {
            match (render_html(r), c["html"].as_str()) {
                (Ok(h), Some(want)) => { if h != want { let at = h.bytes().zip(want.bytes()).position(|(a, b)| a != b).unwrap_or(h.len().min(want.len())); fails.push((format!("{name} (html)"), format!("differs at byte {at}: rust {:?} vs ts {:?}", h.chars().skip(at.saturating_sub(60)).take(140).collect::<String>(), want.chars().skip(at.saturating_sub(60)).take(140).collect::<String>()))); } }
                (Err(_), None) => {}
                (Ok(_), None) => fails.push((format!("{name} (html)"), "rust rendered but the reference failed".into())),
                (Err(e), Some(_)) => fails.push((format!("{name} (html)"), format!("rust failed: {e}"))),
            }
        }
        if let Ok(r) = &laid {
            match (render_pdf(r), c["pdf"].as_str()) {
                (Ok(p), Some(want)) => {
                    let want: Vec<u8> = want.chars().map(|c| c as u32 as u8).collect(); let want = want.as_slice();
                    if p != want { let at = p.iter().zip(want).position(|(a, b)| a != b).unwrap_or(p.len().min(want.len())); fails.push((format!("{name} (pdf)"), format!("differs at byte {at}: rust {:?} vs ts {:?}", String::from_utf8_lossy(&p[at.saturating_sub(60)..(at + 80).min(p.len())]), String::from_utf8_lossy(&want[at.saturating_sub(60)..(at + 80).min(want.len())])))); }
                }
                (Err(_), None) => {}
                (Ok(_), None) => fails.push((format!("{name} (pdf)"), "rust rendered but the reference failed".into())),
                (Err(e), Some(_)) => fails.push((format!("{name} (pdf)"), format!("rust failed: {e}"))),
            }
        }
        let got = match laid { Ok(r) => layout_trace(&r, true), Err(_) => json!({"error": true}) };
        let want = norm(c["expected"].clone());
        let got = norm(got);
        if got != want { fails.push((name.to_string(), first_diff("", &want, &got))); }
    }
    if !fails.is_empty() {
        panic!("{} layout cases differ:\n{}", fails.len(), fails.iter().map(|(n, d)| format!("  {n}: {d}")).collect::<Vec<_>>().join("\n"));
    }
}

fn first_diff(path: &str, a: &J, b: &J) -> String {
    match (a, b) {
        (J::Object(x), J::Object(y)) => {
            for (k, v) in x { match y.get(k) { Some(w) => { if v != w { return first_diff(&format!("{path}.{k}"), v, w); } } None => return format!("{path}.{k} missing in rust") } }
            for k in y.keys() { if !x.contains_key(k) { return format!("{path}.{k} extra in rust"); } }
            format!("{path} differs")
        }
        (J::Array(x), J::Array(y)) => {
            if x.len() != y.len() { return format!("{path} length want {} got {}", x.len(), y.len()); }
            for (i, (v, w)) in x.iter().zip(y).enumerate() { if v != w { return first_diff(&format!("{path}[{i}]"), v, w); } }
            format!("{path} differs")
        }
        _ => format!("{path}: want {} got {}", a.to_string().chars().take(200).collect::<String>(), b.to_string().chars().take(200).collect::<String>()),
    }
}
