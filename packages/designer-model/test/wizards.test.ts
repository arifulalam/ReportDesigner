import test from 'node:test';
import assert from 'node:assert/strict';
import { layout, renderHtml, type ReportDef } from '@rdnext/core';
import { buildChartReport, buildCrosstabReport, buildLabelReport, buildTabularReport, inferFields, validate, LABEL_PRESETS } from '../src/index.ts';

const SAMPLE = [
  { Region: 'EU', Month: 'Jan', Customer: 'Acme', Amount: 120.5 },
  { Region: 'EU', Month: 'Feb', Customer: 'Acme', Amount: 80 },
  { Region: 'US', Month: 'Jan', Customer: 'Globex', Amount: 200 },
];

async function render(def: ReportDef, data: Record<string, unknown[]> = {}) {
  const result = await layout(def, { memoryData: data as never, now: new Date('2026-01-01') });
  return renderHtml(result);
}

test('report wizard: builds a valid, renderable tabular report with a group', async () => {
  const def = buildTabularReport({ name: 'Sales by Region', fields: ['Region', 'Month', 'Customer', 'Amount'], groupBy: 'Region', sample: SAMPLE });
  assert.deepEqual(validate(def).filter((i) => i.severity === 'error'), []);
  assert.equal(def.groups?.[0]?.field, 'Region');
  const html = await render(def, { data: SAMPLE });
  assert.match(html, /Sales by Region/);
  assert.match(html, /Acme/);
  assert.match(html, /Globex/);
});

test('report wizard: no groupBy omits groups entirely, and falls back to a single column when fields is empty', () => {
  const grouped = buildTabularReport({ name: 'Flat', fields: ['Region'], sample: SAMPLE });
  assert.equal(grouped.groups, undefined);
  const empty = buildTabularReport({ name: 'Empty', fields: [], sample: [] });
  assert.equal(empty.sections.pageHeader?.items.length, 1);
});

test('crosstab wizard: builds a valid report with the engine\'s own aggregate-expression syntax', async () => {
  const def = buildCrosstabReport({ name: 'Region x Month', rowField: 'Region', columnField: 'Month', valueField: 'Amount', aggregate: 'Sum', sample: SAMPLE });
  assert.deepEqual(validate(def).filter((i) => i.severity === 'error'), []);
  const ct = def.sections.reportHeader!.items.find((i) => i.type === 'crosstab');
  assert.ok(ct && ct.type === 'crosstab');
  if (ct?.type === 'crosstab') assert.equal(ct.values[0]!.expression, 'Sum(Amount)');
  const html = await render(def, { data: SAMPLE });
  assert.match(html, /Region x Month/);
});

test('chart wizard: builds a valid report with the chosen chart type and aggregate', async () => {
  const def = buildChartReport({ name: 'Amount by Region', chartType: 'bar', categoryField: 'Region', valueField: 'Amount', aggregate: 'Avg', sample: SAMPLE });
  assert.deepEqual(validate(def).filter((i) => i.severity === 'error'), []);
  const chart = def.sections.reportHeader!.items.find((i) => i.type === 'chart');
  assert.ok(chart && chart.type === 'chart' && chart.valueExpression === 'Avg(Amount)' && chart.chartType === 'bar');
  const html = await render(def, { data: SAMPLE });
  assert.match(html, /<svg/);
});

test('label wizard: lays out one field per line within the preset label size, using page columns', async () => {
  const preset = LABEL_PRESETS[0]!;
  const def = buildLabelReport({ name: 'Mailing labels', preset, lines: ['Customer', 'Region'], sample: SAMPLE });
  assert.deepEqual(validate(def).filter((i) => i.severity === 'error'), []);
  assert.equal(def.pageSetup?.columns?.count, preset.across);
  assert.equal(def.sections.details.items.length, 2);
  for (const item of def.sections.details.items) assert.ok((item.height ?? 0) <= preset.labelHeight);
  const html = await render(def, { data: SAMPLE });
  assert.match(html, /Acme/);
});

test('fields can be inferred from a pasted sample row, feeding every wizard the same way', () => {
  const fields = inferFields(SAMPLE);
  assert.deepEqual(fields.map((f) => f.name).sort(), ['Amount', 'Customer', 'Month', 'Region']);
});
