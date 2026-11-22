//! Data access. The core never opens connections: hosts hand it rows (memory) or embed them (inline).
use crate::schema::{DataSourceDef, DataSourceType, ReportDef};
use crate::value::Value;
use indexmap::IndexMap;
use std::sync::Arc;

pub type Rows = Arc<Vec<Value>>;

pub trait DataProvider {
    fn load(&self, ds: &DataSourceDef, def: &ReportDef, params: &IndexMap<String, Value>) -> Result<Rows, String>;
}

/// handles `inline` and `memory` data sources
#[derive(Default)]
pub struct DefaultDataProvider { pub memory_data: IndexMap<String, Rows> }

impl DataProvider for DefaultDataProvider {
    fn load(&self, ds: &DataSourceDef, _def: &ReportDef, _params: &IndexMap<String, Value>) -> Result<Rows, String> {
        match ds.kind {
            DataSourceType::Inline => Ok(Arc::new(ds.rows.iter().flatten().map(|r| Value::Object(Arc::new(r.iter().map(|(k, v)| (k.clone(), Value::from_json(v))).collect()))).collect())),
            DataSourceType::Memory => self.memory_data.get(&ds.name).cloned().ok_or_else(|| format!("memory data source '{}' has no rows supplied", ds.name)),
            _ => Err(format!("data source '{}' (type={:?}) needs a host provider — pass one to render() options or run via report server", ds.name, ds.kind)),
        }
    }
}

pub fn resolve_rows(def: &ReportDef, provider: &dyn DataProvider, params: &IndexMap<String, Value>) -> Result<Rows, String> {
    let name = def.data_source.clone().or_else(|| def.data_sources.first().map(|d| d.name.clone()));
    let ds = def.data_sources.iter().find(|d| Some(&d.name) == name.as_ref());
    match ds {
        Some(ds) => provider.load(ds, def, params),
        None => Err(format!("data source '{}' not defined", name.unwrap_or_else(|| "undefined".into()))),
    }
}
