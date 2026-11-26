//! Embedded fonts in PDF. Uses a system Bengali-capable font when present (tests skip otherwise),
//! because the repo cannot bundle GPL fonts; CI should install fonts-noto or point RDNEXT_TEST_FONT at one.
use rdnext_core::fonts::FontRegistry;
use rdnext_core::layout::{layout, RenderOptions};
use rdnext_core::render_pdf::{render_pdf, render_pdf_with_fonts};
use rdnext_core::schema::ReportDef;
use std::sync::Arc;

fn font_path() -> Option<String> {
    let c = [std::env::var("RDNEXT_TEST_FONT").ok(), Some("/usr/share/fonts/truetype/freefont/FreeSerif.ttf".into()), Some("/usr/share/fonts/truetype/noto/NotoSansBengali-Regular.ttf".into())];
    c.into_iter().flatten().find(|p| std::path::Path::new(p).exists())
}

fn report(family: &str, text: &str) -> LayoutArc {
    let def: ReportDef = serde_json::from_value(serde_json::json!({
        "version": "1.0", "name": "bn", "dataSource": "d", "dataSources": [{ "name": "d", "type": "inline", "rows": [{ "a": 1 }] }],
        "pageSetup": { "size": "A4", "orientation": "portrait", "margins": { "top": 30, "right": 30, "bottom": 30, "left": 30 } },
        "sections": { "reportHeader": { "height": 120, "items": [
            { "type": "text", "x": 0, "y": 0, "width": 300, "height": 40, "text": text, "style": { "fontFamily": family, "fontSize": 14 } },
            { "type": "text", "x": 0, "y": 50, "width": 120, "height": 60, "text": text, "style": { "fontFamily": family, "fontSize": 12 } },
            { "type": "text", "x": 0, "y": 100, "width": 200, "height": 16, "text": "Plain ASCII line", "style": { "fontFamily": "Helvetica" } }
        ] }, "details": { "height": 0, "items": [] }, "pageHeader": { "height": 0, "items": [] }, "pageFooter": { "height": 0, "items": [] }, "reportFooter": { "height": 0, "items": [] } }
    })).unwrap();
    layout(Arc::new(def), &RenderOptions::default()).unwrap()
}
type LayoutArc = rdnext_core::layout::LayoutResult;

#[test]
fn bengali_is_embedded_and_extractable() {
    let Some(p) = font_path() else { eprintln!("no test font; skipping"); return };
    let mut reg = FontRegistry::new();
    reg.add(std::fs::read(&p).unwrap(), None, None, None).unwrap();
    let fam = reg.faces[0].family.clone();
    // no ASCII punctuation: script-specific fonts (Noto Sans Bengali) may not contain it, and a line is shown in one face
    let text = "বাংলা ভাষায় রিপোর্ট আমার সোনার বাংলা আমি তোমায় ভালোবাসি";
    let pdf = render_pdf_with_fonts(&report(&fam, text), Arc::new(reg)).unwrap();
    assert!(pdf.starts_with(b"%PDF-1.4"));
    let s = String::from_utf8_lossy(&pdf);
    assert!(s.contains("/Subtype /Type0") && s.contains("/Identity-H") && s.contains("/ToUnicode"));
    // subset is small: the whole FreeSerif is >1MB
    assert!(s.contains("/ActualText"), "multi-glyph clusters need ActualText for extraction");
    assert!(pdf.len() < 200_000, "pdf is {} bytes", pdf.len());
    let out = std::env::var("RDNEXT_OUT").unwrap_or_else(|_| std::env::temp_dir().join("rd-bn.pdf").to_string_lossy().into());
    std::fs::write(out, &pdf).unwrap();
}

#[test]
fn without_registry_non_latin_prints_question_marks_as_before() {
    let r = report("Helvetica", "বাংলা");
    let pdf = render_pdf(&r).unwrap();
    let s = String::from_utf8_lossy(&pdf);
    assert!(s.contains("(?????)"), "expected base-14 fallback");
    assert!(!s.contains("Type0"));
}

#[test]
fn latin_text_stays_on_base14_even_with_a_registry() {
    let Some(p) = font_path() else { return };
    let mut reg = FontRegistry::new();
    reg.add(std::fs::read(&p).unwrap(), None, None, None).unwrap();
    let r = report("Helvetica", "Hello");
    let with = render_pdf_with_fonts(&r, Arc::new(reg)).unwrap();
    assert_eq!(with, render_pdf(&r).unwrap(), "ASCII with unregistered family must be byte-identical to the base-14 output");
}

#[test]
fn arabic_rtl_line_is_shaped_and_embedded() {
    let Some(p) = font_path() else { return };
    let mut reg = FontRegistry::new();
    reg.add(std::fs::read(&p).unwrap(), None, None, None).unwrap();
    let fam = reg.faces[0].family.clone();
    if reg.pick(Some(&fam), false, false, "مرحبا بالعالم").is_none() { eprintln!("test font has no Arabic; skipping"); return; }
    let pdf = render_pdf_with_fonts(&report(&fam, "مرحبا بالعالم"), Arc::new(reg)).unwrap();
    std::fs::write(std::env::temp_dir().join("rd-ar.pdf"), &pdf).unwrap();
    assert!(String::from_utf8_lossy(&pdf).contains("/Identity-H"));
}

fn reg_of(paths: &[&str]) -> Option<FontRegistry> {
    if paths.iter().any(|p| !std::path::Path::new(p).exists()) { eprintln!("test fonts missing; skipping"); return None; }
    let mut reg = FontRegistry::new();
    for p in paths { reg.add(std::fs::read(p).unwrap(), None, None, None).unwrap(); }
    Some(reg)
}
const DEJAVU: &str = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";
const FREESERIF: &str = "/usr/share/fonts/truetype/freefont/FreeSerif.ttf";

#[test]
fn digits_inside_an_arabic_line_stay_left_to_right() {
    let Some(reg) = reg_of(&[DEJAVU]) else { return };
    // "مرحبا 123": five Arabic letters (10 bytes) + space, then digits at byte 11. Right-to-left paragraph:
    // visually the digits sit at the LEFT of the Arabic word, and read 1-2-3 from left to right.
    let text = "مرحبا 123";
    let g = reg.layout_line(0, text);
    assert_eq!(g[0].1.cluster, 11, "first visual glyph is the digit 1");
    assert_eq!(g[1].1.cluster, 12);
    assert_eq!(g[2].1.cluster, 13);
    assert!(g[4..].iter().all(|(_, x)| x.cluster < 10), "the Arabic word follows");
    // width is the sum of the pieces
    let w = reg.line_width(0, text, 10.0);
    assert!(w > 20.0 && w < 80.0, "{w}");
}

#[test]
fn pure_left_to_right_line_is_unchanged() {
    let Some(reg) = reg_of(&[DEJAVU]) else { return };
    let a: Vec<u16> = reg.layout_line(0, "Invoice 123 total").iter().map(|(_, g)| g.gid).collect();
    let b: Vec<u16> = reg.shape(0, "Invoice 123 total").iter().map(|g| g.gid).collect();
    assert_eq!(a, b);
}

#[test]
fn missing_characters_fall_back_to_another_registered_face() {
    let Some(reg) = reg_of(&[DEJAVU, FREESERIF]) else { return };
    let text = "Hi বাংলা";
    let g = reg.layout_line(0, text);
    let faces: std::collections::BTreeSet<usize> = g.iter().map(|(f, _)| *f).collect();
    assert_eq!(faces.len(), 2, "Latin from DejaVu, Bengali from FreeSerif");
    assert!(g.iter().filter(|(f, _)| *f == 0).all(|(_, x)| x.cluster < 3), "DejaVu draws only 'Hi '");
    assert!(g.iter().filter(|(f, _)| *f == 1).all(|(_, x)| x.cluster >= 3), "FreeSerif draws the Bengali");
}

#[test]
fn mixed_line_renders_into_a_pdf_with_both_fonts() {
    let Some(reg) = reg_of(&[DEJAVU, FREESERIF]) else { return };
    let fam = reg.faces[0].family.clone();
    // Bengali + Arabic + digits: neither face alone is guaranteed to have all; the PDF must embed what is used
    let pdf = render_pdf_with_fonts(&report(&fam, "বাংলা مرحبا 123"), Arc::new(reg)).unwrap();
    let s = String::from_utf8_lossy(&pdf);
    assert!(s.contains("/Identity-H") && s.contains("/ToUnicode"));
    if let Ok(o) = std::env::var("RDNEXT_OUT") { std::fs::write(o, &pdf).unwrap(); }
    assert!(pdf.len() < 300_000, "{}", pdf.len());
}

/// a font with Bengali but no Latin letters (Noto Sans Bengali, or RDNEXT_BENGALI_ONLY_FONT)
fn bengali_only_font() -> Option<String> {
    [std::env::var("RDNEXT_BENGALI_ONLY_FONT").ok(), Some("/usr/share/fonts/truetype/noto/NotoSansBengali-Regular.ttf".into())]
        .into_iter().flatten().find(|p| std::path::Path::new(p).exists())
}

#[test]
fn latin_is_shown_with_base14_when_only_a_script_font_is_registered() {
    let Some(p) = bengali_only_font() else { eprintln!("no Bengali-only font; skipping"); return };
    let mut reg = FontRegistry::new();
    reg.add(std::fs::read(&p).unwrap(), None, None, None).unwrap();
    if reg.has_char_pub(0, 'H') { eprintln!("font has Latin; skipping"); return; }
    let text = "Hi বাংলা";
    let g = reg.layout_line(0, text);
    assert!(g.iter().filter(|(f, _)| *f == rdnext_core::fonts::BASE14).count() >= 2, "'H' and 'i' come from base-14");
    assert!(g.iter().any(|(f, _)| *f == 0), "Bengali from the registered face");
    let fam = reg.faces[0].family.clone();
    let pdf = render_pdf_with_fonts(&report(&fam, text), Arc::new(reg)).unwrap();
    let s = String::from_utf8_lossy(&pdf);
    assert!(s.contains("/Helvetica") && s.contains("(H) Tj") && s.contains("(i) Tj"), "Latin letters drawn with Helvetica");
    assert!(s.contains("/Identity-H"));
    if let Ok(o) = std::env::var("RDNEXT_OUT") { std::fs::write(o, &pdf).unwrap(); }
}

#[test]
fn brackets_are_mirrored_in_right_to_left_runs() {
    let Some(reg) = reg_of(&[DEJAVU]) else { return };
    // "(مرحبا)" is a right-to-left run: the glyph drawn at the far left must be the closing bracket's mirror
    let g = reg.layout_line(0, "(مرحبا)");
    let first = g.first().unwrap().1.gid;
    let open = reg.shape(0, "(")[0].gid;
    let close = reg.shape(0, ")")[0].gid;
    // the shaper mirrors brackets in right-to-left runs: logical ')' sits at the left and shows as '('
    assert_eq!(first, open, "leftmost glyph looks like '('");
    assert_eq!(g.last().unwrap().1.gid, close, "rightmost glyph looks like ')'");
    // left-to-right text is untouched
    assert_eq!(reg.layout_line(0, "(abc)").first().unwrap().1.gid, open);
}
