//! Embedded fonts: registry, face selection, OpenType shaping (rustybuzz), measuring.
//!
//! Fonts are registered by the host (bytes in, nothing read from disk here), so the same code runs
//! natively and in WASM. The PDF writer subsets what is used (see `pdf.rs`).
//!
//! A line is laid out in visual order (`layout_line`): the Unicode bidi algorithm splits it into
//! directional runs, each run is cut into segments by face (the chosen face, else the first
//! registered face that has the character), and every segment is shaped in its own direction. A
//! line that is all left-to-right and covered by one face takes the plain single-shape path.
//!
//! A character no registered face has is shown with the item's base-14 font when WinAnsi can
//! represent it (so Latin text works with only a script-specific font registered), otherwise as the
//! chosen face's .notdef glyph. Limits: brackets are mirrored inside right-to-left runs by the shaper (HarfBuzz rule).
use std::sync::Arc;

/// pseudo face index: a character no registered face has but the base-14 fonts can show (WinAnsi);
/// its glyph `gid` is the Latin-1 byte and advances are Helvetica widths in 1000 units
pub const BASE14: usize = usize::MAX;

pub struct FontFace {
    pub data: Arc<Vec<u8>>,
    pub index: u32,
    /// lowercase family name used for matching
    pub family: String,
    pub bold: bool,
    pub italic: bool,
    pub upem: f64,
    pub ascent: f64,
    pub descent: f64,
    pub cap_height: f64,
    pub bbox: [f64; 4],
    pub italic_angle: f64,
    pub postscript_name: String,
    pub is_cff: bool,
}

#[derive(Clone, Debug)]
pub struct ShapedGlyph {
    pub gid: u16,
    /// all in font units
    pub x_advance: i32,
    pub x_offset: i32,
    pub y_offset: i32,
    /// byte offset of the source cluster in the text
    pub cluster: usize,
}

#[derive(Default)]
pub struct FontRegistry {
    pub faces: Vec<FontFace>,
}

fn name_of(face: &ttf_parser::Face, id: u16) -> Option<String> {
    face.names().into_iter().filter(|n| n.name_id == id).find_map(|n| n.to_string())
}

impl FontRegistry {
    pub fn new() -> Self { Self::default() }
    pub fn is_empty(&self) -> bool { self.faces.is_empty() }

    /// Register a TrueType/OpenType font. `family`/`bold`/`italic` override what the font declares.
    pub fn add(&mut self, data: Vec<u8>, family: Option<&str>, bold: Option<bool>, italic: Option<bool>) -> Result<usize, String> {
        let data = Arc::new(data);
        let (fam, b, i, upem, asc, desc, cap, bbox, ang, ps, cff) = {
            let f = ttf_parser::Face::parse(&data, 0).map_err(|e| format!("font: cannot parse: {e}"))?;
            let upem = f.units_per_em() as f64;
            let fam = family.map(str::to_string)
                .or_else(|| name_of(&f, 16))
                .or_else(|| name_of(&f, 1))
                .ok_or("font: no family name; pass one explicitly")?;
            let bb = f.global_bounding_box();
            (fam, f.is_bold(), f.is_italic(), upem, f.ascender() as f64, f.descender() as f64,
             f.capital_height().map(|c| c as f64), [bb.x_min as f64, bb.y_min as f64, bb.x_max as f64, bb.y_max as f64],
             f.italic_angle() as f64, name_of(&f, 6).unwrap_or_else(|| fam_to_ps(family)), f.tables().cff.is_some())
        };
        self.faces.push(FontFace {
            data, index: 0, family: fam.trim().to_lowercase(), bold: bold.unwrap_or(b), italic: italic.unwrap_or(i),
            upem, ascent: asc, descent: desc, cap_height: cap.unwrap_or(asc), bbox, italic_angle: ang,
            postscript_name: ps.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect(), is_cff: cff,
        });
        Ok(self.faces.len() - 1)
    }

    /// Choose the face for `text`. Returns None when the base-14 path should be used.
    ///
    /// 1. a registered face named in the (CSS-like, comma separated) family list, if it covers the text;
    /// 2. otherwise, only when the base-14 fonts cannot show the text, any face that covers it.
    pub fn pick(&self, family: Option<&str>, bold: bool, italic: bool, text: &str) -> Option<usize> {
        if self.faces.is_empty() { return None; }
        let wanted: Vec<String> = family.unwrap_or("").split(',').map(|s| s.trim().trim_matches(['"', '\'']).trim().to_lowercase()).filter(|s| !s.is_empty()).collect();
        let score = |f: &FontFace| (f.bold == bold) as u8 * 2 + (f.italic == italic) as u8;
        let best = |cands: Vec<usize>| -> Option<usize> { cands.into_iter().max_by_key(|&i| (score(&self.faces[i]), std::cmp::Reverse(i))) };
        for name in &wanted {
            let cands: Vec<usize> = (0..self.faces.len()).filter(|&i| &self.faces[i].family == name && self.covers(i, text)).collect();
            if let Some(i) = best(cands) { return Some(i); }
        }
        if needs_unicode(text) {
            let cands: Vec<usize> = (0..self.faces.len()).filter(|&i| self.covers(i, text)).collect();
            if let Some(i) = best(cands) { return Some(i); }
            // no single face has everything: start from the named family (else the face with the most
            // characters) and let `layout_line` fall back per character
            for name in &wanted {
                let cands: Vec<usize> = (0..self.faces.len()).filter(|&i| &self.faces[i].family == name).collect();
                if let Some(i) = best(cands) { return Some(i); }
            }
            let count = |i: usize| text.chars().filter(|&c| !c.is_whitespace() && self.has_char(i, c)).count();
            return (0..self.faces.len()).filter(|&i| count(i) > 0).max_by_key(|&i| (count(i), std::cmp::Reverse(i)));
        }
        None
    }

    fn covers(&self, i: usize, text: &str) -> bool {
        let f = &self.faces[i];
        let Ok(face) = ttf_parser::Face::parse(&f.data, f.index) else { return false };
        text.chars().all(|c| c.is_whitespace() || c.is_control() || face.glyph_index(c).is_some())
    }

    pub fn shape(&self, idx: usize, text: &str) -> Vec<ShapedGlyph> {
        self.shape_dir(idx, text, None)
    }

    fn shape_dir(&self, idx: usize, text: &str, rtl: Option<bool>) -> Vec<ShapedGlyph> {
        let f = &self.faces[idx];
        let Some(face) = rustybuzz::Face::from_slice(&f.data, f.index) else { return vec![] };
        let mut buf = rustybuzz::UnicodeBuffer::new();
        buf.push_str(text);
        if let Some(r) = rtl { buf.set_direction(if r { rustybuzz::Direction::RightToLeft } else { rustybuzz::Direction::LeftToRight }); }
        buf.guess_segment_properties();
        let out = rustybuzz::shape(&face, &[], buf);
        out.glyph_infos().iter().zip(out.glyph_positions()).map(|(i, p)| ShapedGlyph {
            gid: i.glyph_id as u16, x_advance: p.x_advance, x_offset: p.x_offset, y_offset: p.y_offset, cluster: i.cluster as usize,
        }).collect()
    }

    /// does registered face `i` have a glyph for `c`
    pub fn has_char_pub(&self, i: usize, c: char) -> bool { self.has_char(i, c) }

    fn has_char(&self, i: usize, c: char) -> bool {
        let f = &self.faces[i];
        ttf_parser::Face::parse(&f.data, f.index).ok().is_some_and(|face| face.glyph_index(c).is_some())
    }

    /// Lay out one line in visual (left-to-right on the page) order. Each glyph is paired with the face
    /// it comes from; `cluster` is the byte offset of its source characters in `text`.
    pub fn layout_line(&self, primary: usize, text: &str) -> Vec<(usize, ShapedGlyph)> {
        let simple = !text.chars().any(is_rtl_char) && self.covers(primary, text);
        if simple { return self.shape(primary, text).into_iter().map(|g| (primary, g)).collect(); }
        let mut out: Vec<(usize, ShapedGlyph)> = vec![];
        let info = unicode_bidi::BidiInfo::new(text, None);
        for para in &info.paragraphs {
            let (levels, runs) = info.visual_runs(para, para.range.clone());
            for run in runs {
                let rtl = levels[run.start].is_rtl();
                // segment the run by face (logical order)
                let mut segs: Vec<(usize, usize, usize)> = vec![];
                let mut cur: Option<usize> = None;
                for (off, c) in text[run.clone()].char_indices() {
                    let at = run.start + off;
                    let neutral = c.is_whitespace() || c.is_control();
                    let face = if neutral { cur.unwrap_or(primary) } else if self.has_char(primary, c) { primary } else { (0..self.faces.len()).find(|&i| self.has_char(i, c)).unwrap_or_else(|| if crate::pdf::to_latin1(&c.to_string()) != "?" { BASE14 } else { primary }) };
                    match segs.last_mut() {
                        Some(l) if l.2 == face => l.1 = at + c.len_utf8(),
                        _ => segs.push((at, at + c.len_utf8(), face)),
                    }
                    cur = Some(face);
                }
                if rtl { segs.reverse(); }
                for (a, b, face) in segs {
                    if face == BASE14 {
                        let mut gs: Vec<ShapedGlyph> = text[a..b].char_indices().map(|(o, c)| ShapedGlyph {
                            gid: crate::pdf::to_latin1(&c.to_string()).chars().next().map_or(63, |l| l as u16),
                            x_advance: crate::pdf::helv_width(crate::pdf::to_latin1(&c.to_string()).chars().next().unwrap_or('?')).round() as i32,
                            x_offset: 0, y_offset: 0, cluster: a + o,
                        }).collect();
                        if rtl { gs.reverse(); }
                        out.extend(gs.into_iter().map(|g| (BASE14, g)));
                        continue;
                    }
                    for mut g in self.shape_dir(face, &text[a..b], Some(rtl)) { g.cluster += a; out.push((face, g)); }
                }
            }
        }
        out
    }

    pub fn upem_of(&self, face: usize) -> f64 { if face == BASE14 { 1000.0 } else { self.faces[face].upem } }

    /// width in points of a laid-out line
    pub fn line_width(&self, primary: usize, text: &str, size: f64) -> f64 {
        self.layout_line(primary, text).iter().map(|(f, g)| g.x_advance as f64 * size / self.upem_of(*f)).sum()
    }

    pub fn text_width(&self, idx: usize, text: &str, size: f64) -> f64 { self.line_width(idx, text, size) }

    /// natural (unshaped) advance of a glyph in font units, for the PDF /W array
    pub fn glyph_advance(&self, idx: usize, gid: u16) -> u16 {
        let f = &self.faces[idx];
        ttf_parser::Face::parse(&f.data, f.index).ok().and_then(|face| face.glyph_hor_advance(ttf_parser::GlyphId(gid))).unwrap_or(0)
    }
}

fn fam_to_ps(family: Option<&str>) -> String { family.unwrap_or("Font").replace(' ', "") }

/// strong right-to-left or Arabic-number characters (Hebrew, Arabic, Syriac, Thaana, NKo, RTL presentation forms)
fn is_rtl_char(c: char) -> bool {
    matches!(c as u32, 0x0590..=0x08FF | 0xFB1D..=0xFDFF | 0xFE70..=0xFEFF | 0x10800..=0x10FFF | 0x1E800..=0x1EFFF | 0x200F | 0x202B | 0x202E | 0x2067)
}

/// true when the base-14 (WinAnsi-ish, transliterated) path would print '?' for some character
pub fn needs_unicode(text: &str) -> bool {
    text.chars().any(|c| (c as u32) > 0x7f && crate::pdf::to_latin1(&c.to_string()) == "?")
}
