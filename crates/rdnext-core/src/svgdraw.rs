//! Mini SVG -> PDF converter (port of svgdraw.ts). Only understands the elements our own chart
//! generators emit: rect, line, polyline, polygon, circle, path (M/L/A/Z) and text with
//! text-anchor / rotate. Opacity is emulated by blending with white. Output must stay
//! byte-identical to the TypeScript reference.
use crate::pdf::{resolve_font, text_width, PdfDoc, Rgb, TextOptions};
use crate::render_pdf::hex_to_rgb;
use crate::value::js_to_fixed;
use std::f64::consts::PI;

fn is_word(c: u8) -> bool { c.is_ascii_alphanumeric() || c == b'_' || c == b':' || c == b'-' }

fn attrs(s: &str) -> Vec<(String, String)> {
    let b = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if is_word(b[i]) {
            let st = i;
            while i < b.len() && is_word(b[i]) { i += 1; }
            if s[i..].starts_with("=\"") {
                if let Some(q) = s[i + 2..].find('"') {
                    out.push((s[st..i].to_string(), s[i + 2..i + 2 + q].to_string()));
                    i = i + 2 + q + 1;
                }
            }
        } else { i += 1; }
    }
    out
}

fn get<'a>(a: &'a [(String, String)], k: &str) -> Option<&'a str> {
    a.iter().rev().find(|(n, _)| n == k).map(|(_, v)| v.as_str())
}

fn numv(a: &[(String, String)], k: &str, dflt: f64) -> f64 {
    get(a, k).map_or(dflt, |v| v.trim().parse::<f64>().unwrap_or(f64::NAN))
}

/// `-?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?`
fn scan_number(b: &[u8], i: usize) -> Option<(f64, usize)> {
    let mut j = i;
    if j < b.len() && b[j] == b'-' { j += 1; }
    let ds = j;
    while j < b.len() && b[j].is_ascii_digit() { j += 1; }
    if j > ds {
        if j < b.len() && b[j] == b'.' { j += 1; while j < b.len() && b[j].is_ascii_digit() { j += 1; } }
    } else if j < b.len() && b[j] == b'.' {
        let f = j + 1;
        let mut k = f;
        while k < b.len() && b[k].is_ascii_digit() { k += 1; }
        if k == f { return None; }
        j = k;
    } else { return None; }
    if j < b.len() && (b[j] == b'e' || b[j] == b'E') {
        let mut k = j + 1;
        if k < b.len() && (b[k] == b'-' || b[k] == b'+') { k += 1; }
        let es = k;
        while k < b.len() && b[k].is_ascii_digit() { k += 1; }
        if k > es { j = k; }
    }
    let t = std::str::from_utf8(&b[i..j]).ok()?;
    Some((t.parse::<f64>().ok()?, j))
}

fn nums(s: &str) -> Vec<f64> {
    let b = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if let Some((v, e)) = scan_number(b, i) { out.push(v); i = e; } else { i += 1; }
    }
    out
}

fn unescape_xml(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&amp;", "&")
}

fn r3(v: f64) -> f64 { (v * 1000.0).round() / 1000.0 }

fn blend(c: Option<Rgb>, o: f64) -> Option<Rgb> {
    let c = c?;
    if o >= 1.0 { return Some(c); }
    Some([r3(c[0] * o + (1.0 - o)), r3(c[1] * o + (1.0 - o)), r3(c[2] * o + (1.0 - o))])
}

fn color(v: Option<&str>, opacity: f64, dflt: Option<Rgb>) -> Option<Rgb> {
    match v {
        None => blend(dflt, opacity),
        Some("none") => None,
        Some(h) => blend(hex_to_rgb(Some(h)).or(dflt), opacity),
    }
}

/// SVG endpoint arc (circular) -> cubic beziers, SVG coordinates
fn arc_to_beziers(x0: f64, y0: f64, r: f64, large: f64, sweep: f64, x1: f64, y1: f64) -> Vec<[f64; 6]> {
    let hx = (x0 - x1) / 2.0;
    let hy = (y0 - y1) / 2.0;
    let d2 = hx * hx + hy * hy;
    if d2 == 0.0 || r <= 0.0 { return vec![]; }
    let mut rr = r;
    if d2 > rr * rr { rr = d2.sqrt(); }
    let coef = (if large == sweep { -1.0 } else { 1.0 }) * ((rr * rr - d2) / d2).max(0.0).sqrt();
    let cxp = coef * hy;
    let cyp = -coef * hx;
    let cx = cxp + (x0 + x1) / 2.0;
    let cy = cyp + (y0 + y1) / 2.0;
    let t1 = ((hy - cyp) / rr).atan2((hx - cxp) / rr);
    let t2 = ((-hy - cyp) / rr).atan2((-hx - cxp) / rr);
    let mut dt = t2 - t1;
    if sweep == 0.0 && dt > 0.0 { dt -= 2.0 * PI; } else if sweep != 0.0 && dt < 0.0 { dt += 2.0 * PI; }
    let n = 1f64.max((dt.abs() / (PI / 2.0) - 1e-9).ceil()) as usize;
    let step = dt / n as f64;
    let k = 4.0 / 3.0 * (step / 4.0).tan();
    let mut out = Vec::with_capacity(n);
    let mut a = t1;
    for i in 0..n {
        let b = a + step;
        let (ca, sa, cb, sb) = (a.cos(), a.sin(), b.cos(), b.sin());
        let ex = if i == n - 1 { x1 } else { cx + rr * cb };
        let ey = if i == n - 1 { y1 } else { cy + rr * sb };
        out.push([cx + rr * (ca - k * sa), cy + rr * (sa + k * ca), cx + rr * (cb + k * sb), cy + rr * (sb - k * cb), ex, ey]);
        a = b;
    }
    out
}

enum Elem<'a> { Shape(&'a str, Vec<(String, String)>), Text(Vec<(String, String)>, String) }

/// walk the elements we understand, in document order
fn scan(svg: &str, mut f: impl FnMut(Elem)) {
    let mut i = 0;
    while let Some(rel) = svg[i..].find('<') {
        let start = i + rel;
        let rest = &svg[start + 1..];
        let name_len = rest.bytes().take_while(|c| c.is_ascii_alphanumeric()).count();
        let name = &rest[..name_len];
        let Some(e) = svg[start..].find('>') else { break };
        let end = start + e;
        if end < start + 1 + name_len { i = start + 1; continue; }
        let inner = &svg[start + 1 + name_len..end];
        match name {
            "rect" | "line" | "polyline" | "polygon" | "circle" | "path" if inner.ends_with('/') => {
                f(Elem::Shape(name, attrs(&inner[..inner.len() - 1])));
                i = end + 1;
            }
            "text" => {
                let after = &svg[end + 1..];
                match after.find('<') {
                    Some(lt) if after[lt..].starts_with("</text>") => {
                        f(Elem::Text(attrs(inner), unescape_xml(&after[..lt])));
                        i = end + 1 + lt + 7;
                    }
                    _ => i = start + 1,
                }
            }
            _ => i = start + 1,
        }
    }
}

/// Draw `svg` with its top-left at (x, y_top) in PDF coordinates (1 SVG unit = 1 pt).
pub fn draw_svg(doc: &mut PdfDoc, svg: &str, x: f64, y_top: f64) {
    scan(svg, |e| match e {
        Elem::Shape(tag, a) => element(doc, tag, &a, x, y_top),
        Elem::Text(a, s) => text_element(doc, &a, &s, x, y_top),
    });
}

fn element(doc: &mut PdfDoc, tag: &str, a: &[(String, String)], x: f64, y_top: f64) {
    let p = |sx: f64, sy: f64| format!("{} {}", js_to_fixed(x + sx, 2), js_to_fixed(y_top - sy, 2));
    let op = if get(a, "opacity").is_some() { numv(a, "opacity", 1.0) } else { 1.0 };
    let line_like = tag == "line" || tag == "polyline";
    let fill = color(get(a, "fill"), op, if line_like { None } else { Some([0.0, 0.0, 0.0]) });
    let stroke = color(get(a, "stroke"), op, None);
    let sw = numv(a, "stroke-width", 1.0);
    match tag {
        "rect" => {
            let (rx, ry, rw, rh) = (numv(a, "x", 0.0), numv(a, "y", 0.0), numv(a, "width", 0.0), numv(a, "height", 0.0));
            if fill.is_some() || stroke.is_some() { doc.rect(x + rx, y_top - ry - rh, rw, rh, fill, stroke, Some(sw)); }
        }
        "line" => {
            if let Some(s) = stroke {
                doc.line(x + numv(a, "x1", f64::NAN), y_top - numv(a, "y1", f64::NAN), x + numv(a, "x2", f64::NAN), y_top - numv(a, "y2", f64::NAN), s, sw);
            }
        }
        "polyline" | "polygon" => {
            let v = nums(get(a, "points").unwrap_or(""));
            if v.len() < 4 { return; }
            let mut d = String::new();
            let mut k = 0;
            while k + 1 < v.len() { d.push_str(&format!("{} {} ", p(v[k], v[k + 1]), if k == 0 { "m" } else { "l" })); k += 2; }
            if tag == "polygon" { d.push('h'); }
            doc.path(d.trim(), fill, stroke, Some(sw));
        }
        "circle" => {
            let (cx, cy, r) = (numv(a, "cx", f64::NAN), numv(a, "cy", f64::NAN), numv(a, "r", f64::NAN));
            let k = 0.5522847498 * r;
            let d = format!("{} m {} {} {} c {} {} {} c {} {} {} c {} {} {} c h",
                p(cx + r, cy),
                p(cx + r, cy + k), p(cx + k, cy + r), p(cx, cy + r),
                p(cx - k, cy + r), p(cx - r, cy + k), p(cx - r, cy),
                p(cx - r, cy - k), p(cx - k, cy - r), p(cx, cy - r),
                p(cx + k, cy - r), p(cx + r, cy - k), p(cx + r, cy));
            doc.path(&d, fill, stroke, Some(sw));
        }
        "path" => {
            let src = get(a, "d").unwrap_or("");
            let b = src.as_bytes();
            enum Tok { Cmd(char), Num(f64) }
            let mut toks = Vec::new();
            let mut k = 0;
            while k < b.len() {
                if matches!(b[k], b'M' | b'L' | b'A' | b'Z' | b'm' | b'l' | b'a' | b'z') { toks.push(Tok::Cmd((b[k] as char).to_ascii_uppercase())); k += 1; }
                else if let Some((v, e)) = scan_number(b, k) { toks.push(Tok::Num(v)); k = e; }
                else { k += 1; }
            }
            let (mut d, mut ti, mut cx, mut cy) = (String::new(), 0usize, 0.0f64, 0.0f64);
            let num = |ti: &mut usize| -> f64 { let v = match toks.get(*ti) { Some(Tok::Num(v)) => *v, _ => f64::NAN }; *ti += 1; v };
            while ti < toks.len() {
                let c = match &toks[ti] { Tok::Cmd(c) => *c, Tok::Num(_) => '?' };
                ti += 1;
                match c {
                    'M' => { cx = num(&mut ti); cy = num(&mut ti); d.push_str(&format!("{} m ", p(cx, cy))); }
                    'L' => { cx = num(&mut ti); cy = num(&mut ti); d.push_str(&format!("{} l ", p(cx, cy))); }
                    'A' => {
                        let r = num(&mut ti); num(&mut ti); num(&mut ti);
                        let large = num(&mut ti); let sweep = num(&mut ti);
                        let ex = num(&mut ti); let ey = num(&mut ti);
                        let segs = arc_to_beziers(cx, cy, r, large, sweep, ex, ey);
                        if segs.is_empty() { d.push_str(&format!("{} l ", p(ex, ey))); }
                        for s in segs { d.push_str(&format!("{} {} {} c ", p(s[0], s[1]), p(s[2], s[3]), p(s[4], s[5]))); }
                        cx = ex; cy = ey;
                    }
                    'Z' => d.push_str("h "),
                    _ => {}
                }
            }
            doc.path(d.trim(), fill, stroke, Some(sw));
        }
        _ => {}
    }
}

fn text_element(doc: &mut PdfDoc, a: &[(String, String)], s: &str, x: f64, y_top: f64) {
    if s.is_empty() { return; }
    let size = numv(a, "font-size", 10.0);
    let font = resolve_font(None, get(a, "font-weight") == Some("bold"), false);
    let Some(fill) = color(get(a, "fill"), 1.0, Some([0.0, 0.0, 0.0])) else { return };
    let w = text_width(s, font, size);
    let dx = match get(a, "text-anchor") { Some("end") => -w, Some("middle") => -w / 2.0, _ => 0.0 };
    let (tx, ty) = (numv(a, "x", 0.0), numv(a, "y", 0.0));
    let rot = get(a, "transform").and_then(|t| {
        let st = t.find("rotate(")? + 7;
        let en = t[st..].find(')')? + st;
        let parts: Vec<&str> = t[st..en].split_whitespace().collect();
        if parts.len() != 3 { return None; }
        let v: Vec<f64> = parts.iter().filter_map(|p| p.parse::<f64>().ok()).collect();
        if v.len() == 3 { Some(v[0]) } else { None }
    });
    let mut o;
    if let Some(ang) = rot {
        let rad = ang * PI / 180.0;
        let (sx, sy) = (tx + dx * rad.cos(), ty + dx * rad.sin());
        o = TextOptions::new(s, x + sx, y_top - sy);
        o.rotate = -ang;
    } else {
        o = TextOptions::new(s, x + tx + dx, y_top - ty);
    }
    o.font = font; o.size = size; o.color = fill;
    doc.text(o);
}

// ---------------------------------------------------------------------------------------------
// Shapes for the Word exporter: the same SVG flattened into plain primitives (top-left origin).
// Arcs and curves become short polylines.

#[derive(Debug, Clone)]
pub enum Shape {
    Rect { x: f64, y: f64, w: f64, h: f64, fill: Option<String>, stroke: Option<String>, sw: f64 },
    Line { x1: f64, y1: f64, x2: f64, y2: f64, color: String, w: f64 },
    Poly { pts: Vec<(f64, f64)>, closed: bool, fill: Option<String>, stroke: Option<String>, sw: f64 },
    /// `anchor` is 's' (start), 'm' (middle) or 'e' (end); `rot` is degrees clockwise about (x, y)
    Text { x: f64, y: f64, text: String, size: f64, bold: bool, color: String, anchor: char, rot: f64 },
}

fn hex(c: Rgb) -> String {
    let q = |v: f64| (v * 255.0).round().clamp(0.0, 255.0) as u8;
    format!("{:02X}{:02X}{:02X}", q(c[0]), q(c[1]), q(c[2]))
}

fn parse_rotate(a: &[(String, String)]) -> Option<f64> {
    let t = get(a, "transform")?;
    let st = t.find("rotate(")? + 7;
    let en = t[st..].find(')')? + st;
    let parts: Vec<&str> = t[st..en].split_whitespace().collect();
    if parts.len() != 3 { return None; }
    let v: Vec<f64> = parts.iter().filter_map(|p| p.parse::<f64>().ok()).collect();
    if v.len() == 3 { Some(v[0]) } else { None }
}

fn path_polys(src: &str) -> Vec<(Vec<(f64, f64)>, bool)> {
    let b = src.as_bytes();
    enum Tok { Cmd(char), Num(f64) }
    let mut toks = Vec::new();
    let mut k = 0;
    while k < b.len() {
        if matches!(b[k], b'M' | b'L' | b'A' | b'Z' | b'm' | b'l' | b'a' | b'z') { toks.push(Tok::Cmd((b[k] as char).to_ascii_uppercase())); k += 1; }
        else if let Some((v, e)) = scan_number(b, k) { toks.push(Tok::Num(v)); k = e; }
        else { k += 1; }
    }
    let num = |ti: &mut usize, toks: &[Tok]| -> f64 { let v = match toks.get(*ti) { Some(Tok::Num(v)) => *v, _ => f64::NAN }; *ti += 1; v };
    let mut out: Vec<(Vec<(f64, f64)>, bool)> = Vec::new();
    let (mut cur, mut ti, mut cx, mut cy) = (Vec::<(f64, f64)>::new(), 0usize, 0.0f64, 0.0f64);
    while ti < toks.len() {
        let c = match &toks[ti] { Tok::Cmd(c) => *c, Tok::Num(_) => '?' };
        ti += 1;
        match c {
            'M' => {
                if cur.len() > 1 { out.push((std::mem::take(&mut cur), false)); } else { cur.clear(); }
                cx = num(&mut ti, &toks); cy = num(&mut ti, &toks); cur.push((cx, cy));
            }
            'L' => { cx = num(&mut ti, &toks); cy = num(&mut ti, &toks); cur.push((cx, cy)); }
            'A' => {
                let r = num(&mut ti, &toks); num(&mut ti, &toks); num(&mut ti, &toks);
                let large = num(&mut ti, &toks); let sweep = num(&mut ti, &toks);
                let ex = num(&mut ti, &toks); let ey = num(&mut ti, &toks);
                let segs = arc_to_beziers(cx, cy, r, large, sweep, ex, ey);
                if segs.is_empty() { cur.push((ex, ey)); }
                let (mut px, mut py) = (cx, cy);
                for sg in segs {
                    for step in 1..=6 {
                        let t = step as f64 / 6.0;
                        let u = 1.0 - t;
                        cur.push((u * u * u * px + 3.0 * u * u * t * sg[0] + 3.0 * u * t * t * sg[2] + t * t * t * sg[4],
                                  u * u * u * py + 3.0 * u * u * t * sg[1] + 3.0 * u * t * t * sg[3] + t * t * t * sg[5]));
                    }
                    px = sg[4]; py = sg[5];
                }
                cx = ex; cy = ey;
            }
            'Z' => { if cur.len() > 1 { out.push((std::mem::take(&mut cur), true)); } else { cur.clear(); } }
            _ => {}
        }
    }
    if cur.len() > 1 { out.push((cur, false)); }
    out
}

pub fn svg_shapes(svg: &str) -> Vec<Shape> {
    let mut out = Vec::new();
    scan(svg, |e| match e {
        Elem::Shape(tag, a) => {
            let op = if get(&a, "opacity").is_some() { numv(&a, "opacity", 1.0) } else { 1.0 };
            let line_like = tag == "line" || tag == "polyline";
            let fill = color(get(&a, "fill"), op, if line_like { None } else { Some([0.0, 0.0, 0.0]) }).map(hex);
            let stroke = color(get(&a, "stroke"), op, None).map(hex);
            let sw = numv(&a, "stroke-width", 1.0);
            match tag {
                "rect" => { if fill.is_some() || stroke.is_some() { out.push(Shape::Rect { x: numv(&a, "x", 0.0), y: numv(&a, "y", 0.0), w: numv(&a, "width", 0.0), h: numv(&a, "height", 0.0), fill, stroke, sw }); } }
                "line" => { if let Some(c) = stroke { out.push(Shape::Line { x1: numv(&a, "x1", 0.0), y1: numv(&a, "y1", 0.0), x2: numv(&a, "x2", 0.0), y2: numv(&a, "y2", 0.0), color: c, w: sw }); } }
                "polyline" | "polygon" => {
                    let v = nums(get(&a, "points").unwrap_or(""));
                    if v.len() >= 4 { out.push(Shape::Poly { pts: (0..v.len() / 2).map(|i| (v[2 * i], v[2 * i + 1])).collect(), closed: tag == "polygon", fill, stroke, sw }); }
                }
                "circle" => {
                    let (cx, cy, r) = (numv(&a, "cx", 0.0), numv(&a, "cy", 0.0), numv(&a, "r", 0.0));
                    let pts = (0..16).map(|i| { let t = i as f64 * PI / 8.0; (cx + r * t.cos(), cy + r * t.sin()) }).collect();
                    out.push(Shape::Poly { pts, closed: true, fill, stroke, sw });
                }
                "path" => { for (pts, closed) in path_polys(get(&a, "d").unwrap_or("")) { out.push(Shape::Poly { pts, closed, fill: fill.clone(), stroke: stroke.clone(), sw }); } }
                _ => {}
            }
        }
        Elem::Text(a, s) => {
            if s.is_empty() { return; }
            let Some(fill) = color(get(&a, "fill"), 1.0, Some([0.0, 0.0, 0.0])) else { return };
            let anchor = match get(&a, "text-anchor") { Some("end") => 'e', Some("middle") => 'm', _ => 's' };
            out.push(Shape::Text { x: numv(&a, "x", 0.0), y: numv(&a, "y", 0.0), text: s, size: numv(&a, "font-size", 10.0), bold: get(&a, "font-weight") == Some("bold"), color: hex(fill), anchor, rot: parse_rotate(&a).unwrap_or(0.0) });
        }
    });
    out
}
