//! 1-bit bitmaps for the ESC/POS exporter (`GS v 0`): text drawn from the registered fonts (shaped, so Bangla and other complex
//! scripts work), dark shapes (QR codes, barcodes, chart marks), lines and PNG pictures. Grays are shown as an ordered 4x4 dither.
use crate::fonts::{FontRegistry, BASE14};
use crate::scene::{SImage, SLine, SPoly, SRect, SText};

/// printer dots per point at 203 dpi
pub const DOTS_PER_PT: f64 = 203.0 / 72.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Paint { Black, White, Gray(f64) }

pub struct Bitmap { pub w: usize, pub h: usize, px: Vec<u8> }

const BAYER: [[u8; 4]; 4] = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]];

impl Bitmap {
    pub fn new(w: usize) -> Bitmap { Bitmap { w, h: 0, px: Vec::new() } }
    pub fn ensure(&mut self, h: usize) { if h > self.h { self.px.resize(self.w * h, 0); self.h = h; } }
    pub fn truncate(&mut self, h: usize) { if h < self.h { self.px.truncate(self.w * h); self.h = h; } }
    pub fn is_blank(&self) -> bool { self.px.iter().all(|&p| p == 0) }
    fn put(&mut self, x: i64, y: i64, p: Paint) {
        if x < 0 || y < 0 || x as usize >= self.w || y as usize >= self.h { return; }
        let i = y as usize * self.w + x as usize;
        match p {
            Paint::Black => self.px[i] = 1,
            Paint::White => self.px[i] = 0,
            Paint::Gray(l) => { if l * 16.0 < BAYER[(y & 3) as usize][(x & 3) as usize] as f64 + 0.5 { self.px[i] = 1; } }
        }
    }
    /// `GS v 0` commands, in slices of 128 rows
    pub fn emit(&self, out: &mut Vec<u8>) {
        let bytes = self.w.div_ceil(8);
        let mut y = 0;
        while y < self.h {
            let rows = (self.h - y).min(128);
            out.extend_from_slice(&[0x1d, b'v', b'0', 0, (bytes & 255) as u8, (bytes >> 8) as u8, (rows & 255) as u8, (rows >> 8) as u8]);
            self.emit_rows_range(out, y, y + rows);
            y += rows;
        }
    }
    fn emit_rows_range(&self, out: &mut Vec<u8>, y0: usize, y1: usize) {
        let bytes = self.w.div_ceil(8);
        for r in y0..y1 {
            for b in 0..bytes {
                let mut v = 0u8;
                for k in 0..8 { let x = b * 8 + k; if x < self.w && self.px[r * self.w + x] != 0 { v |= 0x80 >> k; } }
                out.push(v);
            }
        }
    }
    /// the packed 1-bpp rows with no header, MSB first, rows padded to a byte boundary (for label printers' own graphic commands)
    pub fn emit_rows(&self, out: &mut Vec<u8>) { self.emit_rows_range(out, 0, self.h); }
}

pub fn luminance(hex: &str) -> f64 {
    let v = u32::from_str_radix(hex.trim_start_matches('#'), 16).unwrap_or(0);
    let (r, g, b) = (((v >> 16) & 255) as f64, ((v >> 8) & 255) as f64, (v & 255) as f64);
    (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
}

/// how a fill colour prints: nothing for near-white, black for dark, otherwise a dither
pub fn paint_of(hex: &str) -> Option<Paint> {
    let l = luminance(hex);
    if l > 0.9 { None } else if l < 0.12 { Some(Paint::Black) } else { Some(Paint::Gray(l)) }
}

pub fn fill_rect(bm: &mut Bitmap, x: f64, y: f64, w: f64, h: f64, p: Paint) {
    let (x0, x1) = (x.round() as i64, ((x + w).round() as i64).max(x.round() as i64 + 1));
    let (y0, y1) = (y.round() as i64, ((y + h).round() as i64).max(y.round() as i64 + 1));
    for yy in y0..y1 { for xx in x0..x1 { bm.put(xx, yy, p); } }
}

/// scanline fill with 3x3 sampling; a pixel is set when at least 5 of its 9 samples are inside
pub fn fill_contours(bm: &mut Bitmap, contours: &[Vec<(f64, f64)>], p: Paint, nonzero: bool) {
    let (mut ymin, mut ymax, mut xmin, mut xmax) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
    for c in contours { for &(x, y) in c { ymin = ymin.min(y); ymax = ymax.max(y); xmin = xmin.min(x); xmax = xmax.max(x); } }
    if !ymin.is_finite() { return; }
    let (r0, r1) = ((ymin.floor() as i64).max(0), (ymax.ceil() as i64).min(bm.h as i64 - 1));
    let (c0, c1) = ((xmin.floor() as i64).max(0), (xmax.ceil() as i64).min(bm.w as i64 - 1));
    if r0 > r1 || c0 > c1 { return; }
    let cw = (c1 - c0 + 1) as usize;
    for r in r0..=r1 {
        let mut counts = vec![0u8; cw];
        for sub in 0..3 {
            let sy = r as f64 + (sub as f64 + 0.5) / 3.0;
            let mut xs: Vec<(f64, i32)> = vec![];
            for c in contours {
                for i in 0..c.len() {
                    let (a, b) = (c[i], c[(i + 1) % c.len()]);
                    if (a.1 <= sy && b.1 > sy) || (b.1 <= sy && a.1 > sy) {
                        xs.push((a.0 + (sy - a.1) / (b.1 - a.1) * (b.0 - a.0), if b.1 > a.1 { 1 } else { -1 }));
                    }
                }
            }
            xs.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
            let mut wind = 0;
            for k in 0..xs.len().saturating_sub(1) {
                wind += if nonzero { xs[k].1 } else { 1 };
                let inside = if nonzero { wind != 0 } else { wind % 2 != 0 };
                if !inside { continue; }
                let s0 = (xs[k].0 * 3.0 - 0.5).ceil() as i64;
                let s1 = (xs[k + 1].0 * 3.0 - 0.5).ceil() as i64;
                for s in s0..s1 {
                    let px = s.div_euclid(3) - c0;
                    if px >= 0 && (px as usize) < cw { counts[px as usize] += 1; }
                }
            }
        }
        for (i, &n) in counts.iter().enumerate() { if n >= 5 { bm.put(c0 + i as i64, r, p); } }
    }
}

pub fn draw_line(bm: &mut Bitmap, x1: f64, y1: f64, x2: f64, y2: f64, w: f64, p: Paint) {
    let t = w.round().max(1.0);
    let (dx, dy) = (x2 - x1, y2 - y1);
    let steps = dx.abs().max(dy.abs()).ceil().max(1.0) as i64;
    for i in 0..=steps {
        let f = i as f64 / steps as f64;
        let (x, y) = (x1 + dx * f, y1 + dy * f);
        fill_rect(bm, x - t / 2.0 + 0.5, y - t / 2.0 + 0.5, t, t, p);
    }
}

pub fn draw_rect(bm: &mut Bitmap, r: &SRect, x0: f64, y0: f64) {
    let (x, y) = ((r.x - x0) * DOTS_PER_PT, (r.y - y0) * DOTS_PER_PT);
    let (w, h) = (r.w * DOTS_PER_PT, r.h * DOTS_PER_PT);
    if let Some(p) = r.fill.as_deref().and_then(paint_of) { fill_rect(bm, x, y, w, h, p); }
    if let Some(s) = r.stroke.as_deref() {
        if luminance(s) < 0.5 && r.stroke_w > 0.0 {
            let t = (r.stroke_w * DOTS_PER_PT).max(1.0);
            for (a, b, c, d) in [(x, y, w, t), (x, y + h - t, w, t), (x, y, t, h), (x + w - t, y, t, h)] { fill_rect(bm, a, b, c, d, Paint::Black); }
        }
    }
}

pub fn draw_poly(bm: &mut Bitmap, s: &SPoly, x0: f64, y0: f64) {
    let pts: Vec<(f64, f64)> = s.pts.iter().map(|&(x, y)| ((x - x0) * DOTS_PER_PT, (y - y0) * DOTS_PER_PT)).collect();
    if s.closed { if let Some(p) = s.fill.as_deref().and_then(paint_of) { fill_contours(bm, std::slice::from_ref(&pts), p, false); } }
    if let Some(c) = s.stroke.as_deref() {
        if luminance(c) < 0.85 {
            let n = if s.closed { pts.len() } else { pts.len().saturating_sub(1) };
            for i in 0..n { let (a, b) = (pts[i], pts[(i + 1) % pts.len()]); draw_line(bm, a.0, a.1, b.0, b.1, s.stroke_w * DOTS_PER_PT, Paint::Black); }
        }
    }
}

pub fn draw_sline(bm: &mut Bitmap, l: &SLine, x0: f64, y0: f64) {
    if luminance(&l.color) > 0.85 { return; }
    draw_line(bm, (l.x1 - x0) * DOTS_PER_PT, (l.y1 - y0) * DOTS_PER_PT, (l.x2 - x0) * DOTS_PER_PT, (l.y2 - y0) * DOTS_PER_PT, l.w * DOTS_PER_PT, Paint::Black);
}

// ---------- pictures ----------

/// 8-bit grey / RGB / RGBA / palette PNGs, not interlaced: luminance 0..1 per pixel (alpha blended onto white)
pub fn decode_png(data: &[u8]) -> Option<(usize, usize, Vec<f64>)> {
    if data.len() < 33 || &data[..8] != b"\x89PNG\r\n\x1a\n" { return None; }
    let (mut w, mut h, mut depth, mut ctype, mut inter) = (0usize, 0usize, 0u8, 0u8, 0u8);
    let (mut idat, mut plte, mut trns): (Vec<u8>, Vec<u8>, Vec<u8>) = (vec![], vec![], vec![]);
    let mut i = 8;
    while i + 8 <= data.len() {
        let len = u32::from_be_bytes(data[i..i + 4].try_into().ok()?) as usize;
        let kind = &data[i + 4..i + 8];
        let body = data.get(i + 8..i + 8 + len)?;
        match kind {
            b"IHDR" => { w = u32::from_be_bytes(body[0..4].try_into().ok()?) as usize; h = u32::from_be_bytes(body[4..8].try_into().ok()?) as usize; depth = body[8]; ctype = body[9]; inter = body[12]; }
            b"PLTE" => plte = body.to_vec(),
            b"tRNS" => trns = body.to_vec(),
            b"IDAT" => idat.extend_from_slice(body),
            b"IEND" => break,
            _ => {}
        }
        i += 12 + len;
    }
    if depth != 8 || inter != 0 || w == 0 || h == 0 || w * h > 16_000_000 { return None; }
    let ch = match ctype { 0 => 1, 2 => 3, 3 => 1, 4 => 2, 6 => 4, _ => return None };
    let raw = miniz_oxide::inflate::decompress_to_vec_zlib(&idat).ok()?;
    let stride = w * ch;
    if raw.len() < (stride + 1) * h { return None; }
    let mut prev = vec![0u8; stride];
    let mut out = Vec::with_capacity(w * h);
    for y in 0..h {
        let f = raw[y * (stride + 1)];
        let mut line = raw[y * (stride + 1) + 1..(y + 1) * (stride + 1)].to_vec();
        for x in 0..stride {
            let a = if x >= ch { line[x - ch] as i32 } else { 0 };
            let b = prev[x] as i32;
            let c = if x >= ch { prev[x - ch] as i32 } else { 0 };
            let add = match f {
                0 => 0, 1 => a, 2 => b, 3 => (a + b) / 2,
                4 => { let p = a + b - c; let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs()); if pa <= pb && pa <= pc { a } else if pb <= pc { b } else { c } }
                _ => return None,
            };
            line[x] = (line[x] as i32 + add) as u8;
        }
        for x in 0..w {
            let p = &line[x * ch..x * ch + ch];
            let (l, a) = match ctype {
                0 => (p[0] as f64, 1.0),
                2 => (0.299 * p[0] as f64 + 0.587 * p[1] as f64 + 0.114 * p[2] as f64, 1.0),
                3 => { let k = p[0] as usize * 3; if plte.len() < k + 3 { return None; } (0.299 * plte[k] as f64 + 0.587 * plte[k + 1] as f64 + 0.114 * plte[k + 2] as f64, trns.get(p[0] as usize).map_or(1.0, |&t| t as f64 / 255.0)) }
                4 => (p[0] as f64, p[1] as f64 / 255.0),
                _ => (0.299 * p[0] as f64 + 0.587 * p[1] as f64 + 0.114 * p[2] as f64, p[3] as f64 / 255.0),
            };
            out.push((l / 255.0) * a + (1.0 - a));
        }
        prev = line;
    }
    Some((w, h, out))
}

/// a baseline/progressive JPEG decoded to luminance 0..1 per pixel (no alpha channel to blend)
pub fn decode_jpeg(data: &[u8]) -> Option<(usize, usize, Vec<f64>)> {
    use zune_jpeg::zune_core::{colorspace::ColorSpace, bytestream::ZCursor};
    let mut dec = zune_jpeg::JpegDecoder::new(ZCursor::new(data));
    let pixels = dec.decode().ok()?;
    let info = dec.info()?;
    let (w, h) = (info.width as usize, info.height as usize);
    if w == 0 || h == 0 || w * h > 16_000_000 { return None; }
    let nc = dec.output_colorspace().unwrap_or(ColorSpace::RGB).num_components().max(1);
    if pixels.len() < w * h * nc { return None; }
    let mut out = Vec::with_capacity(w * h);
    for i in 0..w * h {
        let p = &pixels[i * nc..i * nc + nc];
        let l = if nc == 1 { p[0] as f64 } else { 0.299 * p[0] as f64 + 0.587 * p[1] as f64 + 0.114 * p[2] as f64 };
        out.push(l / 255.0);
    }
    Some((w, h, out))
}

pub fn draw_image(bm: &mut Bitmap, im: &SImage, x0: f64, y0: f64) {
    let Some((sw, sh, lum)) = (if im.png { decode_png(&im.data) } else { decode_jpeg(&im.data) }) else { return };
    let (dx, dy) = ((im.x - x0) * DOTS_PER_PT, (im.y - y0) * DOTS_PER_PT);
    let (dw, dh) = ((im.w * DOTS_PER_PT).round().max(1.0), (im.h * DOTS_PER_PT).round().max(1.0));
    let (cl, ct, cr, cb) = (im.crop[0], im.crop[1], im.crop[2], im.crop[3]);
    let (fx0, fx1, fy0, fy1) = (cl * sw as f64, (1.0 - cr) * sw as f64, ct * sh as f64, (1.0 - cb) * sh as f64);
    for oy in 0..dh as i64 {
        let (sy0, sy1) = (fy0 + (fy1 - fy0) * oy as f64 / dh, fy0 + (fy1 - fy0) * (oy + 1) as f64 / dh);
        for ox in 0..dw as i64 {
            let (sx0, sx1) = (fx0 + (fx1 - fx0) * ox as f64 / dw, fx0 + (fx1 - fx0) * (ox + 1) as f64 / dw);
            let (ya, yb) = (sy0.floor() as usize, (sy1.ceil() as usize).max(sy0.floor() as usize + 1).min(sh));
            let (xa, xb) = (sx0.floor() as usize, (sx1.ceil() as usize).max(sx0.floor() as usize + 1).min(sw));
            let (mut sum, mut n) = (0.0f64, 0.0f64);
            for yy in ya.min(sh - 1)..yb.max(ya.min(sh - 1) + 1).min(sh) { for xx in xa.min(sw - 1)..xb.max(xa.min(sw - 1) + 1).min(sw) { sum += lum[yy * sw + xx]; n += 1.0; } }
            bm.put(dx.round() as i64 + ox, dy.round() as i64 + oy, Paint::Gray(sum / n.max(1.0)));
        }
    }
}

// ---------- text ----------

struct Outline { contours: Vec<Vec<(f64, f64)>>, cur: Vec<(f64, f64)>, sx: f64, sy: f64, ox: f64, oy: f64 }
impl Outline {
    fn pt(&self, x: f32, y: f32) -> (f64, f64) { (self.ox + x as f64 * self.sx, self.oy - y as f64 * self.sy) }
}
impl ttf_parser::OutlineBuilder for Outline {
    fn move_to(&mut self, x: f32, y: f32) { self.cur = vec![self.pt(x, y)]; }
    fn line_to(&mut self, x: f32, y: f32) { let p = self.pt(x, y); self.cur.push(p); }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let (a, b, c) = (*self.cur.last().unwrap_or(&(0.0, 0.0)), self.pt(x1, y1), self.pt(x, y));
        for i in 1..=8 { let t = i as f64 / 8.0; let u = 1.0 - t; self.cur.push((u * u * a.0 + 2.0 * u * t * b.0 + t * t * c.0, u * u * a.1 + 2.0 * u * t * b.1 + t * t * c.1)); }
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let (a, b, c, d) = (*self.cur.last().unwrap_or(&(0.0, 0.0)), self.pt(x1, y1), self.pt(x2, y2), self.pt(x, y));
        for i in 1..=8 {
            let t = i as f64 / 8.0; let u = 1.0 - t;
            self.cur.push((u * u * u * a.0 + 3.0 * u * u * t * b.0 + 3.0 * u * t * t * c.0 + t * t * t * d.0, u * u * u * a.1 + 3.0 * u * u * t * b.1 + 3.0 * u * t * t * c.1 + t * t * t * d.1));
        }
    }
    fn close(&mut self) { if self.cur.len() > 1 { let c = std::mem::take(&mut self.cur); self.contours.push(c); } }
}

/// can the registered fonts show this text? (some face has its non-blank characters)
pub fn font_for(fonts: &FontRegistry, t: &SText) -> Option<usize> {
    if fonts.is_empty() { return None; }
    if let Some(i) = fonts.pick(t.family.as_deref(), t.bold, t.italic, &t.text) { return Some(i); }
    let n = fonts.faces.len();
    let has_all = |i: usize| t.text.chars().all(|c| c.is_whitespace() || c.is_control() || fonts.has_char_pub(i, c));
    (0..n).find(|&i| has_all(i)).or_else(|| (0..n).find(|&i| t.text.chars().any(|c| !c.is_whitespace() && fonts.has_char_pub(i, c))))
}

fn wrap_words(fonts: &FontRegistry, face: usize, text: &str, size: f64, width_pt: f64) -> Vec<String> {
    let mut lines: Vec<String> = vec![];
    for para in text.split('\n') {
        let mut cur = String::new();
        for word in para.split(' ') {
            let cand = if cur.is_empty() { word.to_string() } else { format!("{cur} {word}") };
            if cur.is_empty() || fonts.line_width(face, &cand, size) <= width_pt { cur = cand; } else { lines.push(std::mem::take(&mut cur)); cur = word.to_string(); }
        }
        lines.push(cur);
    }
    lines
}

/// draw one text item into the bitmap; returns the bottom edge (dots) it reached
pub fn draw_text(bm: &mut Bitmap, fonts: &FontRegistry, t: &SText, x0: f64, y0: f64) -> f64 {
    let Some(primary) = font_for(fonts, t) else { return 0.0 };
    let size_px = t.size * DOTS_PER_PT;
    let light = t.color.as_deref().is_some_and(|c| luminance(c) > 0.7);
    let paint = if light { Paint::White } else { Paint::Black };
    let lines = if t.wrap && matches!(t.raw, crate::scene::Raw::Str) { wrap_words(fonts, primary, &t.text, t.size, t.w) } else { vec![t.text.replace('\n', " ")] };
    let line_h = size_px * 1.3;
    let mut bottom = 0.0;
    let faces: Vec<Option<ttf_parser::Face>> = fonts.faces.iter().map(|f| ttf_parser::Face::parse(&f.data, f.index).ok()).collect();
    for (li, line) in lines.iter().enumerate() {
        let shaped = fonts.layout_line(primary, line);
        let mut width = 0.0;
        for (fi, g) in &shaped { if *fi != BASE14 { width += g.x_advance as f64 * size_px / fonts.upem_of(*fi); } }
        let box_w = t.w * DOTS_PER_PT;
        let left = (t.x - x0) * DOTS_PER_PT + match t.align { 'r' => box_w - width, 'c' => (box_w - width) / 2.0, _ => 0.0 };
        let top = (t.y - y0) * DOTS_PER_PT + li as f64 * line_h;
        let asc = fonts.faces[primary].ascent / fonts.faces[primary].upem * size_px;
        let baseline = top + asc.min(line_h);
        let mut pen = left;
        for (fi, g) in &shaped {
            if *fi == BASE14 { continue; }
            let scale = size_px / fonts.upem_of(*fi);
            if g.gid != 0 {
                if let Some(face) = faces[*fi].as_ref() {
                    for extra in 0..(if t.bold && !fonts.faces[*fi].bold { 2 } else { 1 }) {
                        let mut ol = Outline { contours: vec![], cur: vec![], sx: scale, sy: scale, ox: pen + g.x_offset as f64 * scale + extra as f64, oy: baseline - g.y_offset as f64 * scale };
                        if face.outline_glyph(ttf_parser::GlyphId(g.gid), &mut ol).is_some() { fill_contours(bm, &ol.contours, paint, true); }
                    }
                }
            }
            pen += g.x_advance as f64 * scale;
        }
        if t.underline { fill_rect(bm, left, baseline + (size_px * 0.12).ceil(), width, (size_px / 14.0).max(1.0), paint); }
        bottom = baseline + size_px * 0.35;
    }
    bottom
}
