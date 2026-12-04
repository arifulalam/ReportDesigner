//! Flattens a laid-out, paginated report into positioned primitives (top-left origin, points) for the
//! Word and Excel exporters. Mirrors the walk in `render_pdf.rs`.
use crate::barcode;
use crate::draw::{field_display_text, merged_style, page_metrics, text_display_text};
use crate::expression::{evaluate, EvalError};
use crate::layout::{Band, BandType, LayoutResult, MaterializedItem};
use crate::paginate::{column_spec, is_underlay, page_units, paginate, subreport_height};
use crate::render_pdf::{band_height, font_is_bold, hex_to_rgb};
use crate::schema::{Border, BorderDef, Item, Style};
use crate::value::Value;
use crate::svgdraw::Shape;
use crate::pdf::{resolve_font, text_width};

type R<T> = Result<T, EvalError>;

#[derive(Clone, Debug, PartialEq)]
pub enum Raw { Str, Num(f64), Date(f64) }

/// which exporters show a text: vector decorations (chart labels) only make sense in Word, placeholder notes only in Excel
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Vis { All, DocOnly, SheetOnly }

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role { PageHeader, Body, PageFooter }

#[derive(Clone, Debug)]
pub struct SText {
    pub x: f64, pub y: f64, pub w: f64, pub h: f64,
    pub text: String, pub raw: Raw, pub format: Option<String>,
    pub size: f64, pub bold: bool, pub italic: bool, pub underline: bool,
    pub color: Option<String>, pub fill: Option<String>, pub family: Option<String>,
    /// 'l', 'c' or 'r'
    pub align: char, pub wrap: bool, pub bordered: bool,
    pub role: Role, pub band: usize,
    pub vis: Vis,
    /// degrees clockwise about the box centre (Word only)
    pub rot: f64,
    /// target of the item's `link` / `drill` (empty = none); internal `#bookmark` links included
    pub link: String,
}
#[derive(Clone, Debug)]
pub struct SRect { pub x: f64, pub y: f64, pub w: f64, pub h: f64, pub fill: Option<String>, pub stroke: Option<String>, pub stroke_w: f64 }
#[derive(Clone, Debug)]
pub struct SLine { pub x1: f64, pub y1: f64, pub x2: f64, pub y2: f64, pub color: String, pub w: f64 }

/// polyline / polygon in page coordinates (charts, sparklines)
#[derive(Clone, Debug)]
pub struct SPoly { pub pts: Vec<(f64, f64)>, pub closed: bool, pub fill: Option<String>, pub stroke: Option<String>, pub stroke_w: f64 }

/// a picture placed in a box; `crop` is the visible fraction trimmed from each side (l, t, r, b) for cover sizing
#[derive(Clone, Debug)]
pub struct SImage { pub x: f64, pub y: f64, pub w: f64, pub h: f64, pub key: String, pub data: std::sync::Arc<Vec<u8>>, pub png: bool, pub crop: [f64; 4] }

#[derive(Default, Debug)]
pub struct ScenePage { pub rects: Vec<SRect>, pub lines: Vec<SLine>, pub polys: Vec<SPoly>, pub images: Vec<SImage>, pub texts: Vec<SText> }
#[derive(Debug)]
pub struct Scene { pub width: f64, pub height: f64, pub title: String, pub pages: Vec<ScenePage> }

fn hex6(c: Option<&str>) -> Option<String> {
    let [r, g, b] = hex_to_rgb(c)?;
    let q = |v: f64| (v * 255.0).round().clamp(0.0, 255.0) as u8;
    Some(format!("{:02X}{:02X}{:02X}", q(r), q(g), q(b)))
}

fn hex6_rgb(c: [f64; 3]) -> String {
    let q = |v: f64| (v * 255.0).round().clamp(0.0, 255.0) as u8;
    format!("{:02X}{:02X}{:02X}", q(c[0]), q(c[1]), q(c[2]))
}

fn looks_like_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 10 && b[..4].iter().all(u8::is_ascii_digit) && b[4] == b'-' && b[5..7].iter().all(u8::is_ascii_digit) && b[7] == b'-' && b[8..10].iter().all(u8::is_ascii_digit)
}

struct Walk { page: ScenePage, next_band: usize }

impl Walk {
    fn borders(&mut self, x: f64, y: f64, w: f64, h: f64, st: Option<&Style>) -> bool {
        let sides: [Option<&Border>; 4] = match st.and_then(|s| s.border.as_ref()) {
            Some(BorderDef::Uniform(b)) if b.style.is_some() || b.width.is_some() || b.color.is_some() => [Some(b); 4],
            Some(BorderDef::Sides(s)) => [s.top.as_ref(), s.right.as_ref(), s.bottom.as_ref(), s.left.as_ref()],
            _ => return false,
        };
        let mut any = false;
        let mut line = |b: Option<&Border>, x1, y1, x2, y2| {
            let Some(b) = b else { return };
            if b.style.as_deref() == Some("none") { return; }
            any = true;
            self.page.lines.push(SLine { x1, y1, x2, y2, color: hex6(b.color.as_deref()).unwrap_or_else(|| "000000".into()), w: b.width.unwrap_or(1.0) });
        };
        line(sides[0], x, y, x + w, y); line(sides[2], x, y + h, x + w, y + h); line(sides[3], x, y, x, y + h); line(sides[1], x + w, y, x + w, y + h);
        any
    }

    fn note(&mut self, label: &str, x: f64, y: f64, h: f64, band: usize, role: Role) { self.note_vis(label, x, y, h, band, role, Vis::All); }

    /// an SVG flattened into scene primitives at (ix, iy); texts are Word-only decorations
    fn vector(&mut self, svg: &str, ix: f64, iy: f64, role: Role, bid: usize) {
        for sh in crate::svgdraw::svg_shapes(svg) {
            match sh {
                Shape::Rect { x, y, w, h, fill, stroke, sw } => self.page.rects.push(SRect { x: ix + x, y: iy + y, w, h, fill, stroke, stroke_w: sw }),
                Shape::Line { x1, y1, x2, y2, color, w } => self.page.lines.push(SLine { x1: ix + x1, y1: iy + y1, x2: ix + x2, y2: iy + y2, color, w }),
                Shape::Poly { pts, closed, fill, stroke, sw } => self.page.polys.push(SPoly { pts: pts.into_iter().map(|(x, y)| (ix + x, iy + y)).collect(), closed, fill, stroke, stroke_w: sw }),
                Shape::Text { x, y, text, size, bold, color, anchor, rot } => {
                    let font = resolve_font(None, bold, false);
                    let w = text_width(&text, font, size) + 2.0;
                    let h = size * 1.35;
                    let (ex, ey) = (ix + x, iy + y); // anchor point on the baseline
                    let base = 0.78 * h;             // baseline below the box top
                    let (ax, align) = match anchor { 'e' => (w, 'r'), 'm' => (w / 2.0, 'c'), _ => (0.0, 'l') };
                    // box centre relative to the anchor in the unrotated frame, then rotated about the anchor
                    let (vx, vy) = (w / 2.0 - ax, h / 2.0 - base);
                    let rad = rot * std::f64::consts::PI / 180.0;
                    let (cx, cy) = (ex + vx * rad.cos() - vy * rad.sin(), ey + vx * rad.sin() + vy * rad.cos());
                    self.page.texts.push(SText { x: cx - w / 2.0, y: cy - h / 2.0, w, h, text, raw: Raw::Str, format: None, size, bold, italic: false, underline: false,
                        color: Some(color), fill: None, family: None, align, wrap: false, bordered: false, role, band: bid, vis: Vis::DocOnly, rot, link: String::new() });
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn note_vis(&mut self, label: &str, x: f64, y: f64, h: f64, band: usize, role: Role, vis: Vis) {
        self.page.texts.push(SText { x: x + 4.0, y: y + h / 2.0 - 4.0, w: 200.0, h: 10.0, text: label.into(), raw: Raw::Str, format: None, size: 7.0, bold: false, italic: false, underline: false,
            color: Some("737373".into()), fill: None, family: None, align: 'l', wrap: false, bordered: false, role, band, vis, rot: 0.0, link: String::new() });
    }

    #[allow(clippy::too_many_arguments)]
    fn item(&mut self, result: &LayoutResult, band: &Band, mi: &MaterializedItem, x0: f64, y0: f64, role: Role, bid: usize) -> R<()> {
        let Some(item) = result.item(band, mi) else { return Ok(()) };
        let ctx = &mi.ctx;
        let st = merged_style(item, ctx)?;
        let stp = st.as_ref();
        let base = item.base();
        let ix = x0 + base.x.unwrap_or(0.0);
        let iw = base.width.unwrap_or(100.0);
        let iy = y0 + base.y.unwrap_or(0.0);
        let align = match stp.and_then(|s| s.horizontal_align.as_deref()) { Some("right") => 'r', Some("center") => 'c', _ => 'l' };
        match item {
            Item::Text { text, .. } | Item::Field { value: text, .. } => {
                let is_text = matches!(item, Item::Text { .. });
                let s = if is_text { text_display_text(text, ctx)? } else { field_display_text(text, ctx, stp)? };
                let raw = if is_text { Raw::Str } else { let has_fmt = stp.and_then(|s| s.format.as_deref()).is_some_and(|f| !f.is_empty());
                    match evaluate(text, ctx)? {
                        Value::Num(n) if n.is_finite() => Raw::Num(n),
                        Value::Date(t) if !t.is_nan() => Raw::Date(t),
                        // an ISO date held as text becomes a real date when the item formats it as one
                        Value::Str(d) if has_fmt && looks_like_iso_date(&d) && !crate::dates::parse_iso(&d).is_nan() => Raw::Date(crate::dates::parse_iso(&d)),
                        _ => Raw::Str,
                    } };
                let size = stp.and_then(|s| s.font_size).unwrap_or(10.0);
                let ih = base.height.unwrap_or(size * 1.35);
                let bordered = self.borders(ix, iy, iw, ih, stp);
                self.page.texts.push(SText {
                    x: ix, y: iy, w: iw, h: ih, text: s, raw, format: stp.and_then(|s| s.format.clone()).filter(|f| !f.is_empty()),
                    size, bold: font_is_bold(stp), italic: stp.and_then(|s| s.font_style.as_deref()) == Some("italic"),
                    underline: stp.and_then(|s| s.text_decoration.as_deref()).is_some_and(|d| d.contains("underline")),
                    color: hex6(stp.and_then(|s| s.color.as_deref())), fill: hex6(stp.and_then(|s| s.background_color.as_deref()).filter(|c| !c.is_empty())),
                    family: stp.and_then(|s| s.font_family.clone()), align, wrap: is_text, bordered, role, band: bid, vis: Vis::All, rot: 0.0, link: crate::expression::item_link(base, ctx)?,
                });
            }
            Item::Line { direction, .. } => {
                let lw = match stp.and_then(|s| s.border.as_ref()) { Some(BorderDef::Uniform(b)) => b.width.unwrap_or(1.0), _ => 1.0 };
                let color = hex6(stp.and_then(|s| s.color.as_deref())).unwrap_or_else(|| "000000".into());
                if direction.as_deref() == Some("vertical") { self.page.lines.push(SLine { x1: ix, y1: iy, x2: ix, y2: iy + base.height.unwrap_or(10.0), color, w: lw }); }
                else { self.page.lines.push(SLine { x1: ix, y1: iy, x2: ix + iw, y2: iy, color, w: lw }); }
            }
            Item::Box { .. } => {
                let ih = base.height.unwrap_or(20.0);
                let fill = hex6(stp.and_then(|s| s.background_color.as_deref()).filter(|c| !c.is_empty()));
                let stroke = match stp.and_then(|s| s.border.as_ref()) { Some(BorderDef::Uniform(b)) if b.color.is_some() => hex6(b.color.as_deref()), _ => None }.or_else(|| Some("000000".into()));
                self.page.rects.push(SRect { x: ix, y: iy, w: iw, h: ih, fill, stroke, stroke_w: 1.0 });
            }
            Item::Chart { .. } => {
                let ih = base.height.unwrap_or(180.0);
                let svg = crate::charts::chart_svg(item, ctx, base.width.unwrap_or(300.0), ih)?;
                self.vector(&svg, ix, iy, role, bid);
                let label = match item { Item::Chart { chart_type, .. } => format!("[{chart_type} chart]"), _ => String::new() };
                self.note_vis(&label, ix, iy, ih, bid, role, Vis::SheetOnly);
            }
            Item::Sparkline { .. } => {
                let ih = base.height.unwrap_or(16.0);
                let svg = crate::charts::sparkline_svg(item, ctx, iw, ih)?;
                self.vector(&svg, ix, iy, role, bid);
                self.note_vis("[sparkline]", ix, iy, ih, bid, role, Vis::SheetOnly);
            }
            Item::Crosstab { .. } => {
                let grid = crate::render_pdf::crosstab_grid(item, ctx)?;
                let (rh, pad, size) = (crate::render_pdf::XT_ROW_H, crate::render_pdf::XT_CELL_PAD, crate::render_pdf::XT_FONT_SIZE);
                for (ri, row) in grid.rows.iter().enumerate() {
                    let mut x = ix;
                    let y = iy + ri as f64 * rh;
                    for (ci, c) in row.iter().enumerate() {
                        let cw = grid.widths[ci];
                        let border = hex6_rgb(c.border);
                        self.page.rects.push(SRect { x, y, w: cw, h: rh, fill: c.fill.map(hex6_rgb), stroke: Some(border), stroke_w: 0.5 });
                        let raw = match c.num { Some(v) => Raw::Num(v), None => Raw::Str };
                        self.page.texts.push(SText { x: x + pad, y: y + (rh - size * 1.35) / 2.0, w: cw - 2.0 * pad, h: size * 1.35, text: c.text.clone(), raw, format: None, size,
                            bold: matches!(c.font, crate::pdf::PdfFont::HelveticaBold), italic: false, underline: false, color: None, fill: None, family: None,
                            align: if c.right { 'r' } else { 'l' }, wrap: false, bordered: true, role, band: bid, vis: Vis::All, rot: 0.0, link: String::new() });
                        x += cw;
                    }
                }
            }
            Item::Image { source, sizing, .. } => {
                let ih = base.height.unwrap_or(30.0);
                let src = if source.starts_with('{') { evaluate(&source[1..source.len().saturating_sub(1).max(1)], ctx)? } else { Value::str(source) };
                let key = if src.is_nullish() { String::new() } else { src.to_js_string() };
                if let (Some(img), Some(bytes)) = (crate::image::parse_image(&key), crate::image::image_bytes(&key)) {
                    let (w0, h0) = (img.width as f64, img.height as f64);
                    let (mut bx, mut by, mut bw, mut bh, mut crop) = (ix, iy, iw, ih, [0.0; 4]);
                    match sizing.as_deref() {
                        Some("stretch") => {}
                        Some("fit") => {
                            let sc = (iw / w0).min(ih / h0);
                            bw = w0 * sc; bh = h0 * sc; bx = ix + (iw - bw) / 2.0; by = iy + (ih - bh) / 2.0;
                        }
                        _ => {
                            let sc = (iw / w0).max(ih / h0);
                            let (vx, vy) = ((iw / (w0 * sc)).min(1.0), (ih / (h0 * sc)).min(1.0));
                            crop = [(1.0 - vx) / 2.0, (1.0 - vy) / 2.0, (1.0 - vx) / 2.0, (1.0 - vy) / 2.0];
                        }
                    }
                    self.page.images.push(SImage { x: bx, y: by, w: bw, h: bh, key, data: std::sync::Arc::new(bytes), png: img.png, crop });
                    self.note_vis("[image]", ix, iy, ih, bid, role, Vis::SheetOnly);
                    return Ok(());
                }
                self.page.rects.push(SRect { x: ix, y: iy, w: iw, h: ih, fill: None, stroke: Some("999999".into()), stroke_w: 0.5 });
                self.note("[image]", ix, iy, ih, bid, role);
            }
            Item::Subreport { .. } => {
                let frame_h = match &mi.sub { Some(sub) => subreport_height(sub), None => base.height.unwrap_or(40.0) };
                if let Some(sub) = &mi.sub {
                    let mut yb = iy;
                    for b in &sub.bands {
                        let bh = band_height(sub, b).max(1.0);
                        self.band(sub, b, ix, yb, iw, role, true)?;
                        yb += bh;
                    }
                } else {
                    self.page.rects.push(SRect { x: ix, y: iy, w: iw, h: frame_h, fill: None, stroke: Some("9999CC".into()), stroke_w: 0.5 });
                    self.note("[subreport unavailable]", ix, iy, frame_h, bid, role);
                }
                self.page.rects.push(SRect { x: ix, y: iy, w: iw, h: frame_h, fill: None, stroke: Some("B8C2DD".into()), stroke_w: 0.8 });
            }
            Item::Barcode(b) => {
                let v = evaluate(&b.value, ctx)?;
                let s = if v.is_nullish() { String::new() } else { v.to_js_string() };
                let ih = base.height.unwrap_or(24.0);
                for (rx, rw) in barcode::rects(&s, ix, iw).map_err(EvalError)? { self.page.rects.push(SRect { x: rx, y: iy, w: rw, h: ih, fill: Some("000000".into()), stroke: None, stroke_w: 0.0 }); }
                self.page.texts.push(SText { x: ix, y: iy + ih + 1.0, w: iw, h: 8.0, text: s, raw: Raw::Str, format: None, size: 6.0, bold: false, italic: false, underline: false,
                    color: Some("333333".into()), fill: None, family: None, align: 'c', wrap: false, bordered: false, role, band: bid, vis: Vis::All, rot: 0.0, link: String::new() });
            }
            Item::Qrcode(b) => {
                let ih = base.height.unwrap_or(30.0);
                let v = evaluate(&b.value, ctx)?;
                let s = if v.is_nullish() { String::new() } else { v.to_js_string() };
                if let Some(qm) = crate::qr::qr_matrix(&s) {
                    let q = crate::qr::QR_QUIET as f64;
                    let cell = iw.min(ih) / (qm.len() as f64 + 2.0 * q);
                    for (r, c, l) in crate::qr::qr_runs(&qm) {
                        self.page.rects.push(SRect { x: ix + (q + c as f64) * cell, y: iy + (q + r as f64) * cell, w: l as f64 * cell, h: cell, fill: Some("000000".into()), stroke: None, stroke_w: 0.0 });
                    }
                    self.note_vis(&s, ix, iy, ih, bid, role, Vis::SheetOnly);
                } else {
                    self.page.rects.push(SRect { x: ix, y: iy, w: iw, h: ih, fill: None, stroke: Some("999999".into()), stroke_w: 0.5 });
                    self.note(&format!("[QR] {s}"), ix, iy, ih, bid, role);
                }
            }
            Item::Checkbox { value, .. } => {
                let v = evaluate(value, ctx)?;
                self.page.rects.push(SRect { x: ix, y: iy, w: 10.0, h: 10.0, fill: None, stroke: Some("000000".into()), stroke_w: 0.8 });
                if v.truthy() {
                    self.page.lines.push(SLine { x1: ix + 2.0, y1: iy + 5.0, x2: ix + 8.0, y2: iy + 9.0, color: "000000".into(), w: 1.2 });
                }
            }
            Item::Richtext { .. } | Item::Pagebreak { .. } => {}
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn band(&mut self, result: &LayoutResult, band: &Band, x0: f64, y0: f64, width: f64, role: Role, nested: bool) -> R<()> {
        let section = result.section(band.section).ok_or_else(|| EvalError("band without section".into()))?;
        let st = section.style.as_ref();
        self.next_band += 1;
        let bid = self.next_band;
        if let Some(bg) = st.and_then(|s| s.background_color.as_deref()).filter(|c| !c.is_empty()) {
            let h = band_height(result, band);
            if h > 0.0 { self.page.rects.push(SRect { x: x0, y: y0, w: width, h, fill: hex6(Some(bg)), stroke: None, stroke_w: 0.0 }); }
        }
        for mi in &band.items { self.item(result, band, mi, x0, y0, role, bid)?; }
        if !nested && st.is_some_and(|s| s.border.is_some()) { self.borders(x0, y0, width, section.height.unwrap_or(0.0), st); }
        Ok(())
    }
}

pub fn build(result: &LayoutResult) -> R<Scene> {
    let m = page_metrics(&result.def);
    let pg = paginate(result);
    let cols = column_spec(&result.def, m.content_width);
    let mut pages = Vec::with_capacity(pg.pages.len());
    let mut counter = 0usize;
    for page in &pg.pages {
        let mut w = Walk { page: ScenePage::default(), next_band: counter };
        let section_h = |b: &Band| result.section(b.section).and_then(|s| s.height).unwrap_or(0.0);
        let header_h = page.page_header.as_ref().filter(|b| !is_underlay(result, b)).map_or(0.0, section_h);
        if let Some(h) = &page.page_header { w.band(result, h, m.margin_left, m.margin_top, m.content_width, Role::PageHeader, false)?; }
        let mut y = m.margin_top + header_h;
        let rows = page_units(page);
        for (k, row) in rows.iter().enumerate() {
            if page.gap > 0.0 && k + 1 == rows.len() { y += page.gap; }
            let in_columns = cols.count > 1 && result.bands[row[0][0]].kind == BandType::Details && !is_underlay(result, &result.bands[row[0][0]]);
            let flow_h = |bi: usize| if is_underlay(result, &result.bands[bi]) { 0.0 } else { band_height(result, &result.bands[bi]) };
            let h = row.iter().map(|stack| stack.iter().map(|&bi| flow_h(bi)).sum::<f64>()).fold(0.0, f64::max);
            let h = if is_underlay(result, &result.bands[row[0][0]]) { h } else { h.max(1.0) };
            for (ci, stack) in row.iter().enumerate() {
                let mut yy = y;
                for &bi in stack {
                    let band = &result.bands[bi];
                    if in_columns { w.band(result, band, m.margin_left + ci as f64 * (cols.width + cols.gap), yy, cols.width, Role::Body, false)?; }
                    else { w.band(result, band, m.margin_left, yy, m.content_width, Role::Body, false)?; }
                    yy += flow_h(bi);
                }
            }
            y += h;
        }
        let footer_h = page.page_footer.as_ref().map_or(0.0, section_h);
        if let Some(f) = &page.page_footer { w.band(result, f, m.margin_left, m.height - m.margin_bottom - footer_h, m.content_width, Role::PageFooter, false)?; }
        counter = w.next_band;
        pages.push(w.page);
    }
    Ok(Scene { width: m.width, height: m.height, title: result.def.name.clone().unwrap_or_else(|| "Report".into()), pages })
}
