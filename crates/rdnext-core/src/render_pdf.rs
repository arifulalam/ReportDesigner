//! Report → PDF (port of render-pdf.ts).
use crate::barcode;
use crate::draw::{field_display_text, merged_style, page_metrics, text_display_text};
use crate::expression::{evaluate, EvalError};
use crate::layout::{Band, BandType, LayoutResult, MaterializedItem};
use crate::paginate::{column_spec, is_underlay, page_units, paginate, subreport_height};
use crate::fonts::FontRegistry;
use crate::pdf::{resolve_font, text_width, Align, PdfDoc, PdfFont, Rgb, TextOptions};
use crate::schema::{Border, BorderDef, FontWeight, Item, Style};
use crate::value::Value;
use std::sync::Arc;

type R<T> = Result<T, EvalError>;
const BLACK: Rgb = [0.0, 0.0, 0.0];

/// `#rgb` / `#rrggbb` -> 0..1 components
pub fn hex_to_rgb(hex: Option<&str>) -> Option<Rgb> {
    let hex = hex.filter(|h| !h.is_empty())?;
    let mut h = hex.replacen('#', "", 1).trim_matches(crate::value::is_js_ws).to_string();
    if h.chars().count() == 3 { h = h.chars().flat_map(|c| [c, c]).collect(); }
    if h.len() != 6 || !h.bytes().all(|b| b.is_ascii_hexdigit()) { return None; }
    let p = |i: usize| u8::from_str_radix(&h[i..i + 2], 16).unwrap() as f64 / 255.0;
    Some([p(0), p(2), p(4)])
}
fn rgb(c: Option<&str>, fallback: Rgb) -> Rgb { hex_to_rgb(c).unwrap_or(fallback) }

pub(crate) fn band_height(result: &LayoutResult, band: &Band) -> f64 {
    let Some(section) = result.section(band.section) else { return 0.0 };
    let mut h = section.height.unwrap_or(0.0);
    for mi in &band.items {
        let Some(it) = section.items.get(mi.index) else { continue };
        let ih = match (it, &mi.sub) { (Item::Subreport { .. }, Some(sub)) => subreport_height(sub), _ => it.base().height.unwrap_or(0.0) };
        let bottom = it.base().y.unwrap_or(0.0) + ih;
        if bottom > h { h = bottom; }
    }
    h
}

pub(crate) fn font_is_bold(st: Option<&Style>) -> bool {
    match st.and_then(|s| s.font_weight.as_ref()) { Some(FontWeight::Keyword(k)) => k == "bold", Some(FontWeight::Number(w)) => *w >= 600.0, None => false }
}
fn font_for(st: Option<&Style>) -> PdfFont {
    resolve_font(st.and_then(|s| s.font_family.as_deref()), font_is_bold(st), st.and_then(|s| s.font_style.as_deref()) == Some("italic"))
}
fn size_for(st: Option<&Style>) -> f64 { st.and_then(|s| s.font_size).unwrap_or(10.0) }

type Sides<'a> = [Option<&'a Border>; 4]; // top, right, bottom, left
fn border_sides(st: Option<&Style>) -> Option<Sides<'_>> {
    match st?.border.as_ref()? {
        BorderDef::Uniform(b) if b.style.is_some() || b.width.is_some() || b.color.is_some() => Some([Some(b); 4]),
        BorderDef::Uniform(_) => Some([None; 4]),
        BorderDef::Sides(s) => Some([s.top.as_ref(), s.right.as_ref(), s.bottom.as_ref(), s.left.as_ref()]),
    }
}

fn draw_borders(doc: &mut PdfDoc, x: f64, y_top: f64, w: f64, h: f64, st: Option<&Style>) {
    let Some([top, right, bottom, left]) = border_sides(st) else { return };
    let y_bot = y_top - h;
    let mut draw = |b: Option<&Border>, x1: f64, y1: f64, x2: f64, y2: f64| {
        let Some(b) = b else { return };
        if b.style.as_deref() == Some("none") { return; }
        doc.line(x1, y1, x2, y2, rgb(b.color.as_deref(), BLACK), b.width.unwrap_or(1.0));
    };
    draw(top, x, y_top, x + w, y_top);
    draw(bottom, x, y_bot, x + w, y_bot);
    draw(left, x, y_top, x, y_bot);
    draw(right, x + w, y_top, x + w, y_bot);
}

fn truthy(v: &Value) -> bool { v.truthy() }

fn draw_placeholder(doc: &mut PdfDoc, item: &Item, ix: f64, iw: f64, iy: f64, ih: f64) {
    let y = iy - ih;
    doc.rect(ix, y, iw, ih, None, Some([0.6, 0.6, 0.6]), Some(0.5));
    let label = format!("[{}]", item.type_name());
    let mut o = TextOptions::new(&label, ix + 4.0, y + ih / 2.0 - 3.0);
    o.size = 7.0; o.color = [0.45, 0.45, 0.45];
    doc.text(o);
}

const XT_SIZE: f64 = 9.0;
const XT_ROW: f64 = 16.0;
const XT_PAD: f64 = 6.0;

pub(crate) struct XtCell { pub text: String, pub font: PdfFont, pub right: bool, pub fill: Option<Rgb>, pub border: Rgb, pub num: Option<f64> }
pub(crate) struct XtGrid { pub widths: Vec<f64>, pub rows: Vec<Vec<XtCell>> }
pub(crate) const XT_ROW_H: f64 = XT_ROW;
pub(crate) const XT_CELL_PAD: f64 = XT_PAD;
pub(crate) const XT_FONT_SIZE: f64 = XT_SIZE;

/// crosstab as a ruled table (mirrors crosstab_html styling; port of drawCrosstab)
pub(crate) fn crosstab_grid(item: &Item, ctx: &crate::expression::EvalContext) -> R<XtGrid> {
    let Item::Crosstab { rows: rdefs, columns: cdefs, .. } = item else { return Ok(XtGrid { widths: vec![], rows: vec![] }) };
    let t = crate::charts::crosstab_data(item, ctx)?;
    let fmt = |v: f64| if v.fract() == 0.0 && v.is_finite() { crate::value::number_to_string(v) } else { crate::value::js_to_fixed(v, 2) };
    let (reg, bold) = (PdfFont::Helvetica, PdfFont::HelveticaBold);
    let label = |d: Option<&crate::schema::CrosstabAxis>| d.map_or(String::new(), |a| a.label.clone().unwrap_or_else(|| a.field.clone()));
    let corner = format!("{} \\ {}", label(rdefs.first()), label(cdefs.first()));
    let w = |s: &str, f: PdfFont| text_width(s, f, XT_SIZE) + 2.0 * XT_PAD;
    let mut widths: Vec<f64> = Vec::new();
    widths.push(t.rows.iter().fold(w(&corner, bold).max(w("Total", bold)), |m, r| m.max(w(&r.0, bold))));
    for (i, c) in t.columns.iter().enumerate() {
        let m = w(c, bold).max(w(&fmt(t.col_totals[i]), bold));
        widths.push(t.rows.iter().fold(m, |m, r| m.max(w(&fmt(r.1[i]), reg))));
    }
    widths.push(t.rows.iter().fold(w(&fmt(t.grand_total), bold), |m, r| m.max(w(&fmt(r.2), bold))));

    let head: Rgb = [238.0 / 255.0, 241.0 / 255.0, 248.0 / 255.0];
    let hborder: Rgb = [184.0 / 255.0, 194.0 / 255.0, 221.0 / 255.0];
    let border: Rgb = [0.8, 0.8, 0.8];
    let rowtot: Rgb = [246.0 / 255.0, 248.0 / 255.0, 253.0 / 255.0];
    let grand: Rgb = [226.0 / 255.0, 232.0 / 255.0, 247.0 / 255.0];
    let cell = |text: String, font: PdfFont, right: bool, fill: Option<Rgb>, border: Rgb| XtCell { text, font, right, fill, border, num: None };
    let numc = |v: f64, font: PdfFont, fill: Option<Rgb>, border: Rgb| XtCell { text: fmt(v), font, right: true, fill, border, num: Some(v) };

    let mut rows_out: Vec<Vec<XtCell>> = Vec::new();
    let mut hr = vec![cell(corner.clone(), bold, false, Some(head), hborder)];
    for c in &t.columns { hr.push(cell(c.clone(), bold, true, Some(head), hborder)); }
    hr.push(cell(String::new(), bold, true, Some(head), hborder));
    rows_out.push(hr);
    for (k, cells, total) in &t.rows {
        let mut r = vec![cell(k.clone(), bold, false, None, border)];
        for c in cells { r.push(numc(*c, reg, None, border)); }
        r.push(numc(*total, bold, Some(rowtot), border));
        rows_out.push(r);
    }
    let mut tr = vec![cell("Total".to_string(), bold, false, Some(head), hborder)];
    for c in &t.col_totals { tr.push(numc(*c, bold, Some(head), hborder)); }
    tr.push(numc(t.grand_total, bold, Some(grand), hborder));
    rows_out.push(tr);

    Ok(XtGrid { widths, rows: rows_out })
}

fn draw_crosstab(doc: &mut PdfDoc, item: &Item, ctx: &crate::expression::EvalContext, x0: f64, top: f64) -> R<()> {
    let XtGrid { widths, rows: rows_out } = crosstab_grid(item, ctx)?;
    for (ri, row) in rows_out.iter().enumerate() {
        let yb = top - (ri as f64 + 1.0) * XT_ROW;
        let mut x = x0;
        for (ci, c) in row.iter().enumerate() {
            let cw = widths[ci];
            doc.rect(x, yb, cw, XT_ROW, c.fill, Some(c.border), Some(0.5));
            if !c.text.is_empty() {
                let tx = if c.right { x + cw - XT_PAD - text_width(&c.text, c.font, XT_SIZE) } else { x + XT_PAD };
                let mut o = TextOptions::new(&c.text, tx, yb + 5.0);
                o.font = c.font; o.size = XT_SIZE;
                doc.text(o);
            }
            x += cw;
        }
    }
    Ok(())
}

fn draw_item(doc: &mut PdfDoc, result: &LayoutResult, band: &Band, mi: &MaterializedItem, x0: f64, y_top: f64) -> R<()> {
    if let Some(section) = result.section(band.section) {
        if crate::draw::toggle_of(section, mi.index).is_some_and(|t| !t.control && t.hidden) { return Ok(()); } // collapsed by its switch
    }
    draw_item_inner(doc, result, band, mi, x0, y_top)?;
    let Some(item) = result.item(band, mi) else { return Ok(()) };
    let base = item.base();
    let url = crate::expression::item_link(base, &mi.ctx)?;
    if !url.is_empty() {
        let size = size_for(merged_style(item, &mi.ctx)?.as_ref());
        let w = base.width.unwrap_or(100.0);
        let h = base.height.unwrap_or(size * 1.35);
        doc.link(x0 + base.x.unwrap_or(0.0), y_top - base.y.unwrap_or(0.0) - h, w, h, &url);
    }
    Ok(())
}

fn draw_item_inner(doc: &mut PdfDoc, result: &LayoutResult, band: &Band, mi: &MaterializedItem, x0: f64, y_top: f64) -> R<()> {
    let Some(item) = result.item(band, mi) else { return Ok(()) };
    let ctx = &mi.ctx;
    let st = merged_style(item, ctx)?;
    let stp = st.as_ref();
    let base = item.base();
    let ix = x0 + base.x.unwrap_or(0.0);
    let iw = base.width.unwrap_or(100.0);
    let iy = y_top - base.y.unwrap_or(0.0);
    let align = match stp.and_then(|s| s.horizontal_align.as_deref()) { Some("right") => Align::Right, Some("center") => Align::Center, _ => Align::Left };
    let color = rgb(stp.and_then(|s| s.color.as_deref()), BLACK);

    match item {
        Item::Text { text, .. } | Item::Field { value: text, .. } => {
            let is_text = matches!(item, Item::Text { .. });
            let s = if is_text { text_display_text(text, ctx)? } else { field_display_text(text, ctx, stp)? };
            let size = size_for(stp);
            let ih = base.height.unwrap_or(size * 1.35);
            let mut o = TextOptions::new(&s, ix, iy - size);
            o.font = font_for(stp); o.size = size; o.color = color; o.align = align; o.width = Some(iw);
            o.family = stp.and_then(|s| s.font_family.as_deref()); o.bold = font_is_bold(stp); o.italic = stp.and_then(|s| s.font_style.as_deref()) == Some("italic");
            if is_text { o.wrap = true; o.max_height = Some(ih); }
            doc.text(o);
            draw_borders(doc, ix, iy, iw, ih, stp);
        }
        Item::Line { direction, .. } => {
            let lw = match stp.and_then(|s| s.border.as_ref()) { Some(BorderDef::Uniform(b)) => b.width.unwrap_or(1.0), _ => 1.0 };
            if direction.as_deref() == Some("vertical") { doc.line(ix, iy, ix, iy - base.height.unwrap_or(10.0), color, lw); } else { doc.line(ix, iy, ix + iw, iy, color, lw); }
        }
        Item::Box { .. } => {
            let ih = base.height.unwrap_or(20.0);
            let fill = stp.and_then(|s| s.background_color.as_deref()).filter(|c| !c.is_empty()).map(|c| rgb(Some(c), BLACK));
            let stroke_color = match stp.and_then(|s| s.border.as_ref()) { Some(BorderDef::Uniform(b)) if b.color.is_some() => b.color.as_deref(), _ => None };
            doc.rect(ix, iy - ih, iw, ih, fill, Some(rgb(stroke_color, BLACK)), Some(1.0));
        }
        Item::Chart { .. } => {
            let ih = base.height.unwrap_or(180.0);
            let svg = crate::charts::chart_svg(item, ctx, base.width.unwrap_or(300.0), ih)?;
            crate::svgdraw::draw_svg(doc, &svg, ix, iy);
        }
        Item::Crosstab { .. } => draw_crosstab(doc, item, ctx, ix, iy)?,
        Item::Image { source, sizing, .. } => {
            let src = if source.starts_with('{') { evaluate(&source[1..source.len().saturating_sub(1).max(1)], ctx)? } else { Value::str(source) };
            let key = if src.is_nullish() { String::new() } else { src.to_js_string() };
            if let Some(img) = crate::image::parse_image(&key) {
                let ih = base.height.unwrap_or(30.0);
                let (w0, h0) = (img.width as f64, img.height as f64);
                let by = iy - ih;
                if sizing.as_deref() == Some("stretch") { doc.image(&key, img, ix, by, iw, ih, None); return Ok(()); }
                let contain = sizing.as_deref() == Some("fit");
                let sc = if contain { (iw / w0).min(ih / h0) } else { (iw / w0).max(ih / h0) };
                let (dw, dh) = (w0 * sc, h0 * sc);
                doc.image(&key, img, ix + (iw - dw) / 2.0, by + (ih - dh) / 2.0, dw, dh, if contain { None } else { Some([ix, by, iw, ih]) });
                return Ok(());
            }
            draw_placeholder(doc, item, ix, iw, iy, base.height.unwrap_or(30.0));
        }
        Item::Sparkline { .. } => {
            let svg = crate::charts::sparkline_svg(item, ctx, iw, base.height.unwrap_or(16.0))?;
            crate::svgdraw::draw_svg(doc, &svg, ix, iy);
        }
        Item::Subreport { .. } => {
            let frame_h = match &mi.sub { Some(sub) => subreport_height(sub), None => base.height.unwrap_or(40.0) };
            if let Some(sub) = &mi.sub {
                let mut yb = iy;
                for b in &sub.bands {
                    let bh = band_height(sub, b).max(1.0);
                    draw_sub_band(doc, sub, b, ix, yb, iw)?;
                    yb -= bh;
                }
            } else {
                let y = iy - frame_h;
                doc.rect(ix, y, iw, frame_h, None, Some([0.6, 0.6, 0.8]), Some(0.5));
                let mut o = TextOptions::new("[subreport unavailable]", ix + 4.0, y + frame_h / 2.0 - 3.0);
                o.size = 7.0; o.color = [0.45, 0.45, 0.6];
                doc.text(o);
            }
            let frame = Style { border: Some(BorderDef::Uniform(Border { style: Some("solid".into()), width: Some(0.8), color: Some("#b8c2dd".into()) })), ..Default::default() };
            draw_borders(doc, ix, iy, iw, frame_h, Some(&frame));
        }
        Item::Barcode(b) => {
            let v = evaluate(&b.value, ctx)?;
            let s = if v.is_nullish() { String::new() } else { v.to_js_string() };
            let ih = base.height.unwrap_or(24.0);
            for (rx, rw) in barcode::rects(&s, ix, iw).map_err(EvalError)? { doc.rect(rx, iy - ih, rw, ih, Some(BLACK), None, None); }
            let mut o = TextOptions::new(&s, ix, iy - ih - 7.0);
            o.size = 6.0; o.width = Some(iw); o.align = Align::Center; o.color = [0.2, 0.2, 0.2];
            doc.text(o);
        }
        Item::Qrcode(b) => {
            let ih = base.height.unwrap_or(30.0);
            let y = iy - ih;
            let v = evaluate(&b.value, ctx)?;
            let s = if v.is_nullish() { String::new() } else { v.to_js_string() };
            if let Some(qm) = crate::qr::qr_matrix(&s) {
                let side = iw.min(ih);
                let q = crate::qr::QR_QUIET as f64;
                let cell = side / (qm.len() as f64 + 2.0 * q);
                for (r, c, l) in crate::qr::qr_runs(&qm) {
                    doc.rect(ix + (q + c as f64) * cell, iy - (q + r as f64 + 1.0) * cell, l as f64 * cell, cell, Some(BLACK), None, None);
                }
                return Ok(());
            }
            doc.rect(ix, y, iw, ih, None, Some([0.6, 0.6, 0.6]), Some(0.5));
            let label = format!("[QR] {s}");
            let mut o = TextOptions::new(&label, ix + 4.0, y + ih / 2.0 - 3.0);
            o.size = 7.0; o.color = [0.45, 0.45, 0.45];
            doc.text(o);
        }
        Item::Checkbox { value, .. } => {
            let v = evaluate(value, ctx)?;
            let ih = base.height.unwrap_or(12.0);
            doc.rect(ix, iy - ih, 10.0, 10.0, None, Some(BLACK), Some(0.8));
            if truthy(&v) { doc.line(ix + 2.0, iy - 5.0, ix + 8.0, iy - 9.0, BLACK, 1.2); }
        }
        Item::Richtext { .. } | Item::Pagebreak { .. } => {}
    }
    Ok(())
}

fn draw_band(doc: &mut PdfDoc, result: &LayoutResult, band: &Band, x0: f64, y_top: f64, width: f64) -> R<()> {
    let section = result.section(band.section).ok_or_else(|| EvalError("band without section".into()))?;
    let st = section.style.as_ref();
    if let Some(bg) = st.and_then(|s| s.background_color.as_deref()).filter(|c| !c.is_empty()) {
        let h = band_height(result, band);
        if h > 0.0 { doc.rect(x0, y_top - h, width, h, Some(rgb(Some(bg), BLACK)), None, None); }
    }
    if let Some(b) = &section.bookmark {
        let name = crate::expression::interpolate(b, &band.ctx)?.trim().to_string();
        if !name.is_empty() {
            let level = if matches!(band.kind, BandType::GroupHeader | BandType::GroupFooter) { band.group_level.unwrap_or(1) } else { 0 };
            doc.bookmark(&name, level, y_top);
        }
    }
    for mi in &band.items { draw_item(doc, result, band, mi, x0, y_top)?; }
    if st.is_some_and(|s| s.border.is_some()) { draw_borders(doc, x0, y_top, width, section.height.unwrap_or(0.0), st); }
    Ok(())
}

fn draw_sub_band(doc: &mut PdfDoc, result: &LayoutResult, band: &Band, x0: f64, y_top: f64, width: f64) -> R<()> {
    let section = result.section(band.section).ok_or_else(|| EvalError("band without section".into()))?;
    if let Some(bg) = section.style.as_ref().and_then(|s| s.background_color.as_deref()).filter(|c| !c.is_empty()) {
        let h = band_height(result, band).max(0.5);
        doc.rect(x0, y_top - h, width, h, Some(rgb(Some(bg), BLACK)), None, None);
    }
    for mi in &band.items { draw_item(doc, result, band, mi, x0, y_top)?; }
    Ok(())
}

pub fn render_pdf(result: &LayoutResult) -> R<Vec<u8>> { render_pdf_with_fonts(result, Arc::new(FontRegistry::new())) }

/// Like [`render_pdf`], embedding (subsetted, shaped) fonts from `fonts` where a text item names one
/// of them or needs characters the base-14 fonts cannot show.
pub fn render_pdf_with_fonts(result: &LayoutResult, fonts: Arc<FontRegistry>) -> R<Vec<u8>> {
    let m = page_metrics(&result.def);
    let mirror = result.def.page_setup.as_ref().and_then(|p| p.mirror_margins) == Some(true);
    let pg = paginate(result);
    let cols = column_spec(&result.def, m.content_width);
    let mut doc = PdfDoc::with_fonts(result.def.name.as_deref().unwrap_or("Report"), fonts);
    for page in &pg.pages {
        doc.add_page();
        let top = m.height - m.margin_top;
        let left = if mirror && page.number.is_multiple_of(2) { m.margin_right } else { m.margin_left };
        let header_h = page.page_header.as_ref().filter(|b| !is_underlay(result, b)).and_then(|b| result.section(b.section)).and_then(|s| s.height).unwrap_or(0.0);
        if let Some(h) = &page.page_header { draw_band(&mut doc, result, h, left, top, m.content_width)?; }
        let mut y = top - header_h;
        let rows = page_units(page);
        for (k, row) in rows.iter().enumerate() {
            if page.gap > 0.0 && k + 1 == rows.len() { y -= page.gap; }
            let in_columns = cols.count > 1 && result.bands[row[0][0]].kind == BandType::Details && !is_underlay(result, &result.bands[row[0][0]]);
            let flow_h = |bi: usize| if is_underlay(result, &result.bands[bi]) { 0.0 } else { band_height(result, &result.bands[bi]) };
            let mut h = row.iter().map(|stack| stack.iter().map(|&bi| flow_h(bi)).sum::<f64>()).fold(0.0, f64::max);
            if h <= 0.0 && !is_underlay(result, &result.bands[row[0][0]]) { h = 1.0; }
            for (ci, stack) in row.iter().enumerate() {
                let mut yy = y;
                for &bi in stack {
                    let band = &result.bands[bi];
                    if in_columns { draw_band(&mut doc, result, band, left + ci as f64 * (cols.width + cols.gap), yy, cols.width)?; }
                    else { draw_band(&mut doc, result, band, left, yy, m.content_width)?; }
                    yy -= flow_h(bi);
                }
            }
            y -= h;
        }
        let footer_h = page.page_footer.as_ref().and_then(|b| result.section(b.section)).and_then(|s| s.height).unwrap_or(0.0);
        if let Some(f) = &page.page_footer { draw_band(&mut doc, result, f, left, m.margin_bottom + footer_h, m.content_width)?; }
    }
    doc.build(m.width, m.height).map_err(EvalError)
}
