//! Embedded fonts: registry, face selection, OpenType shaping (rustybuzz), measuring.
//!
//! Fonts are registered by the host (bytes in, nothing read from disk here), so the same code runs
//! natively and in WASM. The PDF writer subsets what is used (see `pdf.rs`).
//!
//! Limits (documented in the plan): one face per text line (no per-character fallback inside a
//! line) and no bidi reordering of mixed-direction lines; a line that is entirely RTL (Arabic,
//! Hebrew) is shaped RTL and works.
use std::sync::Arc;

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
            return best(cands);
        }
        None
    }

    fn covers(&self, i: usize, text: &str) -> bool {
        let f = &self.faces[i];
        let Ok(face) = ttf_parser::Face::parse(&f.data, f.index) else { return false };
        text.chars().all(|c| c.is_whitespace() || c.is_control() || face.glyph_index(c).is_some())
    }

    pub fn shape(&self, idx: usize, text: &str) -> Vec<ShapedGlyph> {
        let f = &self.faces[idx];
        let Some(face) = rustybuzz::Face::from_slice(&f.data, f.index) else { return vec![] };
        let mut buf = rustybuzz::UnicodeBuffer::new();
        buf.push_str(text);
        buf.guess_segment_properties();
        let out = rustybuzz::shape(&face, &[], buf);
        out.glyph_infos().iter().zip(out.glyph_positions()).map(|(i, p)| ShapedGlyph {
            gid: i.glyph_id as u16, x_advance: p.x_advance, x_offset: p.x_offset, y_offset: p.y_offset, cluster: i.cluster as usize,
        }).collect()
    }

    pub fn text_width(&self, idx: usize, text: &str, size: f64) -> f64 {
        let up = self.faces[idx].upem;
        self.shape(idx, text).iter().map(|g| g.x_advance as f64).sum::<f64>() * size / up
    }

    /// natural (unshaped) advance of a glyph in font units, for the PDF /W array
    pub fn glyph_advance(&self, idx: usize, gid: u16) -> u16 {
        let f = &self.faces[idx];
        ttf_parser::Face::parse(&f.data, f.index).ok().and_then(|face| face.glyph_hor_advance(ttf_parser::GlyphId(gid))).unwrap_or(0)
    }
}

fn fam_to_ps(family: Option<&str>) -> String { family.unwrap_or("Font").replace(' ', "") }

/// true when the base-14 (WinAnsi-ish, transliterated) path would print '?' for some character
pub fn needs_unicode(text: &str) -> bool {
    text.chars().any(|c| (c as u32) > 0x7f && crate::pdf::to_latin1(&c.to_string()) == "?")
}
