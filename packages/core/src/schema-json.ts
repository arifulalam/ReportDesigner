/**
 * JSON Schema for report definition format v1 — hand-maintained mirror of
 * schema.ts (kept adjacent so they evolve together; codegen from TS is a
 * later step once a build pipeline exists). Also exports a lightweight
 * structural validator used by the designer and CI (no external deps).
 */

export const REPORT_SCHEMA_V1 = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'https://rdnext.dev/schemas/report-1.0.json',
  title: 'rdnext report definition',
  type: 'object',
  required: ['version', 'dataSources', 'sections'],
  properties: {
    version: { const: '1.0' },
    name: { type: 'string' },
    dataSource: { type: 'string' },
    dataSources: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['name', 'type'],
        properties: {
          name: { type: 'string' },
          type: { enum: ['sql', 'json', 'inline', 'rest', 'graphql', 'memory'] },
          connection: { type: 'string' },
          query: { type: 'string' },
          rows: { type: 'array', items: { type: 'object' } },
          childrenField: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
    parameters: { type: 'array', items: { $ref: '#/$defs/parameter' } },
    pageSetup: { $ref: '#/$defs/pageSetup' },
    sections: {
      type: 'object',
      required: ['details'],
      properties: {
        reportHeader: { $ref: '#/$defs/section' },
        pageHeader: { $ref: '#/$defs/section' },
        reportFooter: { $ref: '#/$defs/section' },
        pageFooter: { $ref: '#/$defs/section' },
        firstPageHeader: { $ref: '#/$defs/section' },
        firstPageFooter: { $ref: '#/$defs/section' },
        evenPageHeader: { $ref: '#/$defs/section' },
        evenPageFooter: { $ref: '#/$defs/section' },
        details: { $ref: '#/$defs/section' },
      },
      additionalProperties: false,
    },
    runningTotals: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'value'],
        properties: {
          name: { type: 'string', minLength: 1 },
          value: { type: 'string' },
          op: { enum: ['sum', 'count', 'avg', 'min', 'max', 'distinctcount'] },
          when: { type: 'string' },
          resetGroup: { type: 'string' },
          resetWhen: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
    groups: { type: 'array', items: { $ref: '#/$defs/group' } },
    sort: {
      type: 'array',
      items: {
        type: 'object',
        required: ['field'],
        properties: { field: { type: 'string' }, direction: { enum: ['asc', 'desc'] } },
        additionalProperties: false,
      },
    },
    filter: { type: 'string' },
    pos: { type: 'object', additionalProperties: false, properties: { columns: { type: 'integer', minimum: 16, maximum: 96 }, cut: { type: 'boolean' }, drawer: { type: 'boolean' }, raster: { enum: ['auto', 'off'] } } },
    label: { type: 'object', additionalProperties: false, properties: { dpi: { type: 'integer', minimum: 72, maximum: 600 } } },
    culture: { type: 'object', additionalProperties: false, properties: { locale: { type: 'string' }, currency: { type: 'string' }, timeZone: { type: 'string' } } },
    styles: { type: 'object', additionalProperties: { $ref: '#/$defs/style' } },
    scripts: {
      type: 'object',
      properties: {
        onReportStart: { type: 'string' },
        onReportEnd: { type: 'string' },
        onDetailFormat: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
  $defs: {
    parameter: {
      type: 'object',
      required: ['name', 'type'],
      properties: {
        name: { type: 'string' },
        type: { enum: ['string', 'number', 'integer', 'date', 'datetime', 'boolean', 'currency'] },
        prompt: { type: 'string' },
        required: { type: 'boolean' },
        defaultValue: {},
        multiValue: { type: 'boolean' },
        allowRange: { type: 'boolean' },
        values: {
          type: 'array',
          items: {
            type: 'object', required: ['label', 'value'],
            properties: { label: { type: 'string' }, value: {} },
            additionalProperties: false,
          },
        },
        dynamicValues: {
          type: 'object',
          required: ['source', 'labelField', 'valueField'],
          properties: {
            source: { type: 'string' },
            labelField: { type: 'string' },
            valueField: { type: 'string' },
            dependsOn: { type: 'array', items: { type: 'string' } },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    pageSetup: {
      type: 'object',
      properties: {
        size: { enum: ['A4', 'Letter', 'Legal', 'A3', 'custom'] },
        width: { type: 'number' },
        height: { type: 'number' },
        orientation: { enum: ['portrait', 'landscape'] },
        margins: {
          type: 'object',
          required: ['top', 'right', 'bottom', 'left'],
          properties: {
            top: { type: 'number' }, right: { type: 'number' },
            bottom: { type: 'number' }, left: { type: 'number' },
          },
          additionalProperties: false,
        },
        columns: {
          type: 'object',
          required: ['count'],
          properties: { count: { type: 'integer', minimum: 1 }, gap: { type: 'number', minimum: 0 }, direction: { enum: ['across', 'down'] } },
          additionalProperties: false,
        },
        mirrorMargins: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    section: {
      type: 'object',
      required: ['items'],
      properties: {
        height: { type: 'number' },
        minHeight: { type: 'number' },
        canGrow: { type: 'boolean' },
        canShrink: { type: 'boolean' },
        keepTogether: { type: 'boolean' },
        newPageBefore: { type: 'boolean' },
        newPageAfter: { type: 'boolean' },
        bookmark: { type: 'string' },
        printAtBottom: { type: 'boolean' },
        underlayFollowing: { type: 'boolean' },
        suppressIf: { type: 'string' },
        style: { $ref: '#/$defs/style' },
        items: { type: 'array', items: { $ref: '#/$defs/item' } },
      },
      additionalProperties: false,
    },
    group: {
      type: 'object',
      required: ['field'],
      properties: {
        field: { type: 'string' },
        name: { type: 'string' },
        sort: { enum: ['asc', 'desc'] },
        keepTogether: { type: 'boolean' },
        repeatHeader: { type: 'boolean' },
        resetPageNumber: { type: 'boolean' },
        having: { type: 'string' },
        sortBy: {
          type: 'object',
          required: ['aggregate'],
          properties: { aggregate: { type: 'string' }, direction: { enum: ['asc', 'desc'] } },
          additionalProperties: false,
        },
        interval: {
          type: 'object',
          properties: {
            unit: { enum: ['hour', 'day', 'week', 'month', 'quarter', 'year'] },
            size: { type: 'number', exclusiveMinimum: 0 },
            chars: { type: 'integer', minimum: 1 },
          },
          additionalProperties: false,
        },
        topN: {
          type: 'object',
          required: ['n', 'aggregate'],
          properties: {
            n: { type: 'integer', minimum: 1 },
            aggregate: { type: 'string' },
            otherLabel: { type: 'string' },
          },
          additionalProperties: false,
        },
        header: { $ref: '#/$defs/section' },
        footer: { $ref: '#/$defs/section' },
      },
      additionalProperties: false,
    },
    style: {
      type: 'object',
      properties: {
        fontFamily: { type: 'string' },
        fontSize: { type: 'number' },
        fontWeight: { anyOf: [{ enum: ['normal', 'bold'] }, { type: 'number' }] },
        fontStyle: { enum: ['normal', 'italic'] },
        textDecoration: { enum: ['none', 'underline', 'line-through'] },
        color: { type: 'string' },
        backgroundColor: { type: 'string' },
        horizontalAlign: { enum: ['left', 'center', 'right', 'justify'] },
        verticalAlign: { enum: ['top', 'middle', 'bottom'] },
        padding: { anyOf: [{ type: 'number' }, { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4 }] },
        border: {
          anyOf: [
            { $ref: '#/$defs/border' },
            {
              type: 'object',
              properties: {
                top: { $ref: '#/$defs/border' },
                right: { $ref: '#/$defs/border' },
                bottom: { $ref: '#/$defs/border' },
                left: { $ref: '#/$defs/border' },
              },
              additionalProperties: false,
            },
          ],
        },
        format: { type: 'string' },
      },
      additionalProperties: false,
    },
    border: {
      type: 'object',
      properties: {
        style: { enum: ['none', 'solid', 'dashed', 'dotted', 'double'] },
        width: { type: 'number' },
        color: { type: 'string' },
      },
      additionalProperties: false,
    },
    item: {
      type: 'object',
      required: ['type'],
      properties: {
        id: { type: 'string' },
        type: { enum: ['text', 'field', 'line', 'box', 'image', 'barcode', 'qrcode',
          'chart', 'subreport', 'crosstab', 'richtext', 'checkbox', 'sparkline', 'pagebreak'] },
        x: { type: 'number' }, y: { type: 'number' },
        width: { type: 'number' }, height: { type: 'number' },
        style: { $ref: '#/$defs/style' },
        conditional: {
          type: 'array',
          items: {
            type: 'object',
            required: ['expression', 'style'],
            properties: { expression: { type: 'string' }, style: { $ref: '#/$defs/style' } },
            additionalProperties: false,
          },
        },
        suppressIf: { type: 'string' },
        suppressIfDuplicated: { type: 'boolean' },
        link: { type: 'string' },
        toggle: {
          type: 'object', required: ['target'], additionalProperties: false,
          properties: { target: { type: 'string' }, startHidden: { type: 'boolean' } },
        },
        drill: {
          type: 'object', required: ['report'], additionalProperties: false,
          properties: { report: { type: 'string' }, parameters: { type: 'object', additionalProperties: { type: 'string' } }, base: { type: 'string' } },
        },
        // type-specific (validated loosely here; strict per-type via oneOf later)
        text: { type: 'string' },
        value: { type: 'string' },
        aggregateScope: { type: 'string' },
        direction: { enum: ['horizontal', 'vertical'] },
        source: { type: 'string' },
        sizing: { enum: ['clip', 'fit', 'stretch', 'fitProportional'] },
        symbology: { enum: ['code39', 'code128', 'ean13', 'qr'] },
        chartType: { enum: ['bar', 'line', 'pie', 'area', 'donut', 'scatter', 'radar',
          'funnel', 'gauge', 'gantt', 'histogram', 'heatmap', 'treemap', 'sankey', 'waterfall'] },
        categoryField: { type: 'string' },
        seriesField: { type: 'string' },
        valueExpression: { type: 'string' },
        title: { type: 'string' },
        min: { type: 'number' },
        max: { type: 'number' },
        endExpression: { type: 'string' },
        targetField: { type: 'string' },
        report: { anyOf: [{ type: 'object' }, { type: 'string' }] },
        links: {
          type: 'array',
          items: {
            type: 'object', required: ['parameter', 'expression'],
            properties: { parameter: { type: 'string' }, expression: { type: 'string' } },
            additionalProperties: false,
          },
        },
        onDemand: { type: 'boolean' },
        rows2: { type: 'array' },
        columns: { type: 'array', items: { type: 'object', properties: { field: { type: 'string' }, label: { type: 'string' } } } },
        values: { type: 'array', items: { type: 'object', properties: { expression: { type: 'string' }, label: { type: 'string' } } } },
        html: { type: 'string' },
        sparkType: { enum: ['line', 'bar', 'winloss'] },
        valueField: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
} as const;

// ---------- lightweight structural validator (no deps; designer/CI use) ----------

export interface ValidationError { path: string; message: string; }

const ITEM_TYPES = new Set(['text', 'field', 'line', 'box', 'image', 'barcode', 'qrcode',
  'chart', 'subreport', 'crosstab', 'richtext', 'checkbox', 'sparkline', 'pagebreak']);

export function validateReport(def: unknown): ValidationError[] {
  const errors: ValidationError[] = [];
  const err = (path: string, message: string) => errors.push({ path, message });
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

  if (!isObj(def)) { err('', 'report definition must be an object'); return errors; }
  const d = def as Record<string, any>;

  if (d.version !== '1.0') err('version', `expected "1.0", got ${JSON.stringify(d.version)}`);

  if (!Array.isArray(d.dataSources) || d.dataSources.length < 1) {
    err('dataSources', 'at least one data source is required');
  } else {
    d.dataSources.forEach((ds: unknown, i: number) => {
      if (!isObj(ds)) { err(`dataSources[${i}]`, 'must be object'); return; }
      if (typeof ds.name !== 'string') err(`dataSources[${i}].name`, 'name required');
      if (!['sql', 'json', 'inline', 'rest', 'graphql', 'memory'].includes(ds.type as string))
        err(`dataSources[${i}].type`, `unknown type ${ds.type}`);
    });
  }

  if (!isObj(d.sections)) { err('sections', 'sections object required'); }
  else if (!isObj(d.sections.details)) { err('sections.details', 'details section required'); }
  else if (!Array.isArray((d.sections.details as Record<string, unknown>).items)) {
    err('sections.details.items', 'details.items array required');
  }

  const checkSection = (path: string, s: unknown) => {
    if (s === undefined) return;
    if (!isObj(s)) { err(path, 'section must be object'); return; }
    if (!Array.isArray(s.items)) err(`${path}.items`, 'items array required');
    else s.items.forEach((it: unknown, i: number) => {
      if (!isObj(it)) { err(`${path}.items[${i}]`, 'item must be object'); return; }
      if (!ITEM_TYPES.has(it.type as string)) err(`${path}.items[${i}].type`, `unknown item type ${it.type}`);
    });
  };

  checkSection('sections.reportHeader', (d.sections as any)?.reportHeader);
  checkSection('sections.pageHeader', (d.sections as any)?.pageHeader);
  checkSection('sections.details', (d.sections as any)?.details);
  checkSection('sections.reportFooter', (d.sections as any)?.reportFooter);
  checkSection('sections.pageFooter', (d.sections as any)?.pageFooter);
  for (const k of ['firstPageHeader', 'firstPageFooter', 'evenPageHeader', 'evenPageFooter']) checkSection(`sections.${k}`, (d.sections as any)?.[k]);

  if (d.groups !== undefined) {
    if (!Array.isArray(d.groups)) err('groups', 'must be array');
    else d.groups.forEach((g: unknown, i: number) => {
      if (!isObj(g)) { err(`groups[${i}]`, 'must be object'); return; }
      if (typeof g.field !== 'string') err(`groups[${i}].field`, 'field required');
      checkSection(`groups[${i}].header`, g.header);
      checkSection(`groups[${i}].footer`, g.footer);
    });
  }

  if (d.parameters !== undefined) {
    if (!Array.isArray(d.parameters)) err('parameters', 'must be array');
    else d.parameters.forEach((p: unknown, i: number) => {
      if (!isObj(p)) { err(`parameters[${i}]`, 'must be object'); return; }
      if (typeof p.name !== 'string') err(`parameters[${i}].name`, 'name required');
      if (!['string', 'number', 'integer', 'date', 'datetime', 'boolean', 'currency'].includes(p.type as string))
        err(`parameters[${i}].type`, `unknown type ${p.type}`);
    });
  }

  // unknown top-level keys
  const allowed = new Set([...Object.keys(REPORT_SCHEMA_V1.properties), 'scripts']);
  for (const k of Object.keys(d)) if (!allowed.has(k)) err(k, 'unknown top-level property');

  return errors;
}
