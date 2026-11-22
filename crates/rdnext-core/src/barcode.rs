//! Code 128 (subset B) encoder.
use crate::value::{js_to_fixed, number_to_string};

const PATTERNS: [&str; 107] = [
    "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213", "221312", "231212", "112232", "122132", "122231", "113222",
    "123122", "123221", "223211", "221132", "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211", "212123", "212321",
    "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313", "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121",
    "313121", "211331", "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111", "314111", "221411", "431111", "111224",
    "111422", "121124", "121421", "141122", "141221", "112214", "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
    "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141", "214121", "412121", "111143", "111341", "131141", "114113",
    "114311", "411113", "411311", "113141", "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
];

pub struct Pattern { pub widths: Vec<u32>, pub total_modules: u32 }

pub fn encode(input: &str) -> Result<Pattern, String> {
    if input.is_empty() { return Err("Code128: empty input".into()); }
    let mut values: Vec<u32> = vec![104];
    // the reference iterates code points and reads charCodeAt(0) (the first UTF-16 unit)
    for ch in input.chars() {
        let c = ch.encode_utf16(&mut [0u16; 2])[0] as u32;
        if !(32..=126).contains(&c) { return Err(format!("Code128B cannot encode U+{:x} ('{}')", c, ch)); }
        values.push(c - 32);
    }
    let mut sum = 104u32;
    for (i, v) in values.iter().enumerate().skip(1) { sum += v * i as u32; }
    values.push(sum % 103);
    values.push(106);
    let mut widths = vec![];
    let mut total = 0;
    for v in values { for d in PATTERNS[v as usize].bytes() { let w = (d - b'0') as u32; widths.push(w); total += w; } }
    Ok(Pattern { widths, total_modules: total })
}

/// SVG fragment: black bars scaled to fit width × height (quiet zones included)
pub fn svg(value: &str, width: f64, height: f64) -> Result<String, String> {
    let p = encode(value)?;
    let quiet = 10.0;
    let scale = width / (p.total_modules as f64 + quiet * 2.0);
    let mut x = quiet * scale;
    let mut bars = String::new();
    for (i, w) in p.widths.iter().enumerate() {
        let w = *w as f64 * scale;
        if i % 2 == 0 {
            bars.push_str(&format!("<rect x=\"{}\" y=\"0\" width=\"{}\" height=\"{}\" fill=\"#000\"/>", js_to_fixed(x, 2), js_to_fixed(w, 2), number_to_string(height)));
        }
        x += w;
    }
    let (w, h) = (number_to_string(width), number_to_string(height));
    Ok(format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\" viewBox=\"0 0 {w} {h}\">{bars}</svg>"))
}

/// bar x/width pairs in pt for PDF rendering (quiet zones included)
pub fn rects(value: &str, x0: f64, width: f64) -> Result<Vec<(f64, f64)>, String> {
    let p = encode(value)?;
    let scale = width / (p.total_modules as f64 + 20.0);
    let mut x = x0 + 10.0 * scale;
    let mut out = vec![];
    for (i, w) in p.widths.iter().enumerate() {
        let w = *w as f64 * scale;
        if i % 2 == 0 { out.push((x, w)); }
        x += w;
    }
    Ok(out)
}
