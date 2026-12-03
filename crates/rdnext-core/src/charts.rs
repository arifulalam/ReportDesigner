//! SVG charts and crosstab (port of charts.ts). Trig comes from `libm` (fdlibm-derived, like V8).
use crate::expression::{evaluate, get_path, interpolate, key_of, EvalContext, EvalError, Key};
use crate::schema::Item;
use crate::value::{js_to_fixed, number_to_string as n, Value};
use std::collections::HashMap;
use std::sync::Arc;

type R<T> = Result<T, EvalError>;

pub fn esc(s: &str) -> String { s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;") }
/// esc(String(v ?? ''))
pub fn esc_value(v: &Value) -> String { if v.is_nullish() { String::new() } else { esc(&v.to_js_string()) } }

pub struct ChartData { pub categories: Vec<String>, pub series: Vec<(String, Vec<f64>)> }

fn row_ctx(ctx: &EvalContext, r: &Value) -> EvalContext { EvalContext { row: Some(r.clone()), ..ctx.clone() } }
fn rows_ctx(ctx: &EvalContext, rows: Vec<Value>) -> EvalContext { EvalContext { rows: Some(Arc::new(rows)), ..ctx.clone() } }
fn key_value(field: &str, r: &Value, ctx: &EvalContext) -> R<Value> {
    if field.contains('(') { evaluate(field, &row_ctx(ctx, r)) } else { Ok(get_path(r, field)) }
}
fn num_or_zero(v: f64) -> f64 { if v.is_nan() { 0.0 } else { v } }

pub fn chart_data(category_field: &str, series_field: Option<&str>, value_expression: &str, ctx: &EvalContext) -> R<ChartData> {
    let rows: Vec<Value> = ctx.rows.as_ref().map(|r| r.to_vec()).unwrap_or_default();
    let mut cat_order: Vec<Value> = vec![];
    let mut cat_rows: Vec<Vec<Value>> = vec![];
    let mut cat_idx: HashMap<Key, usize> = HashMap::new();
    for r in &rows {
        let key = key_value(category_field, r, ctx)?;
        let k = key_of(&key);
        match cat_idx.get(&k) {
            Some(&i) => cat_rows[i].push(r.clone()),
            None => { cat_idx.insert(k, cat_order.len()); cat_order.push(key); cat_rows.push(vec![r.clone()]); }
        }
    }
    let series_field = series_field.filter(|s| !s.is_empty());
    let mut series_names: Vec<Value> = vec![];
    let mut seen: HashMap<Key, ()> = HashMap::new();
    for bucket in &cat_rows {
        for r in bucket {
            let skey = match series_field { Some(f) => key_value(f, r, ctx)?, None => Value::str("__single__") };
            if seen.insert(key_of(&skey), ()).is_none() { series_names.push(skey); }
            // evaluated for its errors only: the per-bucket pass below recomputes the values
            evaluate(value_expression, &rows_ctx(&row_ctx(ctx, r), vec![r.clone()]))?;
        }
    }
    let mut series = vec![];
    for sname in &series_names {
        let mut values = vec![];
        for bucket in &cat_rows {
            let mut s_rows = vec![];
            match series_field {
                Some(f) => { for r in bucket { if key_value(f, r, ctx)?.strict_eq(sname) { s_rows.push(r.clone()); } } }
                None => s_rows = bucket.clone(),
            }
            let agg: f64 = if value_expression.contains('(') {
                num_or_zero(evaluate(value_expression, &rows_ctx(ctx, s_rows))?.to_number())
            } else {
                let first = s_rows.first().cloned().unwrap_or_else(|| Value::Object(Arc::new(Default::default())));
                let x = get_path(&first, value_expression).to_number();
                if x.is_nan() || x == 0.0 { 0.0 } else { x }
            };
            values.push(agg);
        }
        series.push((sname.to_js_string(), values));
    }
    Ok(ChartData { categories: cat_order.iter().map(|c| c.to_js_string()).collect(), series })
}

const PALETTE: [&str; 10] = ["#4e79a7", "#f28e2b", "#e15759", "#76b7b2", "#59a14f", "#edc948", "#b07aa1", "#ff9da7", "#9c755f", "#bab0ac"];
fn pal(i: usize) -> &'static str { PALETTE[i % PALETTE.len()] }

pub fn chart_svg(item: &Item, ctx: &EvalContext, w: f64, h: f64) -> R<String> {
    let Item::Chart { chart_type, category_field, series_field, value_expression, title, min, max, end_expression, target_field, .. } = item else { return Ok(String::new()) };
    let data = chart_data(category_field, series_field.as_deref(), value_expression, ctx)?;
    let title = match title.as_deref().filter(|t| !t.is_empty()) { Some(t) => interpolate(t, ctx)?, None => String::new() };
    Ok(match chart_type.as_str() {
        "pie" | "donut" => pie_svg(&data, w, h, &title, chart_type == "donut"),
        "line" | "area" => line_svg(&data, w, h, &title, chart_type == "area"),
        "radar" => radar_svg(&data, w, h, &title),
        "funnel" => funnel_svg(&data, w, h, &title),
        "gauge" => gauge_svg(&data, w, h, &title, min.unwrap_or(0.0), max.unwrap_or(100.0)),
        "waterfall" => waterfall_svg(&data, w, h, &title),
        "heatmap" => heatmap_svg(&data, w, h, &title),
        "treemap" => treemap_svg(&data, w, h, &title),
        "scatter" => scatter_svg(&data, w, h, &title),
        "histogram" => histogram_svg(&data, w, h, &title),
        "gantt" => {
            let ends = chart_data(category_field, None, end_expression.as_deref().unwrap_or(value_expression), ctx)?;
            gantt_svg(&data, &ends, w, h, &title)
        }
        "sankey" => sankey_svg(category_field, target_field.as_deref().unwrap_or(""), value_expression, ctx, w, h, &title)?,
        _ => bar_svg(&data, w, h, &title),
    })
}

fn header(title: &str, w: f64) -> String {
    if title.is_empty() { String::new() } else { format!("<text x=\"{}\" y=\"14\" text-anchor=\"middle\" font-size=\"11\" font-weight=\"bold\" fill=\"#333\">{}</text>", n(w / 2.0), esc(title)) }
}

fn fmt_tick(v: f64) -> String {
    if v.abs() >= 1_000_000.0 { return format!("{}M", js_to_fixed(v / 1_000_000.0, 1)); }
    if v.abs() >= 1_000.0 { return format!("{}k", js_to_fixed(v / 1_000.0, 1)); }
    n(crate::expression::js_round(v * 100.0) / 100.0)
}

fn max_abs(data: &ChartData) -> f64 {
    let mut m = 1e-9f64;
    for (_, vs) in &data.series { for v in vs { let a = v.abs(); if a.is_nan() { return f64::NAN; }
            if a > m { m = a; } } }
    m
}

fn x_labels(g: &mut String, data: &ChartData, nats: usize, xs: impl Fn(usize) -> f64, base: f64) {
    let rot = nats > 6;
    for (ci, c) in data.categories.iter().enumerate() {
        let x = xs(ci);
        if rot {
            g.push_str(&format!("<text x=\"{x}\" y=\"{y}\" text-anchor=\"end\" font-size=\"8\" fill=\"#444\" transform=\"rotate(-40 {x} {y})\">{c}</text>", x = n(x), y = n(base + 8.0), c = esc(c)));
        } else {
            g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"middle\" font-size=\"8\" fill=\"#444\">{}</text>", n(x), n(base + 12.0), esc(c)));
        }
    }
}

fn bar_svg(data: &ChartData, w: f64, h: f64, title: &str) -> String {
    let (mt, mr, mb, ml) = (if title.is_empty() { 10.0 } else { 24.0 }, 12.0, 34.0, 46.0);
    let iw = 10f64.max(w - ml - mr);
    let ih = 10f64.max(h - mt - mb);
    let ncats = data.categories.len().max(1);
    let max_v = max_abs(data);
    let slot = iw / ncats as f64;
    let bar_w = 4f64.max((slot * 0.7) / data.series.len() as f64);
    let ticks = 4;
    let mut g = String::new();
    for t in 0..=ticks {
        let v = (max_v / ticks as f64) * t as f64;
        let y = mt + ih - (v / max_v) * ih;
        g.push_str(&format!("<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" stroke=\"#e5e5e5\" stroke-width=\"1\"/>", n(ml), n(y), n(ml + iw), n(y)));
        g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"end\" font-size=\"8\" fill=\"#666\">{}</text>", n(ml - 4.0), n(y + 3.0), fmt_tick(v)));
    }
    for (si, (_, vs)) in data.series.iter().enumerate() {
        for (ci, v) in vs.iter().enumerate() {
            let x = ml + ci as f64 * slot + slot * 0.15 + si as f64 * bar_w;
            let bh = (v.abs() / max_v) * ih;
            g.push_str(&format!("<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" fill=\"{}\"/>", n(x), n(mt + ih - bh), n(bar_w - 1.0), n(0.5f64.max(bh)), pal(si)));
        }
    }
    x_labels(&mut g, data, ncats, |ci| ml + ci as f64 * slot + slot / 2.0, mt + ih);
    if data.series.len() > 1 { g.push_str(&legend(&data.series.iter().map(|s| s.0.clone()).collect::<Vec<_>>(), ml, mt + ih + 24.0)); }
    format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\" viewBox=\"0 0 {w} {h}\">{}{}</svg>", header(title, w), g, w = n(w), h = n(h))
}

fn line_svg(data: &ChartData, w: f64, h: f64, title: &str, area: bool) -> String {
    let (mt, mr, mb, ml) = (if title.is_empty() { 10.0 } else { 24.0 }, 12.0, 34.0, 46.0);
    let iw = 10f64.max(w - ml - mr);
    let ih = 10f64.max(h - mt - mb);
    let ncats = data.categories.len().max(1);
    let max_v = max_abs(data);
    let px = |ci: usize| ml + if ncats == 1 { iw / 2.0 } else { (ci as f64 / (ncats - 1) as f64) * iw };
    let py = |v: f64| mt + ih - (v / max_v) * ih;
    let mut g = String::new();
    for t in 0..=4 {
        let v = (max_v / 4.0) * t as f64;
        g.push_str(&format!("<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" stroke=\"#e5e5e5\"/>", n(ml), n(py(v)), n(ml + iw), n(py(v))));
        g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"end\" font-size=\"8\" fill=\"#666\">{}</text>", n(ml - 4.0), n(py(v) + 3.0), fmt_tick(v)));
    }
    for (si, (_, vs)) in data.series.iter().enumerate() {
        let pts = vs.iter().enumerate().map(|(ci, v)| format!("{},{}", n(px(ci)), n(py(*v)))).collect::<Vec<_>>().join(" ");
        if area { g.push_str(&format!("<polygon points=\"{},{} {} {},{}\" fill=\"{}\" opacity=\"0.25\"/>", n(ml), n(mt + ih), pts, n(ml + iw), n(mt + ih), pal(si))); }
        g.push_str(&format!("<polyline points=\"{}\" fill=\"none\" stroke=\"{}\" stroke-width=\"2\"/>", pts, pal(si)));
        for (ci, v) in vs.iter().enumerate() { g.push_str(&format!("<circle cx=\"{}\" cy=\"{}\" r=\"2.5\" fill=\"{}\"/>", n(px(ci)), n(py(*v)), pal(si))); }
    }
    x_labels(&mut g, data, ncats, px, mt + ih);
    if data.series.len() > 1 { g.push_str(&legend(&data.series.iter().map(|s| s.0.clone()).collect::<Vec<_>>(), ml, mt + ih + 24.0)); }
    format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\" viewBox=\"0 0 {w} {h}\">{}{}</svg>", header(title, w), g, w = n(w), h = n(h))
}

fn pie_svg(data: &ChartData, w: f64, h: f64, title: &str, donut: bool) -> String {
    let empty = vec![];
    let vals = data.series.first().map_or(&empty, |s| &s.1);
    let total = vals.iter().fold(0.0, |a, b| a + b.abs());
    let cx = w / 2.0;
    let cy = if title.is_empty() { h / 2.0 } else { h / 2.0 + 8.0 };
    let r = w.min(h) / 2.0 - 20.0;
    let mut g = header(title, w);
    if total <= 0.0 { return format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g); }
    let mut a0 = -std::f64::consts::PI / 2.0;
    for (i, v) in vals.iter().enumerate() {
        let frac = v.abs() / total;
        let a1 = a0 + frac * 2.0 * std::f64::consts::PI;
        let large = if frac > 0.5 { 1 } else { 0 };
        let (x0, y0) = (cx + r * libm::cos(a0), cy + r * libm::sin(a0));
        let (x1, y1) = (cx + r * libm::cos(a1), cy + r * libm::sin(a1));
        if donut {
            let r_in = r * 0.55;
            let (xi1, yi1) = (cx + r_in * libm::cos(a1), cy + r_in * libm::sin(a1));
            let (xi0, yi0) = (cx + r_in * libm::cos(a0), cy + r_in * libm::sin(a0));
            g.push_str(&format!("<path d=\"M {} {} A {r} {r} 0 {large} 1 {} {} L {} {} A {ri} {ri} 0 {large} 0 {} {} Z\" fill=\"{}\"/>", n(x0), n(y0), n(x1), n(y1), n(xi1), n(yi1), n(xi0), n(yi0), pal(i), r = n(r), ri = n(r_in)));
        } else {
            g.push_str(&format!("<path d=\"M {} {} L {} {} A {r} {r} 0 {large} 1 {} {} Z\" fill=\"{}\"/>", n(cx), n(cy), n(x0), n(y0), n(x1), n(y1), pal(i), r = n(r)));
        }
        let am = (a0 + a1) / 2.0;
        let (lx, ly) = (cx + (r + 12.0) * libm::cos(am), cy + (r + 12.0) * libm::sin(am));
        let label = data.categories.get(i).map_or(String::new(), |c| esc(c));
        g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"{}\" font-size=\"8\" fill=\"#444\">{} {}%</text>", n(lx), n(ly), if libm::cos(am) > 0.0 { "start" } else { "end" }, label, n(crate::expression::js_round(frac * 100.0))));
        a0 = a1;
    }
    format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g)
}

/// coordinates rounded to 1/1000 so trig noise (6e-17) never prints as an exponent
fn q(x: f64) -> f64 { crate::expression::js_round(x * 1000.0) / 1000.0 }

fn radar_svg(data: &ChartData, w: f64, h: f64, title: &str) -> String {
    let n_ax = data.categories.len();
    let mut g = header(title, w);
    if n_ax == 0 { return format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g); }
    let multi = data.series.len() > 1;
    let cx = w / 2.0;
    let cy = (if title.is_empty() { h / 2.0 } else { h / 2.0 + 8.0 }) - if multi { 6.0 } else { 0.0 };
    let rad = w.min(h) / 2.0 - 26.0 - if multi { 6.0 } else { 0.0 };
    let mut max_v = 1e-9f64;
    for (_, vs) in &data.series { for v in vs { max_v = max_v.max(v.abs()); } }
    let ang = |i: usize| -std::f64::consts::PI / 2.0 + (2.0 * std::f64::consts::PI * i as f64) / n_ax as f64;
    let xy = |i: usize, f: f64| (q(cx + rad * f * libm::cos(ang(i))), q(cy + rad * f * libm::sin(ang(i))));
    let pt = |i: usize, f: f64| { let (x, y) = xy(i, f); format!("{},{}", n(x), n(y)) };
    for ring in 1..=4 {
        let pts: Vec<String> = (0..n_ax).map(|i| pt(i, ring as f64 / 4.0)).collect();
        g.push_str(&format!("<polygon points=\"{}\" fill=\"none\" stroke=\"#e5e5e5\"/>", pts.join(" ")));
    }
    for (i, c) in data.categories.iter().enumerate() {
        let (x2, y2) = xy(i, 1.0);
        g.push_str(&format!("<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" stroke=\"#cccccc\"/>", n(q(cx)), n(q(cy)), n(x2), n(y2)));
        let cs = libm::cos(ang(i));
        let (lx, ly) = (q(cx + (rad + 8.0) * cs), q(cy + (rad + 8.0) * libm::sin(ang(i)) + 3.0));
        let anchor = if cs > 0.01 { "start" } else if cs < -0.01 { "end" } else { "middle" };
        g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"{}\" font-size=\"8\" fill=\"#444\">{}</text>", n(lx), n(ly), anchor, esc(c)));
    }
    for (si, (_, vs)) in data.series.iter().enumerate() {
        let pts: Vec<String> = (0..n_ax).map(|i| pt(i, vs.get(i).copied().unwrap_or(0.0).abs() / max_v)).collect();
        let pts = pts.join(" ");
        g.push_str(&format!("<polygon points=\"{pts}\" fill=\"{}\" opacity=\"0.25\"/>", pal(si)));
        g.push_str(&format!("<polygon points=\"{pts}\" fill=\"none\" stroke=\"{}\" stroke-width=\"2\"/>", pal(si)));
    }
    if multi { g.push_str(&legend(&data.series.iter().map(|s| s.0.clone()).collect::<Vec<_>>(), 8.0, h - 14.0)); }
    format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g)
}

fn funnel_svg(data: &ChartData, w: f64, h: f64, title: &str) -> String {
    let vals: Vec<f64> = data.series.first().map_or(vec![], |s| s.1.iter().map(|v| v.abs()).collect());
    let g0 = header(title, w);
    let max_v = vals.iter().fold(0.0f64, |a, &b| a.max(b));
    if vals.is_empty() || max_v <= 0.0 { return format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g0); }
    let mut g = g0;
    let top = if title.is_empty() { 10.0 } else { 24.0 };
    let ih = (h - top - 10.0).max(10.0);
    let iw = (w - 20.0).max(10.0);
    let sh = ih / vals.len() as f64;
    for (i, &v) in vals.iter().enumerate() {
        let w0 = (v / max_v) * iw;
        let w1 = (if i + 1 < vals.len() { vals[i + 1] } else { v } / max_v) * iw;
        let y0 = top + i as f64 * sh;
        let y1 = y0 + sh - 1.0;
        g.push_str(&format!("<polygon points=\"{},{} {},{} {},{} {},{}\" fill=\"{}\"/>", n(q(w / 2.0 - w0 / 2.0)), n(q(y0)), n(q(w / 2.0 + w0 / 2.0)), n(q(y0)), n(q(w / 2.0 + w1 / 2.0)), n(q(y1)), n(q(w / 2.0 - w1 / 2.0)), n(q(y1)), pal(i)));
        let label = data.categories.get(i).map_or(String::new(), |c| esc(c));
        g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"middle\" font-size=\"8\" fill=\"#ffffff\">{}: {}</text>", n(q(w / 2.0)), n(q(y0 + sh / 2.0 + 2.0)), label, fmt_tick(v)));
    }
    format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g)
}

fn gauge_svg(data: &ChartData, w: f64, h: f64, title: &str, min: f64, max: f64) -> String {
    let v = data.series.first().and_then(|s| s.1.first().copied()).unwrap_or(0.0);
    let span = max - min;
    let f = if span > 0.0 { ((v - min) / span).clamp(0.0, 1.0) } else { 0.0 };
    let top = if title.is_empty() { 10.0 } else { 24.0 };
    let r = ((w - 24.0) / 2.0).min(h - top - 22.0).max(10.0);
    let (cx, cy, rin) = (w / 2.0, top + r, r * 0.7);
    let mut g = header(title, w);
    g.push_str(&format!("<path d=\"M {} {} A {rr} {rr} 0 0 1 {} {} L {} {} A {ri} {ri} 0 0 0 {} {} Z\" fill=\"#e5e5e5\"/>", n(q(cx - r)), n(q(cy)), n(q(cx + r)), n(q(cy)), n(q(cx + rin)), n(q(cy)), n(q(cx - rin)), n(q(cy)), rr = n(q(r)), ri = n(q(rin))));
    if f > 0.0 {
        let a = std::f64::consts::PI + f * std::f64::consts::PI;
        g.push_str(&format!("<path d=\"M {} {} A {rr} {rr} 0 0 1 {} {} L {} {} A {ri} {ri} 0 0 0 {} {} Z\" fill=\"{}\"/>", n(q(cx - r)), n(q(cy)), n(q(cx + r * libm::cos(a))), n(q(cy + r * libm::sin(a))), n(q(cx + rin * libm::cos(a))), n(q(cy + rin * libm::sin(a))), n(q(cx - rin)), n(q(cy)), pal(0), rr = n(q(r)), ri = n(q(rin))));
    }
    g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"middle\" font-size=\"14\" font-weight=\"bold\" fill=\"#333\">{}</text>", n(q(cx)), n(q(cy - 4.0)), fmt_tick(v)));
    g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"middle\" font-size=\"8\" fill=\"#666\">{}</text>", n(q(cx - (r + rin) / 2.0)), n(q(cy + 11.0)), fmt_tick(min)));
    g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"middle\" font-size=\"8\" fill=\"#666\">{}</text>", n(q(cx + (r + rin) / 2.0)), n(q(cy + 11.0)), fmt_tick(max)));
    format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g)
}

fn slot_labels(g: &mut String, labels: &[String], left: f64, slot: f64, base_y: f64) {
    let rot = labels.len() > 6;
    for (i, c) in labels.iter().enumerate() {
        let x = q(left + i as f64 * slot + slot / 2.0);
        if rot {
            g.push_str(&format!("<text x=\"{x}\" y=\"{y}\" text-anchor=\"end\" font-size=\"8\" fill=\"#444\" transform=\"rotate(-40 {x} {y})\">{}</text>", esc(c), x = n(x), y = n(base_y + 8.0)));
        } else {
            g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"middle\" font-size=\"8\" fill=\"#444\">{}</text>", n(x), n(base_y + 12.0), esc(c)));
        }
    }
}

fn waterfall_svg(data: &ChartData, w: f64, h: f64, title: &str) -> String {
    let empty = vec![];
    let vals = data.series.first().map_or(&empty, |s| &s.1);
    let top = if title.is_empty() { 10.0 } else { 24.0 };
    let (ml, mr, mb) = (46.0, 12.0, 34.0);
    let iw = (w - ml - mr).max(10.0);
    let ih = (h - top - mb).max(10.0);
    let mut steps: Vec<(f64, f64)> = vec![];
    let (mut cum, mut lo, mut hi) = (0.0f64, 0.0f64, 0.0f64);
    for &v in vals { let a = cum; cum += v; steps.push((a, cum)); lo = lo.min(a).min(cum); hi = hi.max(a).max(cum); }
    let span = (hi - lo).max(1e-9);
    let py = |v: f64| top + ih - ((v - lo) / span) * ih;
    let cnt = vals.len() + 1;
    let slot = iw / cnt as f64;
    let bw = slot * 0.7;
    let mut g = header(title, w);
    for t in 0..=4 {
        let v = lo + (span / 4.0) * t as f64;
        g.push_str(&format!("<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" stroke=\"#e5e5e5\"/>", n(ml), n(q(py(v))), n(ml + iw), n(q(py(v)))));
        g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"end\" font-size=\"8\" fill=\"#666\">{}</text>", n(ml - 4.0), n(q(py(v) + 3.0)), fmt_tick(v)));
    }
    steps.push((0.0, cum));
    for (i, &(a, b)) in steps.iter().enumerate() {
        let x = ml + i as f64 * slot + slot * 0.15;
        let fill = if i == cnt - 1 { pal(0) } else if b >= a { "#59a14f" } else { "#e15759" };
        g.push_str(&format!("<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" fill=\"{}\"/>", n(q(x)), n(q(py(a.max(b)))), n(q(bw)), n(q((py(a) - py(b)).abs().max(0.5))), fill));
    }
    let mut labels = data.categories.clone();
    labels.push("Total".to_string());
    slot_labels(&mut g, &labels, ml, slot, top + ih);
    format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g)
}

fn heatmap_svg(data: &ChartData, w: f64, h: f64, title: &str) -> String {
    let (n_c, n_s) = (data.categories.len(), data.series.len());
    let mut g = header(title, w);
    if n_c == 0 || n_s == 0 { return format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g); }
    let top = if title.is_empty() { 10.0 } else { 24.0 };
    let (ml, mr, mb) = (60.0, 12.0, 34.0);
    let iw = (w - ml - mr).max(10.0);
    let ih = (h - top - mb).max(10.0);
    let (cw, ch) = (iw / n_c as f64, ih / n_s as f64);
    let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
    for (_, vs) in &data.series { for &v in vs { lo = lo.min(v); hi = hi.max(v); } }
    let span = hi - lo;
    let mix = |t: f64| -> String {
        let c = |a: f64, b: f64| crate::expression::js_round(a + (b - a) * t) as u32;
        format!("#{:02x}{:02x}{:02x}", c(222.0, 8.0), c(235.0, 81.0), c(247.0, 156.0))
    };
    for (si, (name, vs)) in data.series.iter().enumerate() {
        let y = top + si as f64 * ch;
        g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"end\" font-size=\"8\" fill=\"#444\">{}</text>", n(ml - 4.0), n(q(y + ch / 2.0 + 3.0)), if name == "__single__" { String::new() } else { esc(name) }));
        for (ci, &v) in vs.iter().enumerate() {
            let t = if span > 0.0 { (v - lo) / span } else { 0.0 };
            let x = ml + ci as f64 * cw;
            g.push_str(&format!("<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" fill=\"{}\"/>", n(q(x)), n(q(y)), n(q(cw - 1.0)), n(q(ch - 1.0)), mix(t)));
            if cw >= 24.0 && ch >= 11.0 {
                g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"middle\" font-size=\"7\" fill=\"{}\">{}</text>", n(q(x + cw / 2.0)), n(q(y + ch / 2.0 + 3.0)), if t > 0.55 { "#ffffff" } else { "#333333" }, fmt_tick(v)));
            }
        }
    }
    slot_labels(&mut g, &data.categories, ml, cw, top + ih);
    format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g)
}

fn treemap_place(list: &[(usize, f64)], x: f64, y: f64, w: f64, h: f64, cats: &[String], g: &mut String) {
    if list.len() == 1 {
        let (i, v) = list[0];
        g.push_str(&format!("<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" fill=\"{}\" stroke=\"#ffffff\"/>", n(q(x)), n(q(y)), n(q(w)), n(q(h)), pal(i)));
        if w > 40.0 && h > 14.0 {
            g.push_str(&format!("<text x=\"{}\" y=\"{}\" font-size=\"8\" fill=\"#ffffff\">{} {}</text>", n(q(x + 3.0)), n(q(y + 10.0)), cats.get(i).map_or(String::new(), |c| esc(c)), fmt_tick(v)));
        }
        return;
    }
    let mut total = 0.0;
    for e in list { total += e.1; }
    let (mut acc, mut best, mut best_d) = (0.0, 1usize, f64::INFINITY);
    for k in 1..list.len() {
        acc += list[k - 1].1;
        let d = (acc - total / 2.0).abs();
        if d < best_d { best_d = d; best = k; }
    }
    let mut s1 = 0.0;
    for e in &list[..best] { s1 += e.1; }
    if w >= h {
        let w1 = (w * s1) / total;
        treemap_place(&list[..best], x, y, w1, h, cats, g);
        treemap_place(&list[best..], x + w1, y, w - w1, h, cats, g);
    } else {
        let h1 = (h * s1) / total;
        treemap_place(&list[..best], x, y, w, h1, cats, g);
        treemap_place(&list[best..], x, y + h1, w, h - h1, cats, g);
    }
}

fn treemap_svg(data: &ChartData, w: f64, h: f64, title: &str) -> String {
    let mut items: Vec<(usize, f64)> = data.series.first().map_or(vec![], |s| s.1.iter().enumerate().map(|(i, v)| (i, v.abs())).filter(|x| x.1 > 0.0).collect());
    items.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let mut g = header(title, w);
    let top = if title.is_empty() { 10.0 } else { 24.0 };
    if !items.is_empty() { treemap_place(&items, 10.0, top, (w - 20.0).max(10.0), (h - top - 10.0).max(10.0), &data.categories, &mut g); }
    format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g)
}

fn scatter_svg(data: &ChartData, w: f64, h: f64, title: &str) -> String {
    let top = if title.is_empty() { 10.0 } else { 24.0 };
    let (ml, mr, mb) = (46.0, 12.0, 34.0);
    let iw = (w - ml - mr).max(10.0);
    let ih = (h - top - mb).max(10.0);
    let pts: Vec<Vec<(f64, f64)>> = data.series.iter().map(|(_, vs)| vs.iter().enumerate().map(|(i, &v)| {
        let x = crate::value::str_to_number(&data.categories[i]);
        (if x.is_nan() { i as f64 } else { x }, v)
    }).collect()).collect();
    let (mut xlo, mut xhi, mut ylo, mut yhi) = (f64::INFINITY, f64::NEG_INFINITY, 0.0f64, 0.0f64);
    for s in &pts { for &(x, y) in s { xlo = xlo.min(x); xhi = xhi.max(x); ylo = ylo.min(y); yhi = yhi.max(y); } }
    if xlo == f64::INFINITY { xlo = 0.0; xhi = 1.0; }
    let xs = (xhi - xlo).max(1e-9);
    let ys = (yhi - ylo).max(1e-9);
    let px = |x: f64| ml + ((x - xlo) / xs) * iw;
    let py = |y: f64| top + ih - ((y - ylo) / ys) * ih;
    let mut g = header(title, w);
    for t in 0..=4 {
        let v = ylo + (ys / 4.0) * t as f64;
        let u = xlo + (xs / 4.0) * t as f64;
        g.push_str(&format!("<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" stroke=\"#e5e5e5\"/>", n(ml), n(q(py(v))), n(ml + iw), n(q(py(v)))));
        g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"end\" font-size=\"8\" fill=\"#666\">{}</text>", n(ml - 4.0), n(q(py(v) + 3.0)), fmt_tick(v)));
        g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"middle\" font-size=\"8\" fill=\"#444\">{}</text>", n(q(px(u))), n(top + ih + 12.0), fmt_tick(u)));
    }
    for (si, s) in pts.iter().enumerate() {
        for &(x, y) in s { g.push_str(&format!("<circle cx=\"{}\" cy=\"{}\" r=\"3\" fill=\"{}\" fill-opacity=\"0.8\"/>", n(q(px(x))), n(q(py(y))), pal(si))); }
    }
    if data.series.len() > 1 { g.push_str(&legend(&data.series.iter().map(|s| s.0.clone()).collect::<Vec<_>>(), ml, top + ih + 24.0)); }
    format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g)
}

/// one bar per task from its start to its end; values above 1e11 are read as epoch milliseconds and labelled as dates
fn gantt_svg(starts: &ChartData, ends: &ChartData, w: f64, h: f64, title: &str) -> String {
    let empty = vec![];
    let s = starts.series.first().map_or(&empty, |x| &x.1);
    let e = ends.series.first().map_or(&empty, |x| &x.1);
    let cnt = starts.categories.len();
    let mut g = header(title, w);
    if cnt == 0 { return format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g); }
    let top = if title.is_empty() { 10.0 } else { 24.0 };
    let (ml, mr, mb) = (70.0, 12.0, 22.0);
    let iw = (w - ml - mr).max(10.0);
    let ih = (h - top - mb).max(10.0);
    let at = |v: &Vec<f64>, i: usize| v.get(i).copied().unwrap_or(0.0);
    let lo0 = |i: usize| at(s, i).min(at(e, i));
    let hi0 = |i: usize| at(s, i).max(at(e, i));
    let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
    for i in 0..cnt { lo = lo.min(lo0(i)); hi = hi.max(hi0(i)); }
    let span = (hi - lo).max(1e-9);
    let is_date = hi.abs() > 1e11;
    let label = |v: f64| if is_date { crate::dates::iso_string(v)[..10].to_string() } else { fmt_tick(v) };
    let px = |v: f64| ml + ((v - lo) / span) * iw;
    let row = ih / cnt as f64;
    let bh = 18f64.min(row * 0.6);
    let ticks = ((iw / if is_date { 64.0 } else { 40.0 }).floor()).clamp(1.0, 4.0) as usize;
    for t in 0..=ticks {
        let v = lo + (span / ticks as f64) * t as f64;
        let x = n(q(px(v)));
        g.push_str(&format!("<line x1=\"{x}\" y1=\"{}\" x2=\"{x}\" y2=\"{}\" stroke=\"#e5e5e5\"/>", n(top), n(top + ih)));
        g.push_str(&format!("<text x=\"{x}\" y=\"{}\" text-anchor=\"middle\" font-size=\"8\" fill=\"#444\">{}</text>", n(top + ih + 12.0), label(v)));
    }
    for (i, c) in starts.categories.iter().enumerate() {
        let y = top + i as f64 * row + (row - bh) / 2.0;
        g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"end\" font-size=\"8\" fill=\"#444\">{}</text>", n(ml - 4.0), n(q(y + bh / 2.0 + 3.0)), esc(c)));
        g.push_str(&format!("<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" fill=\"{}\"/>", n(q(px(lo0(i)))), n(q(y)), n(q((px(hi0(i)) - px(lo0(i))).max(1.0))), n(q(bh)), pal(i)));
    }
    format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g)
}

/// flows from `category_field` (source) to `target_field` (target), sized by `value_expression`; nodes sit in columns by their longest path from a source
fn sankey_svg(category_field: &str, target_field: &str, value_expression: &str, ctx: &EvalContext, w: f64, h: f64, title: &str) -> R<String> {
    let mut g = header(title, w);
    let svg = |g: &str| format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g);
    let text_of = |v: &Value| if v.is_nullish() { String::new() } else { v.to_js_string() };
    let mut names: Vec<String> = vec![];
    let mut at: HashMap<String, usize> = HashMap::new();
    let mut node = |name: String| -> usize {
        if let Some(&i) = at.get(&name) { return i; }
        let i = names.len(); at.insert(name.clone(), i); names.push(name); i
    };
    let mut links: Vec<(usize, usize, f64)> = vec![];
    let mut pair: HashMap<(usize, usize), usize> = HashMap::new();
    let rows: Vec<Value> = ctx.rows.as_ref().map(|r| r.to_vec()).unwrap_or_default();
    for r in &rows {
        let src = text_of(&key_value(category_field, r, ctx)?);
        let tgt = text_of(&key_value(target_field, r, ctx)?);
        let raw = if value_expression.contains('(') { evaluate(value_expression, &rows_ctx(&row_ctx(ctx, r), vec![r.clone()]))? } else { get_path(r, value_expression) };
        let v = raw.to_number();
        if v.is_nan() || v <= 0.0 || src == tgt { continue; }
        let (s, t) = (node(src), node(tgt));
        match pair.get(&(s, t)) { Some(&k) => links[k].2 += v, None => { pair.insert((s, t), links.len()); links.push((s, t, v)); } }
    }
    let cnt = names.len();
    if cnt == 0 { return Ok(svg(&g)); }
    let mut level = vec![0usize; cnt];
    for _ in 0..cnt {
        let mut moved = false;
        for &(s, t, _) in &links { if level[t] < level[s] + 1 && level[s] + 1 < cnt { level[t] = level[s] + 1; moved = true; } }
        if !moved { break; }
    }
    let (mut ins, mut outs) = (vec![0f64; cnt], vec![0f64; cnt]);
    for &(s, t, v) in &links { outs[s] += v; ins[t] += v; }
    let size: Vec<f64> = (0..cnt).map(|i| ins[i].max(outs[i])).collect();
    let cols = level.iter().max().copied().unwrap_or(0) + 1;
    let (gap, node_w) = (6.0, 10.0);
    let top = if title.is_empty() { 10.0 } else { 24.0 };
    let ih = (h - top - 10.0).max(10.0);
    let iw = (w - 20.0).max(10.0);
    let mut scale = f64::INFINITY;
    for c in 0..cols {
        let (mut tot, mut k) = (0.0, 0usize);
        for i in 0..cnt { if level[i] == c { tot += size[i]; k += 1; } }
        scale = scale.min((ih - gap * (k as f64 - 1.0)).max(1.0) / tot);
    }
    let (mut ny, mut nx) = (vec![0f64; cnt], vec![0f64; cnt]);
    for c in 0..cols {
        let mut y = top;
        for i in 0..cnt {
            if level[i] != c { continue; }
            ny[i] = y;
            nx[i] = 10.0 + if cols > 1 { (c as f64 * (iw - node_w)) / (cols as f64 - 1.0) } else { 0.0 };
            y += size[i] * scale + gap;
        }
    }
    let (mut out_off, mut in_off) = (vec![0f64; cnt], vec![0f64; cnt]);
    for &(s, t, v) in &links {
        let th = v * scale;
        let (x0, x1) = (nx[s] + node_w, nx[t]);
        let (y0, y1) = (ny[s] + out_off[s], ny[t] + in_off[t]);
        out_off[s] += th; in_off[t] += th;
        let (mut tp, mut bt): (Vec<String>, Vec<String>) = (vec![], vec![]);
        for k in 0..=12 {
            let u = k as f64 / 12.0;
            let e = u * u * (3.0 - 2.0 * u);
            let x = n(q(x0 + (x1 - x0) * u));
            tp.push(format!("{x} {}", n(q(y0 + (y1 - y0) * e))));
            bt.push(format!("{x} {}", n(q(y0 + th + (y1 - y0) * e))));
        }
        bt.reverse();
        g.push_str(&format!("<path d=\"M {} L {} Z\" fill=\"{}\" opacity=\"0.4\"/>", tp.join(" L "), bt.join(" L "), pal(s)));
    }
    for (i, name) in names.iter().enumerate() {
        g.push_str(&format!("<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" fill=\"{}\"/>", n(q(nx[i])), n(q(ny[i])), n(node_w), n(q((size[i] * scale).max(1.0))), pal(i)));
        let mid = n(q(ny[i] + (size[i] * scale) / 2.0 + 3.0));
        if level[i] == cols - 1 && cols > 1 {
            g.push_str(&format!("<text x=\"{}\" y=\"{mid}\" text-anchor=\"end\" font-size=\"8\" fill=\"#333\">{}</text>", n(q(nx[i] - 3.0)), esc(name)));
        } else {
            g.push_str(&format!("<text x=\"{}\" y=\"{mid}\" font-size=\"8\" fill=\"#333\">{}</text>", n(q(nx[i] + node_w + 3.0)), esc(name)));
        }
    }
    Ok(svg(&g))
}

fn histogram_svg(data: &ChartData, w: f64, h: f64, title: &str) -> String {
    let empty = vec![];
    let vals = data.series.first().map_or(&empty, |s| &s.1);
    let top = if title.is_empty() { 10.0 } else { 24.0 };
    let (ml, mr, mb) = (46.0, 12.0, 34.0);
    let iw = (w - ml - mr).max(10.0);
    let ih = (h - top - mb).max(10.0);
    let mut g = header(title, w);
    if vals.is_empty() { return format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g); }
    let mut bins = 1usize;
    let mut c = 1usize;
    while c < vals.len() { bins += 1; c *= 2; }
    let lo = vals.iter().cloned().fold(f64::INFINITY, f64::min);
    let hi = vals.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let width = (hi - lo) / bins as f64;
    let mut counts = vec![0usize; bins];
    for &v in vals { let i = if width > 0.0 { (((v - lo) / width).floor().max(0.0) as usize).min(bins - 1) } else { 0 }; counts[i] += 1; }
    let tallest = *counts.iter().max().unwrap() as f64;
    let slot = iw / bins as f64;
    let py = |c: f64| top + ih - (c / tallest) * ih;
    for t in 0..=4 {
        let c = (tallest / 4.0) * t as f64;
        g.push_str(&format!("<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" stroke=\"#e5e5e5\"/>", n(ml), n(q(py(c))), n(ml + iw), n(q(py(c)))));
        g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"end\" font-size=\"8\" fill=\"#666\">{}</text>", n(ml - 4.0), n(q(py(c) + 3.0)), fmt_tick(c)));
    }
    for (i, &cnt) in counts.iter().enumerate() {
        g.push_str(&format!("<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" fill=\"{}\"/>", n(q(ml + i as f64 * slot)), n(q(py(cnt as f64))), n(q(slot - 1.0)), n(q((top + ih - py(cnt as f64)).max(0.0))), pal(0)));
    }
    for i in 0..bins {
        g.push_str(&format!("<text x=\"{}\" y=\"{}\" text-anchor=\"middle\" font-size=\"8\" fill=\"#444\">{}</text>", n(q(ml + i as f64 * slot)), n(top + ih + 12.0), fmt_tick(lo + i as f64 * width)));
    }
    format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\">{}</svg>", n(w), n(h), g)
}

fn legend(names: &[String], x: f64, y: f64) -> String {
    names.iter().enumerate().map(|(i, nm)| format!("<rect x=\"{}\" y=\"{}\" width=\"8\" height=\"8\" fill=\"{}\"/><text x=\"{}\" y=\"{}\" font-size=\"8\" fill=\"#444\">{}</text>", n(x + i as f64 * 90.0), n(y), pal(i), n(x + i as f64 * 90.0 + 12.0), n(y + 8.0), esc(nm))).collect()
}


// ---------- crosstab ----------
pub struct Crosstab { pub columns: Vec<String>, pub rows: Vec<(String, Vec<f64>, f64)>, pub col_totals: Vec<f64>, pub grand_total: f64 }

pub fn crosstab_data(item: &Item, ctx: &EvalContext) -> R<Crosstab> {
    let Item::Crosstab { rows: rdefs, columns: cdefs, values, .. } = item else { return Ok(Crosstab { columns: vec![], rows: vec![], col_totals: vec![], grand_total: 0.0 }) };
    let rows: Vec<Value> = ctx.rows.as_ref().map(|r| r.to_vec()).unwrap_or_default();
    let row_field = rdefs.first().map_or("", |r| r.field.as_str());
    let col_field = cdefs.first().map_or("", |c| c.field.as_str());
    let val_expr = values.first().map_or("Count()", |v| v.expression.as_str());

    let mut row_keys: Vec<Value> = vec![];
    let mut col_keys: Vec<Value> = vec![];
    let mut col_idx: HashMap<Key, usize> = HashMap::new();
    let mut row_idx: HashMap<Key, usize> = HashMap::new();
    let mut cells: Vec<HashMap<usize, Vec<Value>>> = vec![];
    for r in &rows {
        let rk = key_value(row_field, r, ctx)?;
        let ck = key_value(col_field, r, ctx)?;
        let ri = *row_idx.entry(key_of(&rk)).or_insert_with(|| { row_keys.push(rk.clone()); cells.push(HashMap::new()); row_keys.len() - 1 });
        let ci = *col_idx.entry(key_of(&ck)).or_insert_with(|| { col_keys.push(ck.clone()); col_keys.len() - 1 });
        cells[ri].entry(ci).or_default().push(r.clone());
    }
    let mut t = Crosstab { columns: col_keys.iter().map(|c| c.to_js_string()).collect(), rows: vec![], col_totals: vec![0.0; col_keys.len()], grand_total: 0.0 };
    for (ri, rk) in row_keys.iter().enumerate() {
        let mut cs = vec![];
        for ci in 0..col_keys.len() {
            let bucket = cells[ri].get(&ci).cloned().unwrap_or_default();
            let v = if val_expr.contains('(') {
                let x = evaluate(val_expr, &rows_ctx(ctx, bucket))?.to_number();
                if x.is_nan() || x == 0.0 { 0.0 } else { x }
            } else {
                let first = bucket.first().cloned().unwrap_or_else(|| Value::Object(Arc::new(Default::default())));
                let x = get_path(&first, val_expr).to_number();
                if x.is_nan() || x == 0.0 { 0.0 } else { x }
            };
            cs.push(v);
        }
        let total = cs.iter().fold(0.0, |a, b| a + b);
        for (i, c) in cs.iter().enumerate() { t.col_totals[i] += c; }
        t.grand_total += total;
        t.rows.push((rk.to_js_string(), cs, total));
    }
    Ok(t)
}

pub fn crosstab_html(item: &Item, ctx: &EvalContext) -> R<String> {
    let Item::Crosstab { rows: rdefs, columns: cdefs, .. } = item else { return Ok(String::new()) };
    let t = crosstab_data(item, ctx)?;
    let fmt = |v: f64| if v.fract() == 0.0 && v.is_finite() { n(v) } else { js_to_fixed(v, 2) };
    let label = |d: Option<&crate::schema::CrosstabAxis>| d.map_or(String::new(), |a| esc(a.label.as_deref().unwrap_or(&a.field)));
    let th = format!("<th style=\"background:#eef1f8;border:0.5pt solid #b8c2dd;padding:3pt 6pt;font-size:9pt;text-align:left;\">{} \\ {}</th>", label(rdefs.first()), label(cdefs.first()));
    let col_head: String = t.columns.iter().map(|c| format!("<th style=\"background:#eef1f8;border:0.5pt solid #b8c2dd;padding:3pt 6pt;font-size:9pt;text-align:right;\">{}</th>", esc(c))).collect();
    let body: String = t.rows.iter().map(|(k, cells, total)| format!("\n    <tr><td style=\"border:0.5pt solid #ccc;padding:3pt 6pt;font-size:9pt;font-weight:bold;\">{}</td>{}<td style=\"border:0.5pt solid #ccc;padding:3pt 6pt;font-size:9pt;text-align:right;background:#f6f8fd;font-weight:bold;\">{}</td></tr>",
        esc(k), cells.iter().map(|c| format!("<td style=\"border:0.5pt solid #ccc;padding:3pt 6pt;font-size:9pt;text-align:right;\">{}</td>", fmt(*c))).collect::<String>(), fmt(*total))).collect();
    let totals = format!("<tr><td style=\"border:0.5pt solid #b8c2dd;padding:3pt 6pt;font-size:9pt;font-weight:bold;background:#eef1f8;\">Total</td>{}<td style=\"border:0.5pt solid #b8c2dd;padding:3pt 6pt;font-size:9pt;text-align:right;background:#e2e8f7;font-weight:bold;\">{}</td></tr>",
        t.col_totals.iter().map(|c| format!("<td style=\"border:0.5pt solid #b8c2dd;padding:3pt 6pt;font-size:9pt;text-align:right;background:#eef1f8;font-weight:bold;\">{}</td>", fmt(*c))).collect::<String>(), fmt(t.grand_total));
    Ok(format!("<table style=\"border-collapse:collapse;\">{th}{col_head}{body}{totals}</table>"))
}

// ---------- sparkline ----------

/// tiny inline chart over the rows in scope: `line` (default), `bar` or `winloss`
pub fn sparkline_svg(item: &Item, ctx: &EvalContext, w: f64, h: f64) -> R<String> {
    let Item::Sparkline { value_field, spark_type, .. } = item else { return Ok(String::new()) };
    let mut vals: Vec<f64> = vec![];
    if let Some(rows) = ctx.rows.as_ref() {
        for r in rows.iter() {
            let v = if value_field.contains('(') { evaluate(value_field, &row_ctx(ctx, r))? } else { get_path(r, value_field) };
            let x = v.to_number();
            if x.is_finite() { vals.push(x); }
        }
    }
    let f = |v: f64| js_to_fixed(v, 2);
    let (pad, n) = (2.0, vals.len());
    let (iw, ih) = (w - 2.0 * pad, h - 2.0 * pad);
    let open = format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\" viewBox=\"0 0 {} {}\">", crate::value::number_to_string(w), crate::value::number_to_string(h), crate::value::number_to_string(w), crate::value::number_to_string(h));
    if n == 0 { return Ok(format!("{open}</svg>")); }
    let mut body = String::new();
    match spark_type.as_deref().unwrap_or("line") {
        "line" => {
            if n == 1 { body = format!("<circle cx=\"{}\" cy=\"{}\" r=\"1.5\" fill=\"#e15759\"/>", f(w / 2.0), f(h / 2.0)); }
            else {
                let lo = vals.iter().cloned().fold(f64::INFINITY, f64::min);
                let hi = vals.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
                let pts: Vec<(f64, f64)> = vals.iter().enumerate().map(|(i, v)| (pad + (i as f64 * iw) / (n as f64 - 1.0), if hi == lo { h / 2.0 } else { pad + (hi - v) / (hi - lo) * ih })).collect();
                body = format!("<polyline points=\"{}\" fill=\"none\" stroke=\"#4e79a7\" stroke-width=\"1\"/>", pts.iter().map(|(x, y)| format!("{},{}", f(*x), f(*y))).collect::<Vec<_>>().join(" "));
                let (lx, ly) = pts[n - 1];
                body.push_str(&format!("<circle cx=\"{}\" cy=\"{}\" r=\"1.5\" fill=\"#e15759\"/>", f(lx), f(ly)));
            }
        }
        "bar" => {
            let lo = vals.iter().cloned().fold(0.0, f64::min);
            let hi = vals.iter().cloned().fold(0.0, f64::max);
            let slot = iw / n as f64;
            let bw = slot * 0.8;
            if hi != lo {
                let y = |v: f64| pad + (hi - v) / (hi - lo) * ih;
                for (i, v) in vals.iter().enumerate() {
                    let y0 = y(v.max(0.0));
                    let hh = y(v.min(0.0)) - y0;
                    if hh > 0.0 { body.push_str(&format!("<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" fill=\"{}\"/>", f(pad + i as f64 * slot + slot * 0.1), f(y0), f(bw), f(hh), if *v >= 0.0 { "#4e79a7" } else { "#e15759" })); }
                }
            }
        }
        _ => {
            let slot = iw / n as f64;
            let bw = slot * 0.8;
            let half = ih / 2.0 - 1.0;
            for (i, v) in vals.iter().enumerate() {
                if *v == 0.0 || half <= 0.0 { continue; }
                body.push_str(&format!("<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" fill=\"{}\"/>", f(pad + i as f64 * slot + slot * 0.1), f(if *v > 0.0 { h / 2.0 - half } else { h / 2.0 }), f(bw), f(half), if *v > 0.0 { "#59a14f" } else { "#e15759" }));
            }
        }
    }
    Ok(format!("{open}{body}</svg>"))
}
