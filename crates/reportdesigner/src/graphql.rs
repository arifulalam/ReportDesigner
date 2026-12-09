//! Ready-made `graphql` data source: a POST of `{query, variables}` to a GraphQL endpoint.
use crate::{Error, SourceCall};
use serde_json::{json, Map, Value as Json};
use std::collections::BTreeMap;
use std::sync::Arc;

type CustomFetch = dyn Fn(&Json) -> Result<Json, Error> + Send + Sync;

/// How to reach one registered connection: a fixed endpoint URL, or a closure that sends the request yourself
/// (for auth headers, a mock in tests, ...).
#[derive(Clone)]
enum Base {
    Url(String),
    Custom(Arc<CustomFetch>),
}

/// Ready-made `graphql` data source: POSTs `{"query": ..., "variables": ...}` to the endpoint. Register named
/// connections, then hand it to the engine:
///
/// ```no_run
/// use reportdesigner::{Engine, GraphqlProvider};
/// let mut engine = Engine::new();
/// engine.data_source(GraphqlProvider::new().endpoint("main", "https://api.example.com/graphql").into_data_source());
/// ```
///
/// The report's `connection` picks the entry (empty = the first one registered); `query` is the GraphQL query text
/// itself (not a URL). Report parameters are sent as GraphQL `variables`, matched by name — the query declares which
/// ones it wants (`query($Region: String) { ... }`); parameters the query doesn't reference are simply ignored by
/// the server. The response must be `{"data": {...}}` with no (or an empty) top-level `errors` array; `data` must
/// have exactly one field (the query's result), which must be an array, or an object with exactly one array-valued
/// property (one level deep, for Relay-style `{ people: { nodes: [...] } }` wrappers) — anything else is an error.
#[derive(Default, Clone)]
pub struct GraphqlProvider {
    order: Vec<String>,
    bases: BTreeMap<String, Base>,
}

impl GraphqlProvider {
    pub fn new() -> Self { Self::default() }

    /// Register a connection's endpoint URL.
    pub fn endpoint(mut self, name: &str, url: &str) -> Self {
        if !self.bases.contains_key(name) { self.order.push(name.to_string()); }
        self.bases.insert(name.to_string(), Base::Url(url.to_string()));
        self
    }

    /// Register a connection that sends the request itself: `f(body)` where `body` is `{"query", "variables"}` —
    /// add auth headers, change transport, mock in tests, etc. and return the parsed JSON response.
    pub fn custom<F>(mut self, name: &str, f: F) -> Self
    where F: Fn(&Json) -> Result<Json, Error> + Send + Sync + 'static {
        if !self.bases.contains_key(name) { self.order.push(name.to_string()); }
        self.bases.insert(name.to_string(), Base::Custom(Arc::new(f)));
        self
    }

    fn fetch(&self, call: &SourceCall) -> Result<Vec<Json>, Error> {
        if call.kind != "graphql" {
            return Err(Error(format!("GraphqlProvider handles only \"graphql\" sources, not \"{}\" (source \"{}\")", call.kind, call.name)));
        }
        let key = match call.connection.as_deref() {
            Some(c) if !c.is_empty() => c.to_string(),
            _ => self.order.first().cloned().ok_or_else(|| Error("no connection registered".into()))?,
        };
        let base = self.bases.get(&key).ok_or_else(|| {
            Error(format!("connection \"{key}\" is not registered (source \"{}\"); registered: {}", call.name, self.order.join(", ")))
        })?;
        let query = call.query.as_deref().filter(|q| !q.is_empty()).ok_or_else(|| Error(format!("source \"{}\" has no query", call.name)))?;
        let body = json!({ "query": query, "variables": Json::Object(call.parameters.clone()) });
        let resp = match base {
            Base::Custom(f) => f(&body)?,
            Base::Url(url) => {
                let client = reqwest::blocking::Client::new();
                let r = client.post(url).json(&body).send().map_err(|e| Error(format!("POST {url}: {e}")))?;
                let status = r.status();
                if !status.is_success() {
                    return Err(Error(format!("POST {url}: HTTP {status}")));
                }
                r.json::<Json>().map_err(|e| Error(format!("POST {url}: bad JSON body: {e}")))?
            }
        };
        data_of(resp, &call.name)
    }

    /// The callback for [`crate::Engine::data_source`].
    pub fn into_data_source(self) -> impl Fn(&SourceCall) -> Result<Vec<Json>, Error> + Send + Sync + 'static {
        move |call| self.fetch(call)
    }
}

fn data_of(body: Json, source: &str) -> Result<Vec<Json>, Error> {
    let mut obj = match body {
        Json::Object(m) => m,
        other => return Err(Error(format!("source \"{source}\": GraphQL response is {}, not a JSON object", kind(&other)))),
    };
    if let Some(Json::Array(errors)) = obj.get("errors") {
        if !errors.is_empty() {
            let first = errors[0].get("message").and_then(|m| m.as_str()).unwrap_or("(no message)");
            return Err(Error(format!("source \"{source}\": GraphQL errors ({}): {first}", errors.len())));
        }
    }
    let data = obj.remove("data").ok_or_else(|| Error(format!("source \"{source}\": GraphQL response has no \"data\"")))?;
    let data_obj: Map<String, Json> = match data {
        Json::Object(m) => m,
        Json::Null => return Err(Error(format!("source \"{source}\": GraphQL response's \"data\" is null"))),
        other => return Err(Error(format!("source \"{source}\": GraphQL response's \"data\" is {}, not a JSON object", kind(&other)))),
    };
    if data_obj.len() != 1 {
        return Err(Error(format!(
            "source \"{source}\": GraphQL response's \"data\" must have exactly one field (the query's result), has {}",
            data_obj.len()
        )));
    }
    let (_, value) = data_obj.into_iter().next().expect("checked len() == 1 above");
    unwrap_rows(value, source)
}

fn unwrap_rows(value: Json, source: &str) -> Result<Vec<Json>, Error> {
    match value {
        Json::Array(rows) => Ok(rows),
        Json::Object(map) => {
            let arrays: Vec<&Json> = map.values().filter(|v| v.is_array()).collect();
            match arrays.len() {
                1 => Ok(arrays[0].as_array().expect("filtered for is_array").clone()),
                0 => Err(Error(format!("source \"{source}\": GraphQL query result has no array property"))),
                _ => Err(Error(format!(
                    "source \"{source}\": GraphQL query result has more than one array property; narrow the query to one list field"
                ))),
            }
        }
        other => Err(Error(format!("source \"{source}\": GraphQL query result is {}, not a list", kind(&other)))),
    }
}

fn kind(v: &Json) -> &'static str {
    match v {
        Json::Null => "null",
        Json::Bool(_) => "a boolean",
        Json::Number(_) => "a number",
        Json::String(_) => "a string",
        Json::Array(_) => "an array",
        Json::Object(_) => "an object",
    }
}
