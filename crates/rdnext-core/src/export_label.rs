//! Report → label printer bytes: one printer label per report page, rasterized at 203 dpi so every item (shapes, pictures,
//! QR codes, barcodes, charts and any script the registered fonts can shape, Bangla included) prints pixel-for-pixel like the
//! PDF. `format: "zpl"` emits Zebra ZPL II (`^GFA` ASCII-hex graphic field); `format: "epl"` emits Eltron/Zebra EPL2 (`GW`
//! binary graphic). Both wrap one `^XA`...`^XZ` / `N`...`P1` block per page. The page's size in points becomes the label size
//! in dots; `label.dpi` (default 203) can raise that to 300 for printers set to that resolution.
use crate::escpos_raster::{self as rs, Bitmap};
use crate::fonts::FontRegistry;
use crate::layout::LayoutResult;
use crate::scene::{build, Vis};

fn label_bitmap(page: &crate::scene::ScenePage, w: usize, h: usize, fonts: &FontRegistry, dots_per_pt: f64) -> Bitmap {
    let mut bm = Bitmap::new(w);
    bm.ensure(h);
    let scale = dots_per_pt / rs::DOTS_PER_PT;
    // the raster helpers draw at the fixed 203 dpi scale (DOTS_PER_PT); feed them already-scaled points so a 300 dpi
    // request still lands on the right dot without touching that shared constant.
    let sp = |pt: f64| pt * scale;
    for r in &page.rects {
        let mut r2 = r.clone();
        r2.x = sp(r.x); r2.y = sp(r.y); r2.w = sp(r.w); r2.h = sp(r.h); r2.stroke_w = sp(r2.stroke_w);
        rs::draw_rect(&mut bm, &r2, 0.0, 0.0);
    }
    for l in &page.lines {
        let l2 = crate::scene::SLine { x1: sp(l.x1), y1: sp(l.y1), x2: sp(l.x2), y2: sp(l.y2), w: sp(l.w), ..l.clone() };
        rs::draw_sline(&mut bm, &l2, 0.0, 0.0);
    }
    for s in &page.polys {
        let s2 = crate::scene::SPoly { pts: s.pts.iter().map(|&(x, y)| (sp(x), sp(y))).collect(), stroke_w: sp(s.stroke_w), ..s.clone() };
        rs::draw_poly(&mut bm, &s2, 0.0, 0.0);
    }
    for im in &page.images {
        let im2 = crate::scene::SImage { x: sp(im.x), y: sp(im.y), w: sp(im.w), h: sp(im.h), ..im.clone() };
        rs::draw_image(&mut bm, &im2, 0.0, 0.0);
    }
    for t in page.texts.iter().filter(|t| t.vis != Vis::SheetOnly && !t.text.is_empty()) {
        let t2 = crate::scene::SText { x: sp(t.x), y: sp(t.y), w: sp(t.w), h: sp(t.h), size: sp(t.size), ..t.clone() };
        rs::draw_text(&mut bm, fonts, &t2, 0.0, 0.0);
    }
    bm
}

fn dpi(result: &LayoutResult) -> f64 { result.def.label.as_ref().and_then(|l| l.dpi).unwrap_or(203) as f64 }

pub fn render_zpl(result: &LayoutResult, fonts: &FontRegistry) -> Result<Vec<u8>, String> {
    let scene = build(result).map_err(|e| e.0)?;
    let dpt = dpi(result) / 72.0;
    let (w, h) = ((scene.width * dpt).round().max(1.0) as usize, (scene.height * dpt).round().max(1.0) as usize);
    let mut out = Vec::new();
    for page in &scene.pages {
        let bm = label_bitmap(page, w, h, fonts, dpt);
        let bpr = w.div_ceil(8);
        let total = bpr * h;
        let mut hex = String::with_capacity(total * 2);
        let mut bytes = Vec::new();
        bm.emit_rows(&mut bytes);
        for b in &bytes { hex.push_str(&format!("{b:02X}")); }
        out.extend_from_slice(format!("^XA\n^PW{w}\n^LL{h}\n^FO0,0^GFA,{total},{total},{bpr},{hex}^FS\n^XZ\n").as_bytes());
    }
    Ok(out)
}

pub fn render_epl(result: &LayoutResult, fonts: &FontRegistry) -> Result<Vec<u8>, String> {
    let scene = build(result).map_err(|e| e.0)?;
    let dpt = dpi(result) / 72.0;
    let (w, h) = ((scene.width * dpt).round().max(1.0) as usize, (scene.height * dpt).round().max(1.0) as usize);
    let mut out = Vec::new();
    for page in &scene.pages {
        let bm = label_bitmap(page, w, h, fonts, dpt);
        let bpr = w.div_ceil(8);
        out.extend_from_slice(format!("N\nq{w}\nQ{h},0\nGW0,0,{bpr},{h}\n").as_bytes());
        bm.emit_rows(&mut out);
        out.extend_from_slice(b"\nP1\n");
    }
    Ok(out)
}
