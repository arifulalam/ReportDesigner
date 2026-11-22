//! Dynamic value with JavaScript-compatible conversions (the expression language contract).
use indexmap::IndexMap;
use std::sync::Arc;

pub type Map = IndexMap<String, Value>;

#[derive(Clone, Debug)]
pub enum Value {
    Undefined,
    Null,
    Bool(bool),
    Num(f64),
    Str(Arc<str>),
    /// milliseconds since the epoch (UTC); NaN = Invalid Date
    Date(f64),
    Array(Arc<Vec<Value>>),
    Object(Arc<Map>),
}

impl Value {
    pub fn str(s: &str) -> Value { Value::Str(Arc::from(s)) }
    pub fn is_nullish(&self) -> bool { matches!(self, Value::Undefined | Value::Null) }

    pub fn from_json(j: &serde_json::Value) -> Value {
        use serde_json::Value as J;
        match j {
            J::Null => Value::Null,
            J::Bool(b) => Value::Bool(*b),
            J::Number(n) => Value::Num(n.as_f64().unwrap_or(f64::NAN)),
            J::String(s) => Value::str(s),
            J::Array(a) => Value::Array(Arc::new(a.iter().map(Value::from_json).collect())),
            J::Object(o) => Value::Object(Arc::new(o.iter().map(|(k, v)| (k.clone(), Value::from_json(v))).collect())),
        }
    }

    /// JS truthiness as used by this evaluator: only false/null/undefined/0/-0/'' are falsy (NaN is truthy).
    pub fn truthy(&self) -> bool {
        match self {
            Value::Undefined | Value::Null => false,
            Value::Bool(b) => *b,
            Value::Num(n) => *n != 0.0,
            Value::Str(s) => !s.is_empty(),
            _ => true,
        }
    }

    /// plain JavaScript truthiness (NaN is falsy here, unlike `truthy()` used by the expression evaluator)
    pub fn js_truthy(&self) -> bool {
        match self { Value::Num(n) => *n != 0.0 && !n.is_nan(), o => o.truthy() }
    }

    /// JS `Number(v)`
    pub fn to_number(&self) -> f64 {
        match self {
            Value::Undefined => f64::NAN,
            Value::Null => 0.0,
            Value::Bool(b) => *b as u8 as f64,
            Value::Num(n) => *n,
            Value::Str(s) => str_to_number(s),
            Value::Date(t) => *t,
            Value::Array(_) => str_to_number(&self.to_js_string()),
            Value::Object(_) => f64::NAN,
        }
    }

    /// The `str()` contract: JS String(), except a Date is always ISO-8601 UTC (or "Invalid Date").
    pub fn to_js_string(&self) -> String {
        match self {
            Value::Undefined => "undefined".into(),
            Value::Null => "null".into(),
            Value::Bool(b) => b.to_string(),
            Value::Num(n) => number_to_string(*n),
            Value::Str(s) => s.to_string(),
            Value::Date(t) => if t.is_nan() { "Invalid Date".into() } else { crate::dates::iso_string(*t) },
            Value::Array(a) => a.iter().map(|v| if v.is_nullish() { String::new() } else { v.to_js_string() }).collect::<Vec<_>>().join(","),
            Value::Object(_) => "[object Object]".into(),
        }
    }

    /// Strict equality (===). Arrays/objects compare by identity; Dates are distinct objects.
    pub fn strict_eq(&self, o: &Value) -> bool {
        match (self, o) {
            (Value::Undefined, Value::Undefined) | (Value::Null, Value::Null) => true,
            (Value::Bool(a), Value::Bool(b)) => a == b,
            (Value::Num(a), Value::Num(b)) => a == b,
            (Value::Str(a), Value::Str(b)) => a == b,
            (Value::Array(a), Value::Array(b)) => Arc::ptr_eq(a, b),
            (Value::Object(a), Value::Object(b)) => Arc::ptr_eq(a, b),
            _ => false,
        }
    }
}

pub fn is_js_ws(c: char) -> bool {
    matches!(c, '\u{9}'..='\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}
pub fn js_trim(s: &str) -> &str { s.trim_matches(is_js_ws) }

/// ECMAScript Number::toString(10)
pub fn number_to_string(x: f64) -> String {
    if x.is_nan() { return "NaN".into(); }
    if x == 0.0 { return "0".into(); }
    if x.is_infinite() { return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() }; }
    let a = x.abs();
    let s = format!("{:e}", a);
    let (mant, exp) = s.split_once('e').unwrap();
    let exp: i32 = exp.parse().unwrap();
    let digits: String = mant.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exp + 1;
    let body = if k <= n && n <= 21 {
        format!("{}{}", digits, "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{}", "0".repeat((-n) as usize), digits)
    } else {
        let e = n - 1;
        let m = if k == 1 { digits.clone() } else { format!("{}.{}", &digits[..1], &digits[1..]) };
        format!("{}e{}{}", m, if e < 0 { '-' } else { '+' }, e.abs())
    };
    if x < 0.0 { format!("-{}", body) } else { body }
}

/// JS `Number("...")`
pub fn str_to_number(s: &str) -> f64 {
    let t = js_trim(s);
    if t.is_empty() { return 0.0; }
    let b = t.as_bytes();
    if b.len() > 2 && b[0] == b'0' {
        let radix = match b[1] { b'x' | b'X' => 16, b'o' | b'O' => 8, b'b' | b'B' => 2, _ => 0 };
        if radix != 0 {
            let mut v = 0f64;
            for c in t[2..].chars() {
                match c.to_digit(radix) { Some(d) => v = v * radix as f64 + d as f64, None => return f64::NAN }
            }
            return v;
        }
    }
    let (sign, rest) = match b[0] { b'+' => (1.0, &t[1..]), b'-' => (-1.0, &t[1..]), _ => (1.0, t) };
    if rest == "Infinity" { return sign * f64::INFINITY; }
    // StrDecimalLiteral: digits [. digits] [e[+-]digits], at least one mantissa digit
    let r = rest.as_bytes();
    let mut i = 0;
    let mut nd = 0;
    while i < r.len() && r[i].is_ascii_digit() { i += 1; nd += 1; }
    if i < r.len() && r[i] == b'.' { i += 1; while i < r.len() && r[i].is_ascii_digit() { i += 1; nd += 1; } }
    if nd == 0 { return f64::NAN; }
    if i < r.len() && (r[i] == b'e' || r[i] == b'E') {
        i += 1;
        if i < r.len() && (r[i] == b'+' || r[i] == b'-') { i += 1; }
        let st = i;
        while i < r.len() && r[i].is_ascii_digit() { i += 1; }
        if i == st { return f64::NAN; }
    }
    if i != r.len() { return f64::NAN; }
    sign * normalize(rest).parse::<f64>().unwrap_or(f64::NAN)
}

// Rust's parser wants a digit on at least one side of '.', which the grammar check already ensured.
fn normalize(s: &str) -> String { s.to_string() }

/// JS Number.prototype.toFixed for |x| < 1e21 (exact decimal expansion, ties round up).
pub fn to_fixed(x: f64, dec: usize) -> String {
    // x >= 0 and finite here
    if x != 0.0 {
        let bits = x.to_bits();
        let exp_bits = ((bits >> 52) & 0x7ff) as i32;
        let frac = bits & ((1u64 << 52) - 1);
        let (m, mut e) = if exp_bits == 0 { (frac, -1074) } else { (frac | (1u64 << 52), exp_bits - 1075) };
        let tz = m.trailing_zeros() as i32;
        e += tz;
        if e == -(dec as i32 + 1) {
            // exact tie: digits at precision dec+1 are exact and end in 5; round half up
            let s = format!("{:.*}", dec + 1, x);
            let mut d: Vec<u8> = s.as_bytes()[..s.len() - 1].to_vec();
            let mut i = d.len();
            loop {
                if i == 0 { d.insert(0, b'1'); break; }
                i -= 1;
                if d[i] == b'.' { continue; }
                if d[i] == b'9' { d[i] = b'0'; } else { d[i] += 1; break; }
            }
            let mut out = String::from_utf8(d).unwrap();
            if out.ends_with('.') { out.pop(); }
            return out;
        }
    }
    format!("{:.*}", dec, x)
}

/// JS `x.toFixed(d)` for any finite or non-finite x (d in 0..=100)
pub fn js_to_fixed(x: f64, d: usize) -> String {
    if x.is_nan() { return "NaN".into(); }
    if x.abs() >= 1e21 || x.is_infinite() { return number_to_string(x); }
    if x < 0.0 { format!("-{}", to_fixed(-x, d)) } else { to_fixed(x, d) }
}
