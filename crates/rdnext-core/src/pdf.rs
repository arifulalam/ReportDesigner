//! Minimal zero-dependency PDF 1.4 writer (port of pdf.ts): base-14 fonts, text, lines, rects.
use crate::expression::EvalError;
use crate::value::{is_js_ws, js_to_fixed, number_to_string as n};

pub type Rgb = [f64; 3];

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

fn helv_width(c: char) -> f64 {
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
    let mut lines = vec![];
    let mut cur = String::new();
    for word in text.split(is_js_ws).filter(|w| !w.is_empty()) {
        let cand = if cur.is_empty() { word.to_string() } else { format!("{cur} {word}") };
        if text_width(&cand, font, size) <= max_width || cur.is_empty() { cur = cand; } else { lines.push(std::mem::take(&mut cur)); cur = word.to_string(); }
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
}
impl<'a> TextOptions<'a> {
    pub fn new(text: &'a str, x: f64, y: f64) -> Self {
        Self { text, x, y, font: PdfFont::Helvetica, size: 10.0, color: [0.0, 0.0, 0.0], align: Align::Left, width: None, wrap: false, max_height: None }
    }
}
#[derive(Clone, Copy, PartialEq)]
pub enum Align { Left, Right, Center }

#[derive(Default)]
pub struct PdfDoc {
    pages: Vec<Vec<String>>,
    current: Option<Vec<String>>,
    used_fonts: Vec<PdfFont>,
    pub title: String,
}

impl PdfDoc {
    pub fn new(title: &str) -> Self { Self { title: title.to_string(), ..Default::default() } }
    pub fn add_page(&mut self) { if let Some(c) = self.current.take() { self.pages.push(c); } self.current = Some(vec![]); }
    fn ops(&mut self) -> &mut Vec<String> {
        if self.current.is_none() { self.add_page(); }
        self.current.as_mut().unwrap()
    }

    pub fn text(&mut self, o: TextOptions) {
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
            ops.push(format!("BT /{} {} Tf {} {} {} rg 1 0 0 1 {} {} Tm ({}) Tj ET", o.font.name(), n(o.size), n(r), n(g), n(b), js_to_fixed(tx, 2), js_to_fixed(y, 2), escape_text(&to_latin1(&line))));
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

    pub fn build(mut self, width: f64, height: f64) -> Vec<u8> {
        if let Some(c) = self.current.take() { self.pages.push(c); }
        let mut out: Vec<u8> = vec![];
        let mut offsets: Vec<usize> = vec![];
        let put = |out: &mut Vec<u8>, s: &str| out.extend_from_slice(s.as_bytes());
        put(&mut out, "%PDF-1.4\n%\u{e2}\u{e3}\u{cf}\u{d3}\n");
        let font_obj_start = 3 + self.pages.len() * 2;
        offsets.push(out.len());
        put(&mut out, "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
        let kids = (0..self.pages.len()).map(|i| format!("{} 0 R", 3 + i * 2)).collect::<Vec<_>>().join(" ");
        offsets.push(out.len());
        put(&mut out, &format!("2 0 obj\n<< /Type /Pages /Kids [{kids}] /Count {} >>\nendobj\n", self.pages.len()));
        let font_dict = self.used_fonts.iter().enumerate().map(|(i, f)| format!("/{} {} 0 R", f.name(), font_obj_start + i)).collect::<Vec<_>>().join(" ");
        for (i, ops) in self.pages.iter().enumerate() {
            let num = 3 + i * 2;
            let content = num + 1;
            offsets.push(out.len());
            put(&mut out, &format!("{num} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} {}] /Resources << /Font << {font_dict} >> >> /Contents {content} 0 R >>\nendobj\n", n(width), n(height)));
            offsets.push(out.len());
            let stream = ops.join("\n");
            put(&mut out, &format!("{content} 0 obj\n<< /Length {} >>\nstream\n{stream}\nendstream\nendobj\n", stream.len()));
        }
        for (i, f) in self.used_fonts.iter().enumerate() {
            offsets.push(out.len());
            put(&mut out, &format!("{} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /{} /Encoding /WinAnsiEncoding >>\nendobj\n", font_obj_start + i, f.base()));
        }
        let total = font_obj_start + self.used_fonts.len();
        let xref_start = out.len();
        let mut xref = format!("xref\n0 {total}\n0000000000 65535 f \n");
        for off in &offsets { xref.push_str(&format!("{:010} 00000 n \n", off)); }
        put(&mut out, &xref);
        put(&mut out, &format!("trailer\n<< /Size {total} /Root 1 0 R /Info << /Title ({}) /Producer (rdnext) >> >>\nstartxref\n{xref_start}\n%%EOF", escape_text(&self.title)));
        out
    }
}

pub fn err(e: String) -> EvalError { EvalError(e) }
