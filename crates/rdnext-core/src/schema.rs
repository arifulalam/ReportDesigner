//! Report definition schema v1 — serde mirror of packages/core/src/schema.ts.
//! Unknown fields are ignored so newer definitions still load in older engines.
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value as Json;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum DataSourceType { Sql, Json, Inline, Rest, Graphql, Memory }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DataSourceDef {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: DataSourceType,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub connection: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub query: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub rows: Option<Vec<IndexMap<String, Json>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub children_field: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum ParameterType { String, Number, Integer, Date, Datetime, Boolean, Currency }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ParamValue { pub label: String, pub value: Json }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DynamicValues {
    pub source: String,
    pub label_field: String,
    pub value_field: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub depends_on: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ParameterDef {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: ParameterType,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub required: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub default_value: Option<Json>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub multi_value: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub allow_range: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub values: Option<Vec<ParamValue>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub dynamic_values: Option<DynamicValues>,
}

// ---------- style ----------
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum FontWeight { Keyword(String), Number(f64) }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum Padding { All(f64), Sides([f64; 4]) }

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Border {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub color: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct BorderSides {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub top: Option<Border>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub right: Option<Border>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub bottom: Option<Border>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub left: Option<Border>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum BorderDef { Uniform(Border), Sides(BorderSides) }

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Style {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub font_family: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub font_size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub font_weight: Option<FontWeight>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub font_style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub text_decoration: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub background_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub horizontal_align: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub vertical_align: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub padding: Option<Padding>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub border: Option<BorderDef>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub format: Option<String>,
}

// ---------- items ----------
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Conditional { pub expression: String, pub style: Style }

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ItemBase {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub style: Option<Style>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub conditional: Option<Vec<Conditional>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub suppress_if: Option<String>,
    /// field items only: hide the value when it equals the previous row's value in the same section
    #[serde(default, skip_serializing_if = "Option::is_none")] pub suppress_if_duplicated: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub link: Option<String>,
    /// drill-through to another report (ignored when `link` is set)
    #[serde(default, skip_serializing_if = "Option::is_none")] pub drill: Option<DrillDef>,
    /// switch for another item of the same section (its `id`)
    #[serde(default, skip_serializing_if = "Option::is_none")] pub toggle: Option<ToggleDef>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToggleDef {
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub start_hidden: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DrillDef {
    pub report: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub parameters: Option<std::collections::BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub base: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Barcode {
    #[serde(flatten)] pub base: ItemBase,
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub symbology: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum ReportRef { Path(String), Inline(Box<ReportDef>) }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SubreportLink { pub parameter: String, pub expression: String }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CrosstabAxis { pub field: String, #[serde(default, skip_serializing_if = "Option::is_none")] pub label: Option<String> }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CrosstabValue { pub expression: String, #[serde(default, skip_serializing_if = "Option::is_none")] pub label: Option<String> }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Item {
    Text { #[serde(flatten)] base: ItemBase, text: String },
    Field {
        #[serde(flatten)] base: ItemBase,
        value: String,
        #[serde(default, rename = "aggregateScope", skip_serializing_if = "Option::is_none")] aggregate_scope: Option<String>,
    },
    Line { #[serde(flatten)] base: ItemBase, #[serde(default, skip_serializing_if = "Option::is_none")] direction: Option<String> },
    Box { #[serde(flatten)] base: ItemBase },
    Image { #[serde(flatten)] base: ItemBase, source: String, #[serde(default, skip_serializing_if = "Option::is_none")] sizing: Option<String> },
    Barcode(Barcode),
    Qrcode(Barcode),
    Chart {
        #[serde(flatten)] base: ItemBase,
        #[serde(rename = "chartType")] chart_type: String,
        #[serde(rename = "categoryField")] category_field: String,
        #[serde(default, rename = "seriesField", skip_serializing_if = "Option::is_none")] series_field: Option<String>,
        #[serde(rename = "valueExpression")] value_expression: String,
        #[serde(default, skip_serializing_if = "Option::is_none")] title: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")] min: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")] max: Option<f64>,
        #[serde(default, rename = "endExpression", skip_serializing_if = "Option::is_none")] end_expression: Option<String>,
        #[serde(default, rename = "targetField", skip_serializing_if = "Option::is_none")] target_field: Option<String>,
    },
    Subreport {
        #[serde(flatten)] base: ItemBase,
        report: ReportRef,
        #[serde(default, skip_serializing_if = "Option::is_none")] links: Option<Vec<SubreportLink>>,
        #[serde(default, rename = "onDemand", skip_serializing_if = "Option::is_none")] on_demand: Option<bool>,
    },
    Crosstab { #[serde(flatten)] base: ItemBase, rows: Vec<CrosstabAxis>, columns: Vec<CrosstabAxis>, values: Vec<CrosstabValue> },
    Richtext { #[serde(flatten)] base: ItemBase, html: String },
    Checkbox { #[serde(flatten)] base: ItemBase, value: String },
    Sparkline {
        #[serde(flatten)] base: ItemBase,
        #[serde(rename = "valueField")] value_field: String,
        #[serde(default, rename = "sparkType", skip_serializing_if = "Option::is_none")] spark_type: Option<String>,
    },
    Pagebreak { #[serde(flatten)] base: ItemBase },
}

impl Item {
    pub fn type_name(&self) -> &'static str {
        match self {
            Item::Text { .. } => "text", Item::Field { .. } => "field", Item::Line { .. } => "line", Item::Box { .. } => "box",
            Item::Image { .. } => "image", Item::Barcode(_) => "barcode", Item::Qrcode(_) => "qrcode", Item::Chart { .. } => "chart",
            Item::Subreport { .. } => "subreport", Item::Crosstab { .. } => "crosstab", Item::Richtext { .. } => "richtext",
            Item::Checkbox { .. } => "checkbox", Item::Sparkline { .. } => "sparkline", Item::Pagebreak { .. } => "pagebreak",
        }
    }
    pub fn base(&self) -> &ItemBase {
        match self {
            Item::Text { base, .. } | Item::Field { base, .. } | Item::Line { base, .. } | Item::Box { base } | Item::Image { base, .. }
            | Item::Chart { base, .. } | Item::Subreport { base, .. } | Item::Crosstab { base, .. } | Item::Richtext { base, .. }
            | Item::Checkbox { base, .. } | Item::Sparkline { base, .. } | Item::Pagebreak { base } => base,
            Item::Barcode(b) | Item::Qrcode(b) => &b.base,
        }
    }
}

// ---------- sections / report ----------
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub min_height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub can_grow: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub can_shrink: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub keep_together: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub bookmark: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub new_page_before: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub new_page_after: Option<bool>,
    /// print this section at the bottom of its page; the page ends after it
    #[serde(default, skip_serializing_if = "Option::is_none")] pub print_at_bottom: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub underlay_following: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub suppress_if: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub style: Option<Style>,
    #[serde(default)] pub items: Vec<Item>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SortBy { pub aggregate: String, #[serde(default, skip_serializing_if = "Option::is_none")] pub direction: Option<String> }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TopN { pub n: f64, pub aggregate: String, #[serde(default, rename = "otherLabel", skip_serializing_if = "Option::is_none")] pub other_label: Option<String> }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GroupDef {
    pub field: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub sort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub keep_together: Option<bool>,
    /// print the group header again at the top of every page the group continues onto
    #[serde(default, skip_serializing_if = "Option::is_none")] pub repeat_header: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub reset_page_number: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub interval: Option<Interval>,
    #[serde(default, rename = "sortBy", skip_serializing_if = "Option::is_none")] pub sort_by: Option<SortBy>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub having: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub top_n: Option<TopN>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub header: Option<Section>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub footer: Option<Section>,
}

/// A running total (see `RunningTotalDef` in the TypeScript schema).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunningTotalDef {
    pub name: String,
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub op: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub when: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub reset_group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub reset_when: Option<String>,
}

/// Group on ranges instead of distinct values (see `GroupDef.interval` in the TypeScript schema).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Interval {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub unit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub chars: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Margins { pub top: f64, pub right: f64, pub bottom: f64, pub left: f64 }

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PageSetup {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub size: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub orientation: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub margins: Option<Margins>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub columns: Option<Columns>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub mirror_margins: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Columns { pub count: u32, #[serde(default, skip_serializing_if = "Option::is_none")] pub gap: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] pub direction: Option<String> }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SortDef { pub field: String, #[serde(default, skip_serializing_if = "Option::is_none")] pub direction: Option<String> }

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Sections {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub report_header: Option<Section>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub page_header: Option<Section>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub report_footer: Option<Section>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub page_footer: Option<Section>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub first_page_header: Option<Section>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub first_page_footer: Option<Section>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub even_page_header: Option<Section>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub even_page_footer: Option<Section>,
    pub details: Section,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Scripts {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub on_report_start: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub on_report_end: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub on_detail_format: Option<String>,
}

/// thermal-printer output (`format: "escpos"`): characters per line (default from the page width), cut after the last line (default true), open the cash drawer first
/// label-printer output (`format: "zpl"` or `"epl"`): dots per inch the printer is set to (default 203)
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct LabelDef {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub dpi: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct PosDef {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub columns: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub cut: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub drawer: Option<bool>,
    /// "auto" (default): text the code page cannot show (Bangla, ...), QR codes, barcodes, shapes and PNG pictures print as bitmaps; "off": text only
    #[serde(default, skip_serializing_if = "Option::is_none")] pub raster: Option<String>,
}

/// report-level locale, currency and time zone (see culture.rs)
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CultureDef {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub locale: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub currency: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub time_zone: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReportDef {
    pub version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub data_source: Option<String>,
    #[serde(default)] pub data_sources: Vec<DataSourceDef>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub parameters: Option<Vec<ParameterDef>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub page_setup: Option<PageSetup>,
    pub sections: Sections,
    #[serde(default, rename = "runningTotals", skip_serializing_if = "Option::is_none")] pub running_totals: Option<Vec<RunningTotalDef>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub groups: Option<Vec<GroupDef>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub sort: Option<Vec<SortDef>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub filter: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub culture: Option<CultureDef>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub pos: Option<PosDef>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub label: Option<LabelDef>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub styles: Option<IndexMap<String, Style>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub scripts: Option<Scripts>,
}

impl ReportDef {
    pub fn from_json(s: &str) -> Result<ReportDef, serde_json::Error> { serde_json::from_str(s) }
}

impl Style {
    /// `{...self, ...over}` — fields set in `over` win (shallow, like the reference)
    pub fn overlay(&self, over: &Style) -> Style {
        macro_rules! pick { ($f:ident) => { over.$f.clone().or_else(|| self.$f.clone()) }; }
        Style {
            font_family: pick!(font_family), font_size: pick!(font_size), font_weight: pick!(font_weight), font_style: pick!(font_style),
            text_decoration: pick!(text_decoration), color: pick!(color), background_color: pick!(background_color),
            horizontal_align: pick!(horizontal_align), vertical_align: pick!(vertical_align), padding: pick!(padding),
            border: pick!(border), format: pick!(format),
        }
    }
}
