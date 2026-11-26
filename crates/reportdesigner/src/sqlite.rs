use crate::{bind_named, Error, SourceCall};
use rusqlite::types::{Value as Sql, ValueRef};
use serde_json::{Map, Value as Json};
use std::collections::BTreeMap;
use std::path::PathBuf;

/// Ready-made `sql` data source for SQLite. Register named databases, then hand it to the engine:
///
/// ```no_run
/// use reportdesigner::{Engine, SqliteProvider};
/// let mut engine = Engine::new();
/// engine.data_source(SqliteProvider::new().path("main", "sales.db").into_data_source());
/// ```
///
/// The report's `connection` picks the entry (empty = the first one registered); `@Name` in the query is
/// bound from the report parameter of the same name (missing = NULL). A connection is opened per query.
#[derive(Default)]
pub struct SqliteProvider {
    order: Vec<String>,
    paths: BTreeMap<String, PathBuf>,
}

impl SqliteProvider {
    pub fn new() -> Self { Self::default() }

    /// Register a database file, or `":memory:"` (a private empty database per query, useful only for constant queries).
    pub fn path(mut self, name: &str, path: impl Into<PathBuf>) -> Self {
        if !self.paths.contains_key(name) { self.order.push(name.to_string()); }
        self.paths.insert(name.to_string(), path.into());
        self
    }

    fn query(&self, call: &SourceCall) -> Result<Vec<Json>, Error> {
        if call.kind != "sql" { return Err(Error(format!("SqliteProvider handles only \"sql\" sources, not \"{}\" (source \"{}\")", call.kind, call.name))); }
        let key = match call.connection.as_deref() {
            Some(c) if !c.is_empty() => c.to_string(),
            _ => self.order.first().cloned().ok_or_else(|| Error("no connection registered".into()))?,
        };
        let path = self.paths.get(&key).ok_or_else(|| Error(format!("connection \"{key}\" is not registered (source \"{}\"); registered: {}", call.name, self.order.join(", "))))?;
        let query = call.query.as_deref().filter(|q| !q.is_empty()).ok_or_else(|| Error(format!("source \"{}\" has no query", call.name)))?;
        let (text, names) = bind_named(query);
        let conn = rusqlite::Connection::open(path).map_err(|e| Error(e.to_string()))?;
        let mut st = conn.prepare(&text).map_err(|e| Error(e.to_string()))?;
        let values: Vec<Sql> = names.iter().map(|n| to_sql(call.parameters.get(n))).collect();
        let cols: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
        let mut rows = st.query(rusqlite::params_from_iter(values.iter())).map_err(|e| Error(e.to_string()))?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().map_err(|e| Error(e.to_string()))? {
            let mut o = Map::new();
            for (i, c) in cols.iter().enumerate() {
                o.insert(c.clone(), match r.get_ref(i).map_err(|e| Error(e.to_string()))? {
                    ValueRef::Null => Json::Null,
                    ValueRef::Integer(v) => Json::from(v),
                    ValueRef::Real(v) => Json::from(v),
                    ValueRef::Text(t) => Json::String(String::from_utf8_lossy(t).into_owned()),
                    ValueRef::Blob(b) => Json::String(base64(b)),
                });
            }
            out.push(Json::Object(o));
        }
        Ok(out)
    }

    /// The callback for [`crate::Engine::data_source`].
    pub fn into_data_source(self) -> impl Fn(&SourceCall) -> Result<Vec<Json>, Error> + Send + Sync + 'static {
        move |call| self.query(call)
    }
}

fn to_sql(v: Option<&Json>) -> Sql {
    match v {
        None | Some(Json::Null) => Sql::Null,
        Some(Json::Bool(b)) => Sql::Integer(*b as i64),
        Some(Json::Number(n)) => n.as_i64().map(Sql::Integer).unwrap_or_else(|| Sql::Real(n.as_f64().unwrap_or(0.0))),
        Some(Json::String(s)) => Sql::Text(s.clone()),
        Some(o) => Sql::Text(o.to_string()),
    }
}

fn base64(b: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::with_capacity(b.len().div_ceil(3) * 4);
    for c in b.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        s.push(T[(n >> 18) as usize & 63] as char);
        s.push(T[(n >> 12) as usize & 63] as char);
        s.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        s.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    s
}
