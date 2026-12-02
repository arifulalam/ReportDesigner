//! Feature tiers (open core). The tier of every feature is data: features.manifest.json.
use crate::schema::{Item, ReportDef, Section};
use indexmap::IndexMap;
use serde::Deserialize;
use std::collections::{BTreeSet, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Deserialize, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Tier { Community, Pro, Enterprise }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Module { Core, Pro }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status { Implemented, Planned }

#[derive(Debug, Clone, Deserialize)]
pub struct FeatureDef { pub tier: Tier, pub module: Module, pub status: Status, pub description: String }

#[derive(Debug, Clone, Deserialize)]
pub struct Manifest {
    #[serde(rename = "manifestVersion")] pub manifest_version: u32,
    pub tiers: Vec<Tier>,
    pub features: IndexMap<String, FeatureDef>,
}

/// resolves a subreport path/URI to its definition
pub type Resolver<'a> = &'a dyn Fn(&str) -> Option<ReportDef>;

const MANIFEST_JSON: &str = include_str!("../data/features.manifest.json");

pub fn default_manifest() -> Manifest { serde_json::from_str(MANIFEST_JSON).expect("features.manifest.json is valid") }

fn item_feature(t: &str) -> String { format!("item.{}", t) }

/// every feature key a report definition uses (recursing into resolvable subreports), sorted
pub fn features_used_by(def: &ReportDef, resolve: Option<Resolver<'_>>) -> Vec<String> {
    let mut used = BTreeSet::new();
    walk_def(def, resolve, &mut used);
    used.into_iter().collect()
}

fn walk_item(it: &Item, resolve: Option<Resolver<'_>>, used: &mut BTreeSet<String>) {
    use crate::schema::ReportRef;
    match it {
        Item::Chart { chart_type, .. } => { used.insert(format!("chart.{}", chart_type)); }
        Item::Text { .. } => { used.insert(item_feature("text")); }
        Item::Field { .. } => { used.insert(item_feature("field")); }
        Item::Line { .. } => { used.insert(item_feature("line")); }
        Item::Box { .. } => { used.insert(item_feature("box")); }
        Item::Image { .. } => { used.insert(item_feature("image")); }
        Item::Barcode(_) => { used.insert(item_feature("barcode")); }
        Item::Qrcode(_) => { used.insert(item_feature("qrcode")); }
        Item::Crosstab { .. } => { used.insert(item_feature("crosstab")); }
        Item::Richtext { .. } => { used.insert(item_feature("richtext")); }
        Item::Checkbox { .. } => { used.insert(item_feature("checkbox")); }
        Item::Sparkline { .. } => { used.insert(item_feature("sparkline")); }
        Item::Pagebreak { .. } => { used.insert(item_feature("pagebreak")); }
        Item::Subreport { report, .. } => {
            used.insert(item_feature("subreport"));
            match report {
                ReportRef::Inline(d) => walk_def(d, resolve, used),
                ReportRef::Path(p) => { if let Some(d) = resolve.and_then(|r| r(p)) { walk_def(&d, resolve, used); } }
            }
        }
    }
    if it.base().conditional.as_ref().is_some_and(|c| !c.is_empty()) { used.insert("format.conditional".into()); }
    if it.base().suppress_if_duplicated == Some(true) { used.insert("layout.suppress-duplicates".into()); }
}

fn walk_section(s: &Option<Section>, resolve: Option<Resolver<'_>>, used: &mut BTreeSet<String>) {
    let Some(s) = s else { return };
    for it in &s.items { walk_item(it, resolve, used); }
    if s.underlay_following == Some(true) { used.insert("layout.underlay".into()); }
    if s.print_at_bottom == Some(true) { used.insert("layout.print-at-bottom".into()); }
}

fn walk_def(d: &ReportDef, resolve: Option<Resolver<'_>>, used: &mut BTreeSet<String>) {
    use crate::schema::DataSourceType::*;
    for ds in &d.data_sources {
        used.insert(match ds.kind { Inline => "datasource.inline", Memory => "datasource.memory", Json => "datasource.json", Sql => "datasource.sql", Rest => "datasource.rest", Graphql => "datasource.graphql" }.into());
    }
    for p in d.parameters.iter().flatten() { if p.dynamic_values.is_some() { used.insert("param.dynamic".into()); } }
    if let Some(s) = &d.scripts { if s.on_report_start.as_deref().is_some_and(|x| !x.is_empty()) || s.on_report_end.as_deref().is_some_and(|x| !x.is_empty()) || s.on_detail_format.as_deref().is_some_and(|x| !x.is_empty()) { used.insert("script.hooks".into()); } }
    let s = &d.sections;
    walk_section(&s.report_header, resolve, used);
    walk_section(&s.page_header, resolve, used);
    walk_section(&Some(s.details.clone()), resolve, used);
    walk_section(&s.page_footer, resolve, used);
    walk_section(&s.report_footer, resolve, used);
    if d.page_setup.as_ref().and_then(|p| p.columns.as_ref()).is_some_and(|c| c.count > 1) {
        used.insert("layout.multicolumn".into());
        if s.details.can_grow == Some(false) { used.insert("layout.labels".into()); }
    }
    let nav = serde_json::to_string(&(&d.sections, &d.groups)).unwrap_or_default();
    if nav.contains("\"link\"") { used.insert("nav.hyperlinks".into()); }
    if nav.contains("\"drill\"") { used.insert("nav.drill-through".into()); }
    if nav.contains("\"toggle\"") { used.insert("nav.toggle-visibility".into()); }
    if nav.contains("\"bookmark\"") { used.insert("nav.bookmarks".into()); }
    if d.running_totals.as_ref().is_some_and(|r| !r.is_empty()) { used.insert("calc.running-totals".into()); }
    if d.groups.as_ref().is_some_and(|g| !g.is_empty()) { used.insert("layout.groups".into()); }
    for g in d.groups.iter().flatten() {
        if g.top_n.is_some() { used.insert("layout.group-topn".into()); }
        if g.repeat_header == Some(true) { used.insert("layout.repeat-header".into()); }
        if g.sort_by.is_some() { used.insert("group.sort-by-aggregate".into()); }
        if g.having.as_deref().is_some_and(|h| !h.is_empty()) { used.insert("group.selection".into()); }
        if g.interval.is_some() { used.insert("group.date-intervals".into()); }
        if g.reset_page_number == Some(true) { used.insert("layout.page-number-reset".into()); }
        walk_section(&g.header, resolve, used);
        walk_section(&g.footer, resolve, used);
    }
}

#[derive(Debug, Clone)]
pub struct NotLicensed(pub Vec<(String, Tier)>);
impl std::fmt::Display for NotLicensed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let l: Vec<String> = self.0.iter().map(|(k, t)| format!("{} ({:?})", k, t).to_lowercase()).collect();
        write!(f, "This report uses features that need a higher edition: {}", l.join(", "))
    }
}
impl std::error::Error for NotLicensed {}

/// What the current license grants: a whole tier and/or individual features.
pub struct Entitlements { pub tier: Tier, pub grants: HashSet<String>, pub manifest: Manifest }
impl Entitlements {
    pub fn new(tier: Tier, grants: impl IntoIterator<Item = String>, manifest: Manifest) -> Self { Self { tier, grants: grants.into_iter().collect(), manifest } }
    pub fn community() -> Self { Self::new(Tier::Community, [], default_manifest()) }
    pub fn has(&self, key: &str) -> bool {
        self.manifest.features.get(key).is_some_and(|f| self.tier >= f.tier || self.grants.contains(key))
    }
    pub fn unlicensed(&self, def: &ReportDef, resolve: Option<Resolver<'_>>) -> Vec<(String, Tier)> {
        features_used_by(def, resolve).into_iter().filter(|k| !self.has(k)).map(|k| { let t = self.manifest.features.get(&k).map_or(Tier::Enterprise, |f| f.tier); (k, t) }).collect()
    }
    pub fn assert_licensed(&self, def: &ReportDef, resolve: Option<Resolver<'_>>) -> Result<(), NotLicensed> {
        let bad = self.unlicensed(def, resolve);
        if bad.is_empty() { Ok(()) } else { Err(NotLicensed(bad)) }
    }
}

/// problems in the manifest; empty means consistent
pub fn validate_manifest(m: &Manifest) -> Vec<String> {
    let mut p = vec![];
    for (k, f) in &m.features {
        if !m.tiers.contains(&f.tier) { p.push(format!("{}: unknown tier '{:?}'", k, f.tier)); }
        if f.tier == Tier::Community && f.module != Module::Core { p.push(format!("{}: community features must live in the public 'core' module", k)); }
        if f.tier != Tier::Community && f.module != Module::Pro { p.push(format!("{}: {:?} features must live in the private 'pro' module", k, f.tier)); }
    }
    p
}

#[cfg(test)]
mod manifest_sync {
    /// The crate ships its own copy of the manifest (crates.io packages cannot reach outside the crate).
    /// In the monorepo it must stay identical to the TypeScript source of truth.
    #[test]
    fn bundled_manifest_matches_typescript_source() {
        let src = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/core/src/features.manifest.json");
        if let Ok(ts) = std::fs::read_to_string(src) {
            assert_eq!(ts.replace("\r\n", "\n"), super::MANIFEST_JSON.replace("\r\n", "\n"),
                "crates/rdnext-core/data/features.manifest.json is out of date: run `npm run sync:manifest`");
        }
    }
}
