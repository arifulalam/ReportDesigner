//! Image sniffing for PDF embedding (port of image.ts). No decoding: JPEG passes through as
//! DCTDecode; non-interlaced PNG without alpha passes through as FlateDecode + PNG predictor.

pub struct PdfImage {
    pub png: bool,
    pub width: u32,
    pub height: u32,
    pub color_space: String,
    pub bpc: u32,
    pub colors: u32,
    pub data: Vec<u8>,
    /// PNG predictor applies to `data` (pass-through); false for re-encoded pixels
    pub predictor: bool,
    /// zlib stream of 8-bit alpha, one byte per pixel
    pub smask: Option<Vec<u8>>,
}

fn b64decode(s: &str) -> Option<Vec<u8>> {
    let clean: Vec<u8> = s.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    let mut body: &[u8] = &clean;
    while body.last() == Some(&b'=') { body = &body[..body.len() - 1]; }
    if body.len() % 4 == 1 { return None; }
    let mut out = Vec::with_capacity(body.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for &c in body {
        let v = match c { b'A'..=b'Z' => c - b'A', b'a'..=b'z' => c - b'a' + 26, b'0'..=b'9' => c - b'0' + 52, b'+' => 62, b'/' => 63, _ => return None } as u32;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 { bits -= 8; out.push((acc >> bits) as u8); acc &= (1 << bits) - 1; }
    }
    Some(out)
}

pub fn image_bytes(source: &str) -> Option<Vec<u8>> {
    let s = source.trim_matches(crate::value::is_js_ws);
    if let Some(rest) = s.strip_prefix("data:") {
        let i = rest.find(',')?;
        let head = rest[..i].trim_end_matches(crate::value::is_js_ws).to_ascii_lowercase();
        if !head.ends_with(";base64") { return None; }
        b64decode(&rest[i + 1..])
    } else {
        if s.len() < 16 || !s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '=') || crate::value::is_js_ws(c)) { return None; }
        b64decode(s)
    }
}

fn u32be(b: &[u8], i: usize) -> u32 { u32::from_be_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]) }

/// zlib stream made of stored blocks (no compression)
pub fn zlib_stored(data: &[u8]) -> Vec<u8> {
    let blocks = data.len().div_ceil(65535).max(1);
    let mut out = Vec::with_capacity(2 + data.len() + blocks * 5 + 4);
    out.extend_from_slice(&[0x78, 0x01]);
    for b in 0..blocks {
        let chunk = &data[(b * 65535).min(data.len())..((b + 1) * 65535).min(data.len())];
        let n = chunk.len() as u16;
        out.push(if b == blocks - 1 { 1 } else { 0 });
        out.extend_from_slice(&n.to_le_bytes());
        out.extend_from_slice(&(!n).to_le_bytes());
        out.extend_from_slice(chunk);
    }
    let (mut a, mut bs) = (1u32, 0u32);
    for &v in data { a = (a + v as u32) % 65521; bs = (bs + a) % 65521; }
    out.extend_from_slice(&((bs << 16) | a).to_be_bytes());
    out
}

fn unfilter(raw: &[u8], w: usize, h: usize, bpp: usize) -> Option<Vec<u8>> {
    let stride = w * bpp;
    let mut out = vec![0u8; stride * h];
    for y in 0..h {
        let ft = raw[y * (stride + 1)];
        let row = &raw[y * (stride + 1) + 1..(y + 1) * (stride + 1)];
        for x in 0..stride {
            let a = if x >= bpp { out[y * stride + x - bpp] as i32 } else { 0 };
            let b = if y > 0 { out[(y - 1) * stride + x] as i32 } else { 0 };
            let c = if x >= bpp && y > 0 { out[(y - 1) * stride + x - bpp] as i32 } else { 0 };
            let mut v = row[x] as i32;
            match ft {
                0 => {}
                1 => v += a,
                2 => v += b,
                3 => v += (a + b) >> 1,
                4 => { let p = a + b - c; let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs()); v += if pa <= pb && pa <= pc { a } else if pb <= pc { b } else { c }; }
                _ => return None,
            }
            out[y * stride + x] = (v & 255) as u8;
        }
    }
    Some(out)
}

fn parse_png(b: &[u8]) -> Option<PdfImage> {
    let mut pos = 8usize;
    let (mut w, mut h, mut depth, mut ct, mut interlace) = (0u32, 0u32, 0u32, -1i32, 1u8);
    let mut idat: Vec<u8> = Vec::new();
    let mut have_idat = false;
    let mut plte: Option<&[u8]> = None;
    let mut seen_end = false;
    while pos + 8 <= b.len() {
        let len = u32be(b, pos) as usize;
        let ty = &b[pos + 4..pos + 8];
        if pos + 8 + len > b.len() { return None; }
        let body = &b[pos + 8..pos + 8 + len];
        match ty {
            b"IHDR" => { if body.len() < 13 { return None; } w = u32be(body, 0); h = u32be(body, 4); depth = body[8] as u32; ct = body[9] as i32; interlace = body[12]; }
            b"PLTE" => plte = Some(body),
            b"IDAT" => { idat.extend_from_slice(body); have_idat = true; }
            b"IEND" => { seen_end = true; break; }
            _ => {}
        }
        pos += 12 + len;
    }
    if !seen_end || w == 0 || h == 0 || interlace != 0 || !have_idat { return None; }
    if (ct == 4 || ct == 6) && depth == 8 {
        let bpp = if ct == 4 { 2usize } else { 4 };
        let (wu, hu) = (w as usize, h as usize);
        let raw = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(&idat, hu * (1 + wu * bpp) + 1).ok()?;
        if raw.len() != hu * (1 + wu * bpp) { return None; }
        let px = unfilter(&raw, wu, hu, bpp)?;
        let cc = bpp - 1;
        let mut color = Vec::with_capacity(wu * hu * cc);
        let mut alpha = Vec::with_capacity(wu * hu);
        for i in 0..wu * hu { color.extend_from_slice(&px[i * bpp..i * bpp + cc]); alpha.push(px[i * bpp + cc]); }
        return Some(PdfImage { png: true, width: w, height: h, color_space: if cc == 1 { "/DeviceGray" } else { "/DeviceRGB" }.to_string(), bpc: 8, colors: cc as u32,
            data: zlib_stored(&color), predictor: false, smask: Some(zlib_stored(&alpha)) });
    }
    let (colors, color_space) = if ct == 0 && [1, 2, 4, 8, 16].contains(&depth) { (1, "/DeviceGray".to_string()) }
    else if ct == 2 && (depth == 8 || depth == 16) { (3, "/DeviceRGB".to_string()) }
    else if ct == 3 && [1, 2, 4, 8].contains(&depth) && plte.is_some_and(|p| !p.is_empty() && p.len() % 3 == 0) {
        let p = plte.unwrap();
        let hex: String = p.iter().map(|v| format!("{v:02x}")).collect();
        (1, format!("[/Indexed /DeviceRGB {} <{hex}>]", p.len() / 3 - 1))
    } else { return None };
    Some(PdfImage { png: true, width: w, height: h, color_space, bpc: depth, colors, data: idat, predictor: true, smask: None })
}

fn parse_jpeg(b: &[u8]) -> Option<PdfImage> {
    let mut i = 2usize;
    while i + 4 <= b.len() {
        if b[i] != 0xff { i += 1; continue; }
        let m = b[i + 1];
        if m == 0xff { i += 1; continue; }
        if m == 0xd8 || m == 0x01 || (0xd0..=0xd7).contains(&m) { i += 2; continue; }
        let len = ((b[i + 2] as usize) << 8) | b[i + 3] as usize;
        if matches!(m, 0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf) {
            if i + 10 > b.len() { return None; }
            let bpc = b[i + 4];
            let h = ((b[i + 5] as u32) << 8) | b[i + 6] as u32;
            let w = ((b[i + 7] as u32) << 8) | b[i + 8] as u32;
            let comps = b[i + 9] as u32;
            if bpc != 8 || w == 0 || h == 0 || (comps != 1 && comps != 3) { return None; }
            return Some(PdfImage { png: false, width: w, height: h, color_space: if comps == 1 { "/DeviceGray" } else { "/DeviceRGB" }.to_string(), bpc: 8, colors: comps, data: b.to_vec(), predictor: false, smask: None });
        }
        i += 2 + len;
    }
    None
}

/// parse a data URI / base64 image source; `None` when unsupported
pub fn parse_image(source: &str) -> Option<PdfImage> {
    let b = image_bytes(source)?;
    if b.len() < 12 { return None; }
    if b[..4] == [0x89, 0x50, 0x4e, 0x47] { return parse_png(&b); }
    if b[0] == 0xff && b[1] == 0xd8 { return parse_jpeg(&b); }
    None
}
