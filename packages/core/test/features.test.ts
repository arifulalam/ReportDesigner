import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultManifest, validateManifest, featuresUsedBy, Entitlements, assertLicensed,
  unlicensedFeatures, FeatureNotLicensedError, layout, ITEM_FEATURES, CHART_FEATURES,
  DATASOURCE_FEATURES, type FeatureManifest, type ReportDef,
} from '../src/index.ts';
import { loadReport, invoiceRows, reportResolver } from './helpers.ts';

const clone = (m: FeatureManifest): FeatureManifest => JSON.parse(JSON.stringify(m));

test('shipped manifest is internally consistent', () => {
  assert.deepEqual(validateManifest(defaultManifest), []);
});

test('every schema construct maps to a feature key that exists in the manifest', () => {
  const keys = new Set(Object.keys(defaultManifest.features));
  for (const map of [ITEM_FEATURES, CHART_FEATURES, DATASOURCE_FEATURES]) {
    for (const [construct, key] of Object.entries(map)) {
      assert.ok(keys.has(key), `${construct} -> ${key} is missing from features.manifest.json`);
    }
  }
});

test('consistency check catches a public-module feature marked premium', () => {
  const m = clone(defaultManifest);
  m.features['item.barcode'] = { ...m.features['item.barcode']!, tier: 'pro' }; // moved tier, code still public
  const problems = validateManifest(m);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /item\.barcode.*private 'pro' module/);
});

test('featuresUsedBy finds items, groups, conditionals and nested subreports', () => {
  const used = featuresUsedBy(loadReport('invoice.report.json'), reportResolver);
  for (const k of ['item.text', 'item.field', 'item.barcode', 'item.subreport', 'layout.groups', 'datasource.memory'])
    assert.ok(used.includes(k), `expected ${k} in ${used.join(', ')}`);
});

test('community entitlements cover everything the sample uses', () => {
  const bad = unlicensedFeatures(loadReport('invoice.report.json'), Entitlements.community(), reportResolver);
  assert.deepEqual(bad, []);
});

// The core promise: moving a feature between tiers is a data change only.
test('moving a feature to pro gates it with no code change; a tier or a grant unlocks it', async () => {
  const def = loadReport('invoice.report.json');
  const m = clone(defaultManifest);
  m.features['item.barcode'] = { ...m.features['item.barcode']!, tier: 'pro', module: 'pro' };
  assert.deepEqual(validateManifest(m), []);

  const community = new Entitlements('community', [], m);
  assert.throws(() => assertLicensed(def, community, reportResolver), (e: unknown) =>
    e instanceof FeatureNotLicensedError && e.features.some(f => f.key === 'item.barcode' && f.tier === 'pro'));

  // a pro license unlocks it
  assert.doesNotThrow(() => assertLicensed(def, new Entitlements('pro', [], m), reportResolver));
  // so does a single-feature grant on a community license
  assert.doesNotThrow(() => assertLicensed(def, new Entitlements('community', ['item.barcode'], m), reportResolver));

  // and layout() enforces it when entitlements are supplied
  const { invoices, customers } = invoiceRows();
  await assert.rejects(
    layout(def, { memoryData: { invoices, customers }, parameters: { MinAmount: 0, Region: '' }, reportResolver, entitlements: community }),
    FeatureNotLicensedError);
});

test('moving a feature back to community (pro -> free) works the same way', () => {
  const m = clone(defaultManifest);
  m.features['export.docx'] = { ...m.features['export.docx']!, tier: 'community', module: 'core' };
  assert.deepEqual(validateManifest(m), []);
  assert.ok(new Entitlements('community', [], m).has('export.docx'));
  assert.ok(!new Entitlements('community').has('export.docx'));
});

test('unknown feature keys are never granted', () => {
  assert.equal(Entitlements.community().has('does.not.exist'), false);
});

test('a definition with no premium features passes under community', () => {
  const def: ReportDef = {
    version: '1.0', dataSources: [{ name: 'd', type: 'inline', rows: [] }],
    sections: { details: { items: [{ type: 'text', text: 'hi' }] } },
  };
  assert.doesNotThrow(() => assertLicensed(def, Entitlements.community()));
});
