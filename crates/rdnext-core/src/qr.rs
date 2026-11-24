//! QR Code encoder (port of qr.ts): byte mode, error-correction level M, versions 1-10
//! (up to 213 UTF-8 bytes). Integer arithmetic only, so output matches the TypeScript reference.

// [ecCodewordsPerBlock, group1Blocks, group1DataCw, group2Blocks, group2DataCw]
#![allow(clippy::manual_is_multiple_of, clippy::needless_range_loop, clippy::same_item_push)]

const M_TABLE: [[usize; 5]; 10] = [
    [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0], [24, 2, 43, 0, 0],
    [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37], [26, 4, 43, 1, 44],
];
const ALIGN: [&[usize]; 10] = [&[], &[6, 18], &[6, 22], &[6, 26], &[6, 30], &[6, 34], &[6, 22, 38], &[6, 24, 42], &[6, 26, 46], &[6, 28, 50]];

pub const QR_QUIET: usize = 4;

pub type Matrix = Vec<Vec<bool>>;

struct Gf { exp: [u8; 512], log: [u8; 256] }

fn gf() -> Gf {
    let mut g = Gf { exp: [0; 512], log: [0; 256] };
    let mut x: u32 = 1;
    for i in 0..255 {
        g.exp[i] = x as u8;
        g.log[x as usize] = i as u8;
        x <<= 1;
        if x & 0x100 != 0 { x ^= 0x11d; }
    }
    for i in 255..512 { g.exp[i] = g.exp[i - 255]; }
    g
}

fn rs_generator(g: &Gf, deg: usize) -> Vec<u8> {
    let mut poly = vec![1u8];
    for i in 0..deg {
        let mut next = vec![0u8; poly.len() + 1];
        for j in 0..poly.len() {
            next[j] ^= poly[j];
            next[j + 1] ^= g.exp[(g.log[poly[j] as usize] as usize + i) % 255];
        }
        poly = next;
    }
    poly
}

fn rs_remainder(g: &Gf, data: &[u8], deg: usize) -> Vec<u8> {
    let gen = rs_generator(g, deg);
    let mut rem = vec![0u8; deg];
    for &b in data {
        let f = b ^ rem[0];
        rem.remove(0);
        rem.push(0);
        if f != 0 {
            for i in 0..deg { rem[i] ^= g.exp[(g.log[f as usize] as usize + g.log[gen[i + 1] as usize] as usize) % 255]; }
        }
    }
    rem
}

fn bch(value: u32, poly: u32, degree: u32) -> u32 {
    let mut v = value << degree;
    let mut i = 30i32;
    while i >= degree as i32 {
        if (v >> i) & 1 == 1 { v ^= poly << (i as u32 - degree); }
        i -= 1;
    }
    v
}

fn mask_bit(m: usize, r: usize, c: usize) -> bool {
    match m {
        0 => (r + c) % 2 == 0,
        1 => r % 2 == 0,
        2 => c % 3 == 0,
        3 => (r + c) % 3 == 0,
        4 => (r / 2 + c / 3) % 2 == 0,
        5 => (r * c) % 2 + (r * c) % 3 == 0,
        6 => ((r * c) % 2 + (r * c) % 3) % 2 == 0,
        _ => (((r + c) % 2) + ((r * c) % 3)) % 2 == 0,
    }
}

fn penalty(m: &Matrix) -> i64 {
    let n = m.len();
    let mut p = 0i64;
    for pass in 0..2 {
        for a in 0..n {
            let mut run = 1;
            for b in 1..n {
                let (cur, prev) = if pass == 0 { (m[a][b], m[a][b - 1]) } else { (m[b][a], m[b - 1][a]) };
                if cur == prev { run += 1; if run == 5 { p += 3; } else if run > 5 { p += 1; } } else { run = 1; }
            }
        }
    }
    for r in 0..n - 1 { for c in 0..n - 1 {
        let v = m[r][c];
        if v == m[r][c + 1] && v == m[r + 1][c] && v == m[r + 1][c + 1] { p += 3; }
    } }
    let pat1 = [true, false, true, true, true, false, true, false, false, false, false];
    let pat2 = [false, false, false, false, true, false, true, true, true, false, true];
    for pass in 0..2 {
        for a in 0..n { for b in 0..=(n - 11) {
            let (mut f1, mut f2) = (true, true);
            for k in 0..11 {
                let v = if pass == 0 { m[a][b + k] } else { m[b + k][a] };
                if v != pat1[k] { f1 = false; }
                if v != pat2[k] { f2 = false; }
            }
            if f1 { p += 40; }
            if f2 { p += 40; }
        } }
    }
    let dark = m.iter().flatten().filter(|v| **v).count() as i64;
    let total = (n * n) as i64;
    p += 10 * ((dark * 20 - total * 10).abs() / total);
    p
}

/// Encode `text`; `None` when it does not fit (> 213 UTF-8 bytes).
pub fn qr_matrix(text: &str) -> Option<Matrix> {
    let g = gf();
    let bytes = text.as_bytes();
    let mut version = 0;
    for v in 1..=10usize {
        let t = M_TABLE[v - 1];
        let cap = t[1] * t[2] + t[3] * t[4];
        let len_bits = if v < 10 { 8 } else { 16 };
        if (4 + len_bits + bytes.len() * 8).div_ceil(8) <= cap { version = v; break; }
    }
    if version == 0 { return None; }
    let t = M_TABLE[version - 1];
    let data_cw = t[1] * t[2] + t[3] * t[4];

    let mut bits: Vec<u8> = Vec::new();
    let mut put = |val: u32, len: usize| { for i in (0..len).rev() { bits.push(((val >> i) & 1) as u8); } };
    put(0b0100, 4);
    put(bytes.len() as u32, if version < 10 { 8 } else { 16 });
    for &b in bytes { put(b as u32, 8); }
    let rem_bits = data_cw * 8 - bits.len();
    for _ in 0..rem_bits.min(4) { bits.push(0); }
    while bits.len() % 8 != 0 { bits.push(0); }
    let mut data: Vec<u8> = bits.chunks(8).map(|c| c.iter().fold(0u8, |v, b| (v << 1) | b)).collect();
    let mut pad = 0xecu8;
    while data.len() < data_cw { data.push(pad); pad ^= 0xec ^ 0x11; }

    let mut blocks: Vec<Vec<u8>> = Vec::new();
    let mut pos = 0;
    for grp in 0..2 {
        let (count, size) = (t[1 + grp * 2], t[2 + grp * 2]);
        for _ in 0..count { blocks.push(data[pos..pos + size].to_vec()); pos += size; }
    }
    let ecs: Vec<Vec<u8>> = blocks.iter().map(|b| rs_remainder(&g, b, t[0])).collect();
    let mut out: Vec<u8> = Vec::new();
    let max_len = blocks.iter().map(|b| b.len()).max().unwrap_or(0);
    for i in 0..max_len { for b in &blocks { if i < b.len() { out.push(b[i]); } } }
    for i in 0..t[0] { for e in &ecs { out.push(e[i]); } }

    let n = 17 + 4 * version;
    let mut modm = vec![vec![false; n]; n];
    let mut func = vec![vec![false; n]; n];
    let set = |modm: &mut Matrix, func: &mut Matrix, r: usize, c: usize, v: bool| { modm[r][c] = v; func[r][c] = true; };
    let finder = |modm: &mut Matrix, func: &mut Matrix, r0: i32, c0: i32| {
        for dr in -1..=7i32 { for dc in -1..=7i32 {
            let (r, c) = (r0 + dr, c0 + dc);
            if r < 0 || c < 0 || r >= n as i32 || c >= n as i32 { continue; }
            let on = (0..=6).contains(&dr) && (0..=6).contains(&dc) && (dr == 0 || dr == 6 || dc == 0 || dc == 6 || ((2..=4).contains(&dr) && (2..=4).contains(&dc)));
            modm[r as usize][c as usize] = on; func[r as usize][c as usize] = true;
        } }
    };
    finder(&mut modm, &mut func, 0, 0);
    finder(&mut modm, &mut func, 0, n as i32 - 7);
    finder(&mut modm, &mut func, n as i32 - 7, 0);
    for i in 8..n - 8 { set(&mut modm, &mut func, 6, i, i % 2 == 0); set(&mut modm, &mut func, i, 6, i % 2 == 0); }
    let al = ALIGN[version - 1];
    if let Some(&last) = al.last() {
        for &r in al { for &c in al {
            if (r == 6 && c == 6) || (r == 6 && c == last) || (r == last && c == 6) { continue; }
            for dr in -2..=2i32 { for dc in -2..=2i32 {
                set(&mut modm, &mut func, (r as i32 + dr) as usize, (c as i32 + dc) as usize, dr.abs().max(dc.abs()) != 1);
            } }
        } }
    }
    set(&mut modm, &mut func, n - 8, 8, true);
    for i in 0..9 {
        if !func[8][i] { set(&mut modm, &mut func, 8, i, false); }
        if !func[i][8] { set(&mut modm, &mut func, i, 8, false); }
    }
    for i in 0..8 { set(&mut modm, &mut func, 8, n - 1 - i, false); set(&mut modm, &mut func, n - 1 - i, 8, false); }
    set(&mut modm, &mut func, n - 8, 8, true);
    if version >= 7 {
        let info = bch(version as u32, 0x1f25, 12) | ((version as u32) << 12);
        for i in 0..18 {
            let bit = (info >> i) & 1 == 1;
            let (a, b) = (i / 3, i % 3 + n - 11);
            set(&mut modm, &mut func, a, b, bit);
            set(&mut modm, &mut func, b, a, bit);
        }
    }

    let mut dbits: Vec<bool> = Vec::with_capacity(out.len() * 8);
    for cw in &out { for i in (0..8).rev() { dbits.push((cw >> i) & 1 == 1); } }
    let place = |mask: usize| -> Matrix {
        let mut m = modm.clone();
        let mut k = 0;
        let mut right = n as i32 - 1;
        while right >= 1 {
            if right == 6 { right = 5; }
            for v in 0..n {
                for j in 0..2 {
                    let c = (right - j) as usize;
                    let up = ((right + 1) & 2) == 0;
                    let r = if up { n - 1 - v } else { v };
                    if func[r][c] { continue; }
                    let bit = k < dbits.len() && dbits[k];
                    k += 1;
                    m[r][c] = bit != mask_bit(mask, r, c);
                }
            }
            right -= 2;
        }
        let fmt = (bch(mask as u32, 0x537, 10) | ((mask as u32) << 10)) ^ 0x5412;
        let f = |i: usize| (fmt >> i) & 1 == 1;
        for i in 0..=5 { m[i][8] = f(i); }
        m[7][8] = f(6); m[8][8] = f(7); m[8][7] = f(8);
        for i in 9..15 { m[8][14 - i] = f(i); }
        for i in 0..8 { m[8][n - 1 - i] = f(i); }
        for i in 8..15 { m[n - 15 + i][8] = f(i); }
        m[n - 8][8] = true;
        m
    };
    let mut best: Option<Matrix> = None;
    let mut best_p = i64::MAX;
    for mask in 0..8 {
        let m = place(mask);
        let p = penalty(&m);
        if p < best_p { best_p = p; best = Some(m); }
    }
    best
}

/// horizontal runs of dark modules as (row, col, length)
pub fn qr_runs(m: &Matrix) -> Vec<(usize, usize, usize)> {
    let mut runs = Vec::new();
    for (r, row) in m.iter().enumerate() {
        let mut c = 0;
        while c < row.len() {
            if !row[c] { c += 1; continue; }
            let s = c;
            while c < row.len() && row[c] { c += 1; }
            runs.push((r, s, c - s));
        }
    }
    runs
}

/// QR as an inline SVG of `side` pt including the quiet zone
pub fn qr_svg(text: &str, side: f64) -> Option<String> {
    let m = qr_matrix(text)?;
    let n = m.len();
    let d: String = qr_runs(&m).iter().map(|(r, c, l)| format!("M{c} {r}h{l}v1h-{l}z")).collect();
    let vb = n + 2 * QR_QUIET;
    let s = crate::value::number_to_string(side);
    Some(format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{s}\" height=\"{s}\" viewBox=\"-{q} -{q} {vb} {vb}\" shape-rendering=\"crispEdges\"><path d=\"{d}\" fill=\"#000\"/></svg>", q = QR_QUIET))
}
