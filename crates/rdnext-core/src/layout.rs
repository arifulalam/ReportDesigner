//! Band layout engine (port of layout.ts): data → filter → sort → groups → a flat stream of bands.
//! Pagination and rendering are separate. Bands refer to their section/items by reference
//! (`SectionRef` + item index into the owning definition) so nothing is cloned per row.
use crate::data::{resolve_rows, DataProvider, DefaultDataProvider, Rows};
use crate::expression::{evaluate, get_path, key_of, run_script, utf16_cmp, EvalContext, EvalError, Key};
use crate::features::Entitlements;
use crate::schema::{GroupDef, Item, ReportDef, ReportRef, Section};
use crate::value::{Map, Value};
use indexmap::IndexMap;
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

#[derive(Debug, Clone)]
pub struct LayoutError(pub String);
impl std::fmt::Display for LayoutError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str(&self.0) }
}
impl std::error::Error for LayoutError {}
impl From<EvalError> for LayoutError { fn from(e: EvalError) -> Self { LayoutError(e.0) } }
impl From<String> for LayoutError { fn from(e: String) -> Self { LayoutError(e) } }
impl From<crate::features::NotLicensed> for LayoutError { fn from(e: crate::features::NotLicensed) -> Self { LayoutError(e.to_string()) } }
type R<T> = Result<T, LayoutError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BandType { ReportHeader, PageHeader, GroupHeader, Details, GroupFooter, PageFooter, ReportFooter }
impl BandType {
    pub fn as_str(&self) -> &'static str {
        match self {
            BandType::ReportHeader => "reportHeader", BandType::PageHeader => "pageHeader", BandType::GroupHeader => "groupHeader",
            BandType::Details => "details", BandType::GroupFooter => "groupFooter", BandType::PageFooter => "pageFooter", BandType::ReportFooter => "reportFooter",
        }
    }
}

/// which section of the owning definition a band was built from
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SectionRef { ReportHeader, PageHeader, ReportFooter, PageFooter, FirstPageHeader, FirstPageFooter, EvenPageHeader, EvenPageFooter, Details, GroupHeader(usize), GroupFooter(usize) }

#[derive(Clone)]
pub struct MaterializedItem {
    /// index into the section's `items`
    pub index: usize,
    pub ctx: EvalContext,
    pub sub: Option<Box<LayoutResult>>,
}

#[derive(Clone)]
pub struct Band {
    pub kind: BandType,
    pub section: SectionRef,
    pub group_name: Option<String>,
    pub group_value: Option<Value>,
    pub group_level: Option<usize>,
    /// index of ctx.row within the (filtered, sorted) report rows
    pub row_index: Option<usize>,
    pub items: Vec<MaterializedItem>,
    pub ctx: EvalContext,
}

#[derive(Clone)]
pub struct LayoutResult {
    pub bands: Vec<Band>,
    pub parameters: IndexMap<String, Value>,
    pub row_count: usize,
    pub def: Arc<ReportDef>,
}

impl LayoutResult {
    pub fn section(&self, r: SectionRef) -> Option<&Section> {
        let s = &self.def.sections;
        match r {
            SectionRef::ReportHeader => s.report_header.as_ref(),
            SectionRef::PageHeader => s.page_header.as_ref(),
            SectionRef::ReportFooter => s.report_footer.as_ref(),
            SectionRef::PageFooter => s.page_footer.as_ref(),
            SectionRef::FirstPageHeader => s.first_page_header.as_ref(),
            SectionRef::FirstPageFooter => s.first_page_footer.as_ref(),
            SectionRef::EvenPageHeader => s.even_page_header.as_ref(),
            SectionRef::EvenPageFooter => s.even_page_footer.as_ref(),
            SectionRef::Details => Some(&s.details),
            SectionRef::GroupHeader(i) => self.def.groups.as_ref()?.get(i)?.header.as_ref(),
            SectionRef::GroupFooter(i) => self.def.groups.as_ref()?.get(i)?.footer.as_ref(),
        }
    }
    pub fn item(&self, band: &Band, mi: &MaterializedItem) -> Option<&Item> { self.section(band.section)?.items.get(mi.index) }
}

pub type ReportResolver<'a> = &'a dyn Fn(&str) -> Option<Arc<ReportDef>>;

#[derive(Default)]
pub struct RenderOptions<'a> {
    pub parameters: IndexMap<String, Value>,
    pub memory_data: IndexMap<String, Rows>,
    /// resolve string subreport references (path/URI) to definitions
    pub resolver: Option<ReportResolver<'a>>,
    /// clock for Today()/Now() in ms since the epoch; inject for reproducible output
    pub now: Option<f64>,
    /// when set, layout refuses reports that use features outside these entitlements
    pub entitlements: Option<&'a Entitlements>,
    /// host data provider for `sql`/`rest`/… sources (inline and memory sources are always handled by the core
    /// when no provider is given; a provider receives every source and may delegate to `DefaultDataProvider`)
    pub provider: Option<&'a dyn DataProvider>,
    /// most rows one report or subreport may lay out; the default is [`DEFAULT_MAX_ROWS`]
    pub max_rows: Option<usize>,
}

pub const DEFAULT_MAX_ROWS: usize = 1_000_000;

type GroupInfo = (Option<String>, Option<Value>, Option<usize>);
type EmitFn<'a> = dyn FnMut(&mut Vec<Band>, BandType, SectionRef, Option<&Section>, &EvalContext, GroupInfo, Option<usize>) -> R<()> + 'a;
/// runs a script hook (`report.scripts.onReportStart/onReportEnd/onDetailFormat`) against the live variable bag;
/// a `None` script is a no-op. See `run_hook` in `build_layout` for how it's wired to that bag.
type HookFn<'a> = dyn FnMut(Option<&str>, &EvalContext) -> R<()> + 'a;

const MAX_SUBREPORT_DEPTH: usize = 8;

/// type-aware ordering: numbers numerically, dates by time, nulls last (first when descending), else by UTF-16 code unit
pub fn compare_values(a: &Value, b: &Value) -> i32 {
    if a.strict_eq(b) { return 0; }
    if a.is_nullish() { return 1; }
    if b.is_nullish() { return -1; }
    match (a, b) {
        (Value::Num(x), Value::Num(y)) => if x < y { -1 } else { 1 },
        (Value::Date(x), Value::Date(y)) => if x < y { -1 } else if x > y { 1 } else { 0 },
        _ => {
            let (sa, sb) = (a.to_js_string(), b.to_js_string());
            if sa == sb { 0 } else if utf16_cmp(&sa, &sb) == std::cmp::Ordering::Less { -1 } else { 1 }
        }
    }
}

/// stable merge sort that never panics on an inconsistent comparator (unlike `slice::sort_by`)
pub fn stable_sort<T: Clone>(v: &mut Vec<T>, cmp: &mut dyn FnMut(&T, &T) -> i32) {
    if v.len() < 2 { return; }
    let mid = v.len() / 2;
    let mut right = v.split_off(mid);
    stable_sort(v, cmp);
    stable_sort(&mut right, cmp);
    let left = std::mem::take(v);
    let (mut i, mut j) = (0, 0);
    v.reserve(left.len() + right.len());
    while i < left.len() && j < right.len() {
        if cmp(&left[i], &right[j]) > 0 { v.push(right[j].clone()); j += 1; } else { v.push(left[i].clone()); i += 1; }
    }
    v.extend_from_slice(&left[i..]);
    v.extend_from_slice(&right[j..]);
}

fn eval_bool(expr: Option<&str>, ctx: &EvalContext) -> R<bool> {
    match expr { Some(e) if !e.is_empty() => Ok(evaluate(e, ctx)?.truthy()), _ => Ok(false) }
}

fn obj(m: Map) -> Value { Value::Object(Arc::new(m)) }

fn materialize_items(def: &Arc<ReportDef>, section: &Section, ctx: &EvalContext, opts: &RenderOptions, depth: usize) -> R<Vec<MaterializedItem>> {
    let mut out = vec![];
    for (index, item) in section.items.iter().enumerate() {
        let item_ctx = ctx.clone();
        if eval_bool(item.base().suppress_if.as_deref(), &item_ctx)? { continue; }
        let mut mi = MaterializedItem { index, ctx: item_ctx, sub: None };
        if let Item::Subreport { .. } = item {
            if depth < MAX_SUBREPORT_DEPTH {
                // a failed subreport renders as an empty placeholder
                mi.sub = resolve_subreport(item, &mi.ctx, opts, depth).ok().flatten().map(Box::new);
            }
        }
        out.push(mi);
    }
    let _ = def;
    Ok(out)
}

fn resolve_subreport(item: &Item, ctx: &EvalContext, opts: &RenderOptions, depth: usize) -> R<Option<LayoutResult>> {
    let Item::Subreport { report, links, .. } = item else { return Ok(None) };
    let sub_def: Arc<ReportDef> = match report {
        ReportRef::Path(p) => match opts.resolver.and_then(|r| r(p)) { Some(d) => d, None => return Ok(None) },
        ReportRef::Inline(d) => Arc::new((**d).clone()),
    };
    let mut sub_params: IndexMap<String, Value> = IndexMap::new();
    for l in links.iter().flatten() { sub_params.insert(l.parameter.clone(), evaluate(&l.expression, ctx)?); }
    let sub_opts = RenderOptions { parameters: sub_params, memory_data: opts.memory_data.clone(), resolver: opts.resolver, now: opts.now, entitlements: None, provider: opts.provider, max_rows: opts.max_rows };
    layout_sync(sub_def, &sub_opts, depth + 1)
}

fn layout_sync(def: Arc<ReportDef>, opts: &RenderOptions, depth: usize) -> R<Option<LayoutResult>> {
    let default_provider = DefaultDataProvider { memory_data: opts.memory_data.clone() };
    let provider: &dyn DataProvider = opts.provider.unwrap_or(&default_provider);
    let name = def.data_source.clone().or_else(|| def.data_sources.first().map(|d| d.name.clone()));
    if !def.data_sources.iter().any(|d| Some(&d.name) == name.as_ref()) { return Ok(None); }
    let mut parameters = opts.parameters.clone();
    for p in def.parameters.iter().flatten() {
        if parameters.get(&p.name).is_none_or(|v| matches!(v, Value::Undefined)) {
            parameters.insert(p.name.clone(), p.default_value.as_ref().map_or(Value::Undefined, Value::from_json));
        }
    }
    let rows = resolve_rows(&def, provider, &parameters)?;
    build_layout(def, rows, parameters, opts, depth).map(Some)
}

struct GroupNode { value: Value, rows: Vec<Value>, indices: Vec<usize>, children: Vec<GroupNode>, name: String, level_index: usize }

/// does any group in the list narrow its rows (selection or top-N)?
fn narrows(groups: &[GroupDef]) -> bool { groups.iter().any(|g| g.top_n.is_some() || g.having.as_deref().is_some_and(|h| !h.is_empty())) }

/// After selection / top-N the report's rows are the surviving groups' rows, top-level group by group, so a detail's row index is
/// its position there (this is what the reference implementation reports): remap the original indices.
fn renumber(nodes: &mut [GroupNode], pos: &HashMap<usize, usize>) {
    for n in nodes.iter_mut() {
        for i in n.indices.iter_mut() { *i = pos[i]; }
        renumber(&mut n.children, pos);
    }
}

/// accumulators for the report's running totals, advanced in print order
struct RtAcc { sum: f64, nums: usize, count: usize, min: Option<f64>, max: Option<f64>, set: std::collections::HashSet<Key> }
impl RtAcc { fn new() -> Self { RtAcc { sum: 0.0, nums: 0, count: 0, min: None, max: None, set: Default::default() } } }
struct RunningTotals { defs: Vec<crate::schema::RunningTotalDef>, acc: Vec<RtAcc>, base: EvalContext }
impl RunningTotals {
    fn new(defs: &[crate::schema::RunningTotalDef], base: &EvalContext) -> Self {
        RunningTotals { defs: defs.to_vec(), acc: defs.iter().map(|_| RtAcc::new()).collect(), base: base.clone() }
    }
    fn enter_group(&mut self, name: &str) {
        for (i, d) in self.defs.iter().enumerate() { if d.reset_group.as_deref() == Some(name) { self.acc[i] = RtAcc::new(); } }
    }
    fn row(&mut self, row: &Value, rows: &Rows) -> R<()> {
        let ctx = EvalContext { row: Some(row.clone()), rows: Some(rows.clone()), ..self.base.clone() };
        for i in 0..self.defs.len() {
            let d = &self.defs[i];
            if d.reset_when.as_deref().is_some_and(|e| !e.is_empty()) && evaluate(d.reset_when.as_deref().unwrap(), &ctx)?.truthy() { self.acc[i] = RtAcc::new(); }
            if d.when.as_deref().is_some_and(|e| !e.is_empty()) && !evaluate(d.when.as_deref().unwrap(), &ctx)?.truthy() { continue; }
            let v = if d.value.contains('(') || d.value.contains(' ') { evaluate(&d.value, &ctx)? } else { get_path(row, &d.value) };
            let a = &mut self.acc[i];
            let n = match &v { Value::Num(n) => *n, Value::Undefined | Value::Null => f64::NAN, Value::Str(s) if s.is_empty() => f64::NAN, other => other.to_number() };
            if !v.is_nullish() { a.count += 1; }
            if !n.is_nan() {
                a.sum += n; a.nums += 1;
                a.min = Some(a.min.map_or(n, |m| m.min(n)));
                a.max = Some(a.max.map_or(n, |m| m.max(n)));
            }
            a.set.insert(key_of(&v));
        }
        Ok(())
    }
    fn snapshot(&self) -> Value {
        let mut m = Map::new();
        for (d, a) in self.defs.iter().zip(&self.acc) {
            let v = match d.op.as_deref().unwrap_or("sum") {
                "count" => Value::Num(a.count as f64),
                "avg" => Value::Num(if a.nums > 0 { a.sum / a.nums as f64 } else { 0.0 }),
                "min" => a.min.map_or(Value::Null, Value::Num),
                "max" => a.max.map_or(Value::Null, Value::Num),
                "distinctcount" => Value::Num(a.set.len() as f64),
                _ => Value::Num(a.sum),
            };
            m.insert(d.name.clone(), v);
        }
        obj(m)
    }
}

/// the context with the running totals as of now
fn with_rt<'a>(c: &'a EvalContext, rt: &Option<RunningTotals>) -> std::borrow::Cow<'a, EvalContext> {
    match rt { Some(r) => std::borrow::Cow::Owned(EvalContext { running: Some(r.snapshot()), ..c.clone() }), None => std::borrow::Cow::Borrowed(c) }
}

fn node_ctx(base: &EvalContext, name: &str, n: &GroupNode) -> EvalContext {
    let mut scopes: IndexMap<String, Rows> = base.scopes.as_ref().map(|s| (**s).clone()).unwrap_or_default();
    let rows: Rows = Arc::new(n.rows.clone());
    scopes.insert(name.to_string(), rows.clone());
    let mut gv = Map::new();
    gv.insert(name.to_string(), n.value.clone());
    EvalContext { rows: Some(rows), scopes: Some(Arc::new(scopes)), group_values: Some(obj(gv)), ..base.clone() }
}

fn build_groups(rows: Vec<(usize, Value)>, groups: &[GroupDef], level_index: usize, base: &EvalContext) -> R<Vec<GroupNode>> {
    let Some(g) = groups.first() else { return Ok(vec![]) };
    let mut buckets: HashMap<Key, usize> = HashMap::new();
    let mut order: Vec<(Value, Vec<(usize, Value)>)> = vec![];
    let is_expr = g.field.contains('(') || g.field.contains(' ');
    for (i, r) in rows {
        let mut key = if is_expr { evaluate(&g.field, &EvalContext { row: Some(r.clone()), ..Default::default() })? } else { get_path(&r, &g.field) };
        if let Some(iv) = &g.interval { key = crate::expression::bucket_value(&key, iv); }
        let k = key_of(&key);
        match buckets.get(&k) {
            Some(&pos) => order[pos].1.push((i, r)),
            None => { buckets.insert(k, order.len()); order.push((key, vec![(i, r)])); }
        }
    }
    if g.sort.as_deref().is_some_and(|s| !s.is_empty()) {
        let desc = g.sort.as_deref() == Some("desc");
        stable_sort(&mut order, &mut |a, b| { let c = compare_values(&a.0, &b.0); if desc { -c } else { c } });
    }
    let name = g.name.clone().unwrap_or_else(|| g.field.clone());
    let rest = &groups[1..];
    let mk = |value: Value, sub: Vec<(usize, Value)>| -> R<GroupNode> {
        let children = if !rest.is_empty() { build_groups(sub.clone(), rest, level_index + 1, base)? } else { vec![] };
        // selection / top-N below this level shrink this group's rows to what survived
        let (indices, rows): (Vec<usize>, Vec<Value>) = if !rest.is_empty() && narrows(rest) {
            children.iter().flat_map(|c| c.indices.iter().copied().zip(c.rows.iter().cloned())).unzip()
        } else { sub.into_iter().unzip() };
        Ok(GroupNode { value, indices, rows, children, name: name.clone(), level_index })
    };
    let mut nodes = vec![];
    for (value, sub) in order { nodes.push(mk(value, sub)?); }
    let has_having = g.having.as_deref().is_some_and(|h| !h.is_empty());
    if !has_having && g.sort_by.is_none() && g.top_n.is_none() { return Ok(nodes); }

    if has_having {
        let expr = g.having.as_deref().unwrap();
        let mut kept = vec![];
        for n in nodes { if evaluate(expr, &node_ctx(base, &name, &n))?.truthy() { kept.push(n); } }
        nodes = kept;
    }
    let mut others: Option<GroupNode> = None;
    if let Some(t) = &g.top_n {
        let n = t.n.max(0.0).floor() as usize;
        let mut ranked: Vec<(Value, GroupNode)> = vec![];
        for node in nodes { let v = evaluate(&t.aggregate, &node_ctx(base, &name, &node))?; ranked.push((v, node)); }
        let original: Vec<usize> = (0..ranked.len()).collect();
        let mut idx = original.clone();
        stable_sort(&mut idx, &mut |a, b| -compare_values(&ranked[*a].0, &ranked[*b].0));
        let keep: Vec<usize> = idx.iter().copied().take(n).collect();
        let mut slots: Vec<Option<GroupNode>> = ranked.into_iter().map(|(_, g)| Some(g)).collect();
        if let Some(label) = &t.other_label {
            let mut merged: Vec<(usize, Value)> = vec![];
            for &i in &original {
                if keep.contains(&i) { continue; }
                let node = slots[i].as_ref().unwrap();
                merged.extend(node.indices.iter().copied().zip(node.rows.iter().cloned()));
            }
            if !merged.is_empty() { others = Some(mk(Value::str(label), merged)?); }
        }
        nodes = keep.iter().map(|&i| slots[i].take().unwrap()).collect();
    }
    if let Some(sb) = &g.sort_by {
        let mut keyed: Vec<(Value, GroupNode)> = vec![];
        for node in nodes { let v = evaluate(&sb.aggregate, &node_ctx(base, &name, &node))?; keyed.push((v, node)); }
        let sign = if sb.direction.as_deref() == Some("desc") { -1 } else { 1 };
        let mut idx: Vec<usize> = (0..keyed.len()).collect();
        stable_sort(&mut idx, &mut |a, b| sign * compare_values(&keyed[*a].0, &keyed[*b].0));
        let mut slots: Vec<Option<GroupNode>> = keyed.into_iter().map(|(_, g)| Some(g)).collect();
        nodes = idx.iter().map(|&i| slots[i].take().unwrap()).collect();
    }
    if let Some(o) = others { nodes.push(o); }
    Ok(nodes)
}

pub fn layout(def: Arc<ReportDef>, opts: &RenderOptions) -> R<LayoutResult> {
    if let Some(ent) = opts.entitlements {
        let resolve = |p: &str| opts.resolver.and_then(|r| r(p)).map(|a| (*a).clone());
        ent.assert_licensed(&def, Some(&resolve))?;
    }
    let default_provider = DefaultDataProvider { memory_data: opts.memory_data.clone() };
    let provider: &dyn DataProvider = opts.provider.unwrap_or(&default_provider);
    let mut parameters = opts.parameters.clone();
    for p in def.parameters.iter().flatten() {
        let undef = |m: &IndexMap<String, Value>| m.get(&p.name).is_none_or(|v| matches!(v, Value::Undefined));
        if undef(&parameters) { parameters.insert(p.name.clone(), p.default_value.as_ref().map_or(Value::Undefined, Value::from_json)); }
        if p.required == Some(true) && undef(&parameters) { return Err(LayoutError(format!("Required parameter '{}' not supplied", p.name))); }
    }
    let rows = resolve_rows(&def, provider, &parameters)?;
    build_layout(def, rows, parameters, opts, 0)
}

fn build_layout(def: Arc<ReportDef>, rows_in: Rows, parameters: IndexMap<String, Value>, opts: &RenderOptions, depth: usize) -> R<LayoutResult> {
    let max_rows = opts.max_rows.unwrap_or(DEFAULT_MAX_ROWS);
    if rows_in.len() > max_rows { return Err(LayoutError(format!("The data source returned {} rows; the limit is {max_rows} (request limits.maxRows)", rows_in.len()))); }
    let params_value = obj(parameters.clone().into_iter().collect());
    let mut rows: Vec<Value> = rows_in.to_vec();

    if let Some(filter) = def.filter.as_deref().filter(|f| !f.is_empty()) {
        let mut kept = vec![];
        for r in rows {
            let ctx = EvalContext { parameters: Some(params_value.clone()), row: Some(r.clone()), ..Default::default() };
            if eval_bool(Some(filter), &ctx)? { kept.push(r); }
        }
        rows = kept;
    }

    if let Some(sorts) = def.sort.as_ref().filter(|s| !s.is_empty()) {
        stable_sort(&mut rows, &mut |a, b| {
            for s in sorts {
                let c = compare_values(&get_path(a, &s.field), &get_path(b, &s.field));
                if c != 0 { return if s.direction.as_deref() == Some("desc") { -c } else { c }; }
            }
            0
        });
    }

    let rows_arc: Rows = Arc::new(rows);
    let mut vars = Map::new();
    vars.insert("__reportName".into(), Value::str(def.name.as_deref().unwrap_or("")));
    if let Some(n) = opts.now { vars.insert("__now".into(), Value::Date(n)); }
    if let Some(c) = &def.culture {
        let mut m = Map::new();
        if let Some(x) = &c.locale { m.insert("locale".into(), Value::str(x)); }
        if let Some(x) = &c.currency { m.insert("currency".into(), Value::str(x)); }
        if let Some(x) = &c.time_zone { m.insert("timeZone".into(), Value::str(x)); }
        vars.insert("__culture".into(), Value::Object(Arc::new(m)));
    }
    // one mutable "live" bag per report (or subreport) instance, read/written by script hooks via SetVar/GetVar.
    // Every band's own ctx gets a frozen *snapshot* of it (`snap_vars`, below) taken at the moment that band is
    // built, in print order — never this same live reference — so a band already laid out keeps reading the
    // values it saw at the time, however much later its items are evaluated (rendering happens lazily, after
    // this whole function, and thus after every hook, has already run).
    let live_vars: Rc<RefCell<Map>> = Rc::new(RefCell::new(vars));
    let snap_vars = || -> Value { Value::Object(Arc::new(live_vars.borrow().clone())) };
    // runs a hook against the live bag itself, so SetVar persists for the bands that follow
    let mut run_hook = |script: Option<&str>, ctx_base: &EvalContext| -> R<()> {
        if script.is_some() {
            let hook_ctx = EvalContext { script_vars: Some(live_vars.clone()), ..ctx_base.clone() };
            run_script(script, &hook_ctx)?;
        }
        Ok(())
    };
    let mut report_scope: IndexMap<String, Rows> = IndexMap::new();
    report_scope.insert("report".into(), rows_arc.clone());
    let base = EvalContext {
        parameters: Some(params_value),
        scopes: Some(Arc::new(report_scope)),
        variables: Some(snap_vars()),
        group_values: Some(obj(Map::new())),
        ..Default::default()
    };

    // groups are built first: selection and top-N narrow the report's rows to the groups that survive
    let groups: &[GroupDef] = def.groups.as_deref().unwrap_or(&[]);
    let mut tree = if groups.is_empty() { vec![] } else { build_groups(rows_arc.iter().cloned().enumerate().collect(), groups, 0, &base)? };
    if narrows(groups) {
        let pos: HashMap<usize, usize> = tree.iter().flat_map(|n| n.indices.iter().copied()).enumerate().map(|(p, i)| (i, p)).collect();
        renumber(&mut tree, &pos);
    }
    let rows_arc: Rows = if narrows(groups) { Arc::new(tree.iter().flat_map(|n| n.rows.iter().cloned()).collect()) } else { rows_arc };
    let base = if narrows(groups) {
        let mut sc: IndexMap<String, Rows> = IndexMap::new();
        sc.insert("report".into(), rows_arc.clone());
        EvalContext { scopes: Some(Arc::new(sc)), ..base }
    } else { base };

    let mut bands: Vec<Band> = vec![];
    let report_ctx = EvalContext { rows: Some(rows_arc.clone()), ..base.clone() };
    let secs = &def.sections;
    let mut emit = |bands: &mut Vec<Band>, kind: BandType, sref: SectionRef, section: Option<&Section>, ctx: &EvalContext, extra: (Option<String>, Option<Value>, Option<usize>), row_index: Option<usize>| -> R<()> {
        let Some(section) = section else { return Ok(()) };
        // a fresh, independent copy of the live bag, frozen at the exact moment this band's context is
        // finalized for storage — see the comment on `live_vars`, above
        let ctx = EvalContext { variables: Some(snap_vars()), ..ctx.clone() };
        if eval_bool(section.suppress_if.as_deref(), &ctx)? { return Ok(()); }
        bands.push(Band {
            kind, section: sref, group_name: extra.0, group_value: extra.1, group_level: extra.2, row_index,
            items: materialize_items(&def, section, &ctx, opts, depth)?, ctx: ctx.clone(),
        });
        Ok(())
    };
    let none = (None, None, None);

    let mut rt = def.running_totals.as_ref().filter(|r| !r.is_empty()).map(|r| RunningTotals::new(r, &base));
    let scripts = def.scripts.as_ref();
    run_hook(scripts.and_then(|s| s.on_report_start.as_deref()), &report_ctx)?;
    emit(&mut bands, BandType::ReportHeader, SectionRef::ReportHeader, secs.report_header.as_ref(), &with_rt(&report_ctx, &rt), none.clone(), None)?;

    if groups.is_empty() {
        for (i, row) in rows_arc.iter().enumerate() {
            let ctx = EvalContext { row: Some(row.clone()), rows: Some(rows_arc.clone()), ..base.clone() };
            if let Some(r) = rt.as_mut() { r.row(row, &rows_arc)?; }
            run_hook(scripts.and_then(|s| s.on_detail_format.as_deref()), &ctx)?;
            emit(&mut bands, BandType::Details, SectionRef::Details, Some(&secs.details), &with_rt(&ctx, &rt), none.clone(), Some(i))?;
        }
    } else {
        #[allow(clippy::too_many_arguments)]
        fn walk(node: &GroupNode, level: usize, parent: &EvalContext, rows_arc: &Rows, groups: &[GroupDef], secs: &crate::schema::Sections, bands: &mut Vec<Band>,
                emit: &mut EmitFn, rt: &mut Option<RunningTotals>, on_detail_format: Option<&str>, run_hook: &mut HookFn) -> R<()> {
            let mut scopes: IndexMap<String, Rows> = parent.scopes.as_ref().map(|s| (**s).clone()).unwrap_or_default();
            scopes.insert("report".into(), rows_arc.clone());
            scopes.insert(node.name.clone(), Arc::new(node.rows.clone()));
            let mut gv: Map = match &parent.group_values { Some(Value::Object(m)) => (**m).clone(), _ => Map::new() };
            gv.insert(node.name.clone(), node.value.clone());
            let ctx = EvalContext { scopes: Some(Arc::new(scopes)), group_values: Some(obj(gv)), rows: Some(Arc::new(node.rows.clone())), ..parent.clone() };
            let gdef = &groups[node.level_index];
            let extra = || (Some(node.name.clone()), Some(node.value.clone()), Some(level));
            if let Some(r) = rt.as_mut() { r.enter_group(&node.name); }
            emit(bands, BandType::GroupHeader, SectionRef::GroupHeader(node.level_index), gdef.header.as_ref(), &with_rt(&ctx, rt), extra(), None)?;
            if !node.children.is_empty() {
                for c in &node.children { walk(c, level + 1, &ctx, rows_arc, groups, secs, bands, emit, rt, on_detail_format, run_hook)?; }
            } else {
                let node_rows = ctx.rows.clone();
                for (k, row) in node.rows.iter().enumerate() {
                    if let Some(r) = rt.as_mut() { r.row(row, node_rows.as_ref().unwrap())?; }
                    let dctx = EvalContext { row: Some(row.clone()), rows: node_rows.clone(), ..with_rt(&ctx, rt).into_owned() };
                    run_hook(on_detail_format, &dctx)?;
                    emit(bands, BandType::Details, SectionRef::Details, Some(&secs.details), &dctx, (None, None, None), Some(node.indices[k]))?;
                }
            }
            emit(bands, BandType::GroupFooter, SectionRef::GroupFooter(node.level_index), gdef.footer.as_ref(), &with_rt(&ctx, rt), extra(), None)?;
            Ok(())
        }
        let on_detail_format = scripts.and_then(|s| s.on_detail_format.as_deref());
        for node in &tree { walk(node, 1, &base, &rows_arc, groups, secs, &mut bands, &mut emit, &mut rt, on_detail_format, &mut run_hook)?; }
    }

    run_hook(scripts.and_then(|s| s.on_report_end.as_deref()), &report_ctx)?;
    emit(&mut bands, BandType::ReportFooter, SectionRef::ReportFooter, secs.report_footer.as_ref(), &with_rt(&report_ctx, &rt), none, None)?;
    suppress_duplicates(&def, &mut bands);
    Ok(LayoutResult { bands, parameters, row_count: rows_arc.len(), def })
}

/// Field items with `suppressIfDuplicated` disappear when their value equals the same item's value in the previous band of the
/// same section; every group header starts afresh (mirrors the TypeScript reference).
fn suppress_duplicates(def: &Arc<ReportDef>, bands: &mut [Band]) {
    let probe = LayoutResult { bands: vec![], parameters: IndexMap::new(), row_count: 0, def: def.clone() };
    let wants = |b: &Band, mi: &MaterializedItem| -> bool {
        matches!(probe.item(b, mi), Some(it @ Item::Field { .. }) if it.base().suppress_if_duplicated == Some(true))
    };
    let mut last: std::collections::HashMap<(SectionRef, usize), Value> = std::collections::HashMap::new();
    for b in bands.iter_mut() {
        if b.kind == BandType::GroupHeader { last.clear(); }
        if !b.items.iter().any(|mi| wants(b, mi)) { continue; }
        let section = b.section;
        let old = std::mem::take(&mut b.items);
        let mut kept = Vec::with_capacity(old.len());
        for mi in old {
            let Some(Item::Field { value, .. }) = probe.section(section).and_then(|s| s.items.get(mi.index)).filter(|it| it.base().suppress_if_duplicated == Some(true)) else { kept.push(mi); continue };
            let v = match crate::expression::evaluate(value, &mi.ctx) { Ok(v) => v, Err(_) => { kept.push(mi); continue } };
            let dup = last.get(&(section, mi.index)).is_some_and(|prev| (prev.is_nullish() && v.is_nullish()) || compare_values(prev, &v) == 0);
            last.insert((section, mi.index), v);
            if !dup { kept.push(mi); }
        }
        b.items = kept;
    }
}
