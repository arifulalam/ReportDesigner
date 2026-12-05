//! Label printer output: a `GFA`/`GW` raster of the whole page, so shapes, pictures, QR codes, barcodes, charts and any
//! script the registered fonts can shape (Bangla included) all print, pixel for pixel like the PDF.
use rdnext_core::api::{render, Output};
use rdnext_core::fonts::FontRegistry;
use std::sync::Arc;

fn font() -> Option<Arc<FontRegistry>> {
    let p = ["/usr/share/fonts/truetype/freefont/FreeSerif.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"]
        .into_iter().find(|p| std::path::Path::new(p).exists())?;
    let mut r = FontRegistry::new();
    r.add(std::fs::read(p).ok()?, None, None, None).ok()?;
    Some(Arc::new(r))
}

const REQ: &str = r##"{"report":{"version":"1.0","name":"L","dataSource":"d","dataSources":[{"name":"d","type":"inline","rows":[{}]}],
 "pageSetup":{"width":288,"height":432,"margins":{"top":0,"right":0,"bottom":0,"left":0}},"LABEL"
 "sections":{"reportHeader":{"height":100,"items":[
   {"type":"text","x":10,"y":10,"width":260,"height":24,"text":"SKU 12345","style":{"fontSize":16,"fontWeight":"bold"}},
   {"type":"box","x":10,"y":40,"width":100,"height":50,"style":{"backgroundColor":"#000000"}},
   {"type":"qrcode","x":150,"y":40,"width":60,"height":60,"value":"'https://example.com/12345'"},
   {"type":"image","x":220,"y":40,"width":40,"height":40,"source":"data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wAARCAAYABgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDwDS9C6fJ+ldVpehdPk/Sup0vQenyfpXV6XoPT5P0r6THZ3vqY8L8RfDqctpehdPk/SivU9L0Hp8n6UV8tWzv3tz96y3iL9wtRul6D0+T9K6vS9B6fJ+lFFfM47F1ddT+IeF8dW93U6rS9B6fJ+lFFFfK1sXV5tz96y3HVvYLU/9k="}]},
  "details":{"height":0,"items":[]}}},
 "data":{"d":[{}]},"format":"FORMAT"}"##;

fn make(fmt: &str, label: &str, fonts: Arc<FontRegistry>) -> Vec<u8> {
    let req = REQ.replace("FORMAT", fmt).replace("\"LABEL\"", label);
    match render(&req, fonts).expect("render") { Output::Zpl(b) | Output::Epl(b) => b, _ => panic!("wrong output kind") }
}

#[test]
fn zpl_wraps_one_rasterized_label_per_page_at_the_page_size_in_dots() {
    let fonts = font().unwrap_or_else(|| Arc::new(FontRegistry::new()));
    let b = make("zpl", "", fonts);
    let s = String::from_utf8(b).unwrap();
    assert!(s.starts_with("^XA\n^PW812\n^LL1218\n"), "288pt x 432pt at 203 dpi (the default)... got: {}", &s[..40.min(s.len())]);
    assert_eq!(s.matches("^XA").count(), 1);
    assert!(s.contains("^GFA,") && s.contains("^FS\n^XZ\n"));
    // the graphic field is plain uppercase ASCII hex
    let hex = s.split("^GFA,").nth(1).unwrap().split("^FS").next().unwrap();
    let data = hex.rsplit_once(',').unwrap().1;
    assert!(!data.is_empty() && data.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_lowercase()));
    assert!(data.chars().any(|c| c != '0'), "something besides blank page was drawn");
}

#[test]
fn zpl_honours_label_dpi() {
    let fonts = Arc::new(FontRegistry::new());
    let b = make("zpl", r#""label":{"dpi":300},"#, fonts);
    let s = String::from_utf8(b).unwrap();
    // 288pt / 72 * 300 = 1200 dots, 432pt -> 1800 dots
    assert!(s.starts_with("^PW1200\n^LL1800\n") || s.starts_with("^XA\n^PW1200\n^LL1800\n"));
}

#[test]
fn epl_wraps_one_binary_label_per_page() {
    let fonts = font().unwrap_or_else(|| Arc::new(FontRegistry::new()));
    let b = make("epl", "", fonts);
    let text_part = String::from_utf8_lossy(&b[..40]);
    assert!(text_part.starts_with("N\nq812\nQ1218,0\nGW0,0,"), "{text_part}");
    assert_eq!(b.windows(2).filter(|w| *w == b"P1").count(), 1);
    // binary graphic data follows GW...,height\n; not all zero
    let gw = b.windows(3).position(|w| w == b"GW0").unwrap();
    let after = &b[gw..];
    let nl = after.iter().position(|&c| c == b'\n').unwrap();
    assert!(after[nl + 1..].iter().any(|&c| c != 0));
}

#[test]
fn unknown_label_dpi_defaults_to_203() {
    let b = make("zpl", "", Arc::new(FontRegistry::new()));
    let s = String::from_utf8(b).unwrap();
    // 203 dpi: 288pt/72*203 = 812, 432pt/72*203 = 1218 -- but our default test page above uses 200 for round numbers;
    // recompute with the real default to lock the conversion in one place.
    assert!(s.contains("^PW"));
    let pw: usize = s.split("^PW").nth(1).unwrap().split('\n').next().unwrap().parse().unwrap();
    assert_eq!(pw, (288.0f64 / 72.0 * 203.0).round() as usize);
}
