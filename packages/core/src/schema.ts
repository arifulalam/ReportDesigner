/**
 * Report Definition Schema — TypeScript types (source of truth for JSON Schema v1)
 *
 * A report definition is a plain JSON object. These types mirror the JSON so the
 * same file can be authored by hand, generated programmatically, or produced by
 * the visual designer.
 */

// ---------- Data sources ----------

export type DataSourceType =
  | 'sql'
  | 'json'          // inline or URL-returned JSON array
  | 'inline'        // literal rows embedded in the definition
  | 'rest'
  | 'graphql'
  | 'memory';       // provided programmatically by the host app

export interface DataSourceDef {
  name: string;
  type: DataSourceType;
  /** Connection string, URL, or env placeholder like {{env.DB_MAIN}} */
  connection?: string;
  /** SQL text, or a JMESPath/JSONPath-ish extraction for json/rest */
  query?: string;
  /** For type=inline: the actual rows */
  rows?: Record<string, unknown>[];
  /** Field name of the row's unique children array when nested data is used */
  childrenField?: string;
}

// ---------- Parameters ----------

export type ParameterType =
  | 'string' | 'number' | 'integer' | 'date' | 'datetime'
  | 'boolean' | 'currency';

export interface ParameterDef {
  name: string;
  type: ParameterType;
  prompt?: string;
  required?: boolean;
  defaultValue?: unknown;
  /** allow multiple selection */
  multiValue?: boolean;
  /** allow a {min,max} range instead of single value */
  allowRange?: boolean;
  /** static list or query-backed values */
  values?: { label: string; value: unknown }[];
  /** dynamic values: { source: "dsName", labelField, valueField, dependsOn?: ["otherParam"] } */
  dynamicValues?: {
    source: string;
    labelField: string;
    valueField: string;
    dependsOn?: string[];
  };
}

// ---------- Style ----------

export interface Style {
  fontFamily?: string;
  fontSize?: number;          // pt
  fontWeight?: 'normal' | 'bold' | number;
  fontStyle?: 'normal' | 'italic';
  textDecoration?: 'none' | 'underline' | 'line-through';
  color?: string;
  backgroundColor?: string;
  horizontalAlign?: 'left' | 'center' | 'right' | 'justify';
  verticalAlign?: 'top' | 'middle' | 'bottom';
  padding?: number | [number, number, number, number]; // pt or [t,r,b,l]
  border?: Border | { top?: Border; right?: Border; bottom?: Border; left?: Border };
  format?: string;            // display format mask e.g. "#,##0.00", "yyyy-MM-dd"
}

export interface Border {
  style?: 'none' | 'solid' | 'dashed' | 'dotted' | 'double';
  width?: number;             // pt
  color?: string;
}

// ---------- Items ----------

export type ItemType =
  | 'text' | 'field' | 'line' | 'box' | 'image' | 'barcode' | 'qrcode'
  | 'chart' | 'subreport' | 'crosstab' | 'richtext' | 'checkbox'
  | 'sparkline' | 'pagebreak';

interface ItemBase {
  id?: string;
  type: ItemType;
  /** absolute position inside the section, pt */
  x?: number; y?: number;
  width?: number; height?: number;
  style?: Style;
  /** conditional formatting — property overrides when expression is truthy */
  conditional?: { expression: string; style: Style }[];
  /** suppression condition — hide when truthy */
  suppressIf?: string;
  /** field items only: hide the value when it equals the previous row's value in the same section (Crystal "Suppress if duplicated"); the memory resets at every group header */
  suppressIfDuplicated?: boolean;
  /** make the item a hyperlink; a URL template such as "https://example.com/orders/{OrderId}" or "mailto:{Email}" (HTML anchor, PDF link) */
  link?: string;
  /** drill-through to another report: becomes a link to `base` (default "?report={report}") with the parameters appended as a query string; ignored when `link` is set */
  drill?: DrillDef;
  /** make this item a switch for another item of the same section (its `id`): clicking it in the HTML output shows or hides the target; the PDF shows the initial state */
  toggle?: { target: string; /** default true: the target starts collapsed */ startHidden?: boolean };
}

export interface DrillDef {
  /** name of the target report, substituted for `{report}` in `base` */
  report: string;
  /** target parameter name -> value template such as "{Customer}" (sorted by name, URL-encoded) */
  parameters?: Record<string, string>;
  /** URL template for the viewer that opens the target, e.g. "/viewer/{report}"; default "?report={report}" */
  base?: string;
}

export interface TextItem extends ItemBase { type: 'text'; text: string; }
export interface FieldItem extends ItemBase {
  type: 'field';
  /** field path "Customer.Name" or aggregate "Sum(Amount)" or "RunningSum(Amount)" */
  value: string;
  /** aggregate scope: "report" | group name; default nearest enclosing group or report */
  aggregateScope?: string;
}
export interface LineItem extends ItemBase { type: 'line'; direction?: 'horizontal' | 'vertical'; }
export interface BoxItem extends ItemBase { type: 'box'; }
export interface ImageItem extends ItemBase {
  type: 'image';
  source: string;             // URL, base64, or field expression {Field}
  sizing?: 'clip' | 'fit' | 'stretch' | 'fitProportional';
}
export interface BarcodeItem extends ItemBase {
  type: 'barcode' | 'qrcode';
  value: string;              // field/expression
  symbology?: 'code39' | 'code128' | 'ean13' | 'qr';
}
export interface ChartItem extends ItemBase {
  type: 'chart';
  chartType: 'bar' | 'line' | 'pie' | 'area' | 'donut' | 'scatter' | 'radar'
    | 'funnel' | 'gauge' | 'gantt' | 'histogram' | 'heatmap' | 'treemap'
    | 'sankey' | 'waterfall';
  /** category field, series groupings, value expression */
  categoryField: string;
  seriesField?: string;
  valueExpression: string;    // usually an aggregate like "Sum(Amount)"
  title?: string;
  /** gauge scale (default 0 to 100) */
  min?: number;
  max?: number;
  /** gantt: expression for the end of each task (`valueExpression` is its start); dates are drawn as dates */
  endExpression?: string;
  /** sankey: field (or expression) of the flow's target node; `categoryField` is its source and `valueExpression` its size */
  targetField?: string;
}
export interface SubreportItem extends ItemBase {
  type: 'subreport';
  /** nested report definition or path/URI to one */
  report: ReportDef | string;
  /** map parent fields/expressions to subreport parameters */
  links?: { parameter: string; expression: string }[];
  onDemand?: boolean;
}
export interface CrosstabItem extends ItemBase {
  type: 'crosstab';
  rows: { field: string; label?: string }[];
  columns: { field: string; label?: string }[];
  values: { expression: string; label?: string }[];
}
export interface RichTextItem extends ItemBase { type: 'richtext'; html: string; }
export interface CheckboxItem extends ItemBase { type: 'checkbox'; value: string; }
export interface SparklineItem extends ItemBase {
  type: 'sparkline';
  valueField: string;
  sparkType?: 'line' | 'bar' | 'winloss';
}
export interface PageBreakItem extends ItemBase { type: 'pagebreak'; }

export type Item =
  | TextItem | FieldItem | LineItem | BoxItem | ImageItem | BarcodeItem
  | ChartItem | SubreportItem | CrosstabItem | RichTextItem
  | CheckboxItem | SparklineItem | PageBreakItem;

// ---------- Sections ----------

export type SectionType =
  | 'reportHeader' | 'pageHeader'
  | 'groupHeader' | 'details' | 'groupFooter'
  | 'pageFooter' | 'reportFooter';

export interface Section {
  /** explicit type when defined standalone; groups carry their own headers/footers */
  height?: number;            // pt — auto-grow when omitted
  minHeight?: number;
  canGrow?: boolean;          // default true
  canShrink?: boolean;
  keepTogether?: boolean;
  newPageBefore?: boolean;
  newPageAfter?: boolean;
  /** bookmark template, e.g. "{Customer}": a link target (`link: "#<name>"`) and, in the PDF, an entry of the document map (outline) nested by group level */
  bookmark?: string;
  /** print this section at the bottom of its page (just above the page footer); the page ends after it */
  printAtBottom?: boolean;
  /** underlay following sections (watermark/overlay effect) */
  underlayFollowing?: boolean;
  suppressIf?: string;
  style?: Style;
  items: Item[];
}

export interface GroupDef {
  /** group key — field path or expression */
  field: string;
  name?: string;
  sort?: 'asc' | 'desc';
  /** keep whole group on one page if it fits */
  keepTogether?: boolean;
  /** print the group header again at the top of every page the group continues onto (Crystal "Repeat group header on each page") */
  repeatHeader?: boolean;
  /** each new instance of this group starts on a new page and restarts PageNum()/TotalPages() (Crystal "Reset page number after") */
  resetPageNumber?: boolean;
  /**
   * group on ranges instead of distinct values; the group value becomes the start of its range:
   * `unit` — date periods (hour, day, ISO week starting Monday, month, quarter, year), value is a Date;
   * `size` — numeric ranges of that width, value is the lower bound;
   * `chars` — alphabetic groups on the first N characters, upper-cased.
   */
  interval?: { unit?: 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year'; size?: number; chars?: number };
  /** order the groups by an aggregate of their rows instead of by key, e.g. { aggregate: "Sum(Amount)", direction: "desc" } */
  sortBy?: { aggregate: string; direction?: 'asc' | 'desc' };
  /** group selection: keep only the groups for which this expression is true, e.g. "Sum(Amount) > 1000"; report totals then cover the kept groups only */
  having?: string;
  /** top-N filtering e.g. { n: 5, aggregate: "Sum(Amount)", otherLabel: "Others" } */
  topN?: { n: number; aggregate: string; otherLabel?: string };
  header?: Section;
  footer?: Section;
}

/**
 * A running total (Crystal Reports "running total field"): accumulates `value` over the rows that satisfy `when`, in print order,
 * and restarts on a group change or a condition. Read it anywhere with `{RunningTotal("name")}`; in a group footer it shows the
 * total after the group's last row.
 */
export interface RunningTotalDef {
  name: string;
  /** field path or expression evaluated for every row, e.g. "Amount" or "Qty * Price" */
  value: string;
  op?: 'sum' | 'count' | 'avg' | 'min' | 'max' | 'distinctcount';
  /** only rows for which this expression is true are accumulated (default: every row) */
  when?: string;
  /** restart at the start of every instance of this group (by group name) */
  resetGroup?: string;
  /** restart before any row for which this expression is true */
  resetWhen?: string;
}

// ---------- Report ----------

export interface PageSetup {
  size?: 'A4' | 'Letter' | 'Legal' | 'A3' | 'custom';
  width?: number; height?: number;      // pt for custom
  orientation?: 'portrait' | 'landscape';
  margins?: { top: number; right: number; bottom: number; left: number }; // pt
  /** newspaper / label-sheet columns: consecutive details bands are packed side by side, left to right, then down */
  columns?: { count: number; gap?: number; direction?: 'across' | 'down' };
  /** duplex/book printing: on even pages the left and right margins swap (HTML and PDF) */
  mirrorMargins?: boolean;
}

export interface SortDef { field: string; direction?: 'asc' | 'desc'; }

export interface ReportDef {
  version: '1.0';
  name?: string;
  /** data source backing the details band */
  dataSource?: string;
  dataSources: DataSourceDef[];
  parameters?: ParameterDef[];
  pageSetup?: PageSetup;

  sections: {
    reportHeader?: Section;
    pageHeader?: Section;
    reportFooter?: Section;
    pageFooter?: Section;
    /** page-header/footer variants: the first physical page, and even physical pages (odd pages use pageHeader/pageFooter); an empty section prints nothing */
    firstPageHeader?: Section;
    firstPageFooter?: Section;
    evenPageHeader?: Section;
    evenPageFooter?: Section;
    details: Section;
  };

  /** running totals, readable with RunningTotal("name") */
  runningTotals?: RunningTotalDef[];
  groups?: GroupDef[];                  // outermost first
  sort?: SortDef[];

  /** record selection — expression evaluated per row, false drops the row */
  /** locale-aware numbers/dates, currency and time zone (see docs/concepts.md); absent = plain, locale-free output */
  /** thermal receipt output (format "escpos"): characters per line (default from the page width), cut after the last line (default true), open the cash drawer first, raster "off" keeps the output text-only (default: Bangla and other scripts, QR codes, barcodes, pictures and charts print as bitmaps, Rust engine) */
  pos?: { columns?: number; cut?: boolean; drawer?: boolean; raster?: 'auto' | 'off' };
  /** label printer output (format "zpl"/"epl"): dots per inch the printer is set to (default 203) */
  label?: { dpi?: number };
  culture?: { locale?: string; currency?: string; timeZone?: string };
  filter?: string;

  /** named style library */
  styles?: Record<string, Style>;

  /** script hooks (JS expressions) — evaluated in sandbox */
  scripts?: {
    onReportStart?: string;
    onReportEnd?: string;
    onDetailFormat?: string;
  };
}
