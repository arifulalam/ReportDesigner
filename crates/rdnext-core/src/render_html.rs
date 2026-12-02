//! HTML renderer (port of render-html.ts). Output must match the TypeScript renderer byte for byte.
use crate::barcode;
use crate::charts::{chart_svg, crosstab_html, esc, esc_value};
use crate::draw::{field_display_text, merged_style, page_metrics, text_display_text, PageMetrics};
use crate::expression::{evaluate, EvalError};
use crate::layout::{Band, BandType, LayoutResult, MaterializedItem};
use crate::paginate::{column_spec, is_underlay, page_units, paginate, ColumnSpec, Page};
use crate::schema::{Border, BorderDef, FontWeight, Item, Padding, Style};
use crate::draw::ToggleRole;
use crate::value::number_to_string as n;
use crate::value::Value;

type R<T> = Result<T, EvalError>;

/// CSS values come from the report definition, which may be user supplied: only plain colours, keywords and font names are written
fn css_word(v: &str) -> &str { if !v.is_empty() && v.chars().count() <= 30 && v.chars().all(|c| c.is_ascii_alphabetic() || c == '-') { v } else { "" } }
fn css_color(v: &str) -> &str {
    let c = v.trim();
    if let Some(h) = c.strip_prefix('#') { return if (3..=8).contains(&h.len()) && h.chars().all(|x| x.is_ascii_hexdigit()) { c } else { "" }; }
    if !c.is_empty() && c.chars().count() <= 30 && c.chars().all(|x| x.is_ascii_alphabetic()) { return c; }
    if let (Some(i), true) = (c.find('('), c.ends_with(')')) {
        let name = c[..i].to_ascii_lowercase();
        let inner = &c[i + 1..c.len() - 1];
        if ["rgb", "rgba", "hsl", "hsla"].contains(&name.as_str()) && !inner.is_empty() && inner.chars().all(|x| x.is_ascii_digit() || ".,%/-".contains(x) || x.is_whitespace()) { return c; }
    }
    ""
}
fn css_font(v: &str) -> &str { if v.chars().count() <= 200 && !v.chars().any(|c| ";{}()<>\\:/@!".contains(c) || c.is_control()) { v } else { "" } }

fn border_css(b: Option<&Border>, side: Option<&str>) -> String {
    let Some(b) = b else { return String::new() };
    if b.style.as_deref() == Some("none") { return String::new(); }
    let target = side.map_or("border".to_string(), |s| format!("border-{s}"));
    let width = b.width.filter(|w| w.is_finite()).unwrap_or(1.0);
    let style = Some(css_word(b.style.as_deref().unwrap_or("solid"))).filter(|v| !v.is_empty()).unwrap_or("solid");
    let color = Some(css_color(b.color.as_deref().unwrap_or("#000"))).filter(|v| !v.is_empty()).unwrap_or("#000");
    format!("{target}:{}pt {style} {color};", n(width))
}

fn style_css(s: Option<&Style>) -> String {
    let Some(s) = s else { return String::new() };
    let mut css = String::new();
    if let Some(v) = s.font_family.as_deref().map(css_font).filter(|v| !v.is_empty()) { css.push_str(&format!("font-family:{v};")); }
    if let Some(v) = s.font_size.filter(|v| *v != 0.0) { css.push_str(&format!("font-size:{}pt;", n(v))); }
    match &s.font_weight {
        Some(FontWeight::Keyword(k)) if !css_word(k).is_empty() => css.push_str(&format!("font-weight:{};", css_word(k))),
        Some(FontWeight::Number(w)) if *w != 0.0 => css.push_str(&format!("font-weight:{};", n(*w))),
        _ => {}
    }
    if let Some(v) = s.font_style.as_deref().map(css_word).filter(|v| !v.is_empty()) { css.push_str(&format!("font-style:{v};")); }
    if let Some(v) = s.text_decoration.as_deref().map(css_word).filter(|v| !v.is_empty()) { css.push_str(&format!("text-decoration:{v};")); }
    if let Some(v) = s.color.as_deref().map(css_color).filter(|v| !v.is_empty()) { css.push_str(&format!("color:{v};")); }
    if let Some(v) = s.background_color.as_deref().map(css_color).filter(|v| !v.is_empty()) { css.push_str(&format!("background-color:{v};")); }
    if let Some(v) = s.horizontal_align.as_deref().map(css_word).filter(|v| !v.is_empty()) { css.push_str(&format!("text-align:{v};")); }
    if let Some(v) = s.vertical_align.as_deref().filter(|v| !v.is_empty()) {
        let j = match v { "middle" => "center", "bottom" => "flex-end", _ => "flex-start" };
        css.push_str(&format!("display:flex;flex-direction:column;justify-content:{j};"));
    }
    match &s.padding {
        Some(Padding::Sides(p)) => css.push_str(&format!("padding:{};", p.iter().map(|x| format!("{}pt", n(*x))).collect::<Vec<_>>().join(" "))),
        Some(Padding::All(p)) => css.push_str(&format!("padding:{}pt;", n(*p))),
        None => {}
    }
    match &s.border {
        Some(BorderDef::Uniform(b)) => {
            // an empty object has none of style/width/color, so the reference treats it as "sides"
            if b.style.is_some() || b.width.is_some() || b.color.is_some() { css.push_str(&border_css(Some(b), None)); }
        }
        Some(BorderDef::Sides(b)) => {
            css.push_str(&border_css(b.top.as_ref(), Some("top")));
            css.push_str(&border_css(b.right.as_ref(), Some("right")));
            css.push_str(&border_css(b.bottom.as_ref(), Some("bottom")));
            css.push_str(&border_css(b.left.as_ref(), Some("left")));
        }
        None => {}
    }
    css
}

const BOOKMARK_ID: &str = "rdn-bm-";

/// hyperlinks wrap the item in an anchor that generates no box of its own, so the item keeps its absolute position
fn item_html(item: &Item, mi: &MaterializedItem, tg: Option<ToggleRole>) -> R<String> {
    let inner = item_html_inner(item, mi)?;
    // a switch is a label around a hidden checkbox; its target is hidden by CSS while the box is unchecked (see the :has rules in render_html)
    if let Some(t) = &tg {
        if t.control {
            return Ok(format!("<label class=\"rdn-tgl\" style=\"display:contents;cursor:pointer\"><input type=\"checkbox\" class=\"rdn-tgc\" data-i=\"{}\"{} style=\"display:none\">{inner}</label>", t.key, if t.hidden { "" } else { " checked" }));
        }
    }
    let linked = item_html_linked(item, mi, inner)?;
    Ok(match &tg { Some(t) => format!("<span class=\"rdn-tgt\" data-i=\"{}\" style=\"display:contents\">{linked}</span>", t.key), None => linked })
}

fn item_html_linked(item: &Item, mi: &MaterializedItem, inner: String) -> R<String> {
    let url = crate::expression::item_link(item.base(), &mi.ctx)?;
    // "#name" points at a bookmark
    let href = match url.strip_prefix('#') { Some(name) => format!("#{BOOKMARK_ID}{}", crate::expression::uri_encode(name)), None => url.clone() };
    Ok(if url.is_empty() { inner } else { format!("<a href=\"{}\" style=\"display:contents\">{inner}</a>", esc(&href)) })
}

fn item_html_inner(item: &Item, mi: &MaterializedItem) -> R<String> {
    let ctx = &mi.ctx;
    let st = merged_style(item, ctx)?;
    let base = item.base();
    let mut css = format!("position:absolute;left:{}pt;top:{}pt;", n(base.x.unwrap_or(0.0)), n(base.y.unwrap_or(0.0)));
    if let Some(w) = base.width.filter(|w| *w != 0.0) { css.push_str(&format!("width:{}pt;", n(w))); }
    if let Some(h) = base.height.filter(|h| *h != 0.0) { css.push_str(&format!("min-height:{}pt;", n(h))); }
    css.push_str(&style_css(st.as_ref()));

    Ok(match item {
        Item::Text { text, .. } => format!("<div style=\"{css}\">{}</div>", esc(&text_display_text(text, ctx)?)),
        Item::Field { value, .. } => format!("<div style=\"{css}\">{}</div>", esc(&field_display_text(value, ctx, st.as_ref())?)),
        Item::Line { .. } => format!("<div style=\"{css}border-top:1pt solid {};\"></div>", st.as_ref().and_then(|s| s.color.as_deref()).unwrap_or("#000")),
        Item::Box { .. } => {
            let has_style_key = matches!(st.as_ref().and_then(|s| s.border.as_ref()), Some(BorderDef::Uniform(b)) if b.style.is_some());
            format!("<div style=\"{css}border:{}\"></div>", if has_style_key { "" } else { "1pt solid #000" })
        }
        Item::Image { source, sizing, .. } => {
            let src = if source.starts_with('{') { evaluate(&source[1..source.len().saturating_sub(1).max(1)], ctx)? } else { Value::str(source) };
            let fit = match sizing.as_deref() { Some("fit") => "contain", Some("stretch") => "fill", _ => "cover" };
            format!("<img src=\"{}\" style=\"{css}object-fit:{fit};\"/>", esc_value(&src))
        }
        Item::Checkbox { value, .. } => format!("<div style=\"{css}\">{}</div>", if evaluate(value, ctx)?.js_truthy() { "☑" } else { "☐" }),
        Item::Barcode(b) => {
            let v = evaluate(&b.value, ctx)?;
            let s = if v.is_nullish() { String::new() } else { v.to_js_string() };
            let svg = barcode::svg(&s, b.base.width.unwrap_or(120.0), b.base.height.unwrap_or(24.0)).map_err(EvalError)?;
            format!("<div style=\"{css}\">{svg}</div>")
        }
        Item::Qrcode(b) => {
            let v = evaluate(&b.value, ctx)?;
            let text = if v.is_nullish() { String::new() } else { v.to_js_string() };
            match crate::qr::qr_svg(&text, base.width.unwrap_or(30.0).min(base.height.unwrap_or(30.0))) {
                Some(svg) => format!("<div style=\"{css}\">{svg}</div>"),
                None => format!("<div style=\"{css}font-family:monospace;border:1pt dashed #999;text-align:center;\">[QR] {}</div>", esc_value(&v)),
            }
        }
        Item::Chart { .. } => format!("<div style=\"{css}\">{}</div>", chart_svg(item, ctx, base.width.unwrap_or(300.0), base.height.unwrap_or(180.0))?),
        Item::Crosstab { .. } => format!("<div style=\"{css}\">{}</div>", crosstab_html(item, ctx)?),
        Item::Subreport { .. } => match &mi.sub {
            None => format!("<div style=\"{css}border:1pt dotted #99c;color:#99c;font-size:8pt;\">[subreport unavailable]</div>"),
            Some(sub) => {
                let sub_w = base.width.unwrap_or_else(|| page_metrics(&sub.def).content_width);
                let inner = sub.bands.iter().map(|b| band_html(sub, b, sub_w)).collect::<R<Vec<_>>>()?.join("\n");
                format!("<div style=\"{css}border:1pt solid #b8c2dd;overflow:hidden;\">\n        <div style=\"width:{}pt;\">{inner}</div>\n      </div>", n(sub_w))
            }
        },
        Item::Sparkline { .. } => format!("<div style=\"{css}\">{}</div>", crate::charts::sparkline_svg(item, ctx, base.width.unwrap_or(60.0), base.height.unwrap_or(16.0))?),
        Item::Richtext { html, .. } => format!("<div style=\"{css}\">{html}</div>"),
        Item::Pagebreak { .. } => "<div style=\"page-break-after:always;\"></div>".to_string(),
    })
}

fn band_class(t: BandType) -> &'static str {
    match t {
        BandType::ReportHeader => "rdn-report-header", BandType::PageHeader => "rdn-page-header", BandType::GroupHeader => "rdn-group-header",
        BandType::Details => "rdn-details", BandType::GroupFooter => "rdn-group-footer", BandType::PageFooter => "rdn-page-footer", BandType::ReportFooter => "rdn-report-footer",
    }
}

fn band_html(result: &LayoutResult, band: &Band, page_width: f64) -> R<String> { band_html_x(result, band, page_width, false) }

fn band_html_x(result: &LayoutResult, band: &Band, page_width: f64, no_shrink: bool) -> R<String> {
    let section = result.section(band.section).ok_or_else(|| EvalError("band without section".into()))?;
    let mut h = section.height.unwrap_or(0.0);
    for mi in &band.items {
        let Some(it) = section.items.get(mi.index) else { continue };
        let ih = if matches!(it, Item::Subreport { .. }) && mi.sub.is_some() { 0.0 } else { it.base().height.unwrap_or(0.0) };
        let bottom = it.base().y.unwrap_or(0.0) + ih;
        if bottom > h { h = bottom; }
    }
    let section_css = format!("position:relative;{}width:{}pt;min-height:{}pt;{}", if no_shrink { "flex:none;" } else { "" }, n(page_width), n(h), style_css(section.style.as_ref()));
    let mut parts = vec![];
    for mi in &band.items {
        let Some(it) = section.items.get(mi.index) else { continue };
        parts.push(item_html(it, mi, crate::draw::toggle_of(section, mi.index))?);
    }
    let body = parts.join("\n      ");
    let g_attr = match band.group_name.as_deref().filter(|g| !g.is_empty()) {
        Some(g) => format!(" data-group=\"{}\" data-value=\"{}\"", esc(g), esc_value(band.group_value.as_ref().unwrap_or(&Value::Undefined))),
        None => String::new(),
    };
    let bm = match &section.bookmark { Some(b) => crate::expression::interpolate(b, &band.ctx)?.trim().to_string(), None => String::new() };
    let id_attr = if bm.is_empty() { String::new() } else { format!(" id=\"{}\"", esc(&format!("{BOOKMARK_ID}{}", crate::expression::uri_encode(&bm)))) };
    let html = format!("    <div class=\"rdn-band {}\"{id_attr}{g_attr} style=\"{section_css}\">\n      {body}\n    </div>", band_class(band.kind));
    if section.underlay_following != Some(true) { return Ok(html); }
    // underlay: a zero-height slot in the flow; the band hangs from its top edge (a page footer rises from its bottom edge) and paints behind what follows
    let edge = if band.kind == BandType::PageFooter { "bottom:0" } else { "top:0" };
    Ok(format!("    <div class=\"rdn-underlay {}\" style=\"position:relative;flex:none;height:0;width:{}pt;z-index:-1\">\n      <div style=\"position:absolute;left:0;{edge}\">\n{html}\n      </div>\n    </div>", band_class(band.kind), n(page_width)))
}

fn page_html(result: &LayoutResult, page: &Page, content_w: f64, cols: &ColumnSpec, mirror: Option<&PageMetrics>) -> R<String> {
    let mut parts: Vec<String> = vec![];
    if let Some(h) = &page.page_header { parts.push(band_html(result, h, content_w)?); }
    let rows = page_units(page);
    let last = rows.len().saturating_sub(1);
    parts.push(rows.iter().enumerate().map(|(k, row)| {
        let gap = if page.gap > 0.0 && k == last { format!("    <div class=\"rdn-gap\" style=\"height:{}pt\"></div>\n", n(page.gap)) } else { String::new() };
        if cols.count > 1 && result.bands[row[0][0]].kind == BandType::Details && !is_underlay(result, &result.bands[row[0][0]]) {
            let inner = row.iter().map(|stack| {
                let bands = stack.iter().map(|&i| band_html(result, &result.bands[i], cols.width)).collect::<R<Vec<_>>>()?.join("\n");
                Ok(format!("      <div class=\"rdn-col\" style=\"flex:none;width:{}pt\">\n{bands}\n      </div>", n(cols.width)))
            }).collect::<R<Vec<_>>>()?.join("\n");
            return Ok(format!("{gap}    <div class=\"rdn-row\" style=\"display:flex;align-items:flex-start;gap:{}pt;width:{}pt\">\n{inner}\n    </div>", n(cols.gap), n(content_w)));
        }
        Ok(format!("{gap}{}", band_html(result, &result.bands[row[0][0]], content_w)?))
    }).collect::<R<Vec<_>>>()?.join("\n"));
    if let Some(f) = &page.page_footer { parts.push(band_html(result, f, content_w)?); }
    let has_underlay = page.bands.iter().any(|&i| is_underlay(result, &result.bands[i]))
        || page.page_header.as_ref().is_some_and(|b| is_underlay(result, b))
        || page.page_footer.as_ref().is_some_and(|b| is_underlay(result, b));
    // mirrored margins: on even pages the inner and outer margins trade places
    let mut styles: Vec<String> = vec![];
    if let Some(m) = mirror.filter(|_| page.number.is_multiple_of(2)) { styles.push(format!("padding:{}pt {}pt {}pt {}pt", n(m.margin_top), n(m.margin_left), n(m.margin_bottom), n(m.margin_right))); }
    if has_underlay { styles.push("isolation:isolate".to_string()); }
    let style = if styles.is_empty() { String::new() } else { format!(" style=\"{}\"", styles.join(";")) };
    Ok(format!("  <div class=\"rdn-page\" data-page=\"{}\"{style}>\n{}\n  </div>", page.number, parts.join("\n")))
}

pub fn render_html(result: &LayoutResult) -> R<String> {
    let m = page_metrics(&result.def);
    let pg = paginate(result);
    let cols = column_spec(&result.def, m.content_width);
    let pages = pg.pages.iter().map(|p| page_html(result, p, m.content_width, &cols, if result.def.page_setup.as_ref().and_then(|p| p.mirror_margins) == Some(true) { Some(&m) } else { None })).collect::<R<Vec<_>>>()?.join("\n");
    let title = esc(result.def.name.as_deref().unwrap_or("Report"));
    let mut keys: Vec<usize> = vec![];
    for part in pages.split("class=\"rdn-tgt\" data-i=\"").skip(1) {
        if let Some(k) = part.split('"').next().and_then(|d| d.parse::<usize>().ok()) { keys.push(k); }
    }
    keys.sort_unstable();
    keys.dedup();
    let toggle_css: String = keys.iter().map(|k| format!("\n  .rdn-band:has(>label>.rdn-tgc[data-i=\"{k}\"]:not(:checked))>.rdn-tgt[data-i=\"{k}\"] {{ display:none !important; }}")).collect();
    Ok(format!("<!DOCTYPE html>
<html><head><meta charset=\"utf-8\">
<title>{title}</title>
<style>
  body {{ background:#eee; margin:0; padding:16pt; font-family:'Segoe UI',Arial,sans-serif; }}
  .rdn-page {{ background:#fff; margin:0 auto 16pt; box-shadow:0 1pt 4pt rgba(0,0,0,.3);
              width:{w}pt; height:{h}pt; box-sizing:border-box;
              padding:{mt}pt {mr}pt {mb}pt {ml}pt;
              display:flex; flex-direction:column; overflow:hidden; }}
  .rdn-band {{ overflow:hidden; page-break-inside:avoid; }}
  .rdn-details {{ border-bottom:0.25pt solid #eee; }}
  .rdn-page-footer {{ margin-top:auto; }}{toggle_css}
  @media print {{ body {{ background:#fff; padding:0; }} .rdn-page {{ box-shadow:none; margin:0; page-break-after:always; }} }}
</style></head><body>
{pages}
</body></html>", toggle_css = toggle_css, w = n(m.width), h = n(m.height), mt = n(m.margin_top), mr = n(m.margin_right), mb = n(m.margin_bottom), ml = n(m.margin_left)))
}
