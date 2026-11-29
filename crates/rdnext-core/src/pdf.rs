//! Minimal zero-dependency PDF 1.4 writer (port of pdf.ts): base-14 fonts, text, lines, rects.
use crate::expression::EvalError;
use crate::fonts::{FontRegistry, ShapedGlyph};
use crate::value::{is_js_ws, js_to_fixed, number_to_string as n};
use std::collections::BTreeMap;
use std::sync::Arc;

pub type Rgb = [f64; 3];

struct Mark { name: String, level: usize, page: usize, y: f64 }

#[derive(Default, Clone)]
struct OutlineEntry { mark: usize, parent: Option<usize>, prev: Option<usize>, next: Option<usize>, first: Option<usize>, last: Option<usize>, count: usize }

/// the nesting of the outline entries (one per mark, in order): an entry goes under the closest earlier entry of a lower level
fn build_outline(marks: &[Mark]) -> Vec<OutlineEntry> {
    let mut out: Vec<OutlineEntry> = vec![];
    let mut levels: Vec<usize> = vec![];
    let mut stack: Vec<usize> = vec![];
    let mut last_group = 0;
    for (i, m) in marks.iter().enumerate() {
        // an entry without a level (a plain section) is a child of the latest group entry
        let level = if m.level > 0 { m.level } else { last_group + 1 };
        if m.level > 0 { last_group = m.level; }
        levels.push(level);
        while stack.last().is_some_and(|&t| levels[t] >= level) { stack.pop(); }
        let parent = stack.last().copied();
        let mut e = OutlineEntry { mark: i, parent, ..Default::default() };
        if let Some(sib) = out.iter().rposition(|o| o.parent == parent) { out[sib].next = Some(i); e.prev = Some(sib); }
        if let Some(p) = parent { if out[p].first.is_none() { out[p].first = Some(i); } out[p].last = Some(i); }
        out.push(e);
        let mut a = parent;
        while let Some(x) = a { out[x].count += 1; a = out[x].parent; }
        stack.push(i);
    }
    out
}

/// a PDF text string as UTF-16BE hex (without the angle brackets)
fn pdf_utf16(s: &str) -> String { let mut h = String::from("FEFF"); for u in s.encode_utf16() { h.push_str(&format!("{u:04X}")); } h }

fn escape_text(s: &str) -> String { s.replace('\\', "\\\\").replace('(', "\\(").replace(')', "\\)") }

fn translit(c: char) -> Option<&'static str> {
    Some(match c {
        '•' | '·' => "*", '–' | '—' | '―' | '−' => "-", '≥' => ">=", '≤' => "<=", '≠' => "!=", '≈' => "~", '±' => "+/-",
        '‘' | '’' => "'", '“' | '”' => "\"", '…' => "...", '×' => "x", '÷' => "/", '°' => " deg",
        '€' => "EUR", '£' => "GBP", '¥' => "JPY", '©' => "(c)", '®' => "(R)", '™' => "(TM)",
        _ => return None,
    })
}

/// base-14 fonts are single byte: transliterate to ASCII or '?'
pub fn to_latin1(s: &str) -> String {
    let mut out = String::new();
    for ch in s.chars() {
        if (ch as u32) <= 0x7f { out.push(ch); } else if let Some(t) = translit(ch) { out.push_str(t); } else { out.push('?'); }
    }
    out
}

pub fn helv_width(c: char) -> f64 {
    match c {
        ' ' => 278.0, '!' => 278.0, '"' => 355.0, '#' => 556.0, '$' => 556.0, '%' => 889.0, '&' => 667.0, '\'' => 191.0, '(' => 333.0, ')' => 333.0,
        '*' => 389.0, '+' => 584.0, ',' => 278.0, '-' => 333.0, '.' => 278.0, '/' => 278.0, '0'..='9' => 556.0, ':' => 278.0, ';' => 278.0, '<' => 584.0, '=' => 584.0,
        '>' => 584.0, '?' => 556.0, '@' => 1015.0, 'A' => 667.0, 'B' => 667.0, 'C' => 722.0, 'D' => 722.0, 'E' => 667.0, 'F' => 611.0, 'G' => 778.0,
        'H' => 722.0, 'I' => 278.0, 'J' => 500.0, 'K' => 667.0, 'L' => 556.0, 'M' => 833.0, 'N' => 722.0, 'O' => 778.0, 'P' => 667.0, 'Q' => 778.0,
        'R' => 722.0, 'S' => 667.0, 'T' => 611.0, 'U' => 722.0, 'V' => 667.0, 'W' => 944.0, 'X' => 667.0, 'Y' => 667.0, 'Z' => 611.0,
        '[' => 278.0, '\\' => 278.0, ']' => 278.0, '^' => 469.0, '_' => 556.0, '`' => 333.0, 'a' => 556.0, 'b' => 556.0, 'c' => 500.0, 'd' => 556.0,
        'e' => 556.0, 'f' => 278.0, 'g' => 556.0, 'h' => 556.0, 'i' => 222.0, 'j' => 222.0, 'k' => 500.0, 'l' => 222.0, 'm' => 833.0, 'n' => 556.0,
        'o' => 556.0, 'p' => 556.0, 'q' => 556.0, 'r' => 333.0, 's' => 500.0, 't' => 278.0, 'u' => 556.0, 'v' => 500.0, 'w' => 722.0, 'x' => 500.0,
        'y' => 500.0, 'z' => 500.0, '{' => 334.0, '|' => 260.0, '}' => 334.0, '~' => 584.0,
        _ => 556.0,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PdfFont {
    Helvetica, HelveticaBold, HelveticaOblique, HelveticaBoldOblique,
    Courier, CourierBold, CourierOblique, CourierBoldOblique,
    TimesRoman, TimesBold, TimesItalic, TimesBoldItalic,
}

impl PdfFont {
    pub fn name(&self) -> &'static str {
        use PdfFont::*;
        match self {
            Helvetica => "Helvetica", HelveticaBold => "Helvetica-Bold", HelveticaOblique => "Helvetica-Oblique", HelveticaBoldOblique => "Helvetica-BoldOblique",
            Courier => "Courier", CourierBold => "Courier-Bold", CourierOblique => "Courier-Oblique", CourierBoldOblique => "Courier-BoldOblique",
            TimesRoman => "Times-Roman", TimesBold => "Times-Bold", TimesItalic => "Times-Italic", TimesBoldItalic => "Times-BoldItalic",
        }
    }
    pub fn base(&self) -> &'static str {
        use PdfFont::*;
        match self {
            Helvetica | HelveticaBold | HelveticaOblique | HelveticaBoldOblique => "Helvetica",
            Courier | CourierBold | CourierOblique | CourierBoldOblique => "Courier",
            _ => "Times-Roman",
        }
    }
    fn bold(&self) -> bool { use PdfFont::*; matches!(self, HelveticaBold | HelveticaBoldOblique | CourierBold | CourierBoldOblique | TimesBold | TimesBoldItalic) }
    fn mono(&self) -> bool { self.base() == "Courier" }
}

/// map CSS-ish family + weight + italic to a base-14 font
pub fn resolve_font(family: Option<&str>, bold: bool, italic: bool) -> PdfFont {
    use PdfFont::*;
    let fam = family.unwrap_or("Helvetica").to_lowercase();
    let mono = fam.contains("mono") || fam.contains("courier");
    let serif = fam.contains("times") || fam.contains("serif") || fam.contains("georgia");
    if mono { return match (bold, italic) { (true, true) => CourierBoldOblique, (true, false) => CourierBold, (false, true) => CourierOblique, _ => Courier }; }
    if serif { return match (bold, italic) { (true, true) => TimesBoldItalic, (true, false) => TimesBold, (false, true) => TimesItalic, _ => TimesRoman }; }
    match (bold, italic) { (true, true) => HelveticaBoldOblique, (true, false) => HelveticaBold, (false, true) => HelveticaOblique, _ => Helvetica }
}

pub fn text_width(text: &str, font: PdfFont, size: f64) -> f64 {
    if font.mono() { return text.encode_utf16().count() as f64 * 600.0 * size / 1000.0; }
    let factor = if font.base() == "Times-Roman" { 0.92 } else { 1.0 };
    let mut w = 0.0;
    for ch in to_latin1(text).chars() {
        let cw = helv_width(ch);
        w += if font.bold() { cw * 1.08 } else { cw };
    }
    w * factor * size / 1000.0
}

pub fn wrap_text(text: &str, font: PdfFont, size: f64, max_width: f64) -> Vec<String> {
    wrap_with(text, max_width, |t| text_width(t, font, size))
}

/// greedy word wrap with any measuring function
pub fn wrap_with(text: &str, max_width: f64, measure: impl Fn(&str) -> f64) -> Vec<String> {
    let mut lines = vec![];
    let mut cur = String::new();
    for word in text.split(is_js_ws).filter(|w| !w.is_empty()) {
        let cand = if cur.is_empty() { word.to_string() } else { format!("{cur} {word}") };
        if measure(&cand) <= max_width || cur.is_empty() { cur = cand; } else { lines.push(std::mem::take(&mut cur)); cur = word.to_string(); }
    }
    if !cur.is_empty() { lines.push(cur); }
    if lines.is_empty() { lines.push(String::new()); }
    lines
}

pub struct TextOptions<'a> {
    pub text: &'a str,
    pub x: f64,
    pub y: f64,
    pub font: PdfFont,
    pub size: f64,
    pub color: Rgb,
    pub align: Align,
    pub width: Option<f64>,
    pub wrap: bool,
    pub max_height: Option<f64>,
    /// CSS-like family list, used to pick an embedded font (ignored without a font registry)
    pub family: Option<&'a str>,
    pub bold: bool,
    pub italic: bool,
    /// degrees counter-clockwise around (x, y); single base-14 line only
    pub rotate: f64,
}
impl<'a> TextOptions<'a> {
    pub fn new(text: &'a str, x: f64, y: f64) -> Self {
        Self { text, x, y, font: PdfFont::Helvetica, size: 10.0, color: [0.0, 0.0, 0.0], align: Align::Left, width: None, wrap: false, max_height: None, family: None, bold: false, italic: false, rotate: 0.0 }
    }
}
#[derive(Clone, Copy, PartialEq)]
pub enum Align { Left, Right, Center }

#[derive(Default)]
pub struct PdfDoc {
    pages: Vec<Vec<String>>,
    current: Option<Vec<String>>,
    page_links: Vec<Vec<String>>,
    marks: Vec<Mark>,
    current_links: Vec<String>,
    used_fonts: Vec<PdfFont>,
    pub title: String,
    fonts: Option<Arc<FontRegistry>>,
    embedded: Vec<EmbeddedUse>,
    images: Vec<(String, crate::image::PdfImage)>,
}

struct EmbeddedUse {
    face: usize,
    remap: subsetter::GlyphRemapper,
    /// new cid -> (old gid, unicode text for ToUnicode)
    glyphs: BTreeMap<u16, (u16, String)>,
}

impl PdfDoc {
    pub fn new(title: &str) -> Self { Self { title: title.to_string(), ..Default::default() } }
    pub fn with_fonts(title: &str, fonts: Arc<FontRegistry>) -> Self {
        Self { title: title.to_string(), fonts: if fonts.is_empty() { None } else { Some(fonts) }, ..Default::default() }
    }
    pub fn add_page(&mut self) {
        if let Some(c) = self.current.take() { self.pages.push(c); self.page_links.push(std::mem::take(&mut self.current_links)); }
        self.current = Some(vec![]);
        self.current_links.clear();
    }
    /// a bookmark at height y of the current page: a named destination and an outline entry (level 0 nests under the previous entry)
    pub fn bookmark(&mut self, name: &str, level: usize, y: f64) {
        self.ops();
        self.marks.push(Mark { name: name.to_string(), level, page: self.pages.len(), y });
    }
    /// a clickable URI rectangle on the current page (x, y = lower left corner)
    pub fn link(&mut self, x: f64, y: f64, w: f64, h: f64, url: &str) {
        self.ops();
        let f = |v: f64| js_to_fixed(v, 2);
        let target = match url.strip_prefix('#') {
            Some(name) => format!("/Dest ({})", escape_text(&crate::expression::uri_encode(name))),
            None => format!("/A << /S /URI /URI ({}) >>", escape_text(&crate::expression::uri_encode(url))),
        };
        self.current_links.push(format!("<< /Type /Annot /Subtype /Link /Rect [{} {} {} {}] /Border [0 0 0] {target} >>", f(x), f(y), f(x + w), f(y + h)));
    }
    fn ops(&mut self) -> &mut Vec<String> {
        if self.current.is_none() { self.add_page(); }
        self.current.as_mut().unwrap()
    }

    fn text_embedded(&mut self, reg: Arc<FontRegistry>, fi: usize, o: TextOptions) {
        let lh = 1.2 * o.size;
        let lines: Vec<String> = if o.wrap && o.width.is_some_and(|w| w != 0.0) {
            let mut l = wrap_with(o.text, o.width.unwrap(), |t| reg.line_width(fi, t, o.size));
            if let Some(mh) = o.max_height.filter(|m| *m != 0.0) {
                l.truncate(1f64.max((mh / lh).floor()) as usize);
            }
            l
        } else { vec![o.text.to_string()] };
        let slot_of = |me: &mut Self, face: usize| -> usize {
            match me.embedded.iter().position(|e| e.face == face) {
                Some(p) => p,
                None => {
                    let mut remap = subsetter::GlyphRemapper::new();
                    remap.remap(0);
                    me.embedded.push(EmbeddedUse { face, remap, glyphs: BTreeMap::new() });
                    me.embedded.len() - 1
                }
            }
        };
        let mut y = o.y;
        let [r, g, b] = o.color;
        let mut cmds: Vec<String> = vec![];
        for line in lines {
            let glyphs: Vec<(usize, ShapedGlyph)> = reg.layout_line(fi, &line);
            let total: f64 = glyphs.iter().map(|(f, g)| g.x_advance as f64 * o.size / reg.upem_of(*f)).sum();
            let mut tx = o.x;
            match (o.align, o.width) {
                (Align::Right, Some(w)) => tx = o.x + w - total,
                (Align::Center, Some(w)) => tx = o.x + (w - total) / 2.0,
                _ => {}
            }
            // group glyphs by cluster; each cluster is wrapped in ActualText so copy/search gives the
            // source characters even where glyphs are reordered/split (Bengali, Indic, ligatures)
            let mut starts: Vec<usize> = glyphs.iter().map(|(_, g)| g.cluster).collect();
            starts.sort_unstable(); starts.dedup();
            let cluster_text = |c: usize| -> &str {
                let end = starts.iter().copied().find(|&s| s > c).unwrap_or(line.len());
                line.get(c..end).unwrap_or("")
            };
            let mut ops = String::new();
            let mut cur = 0.0;
            let mut gi = 0;
            while gi < glyphs.len() {
                let cl = glyphs[gi].1.cluster;
                let face = glyphs[gi].0;
                let mut ge = gi;
                while ge < glyphs.len() && glyphs[ge].1.cluster == cl && glyphs[ge].0 == face { ge += 1; }
                if face == crate::fonts::BASE14 {
                    if !self.used_fonts.contains(&o.font) { self.used_fonts.push(o.font); }
                    for (_, gl) in &glyphs[gi..ge] {
                        let ch = char::from_u32(gl.gid as u32).unwrap_or('?').to_string();
                        ops.push_str(&format!("BT /{} {} Tf {} {} {} rg 1 0 0 1 {} {} Tm ({}) Tj ET ", o.font.name(), n(o.size), n(r), n(g), n(b), js_to_fixed(tx + cur, 2), js_to_fixed(y, 2), escape_text(&ch)));
                        cur += gl.x_advance as f64 * o.size / 1000.0;
                    }
                    gi = ge;
                    continue;
                }
                let text = cluster_text(cl);
                let single = ge - gi == 1;
                let plain = single && text.chars().count() == 1;
                if !plain { ops.push_str(&format!("/Span << /ActualText <FEFF{}> >> BDC ", text.encode_utf16().map(|x| format!("{x:04X}")).collect::<String>())); }
                ops.push_str(&format!("BT /E{face} {} Tf {} {} {} rg", n(o.size), n(r), n(g), n(b)));
                let slot = slot_of(self, face);
                let fupem = reg.faces[face].upem;
                for (_, gl) in &glyphs[gi..ge] {
                    let eu = &mut self.embedded[slot];
                    let cid = eu.remap.remap(gl.gid);
                    let e = eu.glyphs.entry(cid).or_insert((gl.gid, String::new()));
                    if single && e.1.is_empty() { e.1 = text.to_string(); }
                    let gx = tx + cur + gl.x_offset as f64 * o.size / fupem;
                    let gy = y + gl.y_offset as f64 * o.size / fupem;
                    ops.push_str(&format!(" 1 0 0 1 {} {} Tm <{:04X}> Tj", js_to_fixed(gx, 2), js_to_fixed(gy, 2), cid));
                    cur += gl.x_advance as f64 * o.size / fupem;
                }
                ops.push_str(" ET");
                if !plain { ops.push_str(" EMC"); }
                ops.push(' ');
                gi = ge;
            }
            cmds.push(ops.trim_end().to_string());
            y -= lh;
        }
        self.ops().extend(cmds);
    }

    /// draw an image; `clip` restricts it to a box (cover sizing)
    #[allow(clippy::too_many_arguments)]
    pub fn image(&mut self, key: &str, img: crate::image::PdfImage, x: f64, y: f64, w: f64, h: f64, clip: Option<[f64; 4]>) {
        let idx = match self.images.iter().position(|(k, _)| k == key) {
            Some(i) => i,
            None => { self.images.push((key.to_string(), img)); self.images.len() - 1 }
        };
        let f = |v: f64| js_to_fixed(v, 2);
        let pre = clip.map_or(String::new(), |c| format!("{} {} {} {} re W n ", f(c[0]), f(c[1]), f(c[2]), f(c[3])));
        self.ops().push(format!("q {pre}{} 0 0 {} {} {} cm /Im{} Do Q", f(w), f(h), f(x), f(y), idx + 1));
    }

    pub fn text(&mut self, o: TextOptions) {
        if let Some(reg) = self.fonts.clone() {
            if let Some(fi) = reg.pick(o.family, o.bold, o.italic, o.text) { return self.text_embedded(reg, fi, o); }
        }
        if !self.used_fonts.contains(&o.font) { self.used_fonts.push(o.font); }
        let lh = 1.2 * o.size;
        let lines: Vec<String> = if o.wrap && o.width.is_some_and(|w| w != 0.0) {
            let mut l = wrap_text(o.text, o.font, o.size, o.width.unwrap());
            if let Some(mh) = o.max_height.filter(|m| *m != 0.0) {
                let max_lines = 1f64.max((mh / lh).floor());
                l.truncate(max_lines as usize);
            }
            l
        } else { vec![o.text.to_string()] };
        let mut y = o.y;
        let ops = self.ops();
        for line in lines {
            let mut tx = o.x;
            match (o.align, o.width) {
                (Align::Right, Some(w)) => tx = o.x + w - text_width(&line, o.font, o.size),
                (Align::Center, Some(w)) => tx = o.x + (w - text_width(&line, o.font, o.size)) / 2.0,
                _ => {}
            }
            let [r, g, b] = o.color;
            let tm = if o.rotate != 0.0 {
                let rad = o.rotate * std::f64::consts::PI / 180.0;
                let (c, sn) = (rad.cos(), rad.sin());
                format!("{} {} {} {} {} {}", js_to_fixed(c, 4), js_to_fixed(sn, 4), js_to_fixed(-sn, 4), js_to_fixed(c, 4), js_to_fixed(tx, 2), js_to_fixed(y, 2))
            } else { format!("1 0 0 1 {} {}", js_to_fixed(tx, 2), js_to_fixed(y, 2)) };
            ops.push(format!("BT /{} {} Tf {} {} {} rg {} Tm ({}) Tj ET", o.font.name(), n(o.size), n(r), n(g), n(b), tm, escape_text(&to_latin1(&line))));
            y -= lh;
        }
    }

    pub fn line(&mut self, x1: f64, y1: f64, x2: f64, y2: f64, color: Rgb, width: f64) {
        let [r, g, b] = color;
        self.ops().push(format!("{} {} {} RG {} w {} {} m {} {} l S", n(r), n(g), n(b), n(width), js_to_fixed(x1, 2), js_to_fixed(y1, 2), js_to_fixed(x2, 2), js_to_fixed(y2, 2)));
    }

    #[allow(clippy::too_many_arguments)]
    pub fn rect(&mut self, x: f64, y: f64, w: f64, h: f64, fill: Option<Rgb>, stroke: Option<Rgb>, stroke_width: Option<f64>) {
        let mut pre = String::new();
        if let Some([r, g, b]) = fill { pre.push_str(&format!("{} {} {} rg ", n(r), n(g), n(b))); }
        if let Some([r, g, b]) = stroke { pre.push_str(&format!("{} {} {} RG {} w ", n(r), n(g), n(b), n(stroke_width.unwrap_or(1.0)))); }
        let op = if fill.is_some() && stroke.is_some() { "B" } else if fill.is_some() { "f" } else { "S" };
        self.ops().push(format!("{pre}{} {} {} {} re {op}", js_to_fixed(x, 2), js_to_fixed(y, 2), js_to_fixed(w, 2), js_to_fixed(h, 2)));
    }

    /// fill and/or stroke a raw path (`d` holds PDF path operators)
    pub fn path(&mut self, d: &str, fill: Option<Rgb>, stroke: Option<Rgb>, stroke_width: Option<f64>) {
        if fill.is_none() && stroke.is_none() { return; }
        let mut pre = String::new();
        if let Some([r, g, b]) = fill { pre.push_str(&format!("{} {} {} rg ", n(r), n(g), n(b))); }
        if let Some([r, g, b]) = stroke { pre.push_str(&format!("{} {} {} RG {} w ", n(r), n(g), n(b), n(stroke_width.unwrap_or(1.0)))); }
        let op = if fill.is_some() && stroke.is_some() { "B" } else if fill.is_some() { "f" } else { "S" };
        self.ops().push(format!("{pre}{d} {op}"));
    }

    pub fn build(mut self, width: f64, height: f64) -> Result<Vec<u8>, String> {
        if let Some(c) = self.current.take() { self.pages.push(c); self.page_links.push(std::mem::take(&mut self.current_links)); }
        let mut out: Vec<u8> = vec![];
        let mut offsets: Vec<usize> = vec![];
        fn put(out: &mut Vec<u8>, s: &str) { out.extend_from_slice(s.as_bytes()); }
        put(&mut out, "%PDF-1.4\n%\u{e2}\u{e3}\u{cf}\u{d3}\n");
        let font_obj_start = 3 + self.pages.len() * 2;
        let emb_start = font_obj_start + self.used_fonts.len();
        // outline (document map) objects come after everything else, so the numbers of the other objects do not change
        let smask_count = self.images.iter().filter(|(_, i)| i.smask.is_some()).count();
        let base_total = emb_start + self.embedded.len() * 5 + self.images.len() + smask_count;
        let outline = build_outline(&self.marks);
        let outline_root = base_total;
        let mut dests: Vec<(String, usize)> = vec![];   // (key, mark index), first mark of a name wins
        for (i, m) in self.marks.iter().enumerate() { let k = crate::expression::uri_encode(&m.name); if !dests.iter().any(|(d, _)| *d == k) { dests.push((k, i)); } }
        dests.sort_by(|a, b| a.0.cmp(&b.0));
        let dest_y = |m: &Mark| js_to_fixed(m.y, 2);
        let mut catalog_extra = String::new();
        if !outline.is_empty() { catalog_extra.push_str(&format!(" /Outlines {outline_root} 0 R /PageMode /UseOutlines")); }
        if !dests.is_empty() {
            let items = dests.iter().map(|(k, i)| { let m = &self.marks[*i]; format!("({}) [{} 0 R /XYZ 0 {} null]", escape_text(k), 3 + m.page * 2, dest_y(m)) }).collect::<Vec<_>>().join(" ");
            catalog_extra.push_str(&format!(" /Names << /Dests << /Names [{items}] >> >>"));
        }
        offsets.push(out.len());
        put(&mut out, &format!("1 0 obj\n<< /Type /Catalog /Pages 2 0 R{catalog_extra} >>\nendobj\n"));
        let kids = (0..self.pages.len()).map(|i| format!("{} 0 R", 3 + i * 2)).collect::<Vec<_>>().join(" ");
        offsets.push(out.len());
        put(&mut out, &format!("2 0 obj\n<< /Type /Pages /Kids [{kids}] /Count {} >>\nendobj\n", self.pages.len()));
        let mut font_dict = self.used_fonts.iter().enumerate().map(|(i, f)| format!("/{} {} 0 R", f.name(), font_obj_start + i)).collect::<Vec<_>>().join(" ");
        for (k, e) in self.embedded.iter().enumerate() {
            if !font_dict.is_empty() { font_dict.push(' '); }
            font_dict.push_str(&format!("/E{} {} 0 R", e.face, emb_start + k * 5));
        }
        let img_start = emb_start + self.embedded.len() * 5;
        let xobj = if self.images.is_empty() { String::new() } else { format!(" /XObject << {} >>", (0..self.images.len()).map(|k| format!("/Im{} {} 0 R", k + 1, img_start + k)).collect::<Vec<_>>().join(" ")) };
        for (i, ops) in self.pages.iter().enumerate() {
            let num = 3 + i * 2;
            let content = num + 1;
            let annots = match self.page_links.get(i) { Some(l) if !l.is_empty() => format!(" /Annots [{}]", l.join(" ")), _ => String::new() };
            offsets.push(out.len());
            put(&mut out, &format!("{num} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} {}] /Resources << /Font << {font_dict} >>{xobj} >> /Contents {content} 0 R{annots} >>\nendobj\n", n(width), n(height)));
            offsets.push(out.len());
            let stream = ops.join("\n");
            put(&mut out, &format!("{content} 0 obj\n<< /Length {} >>\nstream\n{stream}\nendstream\nendobj\n", stream.len()));
        }
        for (i, f) in self.used_fonts.iter().enumerate() {
            offsets.push(out.len());
            put(&mut out, &format!("{} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /{} /Encoding /WinAnsiEncoding >>\nendobj\n", font_obj_start + i, f.base()));
        }
        let reg = self.fonts.clone();
        for (k, e) in self.embedded.iter().enumerate() {
            let reg = reg.as_ref().ok_or("embedded font without registry")?;
            let face = &reg.faces[e.face];
            let base = emb_start + k * 5;
            let tag: String = { let mut h: u32 = 2166136261; for b in face.postscript_name.bytes() { h = (h ^ b as u32).wrapping_mul(16777619); } (0..6).map(|i| (b'A' + ((h >> (i * 5)) % 26) as u8) as char).collect() };
            let name = format!("{tag}+{}", if face.postscript_name.is_empty() { "Font" } else { &face.postscript_name });
            let subset = subsetter::subset(&face.data, face.index, &e.remap).map_err(|er| format!("font subset failed: {er:?}"))?;
            let up = 1000.0 / face.upem;
            let k1000 = |v: f64| js_to_fixed(v * up, 0);
            // Type0
            offsets.push(out.len());
            put(&mut out, &format!("{base} 0 obj\n<< /Type /Font /Subtype /Type0 /BaseFont /{name} /Encoding /Identity-H /DescendantFonts [{} 0 R] /ToUnicode {} 0 R >>\nendobj\n", base + 1, base + 4));
            // CIDFont
            let w = e.glyphs.iter().map(|(cid, (old, _))| format!("{cid} [{}]", k1000(reg.glyph_advance(e.face, *old) as f64))).collect::<Vec<_>>().join(" ");
            let (cidtype, map) = if face.is_cff { ("CIDFontType0", "") } else { ("CIDFontType2", " /CIDToGIDMap /Identity") };
            offsets.push(out.len());
            put(&mut out, &format!("{} 0 obj\n<< /Type /Font /Subtype /{cidtype} /BaseFont /{name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor {} 0 R /DW 1000 /W [{w}]{map} >>\nendobj\n", base + 1, base + 2));
            // FontDescriptor
            let ff = if face.is_cff { "FontFile3" } else { "FontFile2" };
            let flags = 4 + if face.italic { 64 } else { 0 };
            offsets.push(out.len());
            put(&mut out, &format!("{} 0 obj\n<< /Type /FontDescriptor /FontName /{name} /Flags {flags} /FontBBox [{} {} {} {}] /ItalicAngle {} /Ascent {} /Descent {} /CapHeight {} /StemV 80 /{ff} {} 0 R >>\nendobj\n",
                base + 2, k1000(face.bbox[0]), k1000(face.bbox[1]), k1000(face.bbox[2]), k1000(face.bbox[3]), n(face.italic_angle), k1000(face.ascent), k1000(face.descent), k1000(face.cap_height), base + 3));
            // font file (deflated)
            let z = miniz_oxide::deflate::compress_to_vec_zlib(&subset, 6);
            let sub = if face.is_cff { "/Subtype /OpenType " } else { "" };
            offsets.push(out.len());
            put(&mut out, &format!("{} 0 obj\n<< {sub}/Length {} /Length1 {} /Filter /FlateDecode >>\nstream\n", base + 3, z.len(), subset.len()));
            out.extend_from_slice(&z);
            put(&mut out, "\nendstream\nendobj\n");
            // ToUnicode
            let mut cm = String::from("/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange\n");
            let entries: Vec<(u16, String)> = e.glyphs.iter().filter(|(_, (_, u))| !u.is_empty()).map(|(c, (_, u))| (*c, u.encode_utf16().map(|x| format!("{x:04X}")).collect::<String>())).collect();
            for chunk in entries.chunks(100) {
                cm.push_str(&format!("{} beginbfchar\n", chunk.len()));
                for (c, u) in chunk { cm.push_str(&format!("<{c:04X}> <{u}>\n")); }
                cm.push_str("endbfchar\n");
            }
            cm.push_str("endcmap CMapName currentdict /CMap defineresource pop end end");
            let zc = miniz_oxide::deflate::compress_to_vec_zlib(cm.as_bytes(), 6);
            offsets.push(out.len());
            put(&mut out, &format!("{} 0 obj\n<< /Length {} /Filter /FlateDecode >>\nstream\n", base + 4, zc.len()));
            out.extend_from_slice(&zc);
            put(&mut out, "\nendstream\nendobj\n");
        }
        let smask_start = img_start + self.images.len();
        for (k, (_, img)) in self.images.iter().enumerate() {
            let smask_idx = self.images[..k].iter().filter(|(_, i)| i.smask.is_some()).count();
            let sref = if img.smask.is_some() { format!(" /SMask {} 0 R", smask_start + smask_idx) } else { String::new() };
            let filter = if img.png {
                let parms = if img.predictor { format!(" /DecodeParms << /Predictor 15 /Colors {} /BitsPerComponent {} /Columns {} >>", img.colors, img.bpc, img.width) } else { String::new() };
                format!("/Filter /FlateDecode{parms}{sref}")
            } else { "/Filter /DCTDecode".to_string() };
            offsets.push(out.len());
            put(&mut out, &format!("{} 0 obj\n<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace {} /BitsPerComponent {} {filter} /Length {} >>\nstream\n", img_start + k, img.width, img.height, img.color_space, img.bpc, img.data.len()));
            out.extend_from_slice(&img.data);
            put(&mut out, "\nendstream\nendobj\n");
        }
        let mut sm = 0;
        for (_, img) in &self.images {
            let Some(m) = &img.smask else { continue };
            offsets.push(out.len());
            put(&mut out, &format!("{} 0 obj\n<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length {} >>\nstream\n", smask_start + sm, img.width, img.height, m.len()));
            out.extend_from_slice(m);
            put(&mut out, "\nendstream\nendobj\n");
            sm += 1;
        }
        if !outline.is_empty() {
            let tops: Vec<usize> = (0..outline.len()).filter(|&i| outline[i].parent.is_none()).collect();
            offsets.push(out.len());
            put(&mut out, &format!("{outline_root} 0 obj\n<< /Type /Outlines /First {} 0 R /Last {} 0 R /Count {} >>\nendobj\n", outline_root + 1 + tops[0], outline_root + 1 + tops[tops.len() - 1], outline.len()));
            let r = |j: usize| format!(" {} 0 R", outline_root + 1 + j);
            for (i, e) in outline.iter().enumerate() {
                let m = &self.marks[e.mark];
                let mut links = match e.parent { None => format!("/Parent {outline_root} 0 R"), Some(p) => format!("/Parent{}", r(p)) };
                if let Some(p) = e.prev { links.push_str(&format!(" /Prev{}", r(p))); }
                if let Some(nx) = e.next { links.push_str(&format!(" /Next{}", r(nx))); }
                if let (Some(f), Some(l)) = (e.first, e.last) { links.push_str(&format!(" /First{} /Last{} /Count {}", r(f), r(l), e.count)); }
                offsets.push(out.len());
                put(&mut out, &format!("{} 0 obj\n<< /Title <{}> {links} /Dest [{} 0 R /XYZ 0 {} null] >>\nendobj\n", outline_root + 1 + i, pdf_utf16(&m.name), 3 + m.page * 2, dest_y(m)));
            }
        }
        let total = base_total + if outline.is_empty() { 0 } else { 1 + outline.len() };
        let xref_start = out.len();
        let mut xref = format!("xref\n0 {total}\n0000000000 65535 f \n");
        for off in &offsets { xref.push_str(&format!("{:010} 00000 n \n", off)); }
        put(&mut out, &xref);
        put(&mut out, &format!("trailer\n<< /Size {total} /Root 1 0 R /Info << /Title ({}) /Producer (rdnext) >> >>\nstartxref\n{xref_start}\n%%EOF", escape_text(&self.title)));
        Ok(out)
    }
}

pub fn err(e: String) -> EvalError { EvalError(e) }
