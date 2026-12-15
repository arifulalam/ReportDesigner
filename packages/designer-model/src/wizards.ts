// Report, cross-tab, chart and label wizards: turn a few plain questions into a complete, loadable ReportDef with a
// small inline sample data source, the same way Crystal Reports' own wizards start you from a working report instead
// of a blank canvas. Framework-free (no React here) so the designer UI and tests can both call it directly.
import type { ChartItem, GroupDef, Item, ReportDef, Style } from '@rdnext/core';

export type Aggregate = 'Sum' | 'Count' | 'Avg' | 'Min' | 'Max';

const PAGE_SIZES: Record<'A4' | 'Letter', { portrait: [number, number]; landscape: [number, number] }> = {
  A4: { portrait: [595, 842], landscape: [842, 595] },
  Letter: { portrait: [612, 792], landscape: [792, 612] },
};

function pageSize(size: 'A4' | 'Letter', orientation: 'portrait' | 'landscape'): [number, number] {
  return PAGE_SIZES[size][orientation];
}

/** `Sum(Amount)`, `Count()` (Count with no field counts rows), etc. — the same aggregate-call syntax every report uses. */
export function aggregateExpression(aggregate: Aggregate, field: string): string {
  return aggregate === 'Count' && !field ? 'Count()' : `${aggregate}(${field})`;
}

export interface WizardBase {
  name: string;
  pageSize?: 'A4' | 'Letter';
  orientation?: 'portrait' | 'landscape';
  /** a few representative rows, used both as the generated report's inline sample data and (by the UI) to infer field names/types. */
  sample?: Record<string, unknown>[];
}

const HEADER_STYLE: Style = { fontWeight: 'bold', fontSize: 9 };
const TITLE_STYLE: Style = { fontSize: 16, fontWeight: 'bold' };
const FOOTER_STYLE: Style = { fontSize: 8, horizontalAlign: 'right' };

function pageFooter(width: number): Item[] {
  return [{ type: 'text', x: Math.max(0, width - 140), y: 2, width: 140, height: 12, text: 'Page {PageNum()} of {TotalPages()}', style: FOOTER_STYLE }];
}

// ---------------------------------------------------------------------------------------------------------------
// Report wizard: a tabular (column-per-field) report, with an optional group.
// ---------------------------------------------------------------------------------------------------------------

export interface ReportWizardInput extends WizardBase {
  /** field names, in column order left to right */
  fields: string[];
  /** optional field to group rows by, with a bold group-header band */
  groupBy?: string;
}

export function buildTabularReport(input: ReportWizardInput): ReportDef {
  const size = input.pageSize ?? 'A4';
  const orientation = input.orientation ?? 'portrait';
  const [pw] = pageSize(size, orientation);
  const margin = 36;
  const avail = pw - margin * 2;
  const fields = input.fields.length ? input.fields : ['Value'];
  const colWidth = Math.floor(avail / fields.length);

  const header: Item[] = fields.map((f, i) => ({ type: 'text', x: i * colWidth, y: 2, width: colWidth - 4, height: 14, text: f, style: HEADER_STYLE }));
  const detail: Item[] = fields.map((f, i) => ({ type: 'field', x: i * colWidth, y: 1, width: colWidth - 4, height: 14, value: f, style: { fontSize: 9 } }));

  const def: ReportDef = {
    version: '1.0',
    name: input.name,
    dataSource: 'data',
    dataSources: [{ name: 'data', type: 'memory', rows: input.sample ?? [] }],
    pageSetup: { size, orientation, margins: { top: margin, right: margin, bottom: margin, left: margin } },
    sections: {
      reportHeader: { height: 28, items: [{ type: 'text', x: 0, y: 0, width: avail, height: 20, text: input.name, style: TITLE_STYLE }] },
      pageHeader: { height: 18, items: header, style: { backgroundColor: '#eef1f7' } },
      details: { height: 16, items: detail },
      pageFooter: { height: 16, items: pageFooter(avail) },
    },
  };
  if (input.groupBy) {
    const groupHeader: Item[] = [{ type: 'text', x: 0, y: 2, width: avail, height: 14, text: `{Groups.${input.groupBy}}`, style: { ...HEADER_STYLE, backgroundColor: '#e8ecf7' } }];
    def.groups = [{ field: input.groupBy, header: { height: 18, items: groupHeader } } satisfies GroupDef];
    def.sort = [{ field: input.groupBy, direction: 'asc' }];
  }
  return def;
}

// ---------------------------------------------------------------------------------------------------------------
// Cross-tab wizard: one summary table (rows x columns -> aggregated value).
// ---------------------------------------------------------------------------------------------------------------

export interface CrosstabWizardInput extends WizardBase {
  rowField: string;
  columnField: string;
  valueField: string;
  aggregate: Aggregate;
}

export function buildCrosstabReport(input: CrosstabWizardInput): ReportDef {
  const size = input.pageSize ?? 'A4';
  const orientation = input.orientation ?? 'portrait';
  const [pw] = pageSize(size, orientation);
  const margin = 36;
  const avail = pw - margin * 2;

  return {
    version: '1.0',
    name: input.name,
    dataSource: 'data',
    dataSources: [{ name: 'data', type: 'memory', rows: input.sample ?? [] }],
    pageSetup: { size, orientation, margins: { top: margin, right: margin, bottom: margin, left: margin } },
    sections: {
      reportHeader: {
        height: 300,
        items: [
          { type: 'text', x: 0, y: 0, width: avail, height: 20, text: input.name, style: TITLE_STYLE },
          {
            type: 'crosstab', x: 0, y: 28, width: avail, height: 260,
            rows: [{ field: input.rowField }],
            columns: [{ field: input.columnField }],
            values: [{ expression: aggregateExpression(input.aggregate, input.valueField), label: input.valueField }],
          },
        ],
      },
      pageHeader: { height: 0, items: [] },
      details: { height: 0, items: [] },
      pageFooter: { height: 16, items: pageFooter(avail) },
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Chart wizard: one chart, aggregated over the whole report.
// ---------------------------------------------------------------------------------------------------------------

export interface ChartWizardInput extends WizardBase {
  chartType: ChartItem['chartType'];
  categoryField: string;
  valueField: string;
  aggregate: Aggregate;
  /** splits each category into further series (ignored by chart types that don't support it) */
  seriesField?: string;
}

export function buildChartReport(input: ChartWizardInput): ReportDef {
  const size = input.pageSize ?? 'A4';
  const orientation = input.orientation ?? 'portrait';
  const [pw] = pageSize(size, orientation);
  const margin = 36;
  const avail = pw - margin * 2;

  const chart: ChartItem = {
    type: 'chart', x: 0, y: 28, width: avail, height: 300,
    chartType: input.chartType,
    categoryField: input.categoryField,
    valueExpression: aggregateExpression(input.aggregate, input.valueField),
    title: input.name,
    ...(input.seriesField ? { seriesField: input.seriesField } : {}),
  };

  return {
    version: '1.0',
    name: input.name,
    dataSource: 'data',
    dataSources: [{ name: 'data', type: 'memory', rows: input.sample ?? [] }],
    pageSetup: { size, orientation, margins: { top: margin, right: margin, bottom: margin, left: margin } },
    sections: {
      reportHeader: { height: 328, items: [{ type: 'text', x: 0, y: 0, width: avail, height: 20, text: input.name, style: TITLE_STYLE }, chart] },
      pageHeader: { height: 0, items: [] },
      details: { height: 0, items: [] },
      pageFooter: { height: 16, items: pageFooter(avail) },
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Label wizard: a label-sheet report using the newspaper/label-sheet page columns feature.
// ---------------------------------------------------------------------------------------------------------------

export interface LabelPreset { name: string; labelWidth: number; labelHeight: number; across: number; down: number; gap: number; pageWidth: number; pageHeight: number; }

/** A handful of common sheet sizes (pt; 72pt = 1in), so the wizard can offer a pick list instead of asking for raw numbers. */
export const LABEL_PRESETS: LabelPreset[] = [
  { name: 'Avery 5160 (1" x 2.625", 3 x 10)', labelWidth: 189, labelHeight: 72, across: 3, down: 10, gap: 9, pageWidth: 612, pageHeight: 792 },
  { name: 'Avery 5163 (2" x 4", 2 x 5)', labelWidth: 288, labelHeight: 144, across: 2, down: 5, gap: 9, pageWidth: 612, pageHeight: 792 },
  { name: 'A4, 3 x 8 labels (63.5mm x 33.9mm)', labelWidth: 180, labelHeight: 96, across: 3, down: 8, gap: 0, pageWidth: 595, pageHeight: 842 },
];

export interface LabelWizardInput extends WizardBase {
  preset: LabelPreset;
  /** field names, one per printed line, top to bottom */
  lines: string[];
}

export function buildLabelReport(input: LabelWizardInput): ReportDef {
  const { preset } = input;
  const margin = 18;
  const lineHeight = Math.max(10, Math.floor((preset.labelHeight - 8) / Math.max(1, input.lines.length)));
  const items: Item[] = input.lines.map((f, i) => ({
    type: 'field', x: 4, y: 4 + i * lineHeight, width: preset.labelWidth - 8, height: lineHeight, value: f,
    style: { fontSize: i === 0 ? 10 : 9, fontWeight: i === 0 ? 'bold' : 'normal' },
  }));

  return {
    version: '1.0',
    name: input.name,
    dataSource: 'data',
    dataSources: [{ name: 'data', type: 'memory', rows: input.sample ?? [] }],
    pageSetup: {
      size: 'custom', width: preset.pageWidth, height: preset.pageHeight,
      margins: { top: margin, right: margin, bottom: margin, left: margin },
      columns: { count: preset.across, gap: preset.gap, direction: 'across' },
    },
    sections: {
      details: { height: preset.labelHeight, items },
    },
  };
}
