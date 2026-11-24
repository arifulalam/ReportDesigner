//! Minimal ZIP writer (stored or deflated entries, fixed timestamp so output is reproducible) for OOXML packages.
use miniz_oxide::deflate::compress_to_vec;

struct Entry { name: String, crc: u32, csize: u32, usize: u32, offset: u32, method: u16 }

#[derive(Default)]
pub struct ZipWriter { buf: Vec<u8>, entries: Vec<Entry> }

const fn crc_table() -> [u32; 256] {
    let mut t = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 { c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 }; k += 1; }
        t[i] = c; i += 1;
    }
    t
}
static CRC: [u32; 256] = crc_table();
pub fn crc32(data: &[u8]) -> u32 {
    let mut c = 0xFFFF_FFFFu32;
    for &b in data { c = CRC[((c ^ b as u32) & 0xFF) as usize] ^ (c >> 8); }
    !c
}

const DOS_TIME: u16 = 0;
const DOS_DATE: u16 = (1 << 5) | 1; // 1980-01-01

impl ZipWriter {
    pub fn new() -> Self { Self::default() }

    pub fn add(&mut self, name: &str, data: &[u8]) {
        let crc = crc32(data);
        let deflated = compress_to_vec(data, 6);
        let (method, body): (u16, &[u8]) = if deflated.len() < data.len() { (8, &deflated) } else { (0, data) };
        let offset = self.buf.len() as u32;
        let b = &mut self.buf;
        b.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        b.extend_from_slice(&20u16.to_le_bytes());      // version needed
        b.extend_from_slice(&0u16.to_le_bytes());       // flags
        b.extend_from_slice(&method.to_le_bytes());
        b.extend_from_slice(&DOS_TIME.to_le_bytes());
        b.extend_from_slice(&DOS_DATE.to_le_bytes());
        b.extend_from_slice(&crc.to_le_bytes());
        b.extend_from_slice(&(body.len() as u32).to_le_bytes());
        b.extend_from_slice(&(data.len() as u32).to_le_bytes());
        b.extend_from_slice(&(name.len() as u16).to_le_bytes());
        b.extend_from_slice(&0u16.to_le_bytes());       // extra
        b.extend_from_slice(name.as_bytes());
        b.extend_from_slice(body);
        self.entries.push(Entry { name: name.to_string(), crc, csize: body.len() as u32, usize: data.len() as u32, offset, method });
    }

    pub fn finish(mut self) -> Vec<u8> {
        let start = self.buf.len() as u32;
        let b = &mut self.buf;
        for e in &self.entries {
            b.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
            b.extend_from_slice(&20u16.to_le_bytes());  // version made by
            b.extend_from_slice(&20u16.to_le_bytes());  // version needed
            b.extend_from_slice(&0u16.to_le_bytes());
            b.extend_from_slice(&e.method.to_le_bytes());
            b.extend_from_slice(&DOS_TIME.to_le_bytes());
            b.extend_from_slice(&DOS_DATE.to_le_bytes());
            b.extend_from_slice(&e.crc.to_le_bytes());
            b.extend_from_slice(&e.csize.to_le_bytes());
            b.extend_from_slice(&e.usize.to_le_bytes());
            b.extend_from_slice(&(e.name.len() as u16).to_le_bytes());
            b.extend_from_slice(&0u16.to_le_bytes());   // extra
            b.extend_from_slice(&0u16.to_le_bytes());   // comment
            b.extend_from_slice(&0u16.to_le_bytes());   // disk
            b.extend_from_slice(&0u16.to_le_bytes());   // internal attrs
            b.extend_from_slice(&0u32.to_le_bytes());   // external attrs
            b.extend_from_slice(&e.offset.to_le_bytes());
            b.extend_from_slice(e.name.as_bytes());
        }
        let size = b.len() as u32 - start;
        b.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
        b.extend_from_slice(&0u16.to_le_bytes());
        b.extend_from_slice(&0u16.to_le_bytes());
        b.extend_from_slice(&(self.entries.len() as u16).to_le_bytes());
        b.extend_from_slice(&(self.entries.len() as u16).to_le_bytes());
        b.extend_from_slice(&size.to_le_bytes());
        b.extend_from_slice(&start.to_le_bytes());
        b.extend_from_slice(&0u16.to_le_bytes());
        self.buf
    }
}

/// Escape text for XML content/attributes and drop characters XML 1.0 cannot carry.
pub fn xml_escape(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => o.push_str("&amp;"), '<' => o.push_str("&lt;"), '>' => o.push_str("&gt;"), '"' => o.push_str("&quot;"),
            '\t' | '\n' | '\r' => o.push(c),
            c if (c as u32) < 0x20 || c as u32 == 0xFFFE || c as u32 == 0xFFFF || (0xD800..0xE000).contains(&(c as u32)) => {}
            c => o.push(c),
        }
    }
    o
}
