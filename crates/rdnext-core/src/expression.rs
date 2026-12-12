//! Expression evaluator — a faithful port of the TypeScript reference (packages/core/src/expression.ts).
//! Quirks are intentional: conformance/expressions.json is generated from the reference.
use crate::culture::{self, Culture};
use crate::dates;
use crate::value::{self, is_js_ws, js_trim, Map, Value};
use indexmap::IndexMap;
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;

#[derive(Debug, Clone)]
pub struct EvalError(pub String);
impl std::fmt::Display for EvalError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str(&self.0) }
}
impl std::error::Error for EvalError {}
type R<T> = Result<T, EvalError>;
fn err<T>(m: impl Into<String>) -> R<T> { Err(EvalError(m.into())) }

pub type Rows = Arc<Vec<Value>>;

#[derive(Clone, Default)]
pub struct EvalContext {
    pub row: Option<Value>,
    pub rows: Option<Rows>,
    pub scopes: Option<Arc<IndexMap<String, Rows>>>,
    pub parameters: Option<Value>,
    pub variables: Option<Value>,
    pub group_values: Option<Value>,
    pub running: Option<Value>,
    /// the live, mutable script-variable store — `Some` only on the context a script hook
    /// (`report.scripts.onReportStart`/`onDetailFormat`/`onReportEnd`) runs against, so `SetVar`/`GetVar` persist
    /// across hook calls; every other context (what bands/items actually keep) carries just the read-only
    /// snapshot in `variables`, taken at the moment that band was built (see `layout.rs`)
    pub script_vars: Option<Rc<RefCell<Map>>>,
}

// ---------------- lexer ----------------
#[derive(Debug, Clone, PartialEq)]
enum Tok { Num(f64), Str(Option<String>), Ident(String), Field(String), Param(String), Op(&'static str), LParen, RParen, Comma, Dot, Q, Colon }

fn tokenize(src: &str) -> R<Vec<Tok>> {
    let c: Vec<char> = src.chars().collect();
    let mut out = vec![];
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        if is_js_ws(ch) { i += 1; continue; }
        if ch == '{' {
            let Some(end) = c[i..].iter().position(|x| *x == '}').map(|p| p + i) else { return err("Unclosed {") };
            let inner: String = c[i + 1..end].iter().collect();
            let inner = js_trim(&inner);
            if let Some(rest) = inner.strip_prefix('?') { out.push(Tok::Param(js_trim(rest).to_string())); } else { out.push(Tok::Field(inner.to_string())); }
            i = end + 1;
            continue;
        }
        if ch == '"' || ch == '\'' {
            let mut j = i + 1;
            let mut s = String::new();
            while j < c.len() && c[j] != ch {
                if c[j] == '\\' {
                    if j + 1 < c.len() { s.push(c[j + 1]); } else { s.push_str("undefined"); }
                    j += 2;
                } else { s.push(c[j]); j += 1; }
            }
            out.push(Tok::Str(Some(s)));
            i = j + 1;
            continue;
        }
        let two: String = c[i..(i + 2).min(c.len())].iter().collect();
        if let Some(op) = [">=", "<=", "==", "!=", "&&", "||"].iter().find(|o| **o == two) { out.push(Tok::Op(op)); i += 2; continue; }
        if ch.is_ascii_digit() || (ch == '.' && c.get(i + 1).is_some_and(|x| x.is_ascii_digit())) {
            let mut j = i;
            while j < c.len() && (c[j].is_ascii_digit() || c[j] == '.') { j += 1; }
            // parseFloat: longest prefix digits[.digits]
            let raw: String = c[i..j].iter().collect();
            let mut end = raw.len();
            if let Some(p1) = raw.find('.') { if let Some(p2) = raw[p1 + 1..].find('.') { end = p1 + 1 + p2; } }
            out.push(Tok::Num(raw[..end].parse::<f64>().unwrap_or(f64::NAN)));
            i = j;
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == '_' || ch == '@' || ch == '$' {
            let mut j = i;
            while j < c.len() && (c[j].is_ascii_alphanumeric() || matches!(c[j], '_' | '@' | '$' | '.')) { j += 1; }
            out.push(Tok::Ident(c[i..j].iter().collect()));
            i = j;
            continue;
        }
        match ch {
            '(' => out.push(Tok::LParen),
            ')' => out.push(Tok::RParen),
            ',' => out.push(Tok::Comma),
            '.' => out.push(Tok::Dot),
            '?' => out.push(Tok::Q),
            ':' => out.push(Tok::Colon),
            '+' => out.push(Tok::Op("+")), '-' => out.push(Tok::Op("-")), '*' => out.push(Tok::Op("*")),
            '/' => out.push(Tok::Op("/")), '%' => out.push(Tok::Op("%")), '>' => out.push(Tok::Op(">")),
            '<' => out.push(Tok::Op("<")), '=' => out.push(Tok::Op("=")), '!' => out.push(Tok::Op("!")),
            _ => return err(format!("Unexpected char '{}' in expression: {}", ch, src)),
        }
        i += 1;
    }
    Ok(out)
}

// ---------------- parser ----------------
#[derive(Debug, Clone)]
pub enum Ast {
    Lit(Value),
    Ident(String),
    Field(String),
    Param(String),
    Member(Box<Ast>, String),
    Call(String, Vec<Ast>),
    Unary(char, Box<Ast>),
    Bin(&'static str, Box<Ast>, Box<Ast>),
    Tern(Box<Ast>, Box<Ast>, Box<Ast>),
}

// Limits that keep a hostile or generated expression from exhausting the stack or memory (the TypeScript engine uses the same numbers)
pub const MAX_EXPRESSION_LENGTH: usize = 10_000;   // characters
const MAX_NESTING: usize = 200;                    // parentheses, call arguments, chained unary operators and ?: levels
const MAX_AST_DEPTH: usize = 512;                  // levels of the finished tree, long a+b+c… chains included
pub const MAX_STRING_LENGTH: usize = 10_000_000;   // characters a function may build

fn ast_depth(root: &Ast) -> usize {
    let mut max = 0;
    let mut stack: Vec<(&Ast, usize)> = vec![(root, 1)];
    while let Some((a, d)) = stack.pop() {
        max = max.max(d);
        match a {
            Ast::Member(o, _) => stack.push((o, d + 1)),
            Ast::Call(_, args) => stack.extend(args.iter().map(|x| (x, d + 1))),
            Ast::Unary(_, x) => stack.push((x, d + 1)),
            Ast::Bin(_, l, r) => { stack.push((l, d + 1)); stack.push((r, d + 1)); }
            Ast::Tern(c, x, y) => { stack.push((c, d + 1)); stack.push((x, d + 1)); stack.push((y, d + 1)); }
            _ => {}
        }
    }
    max
}

struct Parser { t: Vec<Tok>, p: usize, depth: usize }
impl Parser {
    fn nested(&mut self, f: fn(&mut Parser) -> R<Ast>) -> R<Ast> {
        self.depth += 1;
        if self.depth > MAX_NESTING { return err(format!("Expression is nested too deeply (limit {MAX_NESTING})")); }
        let r = f(self);
        self.depth -= 1;
        r
    }
    fn peek(&self) -> Option<&Tok> { self.t.get(self.p) }
    fn next(&mut self) -> Option<Tok> { let x = self.t.get(self.p).cloned(); self.p += 1; x }
    fn is_op(&self, ops: &[&str]) -> Option<&'static str> {
        if let Some(Tok::Op(o)) = self.peek() { if ops.contains(o) { return Some(o); } }
        None
    }
    fn is_word(&self, w: &str) -> bool { matches!(self.peek(), Some(Tok::Ident(v)) if v.to_lowercase() == w) }
    fn expect(&mut self, t: Tok) -> R<()> {
        let x = self.next();
        if x.as_ref().map(std::mem::discriminant) != Some(std::mem::discriminant(&t)) { return err(format!("Expected {:?}, got {:?}", t, x)); }
        Ok(())
    }
    fn ternary(&mut self) -> R<Ast> { self.nested(Parser::ternary_inner) }
    fn ternary_inner(&mut self) -> R<Ast> {
        let c = self.or()?;
        if matches!(self.peek(), Some(Tok::Q)) {
            self.next();
            let a = self.ternary()?;
            self.expect(Tok::Colon)?;
            let b = self.ternary()?;
            return Ok(Ast::Tern(Box::new(c), Box::new(a), Box::new(b)));
        }
        Ok(c)
    }
    fn or(&mut self) -> R<Ast> {
        let mut l = self.and()?;
        while self.is_op(&["||"]).is_some() { self.next(); let r = self.and()?; l = Ast::Bin("||", Box::new(l), Box::new(r)); }
        while self.is_word("or") { self.next(); let r = self.and()?; l = Ast::Bin("||", Box::new(l), Box::new(r)); }
        Ok(l)
    }
    fn and(&mut self) -> R<Ast> {
        let mut l = self.eq()?;
        while self.is_op(&["&&"]).is_some() { self.next(); let r = self.eq()?; l = Ast::Bin("&&", Box::new(l), Box::new(r)); }
        while self.is_word("and") { self.next(); let r = self.eq()?; l = Ast::Bin("&&", Box::new(l), Box::new(r)); }
        Ok(l)
    }
    fn eq(&mut self) -> R<Ast> {
        let mut l = self.rel()?;
        while let Some(op) = self.is_op(&["==", "!=", "="]) { self.next(); let r = self.rel()?; l = Ast::Bin(if op == "=" { "==" } else { op }, Box::new(l), Box::new(r)); }
        Ok(l)
    }
    fn rel(&mut self) -> R<Ast> {
        let mut l = self.add()?;
        while let Some(op) = self.is_op(&[">", "<", ">=", "<="]) { self.next(); let r = self.add()?; l = Ast::Bin(op, Box::new(l), Box::new(r)); }
        Ok(l)
    }
    fn add(&mut self) -> R<Ast> {
        let mut l = self.mul()?;
        while let Some(op) = self.is_op(&["+", "-"]) { self.next(); let r = self.mul()?; l = Ast::Bin(op, Box::new(l), Box::new(r)); }
        Ok(l)
    }
    fn mul(&mut self) -> R<Ast> {
        let mut l = self.unary()?;
        while let Some(op) = self.is_op(&["*", "/", "%"]) { self.next(); let r = self.unary()?; l = Ast::Bin(op, Box::new(l), Box::new(r)); }
        Ok(l)
    }
    fn unary(&mut self) -> R<Ast> { self.nested(Parser::unary_inner) }
    fn unary_inner(&mut self) -> R<Ast> {
        if let Some(op) = self.is_op(&["-", "!"]) { self.next(); let a = self.unary()?; return Ok(Ast::Unary(op.chars().next().unwrap(), Box::new(a))); }
        if self.is_word("not") { self.next(); let a = self.unary()?; return Ok(Ast::Unary('!', Box::new(a))); }
        self.member()
    }
    fn member(&mut self) -> R<Ast> {
        let mut l = self.primary()?;
        while matches!(self.peek(), Some(Tok::Dot)) {
            self.next();
            match self.next() { Some(Tok::Ident(n)) => l = Ast::Member(Box::new(l), n), _ => return err("Expected property after .") }
        }
        Ok(l)
    }
    fn primary(&mut self) -> R<Ast> {
        let Some(t) = self.next() else { return err("Unexpected end of expression") };
        match t {
            Tok::Num(n) => Ok(Ast::Lit(Value::Num(n))),
            Tok::Str(s) => Ok(Ast::Lit(match s { Some(s) => Value::str(&s), None => Value::Null })),
            Tok::Field(f) => Ok(Ast::Field(f)),
            Tok::Param(p) => Ok(Ast::Param(p)),
            Tok::LParen => { let e = self.ternary()?; self.expect(Tok::RParen)?; Ok(e) }
            Tok::Ident(name) => {
                if matches!(self.peek(), Some(Tok::LParen)) {
                    self.next();
                    let mut args = vec![];
                    if !matches!(self.peek(), Some(Tok::RParen)) {
                        args.push(self.ternary()?);
                        while matches!(self.peek(), Some(Tok::Comma)) { self.next(); args.push(self.ternary()?); }
                    }
                    self.expect(Tok::RParen)?;
                    return Ok(Ast::Call(name, args));
                }
                match name.to_lowercase().as_str() {
                    "true" => Ok(Ast::Lit(Value::Num(1.0))),
                    "false" => Ok(Ast::Lit(Value::Num(0.0))),
                    "null" => Ok(Ast::Lit(Value::Null)),
                    _ => Ok(Ast::Ident(name)),
                }
            }
            other => err(format!("Unexpected token {:?}", other)),
        }
    }
}

pub fn parse(src: &str) -> R<Ast> {
    if src.chars().count() > MAX_EXPRESSION_LENGTH { return err(format!("Expression is too long (limit {MAX_EXPRESSION_LENGTH} characters)")); }
    let mut p = Parser { t: tokenize(src)?, p: 0, depth: 0 };
    let r = p.ternary()?;
    if p.p < p.t.len() { return err("Trailing tokens in expression"); }
    if ast_depth(&r) > MAX_AST_DEPTH { return err(format!("Expression is too complex (limit {MAX_AST_DEPTH} levels)")); }
    Ok(r)
}

// ---------------- runtime ----------------
fn canonical_index(k: &str) -> Option<usize> {
    let n: u32 = k.parse().ok()?;
    if n != u32::MAX && n.to_string() == k { Some(n as usize) } else { None }
}

fn index_value(v: &Value, k: &str) -> Value {
    match v {
        Value::Object(m) => m.get(k).cloned().unwrap_or(Value::Undefined),
        Value::Array(a) => {
            if k == "length" { return Value::Num(a.len() as f64); }
            canonical_index(k).and_then(|i| a.get(i).cloned()).unwrap_or(Value::Undefined)
        }
        Value::Str(s) => {
            if k == "length" { return Value::Num(s.encode_utf16().count() as f64); }
            match canonical_index(k) {
                Some(i) => { let u: Vec<u16> = s.encode_utf16().collect(); u.get(i).map(|x| Value::str(&String::from_utf16_lossy(&[*x]))).unwrap_or(Value::Undefined) }
                None => Value::Undefined,
            }
        }
        _ => Value::Undefined,
    }
}

pub(crate) fn get_path(obj: &Value, path: &str) -> Value {
    if obj.is_nullish() { return Value::Undefined; }
    let mut cur = obj.clone();
    for k in path.split('.') {
        if cur.is_nullish() { return Value::Undefined; }
        cur = index_value(&cur, k);
    }
    cur
}
fn get_path_opt(obj: &Option<Value>, path: &str) -> Value { obj.as_ref().map_or(Value::Undefined, |o| get_path(o, path)) }
fn opt_or_undef(o: &Option<Value>) -> Value { o.clone().unwrap_or(Value::Undefined) }

fn to_primitive(v: &Value) -> Value {
    match v {
        Value::Date(t) => Value::Num(*t),
        Value::Array(_) | Value::Object(_) => Value::str(&v.to_js_string()),
        o => o.clone(),
    }
}
pub(crate) fn utf16_cmp(a: &str, b: &str) -> std::cmp::Ordering { a.encode_utf16().cmp(b.encode_utf16()) }
fn relational(l: &Value, r: &Value, op: &str) -> bool {
    let (lp, rp) = (to_primitive(l), to_primitive(r));
    if let (Value::Str(a), Value::Str(b)) = (&lp, &rp) {
        let o = utf16_cmp(a, b);
        use std::cmp::Ordering::*;
        return match op { ">" => o == Greater, "<" => o == Less, ">=" => o != Less, _ => o != Greater };
    }
    let (a, b) = (lp.to_number(), rp.to_number());
    match op { ">" => a > b, "<" => a < b, ">=" => a >= b, _ => a <= b }
}

fn loose_eq(l: &Value, r: &Value) -> bool {
    l.strict_eq(r) || (!l.is_nullish() && !r.is_nullish() && l.to_js_string() == r.to_js_string())
}

fn number_of(a: &Value) -> f64 { a.to_number() }

fn eval(ast: &Ast, ctx: &EvalContext) -> R<Value> {
    Ok(match ast {
        Ast::Lit(v) => v.clone(),
        Ast::Field(name) => {
            let v = get_path_opt(&ctx.row, name);
            if matches!(v, Value::Undefined) {
                if let Some(Value::Object(m)) = &ctx.row {
                    let lname = name.to_lowercase();
                    if let Some(k) = m.keys().find(|k| k.to_lowercase() == lname) { return Ok(get_path_opt(&ctx.row, k)); }
                    return Ok(Value::Undefined);
                }
            }
            v
        }
        Ast::Param(name) => ctx.parameters.as_ref().map_or(Value::Undefined, |p| index_value(p, name)),
        Ast::Ident(name) => {
            if name.contains('.') {
                let (head, tail) = name.split_once('.').unwrap();
                match head {
                    "Parameters" => return Ok(get_path_opt(&ctx.parameters, tail)),
                    "Variables" => return Ok(get_path_opt(&ctx.variables, tail)),
                    "Groups" => return Ok(get_path_opt(&ctx.group_values, tail)),
                    _ => {}
                }
            } else {
                match name.as_str() {
                    "Parameters" => return Ok(opt_or_undef(&ctx.parameters)),
                    "Variables" => return Ok(opt_or_undef(&ctx.variables)),
                    "Groups" => return Ok(opt_or_undef(&ctx.group_values)),
                    _ => {}
                }
            }
            let lower = name.to_lowercase();
            let mut first = name.chars();
            let f = first.next().unwrap();
            let camel: String = f.to_lowercase().chain(first).collect();
            let mut v = get_path_opt(&ctx.row, name);
            if v.is_nullish() { v = get_path_opt(&ctx.row, &lower); }
            if v.is_nullish() { v = get_path_opt(&ctx.row, &camel); }
            v
        }
        Ast::Member(obj, prop) => {
            let o = eval(obj, ctx)?;
            match o { Value::Object(_) | Value::Array(_) => index_value(&o, prop), _ => Value::Undefined }
        }
        Ast::Unary(op, a) => {
            let v = eval(a, ctx)?;
            if *op == '-' { Value::Num(-number_of(&v)) } else { Value::Bool(!v.truthy()) }
        }
        Ast::Bin(op, l, r) => {
            if *op == "&&" { let lv = eval(l, ctx)?; return Ok(Value::Bool(if lv.truthy() { eval(r, ctx)?.truthy() } else { false })); }
            if *op == "||" { let lv = eval(l, ctx)?; return Ok(Value::Bool(if lv.truthy() { true } else { eval(r, ctx)?.truthy() })); }
            let (lv, rv) = (eval(l, ctx)?, eval(r, ctx)?);
            match *op {
                "+" => {
                    if matches!(lv, Value::Str(_)) || matches!(rv, Value::Str(_)) {
                        let s = |v: &Value| if v.is_nullish() { String::new() } else { v.to_js_string() };
                        Value::str(&(s(&lv) + &s(&rv)))
                    } else { Value::Num(number_of(&lv) + number_of(&rv)) }
                }
                "-" => Value::Num(number_of(&lv) - number_of(&rv)),
                "*" => Value::Num(number_of(&lv) * number_of(&rv)),
                "/" => Value::Num(number_of(&lv) / number_of(&rv)),
                "%" => Value::Num(number_of(&lv) % number_of(&rv)),
                "==" => Value::Bool(loose_eq(&lv, &rv)),
                "!=" => Value::Bool(!loose_eq(&lv, &rv)),
                o => Value::Bool(relational(&lv, &rv, o)),
            }
        }
        Ast::Tern(c, a, b) => if eval(c, ctx)?.truthy() { eval(a, ctx)? } else { eval(b, ctx)? },
        Ast::Call(name, args) => call(name, args, ctx)?,
    })
}

const AGGREGATES: &[&str] = &["sum", "avg", "average", "count", "min", "max", "runningsum", "runningavg", "runningcount", "distinctcount", "stdev", "variance", "median", "percentof", "nthlargest", "nthsmallest", "weightedavg", "countif", "sumif"];

fn field_name(a: Option<&Ast>) -> R<&str> {
    match a { Some(Ast::Field(v)) | Some(Ast::Ident(v)) => Ok(v), _ => err("Expected field reference") }
}
fn nums(arg: Option<&Ast>, ctx: &EvalContext) -> R<Vec<f64>> {
    let f = field_name(arg)?;
    Ok(ctx.rows.iter().flat_map(|r| r.iter()).map(|r| get_path(r, f).to_number()).filter(|n| !n.is_nan()).collect())
}
fn sum(n: &[f64]) -> f64 { n.iter().fold(0.0, |a, b| a + b) }

fn js_min(v: &[f64]) -> f64 {
    let mut r = f64::INFINITY;
    for &x in v {
        if x.is_nan() || r.is_nan() { r = f64::NAN; }
        else if x < r || (x == 0.0 && r == 0.0 && x.is_sign_negative()) { r = x; }
    }
    r
}
fn js_max(v: &[f64]) -> f64 {
    let mut r = f64::NEG_INFINITY;
    for &x in v {
        if x.is_nan() || r.is_nan() { r = f64::NAN; }
        else if x > r || (x == 0.0 && r == 0.0 && !x.is_sign_negative()) { r = x; }
    }
    r
}
pub fn js_round(x: f64) -> f64 {
    if !x.is_finite() { return x; }
    let f = x.floor();
    let r = if x - f >= 0.5 { f + 1.0 } else { f };
    if r == 0.0 && (x < 0.0 || x.is_sign_negative()) { -0.0 } else { r }
}
fn pow10(d: f64) -> f64 {
    if d.is_finite() && d.fract() == 0.0 { format!("1e{}", d as i64).parse().unwrap_or(f64::NAN) } else { f64::NAN }
}

#[derive(Hash, PartialEq, Eq)]
pub(crate) enum Key { Undef, Null, Bool(bool), Num(u64), Str(String), Ptr(usize) }
pub(crate) fn key_of(v: &Value) -> Key {
    match v {
        Value::Undefined => Key::Undef,
        Value::Null => Key::Null,
        Value::Bool(b) => Key::Bool(*b),
        Value::Num(n) => Key::Num(if n.is_nan() { f64::NAN.to_bits() } else if *n == 0.0 { 0 } else { n.to_bits() }),
        Value::Str(s) => Key::Str(s.to_string()),
        Value::Date(t) => Key::Str(format!("\u{0}date{}", t)),
        Value::Array(a) => Key::Ptr(Arc::as_ptr(a) as *const u8 as usize),
        Value::Object(o) => Key::Ptr(Arc::as_ptr(o) as *const u8 as usize),
    }
}

fn utf16(s: &str) -> Vec<u16> { s.encode_utf16().collect() }
fn from16(u: &[u16]) -> Value { Value::str(&String::from_utf16_lossy(u)) }
fn int_or_inf(x: f64) -> f64 { if x.is_nan() { 0.0 } else { x.trunc() } }
fn js_slice(s: &str, start: f64, end: Option<f64>) -> Value {
    let u = utf16(s);
    let len = u.len() as f64;
    let rel = |x: f64| { let i = int_or_inf(x); if i < 0.0 { (len + i).max(0.0) } else { i.min(len) } };
    let (from, to) = (rel(start), end.map_or(len, rel));
    if from >= to { Value::str("") } else { from16(&u[from as usize..to as usize]) }
}
fn js_substring(s: &str, start: f64, end: Option<f64>) -> Value {
    let u = utf16(s);
    let len = u.len() as f64;
    let cl = |x: f64| int_or_inf(x).clamp(0.0, len);
    let (a, b) = (cl(start), end.map_or(len, cl));
    let (a, b) = if a > b { (b, a) } else { (a, b) };
    from16(&u[a as usize..b as usize])
}

fn arg(args: &[Ast], i: usize, ctx: &EvalContext) -> R<Value> {
    if i < args.len() { eval(&args[i], ctx) } else { Ok(Value::Undefined) }
}
fn sarg(args: &[Ast], i: usize, ctx: &EvalContext) -> R<String> {
    let v = arg(args, i, ctx)?;
    Ok(if v.is_nullish() { String::new() } else { v.to_js_string() })
}
fn to_date(v: &Value) -> f64 {
    match v { Value::Date(t) => *t, Value::Num(n) => dates::time_clip(*n), Value::Str(s) => dates::parse_iso(s), _ => f64::NAN }
}
/// Bucket a group key into its interval (see `bucketValue` in expression.ts): a date goes to the start of its
/// period, a number to the lower bound of its range, text to its first characters upper-cased.
pub fn bucket_value(v: &Value, iv: &crate::schema::Interval) -> Value {
    const DAY: f64 = 86_400_000.0;
    if let Some(unit) = iv.unit.as_deref().filter(|u| !u.is_empty()) {
        let t = to_date(v);
        if t.is_nan() { return v.clone(); }
        let day = (t / DAY).floor();
        let p = dates::parts(t).unwrap();
        let civil = |y: i64, m: i64| Value::Date(dates::days_from_civil(y, m, 1) as f64 * DAY);
        return match unit {
            "hour" => Value::Date((t / 3_600_000.0).floor() * 3_600_000.0),
            "day" => Value::Date(day * DAY),
            "week" => { let back = ((day as i64 + 3).rem_euclid(7)) as f64; Value::Date((day - back) * DAY) }
            "month" => civil(p.year, p.month),
            "quarter" => civil(p.year, (p.month - 1) / 3 * 3 + 1),
            "year" => civil(p.year, 1),
            _ => v.clone(),
        };
    }
    if let Some(size) = iv.size.filter(|s| *s > 0.0) {
        let n = match v { Value::Num(n) => *n, Value::Str(s) if !s.trim().is_empty() => v.to_number(), _ => f64::NAN };
        return if n.is_finite() { Value::Num((n / size).floor() * size) } else { v.clone() };
    }
    if let Some(chars) = iv.chars.filter(|c| *c > 0) {
        if v.is_nullish() { return v.clone(); }
        return Value::Str(v.to_js_string().chars().take(chars as usize).collect::<String>().to_uppercase().into());
    }
    v.clone()
}

fn clock(ctx: &EvalContext) -> f64 {
    let t = match &ctx.variables { Some(Value::Object(m)) => match m.get("__now") { Some(Value::Date(t)) => *t, _ => (wall_clock_nanos() / 1_000_000) as f64 }, _ => (wall_clock_nanos() / 1_000_000) as f64 };
    // a civil value in the report's time zone, like every date here
    match culture_of(ctx).and_then(|c| c.time_zone).and_then(|z| culture::zone_offset(&z, t)) {
        Some(off) => t + (off * 60_000) as f64,
        None => t,
    }
}

/// the report's culture (report.culture), if it has one
pub fn culture_of(ctx: &EvalContext) -> Option<Culture> {
    let Some(Value::Object(m)) = &ctx.variables else { return None };
    let Some(Value::Object(c)) = m.get("__culture") else { return None };
    let get = |k: &str| match c.get(k) { Some(Value::Str(s)) => Some(s.to_string()), _ => None };
    Some(Culture { locale: get("locale"), currency: get("currency"), time_zone: get("timeZone") })
}

/// an explicit locale argument (FormatDate(d, mask, 'bn')) overrides the report's culture for that call
fn with_locale(c: Option<Culture>, locale: &Value) -> Option<Culture> {
    if locale.is_nullish() { return c; }
    let mut c = c.unwrap_or_default();
    c.locale = Some(locale.to_js_string());
    Some(c)
}

static ENTROPY: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// Seed for `NewId()` where there is no wall clock (WASM): hosts pass e.g. `Math.random()` bits.
pub fn set_entropy(seed: u64) { ENTROPY.store(seed, std::sync::atomic::Ordering::Relaxed); }

/// `SystemTime::now()` panics on wasm32-unknown-unknown, so there the clock is 0 and hosts must pass `now`.
fn wall_clock_nanos() -> u64 {
    #[cfg(not(target_arch = "wasm32"))]
    { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0) }
    #[cfg(target_arch = "wasm32")]
    { 0 }
}
fn num_out(x: Option<i64>) -> Value { Value::Num(x.map_or(f64::NAN, |v| v as f64)) }

fn call(name: &str, args: &[Ast], ctx: &EvalContext) -> R<Value> {
    let low = name.to_lowercase();
    if AGGREGATES.contains(&low.as_str()) { return aggregate(&low, args, ctx); }
    let a = |i: usize| arg(args, i, ctx);
    Ok(match low.as_str() {
        "iif" | "if" => if a(0)?.truthy() { a(1)? } else { a(2)? },
        "isnull" | "coalesce" | "nvl" => {
            for i in 0..args.len() { let v = a(i)?; if !v.is_nullish() { return Ok(v); } }
            Value::Null
        }
        "upper" => Value::str(&sarg(args, 0, ctx)?.to_uppercase()),
        "lower" => Value::str(&sarg(args, 0, ctx)?.to_lowercase()),
        "trim" => Value::str(js_trim(&sarg(args, 0, ctx)?)),
        "len" | "length" => Value::Num(sarg(args, 0, ctx)?.encode_utf16().count() as f64),
        "left" => { let s = sarg(args, 0, ctx)?; js_slice(&s, 0.0, Some(a(1)?.to_number())) }
        "right" => { let s = sarg(args, 0, ctx)?; js_slice(&s, -a(1)?.to_number(), None) }
        "mid" | "substring" => {
            let s = sarg(args, 0, ctx)?;
            let st = a(1)?.to_number() - 1.0;
            if args.len() > 2 { let n = a(2)?.to_number(); js_substring(&s, st, Some(st + n)) } else { js_substring(&s, st, None) }
        }
        "concat" => { let mut o = String::new(); for x in args { let v = eval(x, ctx)?; if !v.is_nullish() { o.push_str(&v.to_js_string()); } } Value::str(&o) }
        "replace" => {
            let s = sarg(args, 0, ctx)?;
            let from = a(1)?.to_js_string();
            let to = a(2)?.to_js_string();
            let (n_s, n_to) = (s.chars().count(), to.chars().count());
            // the result is at most this long; refuse before building it
            let total = if from.is_empty() { n_s + n_s.saturating_sub(1) * n_to } else { n_s - s.matches(&from).count() * from.chars().count() + s.matches(&from).count() * n_to };
            if total > MAX_STRING_LENGTH { return err(format!("String result is too long (limit {MAX_STRING_LENGTH} characters)")); }
            if from.is_empty() {
                let parts: Vec<String> = s.chars().map(|c| c.to_string()).collect();
                Value::str(&parts.join(&to))
            } else { Value::str(&s.replace(&from, &to)) }
        }
        "numbertowords" => {
            let x = a(0)?.to_number();
            let opt = |i: usize| -> R<Option<String>> { if args.len() > i { let v = a(i)?; Ok(if v.is_nullish() { None } else { Some(v.to_js_string()) }) } else { Ok(None) } };
            let lang = opt(1)?;
            Value::str(&crate::numwords::number_to_words(x, lang.as_deref(), opt(2)?.as_deref(), opt(3)?.as_deref()))
        }
        "round" => {
            let dv = a(1)?;
            let d = int_or_inf(if dv.is_nullish() { 0.0 } else { dv.to_number() });
            let d = if (if dv.is_nullish() { 0.0 } else { dv.to_number() }).is_nan() { f64::NAN } else { d };
            let x = a(0)?.to_number();
            if d < 0.0 { let p = pow10(-d); Value::Num(js_round(x / p) * p) } else { let m = pow10(d); Value::Num(js_round(x * m) / m) }
        }
        "floor" => Value::Num(a(0)?.to_number().floor()),
        "ceil" | "ceiling" => Value::Num(a(0)?.to_number().ceil()),
        "abs" => Value::Num(a(0)?.to_number().abs()),
        "min2" | "least" | "max2" | "greatest" => {
            let mut v = vec![];
            for x in args { v.push(eval(x, ctx)?.to_number()); }
            Value::Num(if low == "min2" || low == "least" { js_min(&v) } else { js_max(&v) })
        }
        "year" | "month" | "day" | "hour" | "minute" => {
            let p = dates::parts(to_date(&a(0)?));
            num_out(p.map(|p| match low.as_str() { "year" => p.year, "month" => p.month, "day" => p.day, "hour" => p.hour, _ => p.minute }))
        }
        "today" => { let t = clock(ctx); Value::Date(dates::parts(t).map_or(f64::NAN, |p| dates::days_from_civil(p.year, p.month, p.day) as f64 * 86_400_000.0)) }
        "now" => Value::Date(clock(ctx)),
        "dateadd" => {
            let u = a(0)?.to_js_string().to_lowercase();
            let n = a(1)?.to_number();
            let d = to_date(&a(2)?);
            Value::Date(dates::date_add(&u, n, d))
        }
        "datediff" => {
            let u = a(0)?.to_js_string().to_lowercase();
            let d1 = to_date(&a(1)?);
            let d2 = to_date(&a(2)?);
            let ms = d2 - d1;
            Value::Num(if u.starts_with('d') { (ms / 86_400_000.0).floor() } else if u.starts_with('h') { (ms / 3_600_000.0).floor() } else if u.starts_with('m') { (ms / 60_000.0).floor() } else { (ms / 1000.0).floor() })
        }
        "runningtotal" => {
            let name = a(0)?.to_js_string();
            match &ctx.running { Some(Value::Object(m)) => m.get(&name).cloned().unwrap_or(Value::Num(0.0)), _ => Value::Num(0.0) }
        }
        "formatdate" => {
            let v = a(0)?;
            let m = a(1)?;
            let mask = if m.is_nullish() { "yyyy-MM-dd".to_string() } else { m.to_js_string() };
            let cu = with_locale(culture_of(ctx), &a(2)?);
            Value::str(&format_date(&v, &mask, cu.as_ref()))
        }
        "totimezone" => {
            let t = to_date(&a(0)?);
            let zone = a(1)?;
            let zone = if zone.is_nullish() { String::new() } else { zone.to_js_string() };
            if t.is_nan() { return Ok(Value::Date(f64::NAN)); }
            match culture::zone_offset(&zone, t) { Some(off) => Value::Date(t + (off * 60_000) as f64), None => Value::Date(f64::NAN) }
        }
        "formatnumber" | "format" | "formatcurrency" => {
            let v = a(0)?;
            let m = a(1)?;
            let default = if low == "formatcurrency" { "#,##0.00" } else { "#,##0.##" };
            let mask = if m.is_nullish() { default.to_string() } else { m.to_js_string() };
            let cu = if low == "formatcurrency" { with_locale(culture_of(ctx), &a(3)?) } else { with_locale(culture_of(ctx), &a(2)?) };
            let cur = if low == "formatcurrency" {
                let c = a(2)?;
                if !c.is_nullish() { culture::currency_symbol(&c.to_js_string()) }
                else if let Some(code) = cu.as_ref().and_then(|c| c.currency.as_deref()) { culture::currency_symbol(code) }
                else { "$".to_string() }
            } else { String::new() };
            Value::str(&format_number(&v, &mask, &cur, cu.as_ref())?)
        }
        "tonumber" => Value::Num(a(0)?.to_number()),
        "tostring" | "text" => {
            let v = a(0)?;
            match v {
                Value::Undefined | Value::Null => Value::str(""),
                Value::Date(t) => { if t.is_nan() { return err("Invalid time value"); } Value::str(&dates::iso_string(t)[..10.min(dates::iso_string(t).len())]) }
                o => Value::str(&o.to_js_string()),
            }
        }
        "contains" => { let (s, t) = (sarg(args, 0, ctx)?, sarg(args, 1, ctx)?); Value::Bool(s.contains(&t)) }
        "startswith" => { let (s, t) = (sarg(args, 0, ctx)?, sarg(args, 1, ctx)?); Value::Bool(s.starts_with(&t)) }
        "endswith" => { let (s, t) = (sarg(args, 0, ctx)?, sarg(args, 1, ctx)?); Value::Bool(s.ends_with(&t)) }
        "in" => {
            let v = a(0)?;
            for i in 1..args.len() { if v.strict_eq(&a(i)?) { return Ok(Value::Bool(true)); } }
            Value::Bool(false)
        }
        "pagenum" => var_or(ctx, "__pageNum", Value::Num(1.0)),
        "totalpages" => var_or(ctx, "__totalPages", Value::Num(1.0)),
        "reportname" => var_or(ctx, "__reportName", Value::str("")),
        "newid" => Value::str(&new_id()),
        // script hooks read/write a mutable bag shared by every context built from the same report (or
        // subreport) render; SetVar returns its value so calls can be chained, GetVar falls back to its
        // second argument (or null) when the name hasn't been set yet. Outside a running hook (no
        // `script_vars` on this context — every ordinary band/item context) SetVar is inert: it still
        // returns its value but writes nowhere, and GetVar reads the frozen snapshot in `variables` instead.
        "setvar" => {
            let var_name = a(0)?.to_js_string();
            let value = a(1)?;
            if let Some(cell) = &ctx.script_vars { cell.borrow_mut().insert(var_name, value.clone()); }
            value
        }
        "getvar" => {
            let var_name = a(0)?.to_js_string();
            let found = match &ctx.script_vars {
                Some(cell) => cell.borrow().get(&var_name).cloned(),
                None => ctx.variables.as_ref().map(|v| index_value(v, &var_name)),
            };
            match found {
                Some(v) if !v.is_nullish() => v,
                _ => if args.len() > 1 { a(1)? } else { Value::Null },
            }
        }
        _ => return err(format!("Unknown function '{}'", name)),
    })
}

fn var_or(ctx: &EvalContext, k: &str, d: Value) -> Value {
    let v = ctx.variables.as_ref().map_or(Value::Undefined, |v| index_value(v, k));
    if v.is_nullish() { d } else { v }
}

fn new_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static CTR: AtomicU64 = AtomicU64::new(0x9E37_79B9_7F4A_7C15);
    let t = wall_clock_nanos() ^ ENTROPY.load(Ordering::Relaxed);
    let mut z = t ^ CTR.fetch_add(0x9E37_79B9_7F4A_7C15, Ordering::Relaxed);
    let mut next = || { z = z.wrapping_add(0x9E37_79B9_7F4A_7C15); let mut x = z; x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9); x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB); x ^ (x >> 31) };
    let (a, b) = (next(), next());
    format!("{:08x}-{:04x}-4{:03x}-{:x}{:03x}-{:012x}", (a >> 32) as u32, (a >> 16) as u16, a as u16 & 0xfff, 8 + (b >> 62) as u8, (b >> 40) as u16 & 0xfff, b & 0xffff_ffff_ffff)
}

/// The context with its scope rows cut to those up to and including the current row (the whole scope outside a detail row).
fn running_ctx(ctx: &EvalContext) -> EvalContext {
    let mut c = ctx.clone();
    if let (Some(rows), Some(Value::Object(cur))) = (&ctx.rows, &ctx.row) {
        if let Some(i) = rows.iter().position(|r| matches!(r, Value::Object(o) if Arc::ptr_eq(o, cur))) {
            c.rows = Some(Arc::new(rows[..=i].to_vec()));
        }
    }
    c
}

fn aggregate(low: &str, args: &[Ast], ctx: &EvalContext) -> R<Value> {
    let empty: Rows = Arc::new(vec![]);
    let rows = ctx.rows.clone().unwrap_or(empty);
    Ok(match low {
        "runningsum" => Value::Num(sum(&nums(args.first(), &running_ctx(ctx))?)),
        "runningavg" => { let n = nums(args.first(), &running_ctx(ctx))?; Value::Num(if n.is_empty() { 0.0 } else { sum(&n) / n.len() as f64 }) }
        "sum" => Value::Num(sum(&nums(args.first(), ctx)?)),
        "avg" | "average" => { let n = nums(args.first(), ctx)?; Value::Num(if n.is_empty() { 0.0 } else { sum(&n) / n.len() as f64 }) }
        "count" => {
            if args.is_empty() { return Ok(Value::Num(rows.len() as f64)); }
            let mut c = 0;
            for r in rows.iter() { if !get_path(r, field_name(args.first())?).is_nullish() { c += 1; } }
            Value::Num(c as f64)
        }
        "distinctcount" => {
            let f = field_name(args.first())?;
            let set: std::collections::HashSet<Key> = rows.iter().map(|r| key_of(&get_path(r, f))).collect();
            Value::Num(set.len() as f64)
        }
        "min" => { let n = nums(args.first(), ctx)?; if n.is_empty() { Value::Null } else { Value::Num(js_min(&n)) } }
        "max" => { let n = nums(args.first(), ctx)?; if n.is_empty() { Value::Null } else { Value::Num(js_max(&n)) } }
        "runningcount" => Value::Num(running_ctx(ctx).rows.map_or(0, |r| r.len()) as f64),
        "stdev" | "variance" => {
            let n = nums(args.first(), ctx)?;
            if n.is_empty() { return Ok(Value::Num(0.0)); }
            let m = sum(&n) / n.len() as f64;
            let var = n.iter().fold(0.0, |a, b| a + (b - m) * (b - m)) / n.len() as f64;
            Value::Num(if low == "stdev" { var.sqrt() } else { var })
        }
        "median" => {
            let mut n = nums(args.first(), ctx)?;
            if n.is_empty() { return Ok(Value::Null); }
            n.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let mid = n.len() >> 1;
            Value::Num(if n.len() % 2 == 1 { n[mid] } else { (n[mid - 1] + n[mid]) / 2.0 })
        }
        "sumif" | "countif" => {
            let mut matching = vec![];
            for r in rows.iter() {
                let Some(cond) = args.first() else { return err("Cannot read properties of undefined") };
                let mut c = ctx.clone();
                c.row = Some(r.clone());
                if eval(cond, &c)?.truthy() { matching.push(r.clone()); }
            }
            if low == "countif" { return Ok(Value::Num(matching.len() as f64)); }
            let f = field_name(args.get(1))?;
            Value::Num(matching.iter().map(|r| { let n = get_path(r, f).to_number(); if n.is_nan() || n == 0.0 { 0.0 } else { n } }).fold(0.0, |a, b| a + b))
        }
        "percentof" => {
            let Some(a0) = args.first() else { return err("Cannot read properties of undefined") };
            let part = eval(a0, ctx)?;
            let sn = if args.len() > 1 { eval(&args[1], ctx)? } else { Value::Undefined };
            let name = if sn.is_nullish() { "report".to_string() } else { sn.to_js_string() };
            let scope_rows = ctx.scopes.as_ref().and_then(|s| s.get(&name).cloned()).or_else(|| ctx.rows.clone()).unwrap_or_else(|| Arc::new(vec![]));
            let mut c = ctx.clone();
            c.rows = Some(scope_rows);
            let inner = eval(a0, &c)?;
            Value::Num(if inner.truthy() { (part.to_number() / inner.to_number()) * 100.0 } else { 0.0 })
        }
        "nthlargest" | "nthsmallest" => {
            let mut n = nums(args.get(1), ctx)?;
            n.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let Some(a0) = args.first() else { return err("Cannot read properties of undefined") };
            let k = eval(a0, ctx)?.to_number() - 1.0;
            let idx = if low == "nthlargest" { n.len() as f64 - 1.0 - k } else { k };
            if idx.fract() == 0.0 && idx >= 0.0 && (idx as usize) < n.len() { Value::Num(n[idx as usize]) } else { Value::Undefined }
        }
        "weightedavg" => {
            let v = nums(args.first(), ctx)?;
            let w = nums(args.get(1), ctx)?;
            let den = sum(&w);
            if den != 0.0 { Value::Num(v.iter().enumerate().fold(0.0, |a, (i, b)| a + b * w.get(i).copied().unwrap_or(f64::NAN)) / den) } else { Value::Num(0.0) }
        }
        _ => unreachable!(),
    })
}

pub fn format_date(v: &Value, mask: &str, culture: Option<&Culture>) -> String {
    let t = to_date(v);
    let Some(p) = dates::parts(t) else { return if v.is_nullish() { String::new() } else { v.to_js_string() } };
    let ld = culture.map(|c| culture::locale_data(c.locale.as_deref()));
    let l = ld.unwrap_or_else(|| culture::locale_data(None));
    let weekday = ((t / 86_400_000.0).floor() as i64 + 4).rem_euclid(7) as usize;
    let mo = (p.month - 1) as usize;
    let pad = |n: i64| format!("{:02}", n);
    let ys = p.year.to_string();
    let h12 = if p.hour % 12 == 0 { 12 } else { p.hour % 12 };
    let c: Vec<char> = mask.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        if ch == '\'' {
            match c[i + 1..].iter().position(|x| *x == '\'') {
                Some(k) => { out.extend(&c[i + 1..i + 1 + k]); i += k + 2; }
                None => { out.extend(&c[i + 1..]); i = c.len(); }
            }
            continue;
        }
        let mut n = 1;
        while i + n < c.len() && c[i + n] == ch { n += 1; }
        let (text, take): (Option<String>, usize) = match ch {
            'y' => if n >= 4 { (Some(ys.clone()), 4) } else if n >= 2 { (Some(ys.chars().skip(2).collect()), 2) } else { (None, 0) },
            'M' => { let k = n.min(4); (Some(match k { 4 => l.months[mo].clone(), 3 => l.months_short[mo].clone(), 2 => pad(p.month), _ => p.month.to_string() }), k) }
            'd' => { let k = n.min(4); (Some(match k { 4 => l.days[weekday].clone(), 3 => l.days_short[weekday].clone(), 2 => pad(p.day), _ => p.day.to_string() }), k) }
            'H' => if n >= 2 { (Some(pad(p.hour)), 2) } else { (None, 0) },
            'h' => { let k = n.min(2); (Some(if k == 2 { pad(h12) } else { h12.to_string() }), k) }
            'm' => if n >= 2 { (Some(pad(p.minute)), 2) } else { (None, 0) },
            's' => if n >= 2 { (Some(pad(p.second)), 2) } else { (None, 0) },
            't' => if n >= 2 { (Some(if p.hour < 12 { l.am.clone() } else { l.pm.clone() }), 2) } else { (None, 0) },
            _ => (None, 0),
        };
        match text { Some(tx) => { out.push_str(&tx); i += take; } None => { out.push(ch); i += 1; } }
    }
    match ld { Some(ld) => culture::native_digits(&out, ld), None => out }
}

pub fn format_number(v: &Value, mask: &str, currency: &str, culture: Option<&Culture>) -> R<String> {
    let n = v.to_number();
    if n.is_nan() { return Ok(if v.is_nullish() { String::new() } else { v.to_js_string() }); }
    let dec = mask.split('.').nth(1).map_or(0, |s| s.encode_utf16().count());
    let grouped = mask.contains(',');
    if dec > 100 { return err("toFixed() digits argument must be between 0 and 100"); }
    let a = n.abs();
    let s = if a >= 1e21 || a.is_infinite() { value::number_to_string(a) } else { value::to_fixed(a, dec) };
    let (int, frac) = match s.split_once('.') { Some((i, f)) => (i.to_string(), Some(f.to_string())), None => (s.clone(), None) };
    if let Some(cu) = culture {
        let ld = culture::locale_data(cu.locale.as_deref());
        let int = if grouped { culture::group_digits(&int, ld) } else { int };
        let body = culture::native_digits(&format!("{}{}", int, match &frac { Some(f) if !f.is_empty() => format!("{}{}", ld.decimal, f), _ => String::new() }), ld);
        let suffix = ld.currency_suffix && !currency.is_empty();
        return Ok(format!("{}{}{}{}", if n < 0.0 { "-" } else { "" }, if suffix { "" } else { currency }, body, if suffix { format!("\u{a0}{}", currency) } else { String::new() }));
    }
    let int = if grouped && int.bytes().all(|b| b.is_ascii_digit()) {
        let b = int.as_bytes();
        let mut o = String::new();
        for (i, c) in b.iter().enumerate() { if i > 0 && (b.len() - i) % 3 == 0 { o.push(','); } o.push(*c as char); }
        o
    } else { int };
    Ok(format!("{}{}{}{}", if n < 0.0 { "-" } else { "" }, currency, int, match frac { Some(f) if !f.is_empty() => format!(".{}", f), _ => String::new() }))
}

pub fn evaluate(src: &str, ctx: &EvalContext) -> R<Value> {
    if src.is_empty() { return Ok(Value::Undefined); }
    eval(&parse(src)?, ctx)
}

/// script hooks may run more than one statement; keep that bounded even though each statement is already capped
pub const MAX_SCRIPT_STATEMENTS: usize = 50;

/// splits on top-level `;` (depth 0), leaving `;` inside `'...'`/`"..."` strings, `(...)` calls and `{Field}` refs alone
fn split_statements(src: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut depth: i32 = 0;
    let mut cur = String::new();
    let chars: Vec<char> = src.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        if c == '\'' || c == '"' {
            let quote = c;
            cur.push(c);
            i += 1;
            while i < chars.len() && chars[i] != quote {
                if chars[i] == '\\' && i + 1 < chars.len() {
                    cur.push(chars[i]);
                    cur.push(chars[i + 1]);
                    i += 2;
                } else {
                    cur.push(chars[i]);
                    i += 1;
                }
            }
            if i < chars.len() { cur.push(chars[i]); i += 1; }
            continue;
        }
        if c == '(' || c == '{' { depth += 1; cur.push(c); i += 1; continue; }
        if c == ')' || c == '}' { depth -= 1; cur.push(c); i += 1; continue; }
        if c == ';' && depth <= 0 { out.push(std::mem::take(&mut cur)); i += 1; continue; }
        cur.push(c);
        i += 1;
    }
    out.push(cur);
    out.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}

/// Runs a script hook (`report.scripts.onReportStart/onReportEnd/onDetailFormat`): one or more `;`-separated
/// statements from the same sandboxed expression language `evaluate()` uses, run in order against `ctx` for their
/// side effects (typically `SetVar`); returns the last statement's value. A hook that only reads (no `SetVar`) is
/// legal but pointless — nothing in the host observes its return value.
pub fn run_script(src: Option<&str>, ctx: &EvalContext) -> R<Value> {
    let Some(src) = src else { return Ok(Value::Undefined) };
    if src.is_empty() { return Ok(Value::Undefined); }
    let statements = split_statements(src);
    if statements.len() > MAX_SCRIPT_STATEMENTS {
        return err(format!("Script has too many statements (limit {MAX_SCRIPT_STATEMENTS})"));
    }
    let mut result = Value::Undefined;
    for s in &statements {
        result = evaluate(s, ctx)?;
    }
    Ok(result)
}

/// Replace `{Expr}` occurrences in a text literal.
/// A link target a report may emit: http, https, mailto and tel, or a relative / `#bookmark` target. Anything else (javascript:, data:,
/// vbscript:, file: …) is dropped, so a data value or report definition cannot plant a script URL in the HTML or PDF.
/// Control characters and spaces are ignored when the scheme is read, as browsers do ("java\tscript:").
pub fn safe_link(url: &str) -> String {
    let u = url.trim();
    let probe: String = u.chars().filter(|&c| { let c = c as u32; c > 0x20 && c != 0x7f && !(0x200b..=0x200f).contains(&c) && c != 0xfeff }).collect();
    if let Some(i) = probe.find(':') {
        let scheme = &probe[..i];
        let mut cs = scheme.chars();
        let is_scheme = cs.next().is_some_and(|c| c.is_ascii_alphabetic()) && cs.all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c));
        if is_scheme && !["http", "https", "mailto", "tel"].contains(&scheme.to_ascii_lowercase().as_str()) { return String::new(); }
    }
    u.to_string()
}

/// percent-encode a query component (everything except unreserved characters)
pub fn query_encode(s: &str) -> String {
    let mut out = String::new();
    for ch in s.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') { out.push(ch); continue; }
        let mut buf = [0u8; 4];
        for b in ch.encode_utf8(&mut buf).bytes() { out.push_str(&format!("%{b:02X}")); }
    }
    out
}

/// the URL of a drill-through: `base` with {report} substituted, then the parameters as a sorted query string
pub fn drill_href(d: &crate::schema::DrillDef, ctx: &EvalContext) -> R<String> {
    let base = interpolate(&d.base.as_deref().unwrap_or("?report={report}").replace("{report}", &query_encode(&d.report)), ctx)?;
    let mut q = Vec::new();
    for (k, v) in d.parameters.iter().flatten() { q.push(format!("{}={}", query_encode(k), query_encode(&interpolate(v, ctx)?))); }
    Ok(if q.is_empty() { base } else { format!("{base}{}{}", if base.contains('?') { '&' } else { '?' }, q.join("&")) })
}

/// the checked link target of an item (`link`, else `drill`), or an empty string
pub fn item_link(base: &crate::schema::ItemBase, ctx: &EvalContext) -> R<String> {
    if let Some(l) = &base.link { return Ok(safe_link(&interpolate(l, ctx)?)); }
    match &base.drill { Some(d) => Ok(safe_link(&drill_href(d, ctx)?)), None => Ok(String::new()) }
}

/// make a link target safe for a PDF URI string: spaces, control and non-ASCII characters become %XX (UTF-8)
pub fn uri_encode(s: &str) -> String {
    let mut out = String::new();
    for ch in s.chars() {
        let c = ch as u32;
        if c > 32 && c < 127 { out.push(ch); continue; }
        let mut buf = [0u8; 4];
        for b in ch.encode_utf8(&mut buf).bytes() { out.push_str(&format!("%{b:02X}")); }
    }
    out
}

pub fn interpolate(text: &str, ctx: &EvalContext) -> R<String> {
    let c: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < c.len() {
        if c[i] == '{' {
            let mut j = i + 1;
            while j < c.len() && c[j] != '{' && c[j] != '}' { j += 1; }
            if j > i + 1 && j < c.len() && c[j] == '}' {
                let inner: String = c[i + 1..j].iter().collect();
                let src = fix_params(js_trim(&inner));
                let v = evaluate(&src, ctx)?;
                match v {
                    Value::Undefined | Value::Null => {}
                    Value::Date(t) => { if t.is_nan() { return err("Invalid time value"); } out.push_str(&dates::iso_string(t)[..10]); }
                    o => out.push_str(&o.to_js_string()),
                }
                i = j + 1;
                continue;
            }
        }
        out.push(c[i]);
        i += 1;
    }
    Ok(out)
}

/// `?Name` -> `{?Name}` (regex /\?([A-Za-z_]\w*)/g)
fn fix_params(s: &str) -> String {
    let c: Vec<char> = s.chars().collect();
    let mut o = String::new();
    let mut i = 0;
    while i < c.len() {
        if c[i] == '?' && c.get(i + 1).is_some_and(|x| x.is_ascii_alphabetic() || *x == '_') {
            let mut j = i + 1;
            while j < c.len() && (c[j].is_ascii_alphanumeric() || c[j] == '_') { j += 1; }
            o.push_str("{?");
            o.extend(&c[i + 1..j]);
            o.push('}');
            i = j;
        } else { o.push(c[i]); i += 1; }
    }
    o
}

pub fn _unused(_: &Map) {}
