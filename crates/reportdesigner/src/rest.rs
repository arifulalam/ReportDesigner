//! Ready-made `rest` data source: an HTTP GET to a JSON endpoint.
use crate::{Error, SourceCall};
use serde_json::Value as Json;
use std::collections::BTreeMap;
use std::sync::Arc;

type CustomFetch = dyn Fn(&str, &BTreeMap<String, String>) -> Result<Json, Error> + Send + Sync;

/// How to reach one registered connection: a fixed base URL, or a closure that builds the whole
/// request yourself (for auth headers, a different HTTP method, pagination, ...).
#[derive(Clone)]
enum Base {
    Url(String),
    Custom(Arc<CustomFetch>),
}

/// Ready-made `rest` data source: fetches JSON over HTTP. Register named connections, then hand it to the engine:
///
/// ```no_run
/// use reportdesigner::{Engine, RestProvider};
/// let mut engine = Engine::new();
/// engine.data_source(RestProvider::new().base("main", "https://api.example.com/").into_data_source());
/// ```
///
/// The report's `connection` picks the entry (empty = the first one registered); `query` is a path (joined to the
/// base URL) or a full URL, with `@Name` tokens replaced by the URL-encoded value of the report parameter of the
/// same name (missing -> empty string). The response must be a JSON array, or a JSON object with exactly one
/// property that is an array (so `{"data": [...]}`-style envelopes work too) — anything else is an error.
#[derive(Default, Clone)]
pub struct RestProvider {
    order: Vec<String>,
    bases: BTreeMap<String, Base>,
}

impl RestProvider {
    pub fn new() -> Self { Self::default() }

    /// Register a connection's base URL; `query` is joined onto it unless `query` is itself an absolute URL.
    pub fn base(mut self, name: &str, url: &str) -> Self {
        if !self.bases.contains_key(name) { self.order.push(name.to_string()); }
        self.bases.insert(name.to_string(), Base::Url(url.to_string()));
        self
    }

    /// Register a connection that fetches the JSON itself: `f(url, headers)` where `url` is the resolved request
    /// URL (query already substituted) and `headers` is empty (reserved for future use) — add auth, change the
    /// method, paginate, etc. and return the parsed JSON body.
    pub fn custom<F>(mut self, name: &str, f: F) -> Self
    where F: Fn(&str, &BTreeMap<String, String>) -> Result<Json, Error> + Send + Sync + 'static {
        if !self.bases.contains_key(name) { self.order.push(name.to_string()); }
        self.bases.insert(name.to_string(), Base::Custom(Arc::new(f)));
        self
    }

    fn fetch(&self, call: &SourceCall) -> Result<Vec<Json>, Error> {
        if call.kind != "rest" { return Err(Error(format!("RestProvider handles only \"rest\" sources, not \"{}\" (source \"{}\")", call.kind, call.name))); }
        let key = match call.connection.as_deref() {
            Some(c) if !c.is_empty() => c.to_string(),
            _ => self.order.first().cloned().ok_or_else(|| Error("no connection registered".into()))?,
        };
        let base = self.bases.get(&key).ok_or_else(|| Error(format!("connection \"{key}\" is not registered (source \"{}\"); registered: {}", call.name, self.order.join(", "))))?;
        let query = call.query.as_deref().filter(|q| !q.is_empty()).ok_or_else(|| Error(format!("source \"{}\" has no query", call.name)))?;
        let path = substitute(query, &call.parameters);
        let headers = BTreeMap::new();
        let body = match base {
            Base::Custom(f) => f(&path, &headers)?,
            Base::Url(b) => {
                let url = if path.starts_with("http://") || path.starts_with("https://") { path } else { join(b, &path) };
                let resp = reqwest::blocking::get(&url).map_err(|e| Error(format!("GET {url}: {e}")))?;
                let status = resp.status();
                if !status.is_success() { return Err(Error(format!("GET {url}: HTTP {status}"))); }
                resp.json::<Json>().map_err(|e| Error(format!("GET {url}: bad JSON body: {e}")))?
            }
        };
        rows_of(body, &call.name)
    }

    /// The callback for [`crate::Engine::data_source`].
    pub fn into_data_source(self) -> impl Fn(&SourceCall) -> Result<Vec<Json>, Error> + Send + Sync + 'static {
        move |call| self.fetch(call)
    }
}

fn join(base: &str, path: &str) -> String {
    if path.is_empty() { return base.to_string(); }
    let b = base.trim_end_matches('/');
    let p = path.trim_start_matches('/');
    format!("{b}/{p}")
}

fn rows_of(body: Json, source: &str) -> Result<Vec<Json>, Error> {
    match body {
        Json::Array(rows) => Ok(rows),
        Json::Object(map) => {
            let arrays: Vec<&Json> = map.values().filter(|v| v.is_array()).collect();
            match arrays.len() {
                1 => Ok(arrays[0].as_array().unwrap().clone()),
                0 => Err(Error(format!("source \"{source}\": REST response is a JSON object with no array property"))),
                _ => Err(Error(format!("source \"{source}\": REST response is a JSON object with more than one array property; return the array directly or narrow it to one"))),
            }
        }
        other => Err(Error(format!("source \"{source}\": REST response is {}, not a JSON array", kind(&other)))),
    }
}

fn kind(v: &Json) -> &'static str {
    match v { Json::Null => "null", Json::Bool(_) => "a boolean", Json::Number(_) => "a number", Json::String(_) => "a string", Json::Array(_) => "an array", Json::Object(_) => "an object" }
}

/// Replaces `@Name` (outside quoted strings) with the URL-encoded value of `params[Name]` (missing/null -> "").
fn substitute(text: &str, params: &serde_json::Map<String, Json>) -> String {
    let b: Vec<char> = text.chars().collect();
    let n = b.len();
    let is_start = |c: char| c.is_ascii_alphabetic() || c == '_';
    let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < n {
        let c = b[i];
        if c == '\'' || c == '"' {
            let mut j = i + 1;
            while j < n && b[j] != c { j += 1; }
            let e = (j + 1).min(n);
            out.extend(&b[i..e]);
            i = e;
        } else if c == '@' && i + 1 < n && is_start(b[i + 1]) && !(i > 0 && (b[i - 1] == '@' || is_word(b[i - 1]))) {
            let mut j = i + 1;
            while j < n && is_word(b[j]) { j += 1; }
            let name: String = b[i + 1..j].iter().collect();
            let value = params.get(&name).and_then(value_text).unwrap_or_default();
            out.push_str(&percent_encode(&value));
            i = j;
        } else {
            out.push(c);
            i += 1;
        }
    }
    out
}

fn value_text(v: &Json) -> Option<String> {
    Some(match v {
        Json::Null => return None,
        Json::String(s) => s.clone(),
        Json::Bool(b) => b.to_string(),
        Json::Number(n) => n.to_string(),
        other => other.to_string(),
    })
}

fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}
