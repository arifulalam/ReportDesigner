//! Culture: locale-aware numbers and dates, currency symbols and time zones. Mirrors `culture.ts`; both read the same
//! `culture.data.json`, so the two engines print identical text and no platform ICU/time-zone database is involved.
use crate::dates;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::OnceLock;

const CULTURE_JSON: &str = include_str!("../data/culture.data.json");

#[derive(Clone, Debug, Default)]
pub struct Culture { pub locale: Option<String>, pub currency: Option<String>, pub time_zone: Option<String> }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocaleData {
    pub group: String, pub decimal: String, pub indian: bool, pub digits: String, pub currency_suffix: bool,
    pub months: Vec<String>, pub months_short: Vec<String>, pub days: Vec<String>, pub days_short: Vec<String>,
    pub am: String, pub pm: String,
}

#[derive(Deserialize)]
struct Zone { offset: i64, rule: String }

#[derive(Deserialize)]
struct Data { locales: HashMap<String, LocaleData>, currencies: HashMap<String, String>, zones: HashMap<String, Zone> }

fn data() -> &'static (Data, ()) {
    static D: OnceLock<(Data, ())> = OnceLock::new();
    D.get_or_init(|| (serde_json::from_str(CULTURE_JSON).expect("culture.data.json is valid"), ()))
}

fn zones() -> &'static HashMap<String, (i64, String)> {
    static Z: OnceLock<HashMap<String, (i64, String)>> = OnceLock::new();
    Z.get_or_init(|| data().0.zones.iter().map(|(k, v)| (k.to_lowercase(), (v.offset, v.rule.clone()))).collect())
}

/// "bn-BD" -> bn, "en-IN" -> en-in, "en-US" -> en; unknown -> en
pub fn locale_data(locale: Option<&str>) -> &'static LocaleData {
    let l = locale.unwrap_or("en").to_lowercase().replacen('_', "-", 1);
    let d = &data().0.locales;
    d.get(&l).or_else(|| d.get(l.split('-').next().unwrap_or("en"))).unwrap_or_else(|| &d["en"])
}

/// "BDT" -> the currency sign; anything else is returned unchanged
pub fn currency_symbol(code: &str) -> String {
    data().0.currencies.get(code).cloned().unwrap_or_else(|| code.to_string())
}

/// Insert the locale's group separator: thousands, or lakh/crore (3 then 2 digits) for Indian locales.
pub fn group_digits(int: &str, ld: &LocaleData) -> String {
    if int.is_empty() || !int.bytes().all(|b| b.is_ascii_digit()) { return int.to_string(); }
    let n = int.len();
    if ld.indian {
        if n <= 3 { return int.to_string(); }
        let mut head = &int[..n - 3];
        let mut parts: Vec<&str> = Vec::new();
        while head.len() > 2 { parts.push(&head[head.len() - 2..]); head = &head[..head.len() - 2]; }
        if !head.is_empty() { parts.push(head); }
        parts.reverse();
        return format!("{}{}{}", parts.join(&ld.group), ld.group, &int[n - 3..]);
    }
    let mut o = String::new();
    for (i, c) in int.chars().enumerate() { if i > 0 && (n - i).is_multiple_of(3) { o.push_str(&ld.group); } o.push(c); }
    o
}

/// ASCII digits -> the locale's own digits (Bangla, Devanagari); other locales are unchanged
pub fn native_digits(s: &str, ld: &LocaleData) -> String {
    if ld.digits.is_empty() { return s.to_string(); }
    let d: Vec<char> = ld.digits.chars().collect();
    s.chars().map(|c| if c.is_ascii_digit() { d[(c as u8 - b'0') as usize] } else { c }).collect()
}

// ---- time zones -------------------------------------------------------------------------------------------

const MIN: i64 = 60_000;
const DAY_MS: i64 = 86_400_000;

/// day of month of the nth Sunday (nth > 0) or the last Sunday (nth <= 0) of `month0` (0 = January)
fn day_of_month(year: i64, month0: i64, nth: i64) -> i64 {
    let first_day = dates::days_from_civil(year, month0 + 1, 1);
    let first = (first_day + 4).rem_euclid(7);   // 0 = Sunday
    let first_sunday = 1 + (7 - first) % 7;
    if nth > 0 { return first_sunday + 7 * (nth - 1); }
    let dim = dates::days_from_civil(year + (month0 + 1) / 12, (month0 + 1) % 12 + 1, 1) - first_day;
    first_sunday + 7 * ((dim - first_sunday) / 7)
}
fn at(year: i64, month0: i64, nth: i64, minutes: i64) -> i64 {
    (dates::days_from_civil(year, month0 + 1, day_of_month(year, month0, nth))) * DAY_MS + minutes * MIN
}

fn is_dst(rule: &str, std: i64, utc_ms: i64) -> bool {
    let y = dates::parts((utc_ms + std * MIN) as f64).map_or(1970, |p| p.year);
    match rule {
        "us" => utc_ms >= at(y, 2, 2, 120 - std) && utc_ms < at(y, 10, 1, 120 - (std + 60)),
        "eu" => utc_ms >= at(y, 2, -1, 60) && utc_ms < at(y, 9, -1, 60),
        "au" => utc_ms >= at(y, 9, 1, 120 - std) || utc_ms < at(y, 3, 1, 120 - std),
        "nz" => utc_ms >= at(y, 8, -1, 120 - std) || utc_ms < at(y, 3, 1, 120 - std),
        _ => false,
    }
}

/// UTC offset in minutes of an IANA name from the built-in table or a fixed offset ("+06:00", "UTC+5:30"); None if unknown
pub fn zone_offset(zone: &str, utc_ms: f64) -> Option<i64> {
    let z = zone.trim();
    let lz = z.to_lowercase();
    if lz == "utc" || lz == "gmt" || lz == "z" { return Some(0); }
    if let Some(off) = fixed_offset(&lz) { return off; }
    let (off, rule) = zones().get(&lz)?;
    Some(off + if !rule.is_empty() && is_dst(rule, *off, utc_ms as i64) { 60 } else { 0 })
}

/// `^(?:utc|gmt)?([+-])(\d{1,2})(?::?(\d{2}))?$`; Some(None) = matched but out of range, None = not an offset
fn fixed_offset(z: &str) -> Option<Option<i64>> {
    let s = z.strip_prefix("utc").or_else(|| z.strip_prefix("gmt")).unwrap_or(z);
    let b = s.as_bytes();
    let sign = match b.first()? { b'+' => 1, b'-' => -1, _ => return None };
    let rest = &s[1..];
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    // the regex backtracks: "0530" is hour "05" + minutes "30", "530" is hour "5" + minutes "30", "5" and "05" are hours only
    let r = rest.as_bytes();
    let (h, mi): (&str, Option<&str>) = match (digits, r.len()) {
        (1, 1) | (2, 2) => (rest, None),
        (4, 4) => (&rest[..2], Some(&rest[2..])),
        (3, 3) => (&rest[..1], Some(&rest[1..])),
        (1, _) if r.get(1) == Some(&b':') && r.len() == 4 && r[2..].iter().all(u8::is_ascii_digit) => (&rest[..1], Some(&rest[2..])),
        (2, _) if r.get(2) == Some(&b':') && r.len() == 5 && r[3..].iter().all(u8::is_ascii_digit) => (&rest[..2], Some(&rest[3..])),
        _ => return None,
    };
    let (h, mi): (i64, i64) = (h.parse().ok()?, mi.map_or(0, |m| m.parse().unwrap_or(0)));
    if h > 23 || mi > 59 { return Some(None); }
    Some(Some(sign * (h * 60 + mi)))
}

#[cfg(test)]
mod sync {
    #[test]
    fn bundled_culture_data_matches_typescript_source() {
        let src = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/core/src/culture.data.json");
        if let Ok(ts) = std::fs::read_to_string(src) {
            assert_eq!(ts.replace("\r\n", "\n"), super::CULTURE_JSON.replace("\r\n", "\n"),
                "crates/rdnext-core/data/culture.data.json is out of date: run `npm run sync:manifest`");
        }
    }
}
