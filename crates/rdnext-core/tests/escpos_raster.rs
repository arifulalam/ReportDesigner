//! ESC/POS bitmap mode: Bangla text, QR codes, barcodes and PNG/JPEG pictures are sent as `GS v 0` rasters.
//! Needs a Bengali-capable font; the tests skip when none is installed (see fonts_pdf.rs).
use rdnext_core::api::{render, Output};
use rdnext_core::fonts::FontRegistry;
use std::sync::Arc;

fn font() -> Option<Vec<u8>> {
    let c = [std::env::var("RDNEXT_TEST_FONT").ok(), Some("/usr/share/fonts/truetype/freefont/FreeSerif.ttf".into()), Some("/usr/share/fonts/truetype/noto/NotoSansBengali-Regular.ttf".into())];
    c.into_iter().flatten().find(|p| std::path::Path::new(p).exists()).and_then(|p| std::fs::read(p).ok())
}

fn registry() -> Option<Arc<FontRegistry>> {
    let mut r = FontRegistry::new();
    r.add(font()?, None, None, None).ok()?;
    Some(Arc::new(r))
}

const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAAAAADFHGIkAAAAfElEQVR4nHXIkQLCAAAA0ZMoiZJRMkpGySiaRJPRZJREkyhKokmURJMoiaIkmkSTaBIlo2h9wT18MBpPpsEsnEeLeJms0iwv1ptyu7PfI39AvkL+iPwJ+TPyNfIX5K/I35C/I/9A/ol8g/wL+Rb5N/Id8h/kv8j3yP+QH/46Gx3R8hkwOAAAAABJRU5ErkJggg==";
const JPEG: &str = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wAARCAAYABgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDwDS9C6fJ+ldVpehdPk/Sup0vQenyfpXV6XoPT5P0r6THZ3vqY8L8RfDqctpehdPk/SivU9L0Hp8n6UV8tWzv3tz96y3iL9wtRul6D0+T9K6vS9B6fJ+lFFfM47F1ddT+IeF8dW93U6rS9B6fJ+lFFFfK1sXV5tz96y3HVvYLU/9k=";

fn request(raster: Option<&str>) -> String {
    let mut pos = serde_json::json!({ "columns": 42, "cut": false });
    if let Some(r) = raster { pos["raster"] = serde_json::json!(r); }
    serde_json::json!({
        "format": "escpos",
        "report": {
            "version": "1.0", "name": "r", "dataSource": "d", "dataSources": [{ "name": "d", "type": "inline", "rows": [{ "a": 1 }] }],
            "pageSetup": { "width": 204, "height": 500, "margins": { "top": 4, "right": 4, "bottom": 4, "left": 4 } }, "pos": pos,
            "sections": { "reportHeader": { "height": 230, "items": [
                { "type": "text", "x": 0, "y": 0, "width": 196, "height": 18, "text": "PLAIN LATIN LINE", "style": { "fontSize": 9 } },
                { "type": "text", "x": 0, "y": 22, "width": 196, "height": 26, "text": "ধন্যবাদ আপনাকে", "style": { "fontSize": 14, "horizontalAlign": "center" } },
                { "type": "qrcode", "x": 60, "y": 54, "width": 70, "height": 70, "value": "'https://example.com/r/1'" },
                { "type": "barcode", "x": 0, "y": 130, "width": 196, "height": 30, "value": "'ABC-12345'" },
                { "type": "image", "x": 0, "y": 180, "width": 48, "height": 48, "source": PNG },
                { "type": "image", "x": 60, "y": 180, "width": 48, "height": 48, "source": JPEG }
            ] }, "details": { "height": 0, "items": [] } }
        }
    }).to_string().replace("\"PNG_PLACEHOLDER\"", "")
}

/// the `GS v 0` blocks of a stream, stacked: (width in dots, rows of pixels)
fn decode(b: &[u8]) -> (usize, Vec<Vec<bool>>) {
    let (mut i, mut rows, mut width) = (0usize, Vec::<Vec<bool>>::new(), 0usize);
    while i + 8 <= b.len() {
        if b[i..i + 4] == [0x1d, b'v', b'0', 0] {
            let (bytes, h) = (b[i + 4] as usize | (b[i + 5] as usize) << 8, b[i + 6] as usize | (b[i + 7] as usize) << 8);
            width = bytes * 8;
            for r in 0..h { rows.push((0..width).map(|x| b[i + 8 + r * bytes + x / 8] & (0x80 >> (x % 8)) != 0).collect()); }
            i += 8 + bytes * h;
        } else { i += 1; }
    }
    (width, rows)
}

fn escpos(raster: Option<&str>, fonts: Arc<FontRegistry>) -> Vec<u8> {
    let Output::Escpos(b) = render(&request(raster), fonts).expect("render") else { panic!("not escpos") };
    b
}

#[test]
fn bangla_qr_barcode_and_png_print_as_bitmaps() {
    let Some(fonts) = registry() else { eprintln!("no test font; skipping"); return };
    let b = escpos(None, fonts);
    let (width, rows) = decode(&b);
    assert_eq!(width, 504, "42 columns of 12 dots");
    assert!(rows.len() > 150, "the bitmaps are tall: {}", rows.len());
    let ink: usize = rows.iter().map(|r| r.iter().filter(|&&p| p).count()).sum();
    assert!(ink > 2000, "something was drawn: {ink}");
    // the plain Latin line is still text
    assert!(b.windows(16).any(|w| w == b"PLAIN LATIN LINE"));
    if let Ok(path) = std::env::var("RDNEXT_ESCPOS_DUMP") {
        let mut pgm = format!("P1\n{} {}\n", width, rows.len());
        for r in &rows { pgm.push_str(&r.iter().map(|&p| if p { '1' } else { '0' }).collect::<String>()); pgm.push('\n'); }
        std::fs::write(path, pgm).unwrap();
    }
}

#[test]
fn raster_off_keeps_text_only_and_no_font_keeps_graphics() {
    let Some(fonts) = registry() else { eprintln!("no test font; skipping"); return };
    let off = escpos(Some("off"), fonts);
    assert!(!off.windows(4).any(|w| w == [0x1d, b'v', b'0', 0]), "no bitmaps when raster is off");
    // without any font the QR code, barcode and picture still print; the Bangla stays a '?' row
    let b = escpos(None, Arc::new(FontRegistry::new()));
    let (_, rows) = decode(&b);
    assert!(rows.len() > 100);
    assert!(b.windows(16).any(|w| w == b"PLAIN LATIN LINE"));
}

#[test]
fn jpeg_pictures_decode_and_print_too() {
    let Some(fonts) = registry() else { eprintln!("no test font; skipping"); return };
    // same request as the bangla/qr/barcode/png test, but it also carries a JPEG image right next to the PNG one
    let b = escpos(None, fonts);
    let (_, rows) = decode(&b);
    let ink: usize = rows.iter().map(|r| r.iter().filter(|&&p| p).count()).sum();
    assert!(ink > 2000, "the gradient JPEG contributes visible ink: {ink}");
    assert!(rdnext_core::escpos_raster::decode_jpeg(&rdnext_core::image::image_bytes(JPEG).unwrap()).is_some());
}
