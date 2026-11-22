//! Timezone-naive UTC date arithmetic with ECMAScript Date semantics (time values in ms, NaN = invalid).
use crate::value::js_trim;

pub const MAX_MS: f64 = 8.64e15;
const DAY: f64 = 86_400_000.0;

pub fn time_clip(t: f64) -> f64 {
    if !t.is_finite() || t.abs() > MAX_MS { f64::NAN } else { t.trunc() + 0.0 }
}

pub fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

pub fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

#[derive(Clone, Copy, Debug)]
pub struct Parts { pub year: i64, pub month: i64, pub day: i64, pub hour: i64, pub minute: i64, pub second: i64, pub ms: i64 }

pub fn parts(t: f64) -> Option<Parts> {
    if t.is_nan() { return None; }
    let day = (t / DAY).floor();
    let tod = (t - day * DAY) as i64;
    let (year, month, d) = civil_from_days(day as i64);
    Some(Parts { year, month, day: d, hour: tod / 3_600_000, minute: tod / 60_000 % 60, second: tod / 1000 % 60, ms: tod % 1000 })
}

/// ISO-8601 with ECMAScript toISOString year rules (caller guarantees a valid time).
pub fn iso_string(t: f64) -> String {
    let p = parts(t).unwrap();
    let year = if (0..=9999).contains(&p.year) { format!("{:04}", p.year) } else { format!("{}{:06}", if p.year < 0 { '-' } else { '+' }, p.year.abs()) };
    format!("{}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z", year, p.month, p.day, p.hour, p.minute, p.second, p.ms)
}

fn is_leap(y: i64) -> bool { (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 }

fn digits(b: &[u8], pos: &mut usize, n: usize) -> Option<i64> {
    if *pos + n > b.len() { return None; }
    let mut v = 0i64;
    for i in 0..n { let c = b[*pos + i]; if !c.is_ascii_digit() { return None; } v = v * 10 + (c - b'0') as i64; }
    *pos += n;
    Some(v)
}

/// Strict ISO-8601 (see the date contract in the TypeScript reference). No offset means UTC.
pub fn parse_iso(s: &str) -> f64 {
    let b = js_trim(s).as_bytes();
    let mut p = 0usize;
    let Some(y) = digits(b, &mut p, 4) else { return f64::NAN };
    let (mut mo, mut d) = (1i64, 1i64);
    if p < b.len() && b[p] == b'-' {
        p += 1;
        let Some(m) = digits(b, &mut p, 2) else { return f64::NAN };
        mo = m;
        if p < b.len() && b[p] == b'-' {
            p += 1;
            let Some(dd) = digits(b, &mut p, 2) else { return f64::NAN };
            d = dd;
        }
    }
    let (mut hh, mut mi, mut ss, mut ms) = (0i64, 0i64, 0i64, 0i64);
    let mut offset_min: i64 = 0;
    if p < b.len() {
        if b[p] != b'T' && b[p] != b' ' { return f64::NAN; }
        p += 1;
        let Some(h) = digits(b, &mut p, 2) else { return f64::NAN };
        if p >= b.len() || b[p] != b':' { return f64::NAN; }
        p += 1;
        let Some(m) = digits(b, &mut p, 2) else { return f64::NAN };
        hh = h; mi = m;
        if p < b.len() && b[p] == b':' {
            p += 1;
            let Some(s2) = digits(b, &mut p, 2) else { return f64::NAN };
            ss = s2;
            if p < b.len() && b[p] == b'.' {
                p += 1;
                let st = p;
                while p < b.len() && b[p].is_ascii_digit() { p += 1; }
                let n = p - st;
                if n == 0 || n > 9 { return f64::NAN; }
                let mut f = String::from_utf8_lossy(&b[st..p]).to_string();
                while f.len() < 3 { f.push('0'); }
                ms = f[..3].parse().unwrap();
            }
        }
        if p < b.len() {
            if b[p] == b'Z' { p += 1; }
            else if b[p] == b'+' || b[p] == b'-' {
                let sign = if b[p] == b'-' { -1 } else { 1 };
                p += 1;
                let Some(oh) = digits(b, &mut p, 2) else { return f64::NAN };
                if p >= b.len() || b[p] != b':' { return f64::NAN; }
                p += 1;
                let Some(om) = digits(b, &mut p, 2) else { return f64::NAN };
                if oh > 23 || om > 59 { return f64::NAN; }
                offset_min = sign * (oh * 60 + om);
            } else { return f64::NAN; }
        }
        if p != b.len() { return f64::NAN; }
    }
    if !(1..=12).contains(&mo) || d < 1 || hh > 23 || mi > 59 || ss > 59 { return f64::NAN; }
    let dim = [31, if is_leap(y) { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][(mo - 1) as usize];
    if d > dim { return f64::NAN; }
    let days = days_from_civil(y, mo, d) as f64;
    let t = days * DAY + (hh * 3_600_000 + mi * 60_000 + ss * 1000 + ms) as f64 - offset_min as f64 * 60_000.0;
    time_clip(t)
}

/// MakeDay: all components already integral; returns day number or NaN.
fn make_day(year: f64, month: f64, date: f64) -> f64 {
    if !year.is_finite() || !month.is_finite() || !date.is_finite() { return f64::NAN; }
    if year.abs() > 1e6 || month.abs() > 1e7 { return f64::NAN; }
    let ym = year + (month / 12.0).floor();
    let mn = month.rem_euclid(12.0);
    days_from_civil(ym as i64, mn as i64 + 1, 1) as f64 + date - 1.0
}

/// DateAdd(unit, n, date) with the exact setUTC* semantics of the reference (components truncate).
pub fn date_add(unit: &str, n: f64, t: f64) -> f64 {
    let Some(p) = parts(t) else { return f64::NAN };
    let day_ms = (t / DAY).floor() * DAY;
    let tod = t - day_ms;
    let tr = |x: f64| if x.is_finite() { x.trunc() } else { f64::NAN };
    let u = unit;
    if u.starts_with('d') {
        let dt = tr(p.day as f64 + n);
        time_clip(make_day(p.year as f64, (p.month - 1) as f64, dt) * DAY + tod)
    } else if u.starts_with('m') && !u.starts_with("mi") {
        let m = tr((p.month - 1) as f64 + n);
        time_clip(make_day(p.year as f64, m, p.day as f64) * DAY + tod)
    } else if u.starts_with('y') {
        let y = tr(p.year as f64 + n);
        time_clip(make_day(y, (p.month - 1) as f64, p.day as f64) * DAY + tod)
    } else if u.starts_with('h') {
        let h = tr(p.hour as f64 + n);
        time_clip(day_ms + h * 3_600_000.0 + (p.minute * 60_000 + p.second * 1000 + p.ms) as f64)
    } else if u.starts_with("mi") {
        let m = tr(p.minute as f64 + n);
        time_clip(day_ms + (p.hour * 3_600_000) as f64 + m * 60_000.0 + (p.second * 1000 + p.ms) as f64)
    } else {
        t
    }
}
