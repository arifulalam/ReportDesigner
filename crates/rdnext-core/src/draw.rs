//! Shared draw helpers (port of draw.ts): conditional styles, display text, page metrics.
use crate::dates;
use crate::expression::{culture_of, evaluate, format_date, format_number, interpolate, EvalContext, EvalError};
use crate::schema::{Item, ReportDef, Section, Style};
use crate::value::Value;

type R<T> = Result<T, EvalError>;

/// merge the item's style with every conditional style whose expression is truthy
pub fn merged_style(item: &Item, ctx: &EvalContext) -> R<Option<Style>> {
    let base = item.base();
    let mut s: Option<Style> = base.style.clone();
    for c in base.conditional.iter().flatten() {
        if evaluate(&c.expression, ctx)?.truthy() {
            s = Some(s.unwrap_or_default().overlay(&c.style));
        }
    }
    Ok(s)
}

pub fn text_display_text(text: &str, ctx: &EvalContext) -> R<String> {
    if text.contains('{') { interpolate(text, ctx) } else { Ok(text.to_string()) }
}

pub fn field_display_text(value: &str, ctx: &EvalContext, style: Option<&Style>) -> R<String> {
    let v = evaluate(value, ctx)?;
    let fmt = style.and_then(|s| s.format.as_deref()).filter(|f| !f.is_empty());
    if let Some(fmt) = fmt {
        let cu = culture_of(ctx);
        if let Value::Num(_) = v { return format_number(&v, fmt, "", cu.as_ref()); }
        return Ok(format_date(&v, fmt, cu.as_ref()));
    }
    match v {
        Value::Date(t) => { if t.is_nan() { return Err(EvalError("Invalid time value".into())); } Ok(dates::iso_string(t)[..10].to_string()) }
        Value::Undefined | Value::Null => Ok(String::new()),
        o => Ok(o.to_js_string()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PageMetrics { pub width: f64, pub height: f64, pub margin_top: f64, pub margin_right: f64, pub margin_bottom: f64, pub margin_left: f64, pub content_width: f64, pub content_height: f64 }

pub fn page_metrics(def: &ReportDef) -> PageMetrics {
    let ps = def.page_setup.clone().unwrap_or_default();
    let size = ps.size.as_deref();
    let size_w = match size { Some("Letter") | Some("Legal") => 612.0, Some("A3") => 842.0, _ => 595.0 };
    let size_h = match size { Some("Letter") => 792.0, Some("Legal") => 1008.0, Some("A3") => 1191.0, _ => 842.0 };
    let (mut w, mut h) = (ps.width.unwrap_or(size_w), ps.height.unwrap_or(size_h));
    if ps.orientation.as_deref() == Some("landscape") { std::mem::swap(&mut w, &mut h); }
    let m = ps.margins.unwrap_or(crate::schema::Margins { top: 36.0, right: 36.0, bottom: 36.0, left: 36.0 });
    PageMetrics { width: w, height: h, margin_top: m.top, margin_right: m.right, margin_bottom: m.bottom, margin_left: m.left, content_width: w - m.left - m.right, content_height: h - m.top - m.bottom }
}

/// the toggle role of an item inside its section: a switch (`control`) or the item a switch shows/hides; `key` is the switch's position in the section
pub struct ToggleRole { pub key: usize, pub control: bool, pub hidden: bool }

pub fn toggle_of(section: &Section, index: usize) -> Option<ToggleRole> {
    let item = section.items.get(index)?;
    let base = item.base();
    if let Some(t) = &base.toggle { return Some(ToggleRole { key: index, control: true, hidden: t.start_hidden != Some(false) }); }
    let id = base.id.as_deref().filter(|i| !i.is_empty())?;
    let (j, t) = section.items.iter().enumerate().find_map(|(j, o)| o.base().toggle.as_ref().filter(|t| t.target == id).map(|t| (j, t)))?;
    Some(ToggleRole { key: j, control: false, hidden: t.start_hidden != Some(false) })
}
