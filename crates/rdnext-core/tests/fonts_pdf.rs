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
