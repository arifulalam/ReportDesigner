/**
 * Feature tiers — which edition (community / pro / enterprise) unlocks which feature.
 *
 * Design goals:
 *  - Tier is DATA (features.manifest.json), never hard-coded at call sites, so a
 *    feature can move between tiers by editing one line.
 *  - Report definitions stay 100% open: the engine can always tell which
 *    features a definition uses (featuresUsedBy) and report a clear error,
 *    but the file format itself is never gated.
 *  - A feature that is tier 'community' must live in the public core module;
 *    pro/enterprise features live in the private module. (validateManifest
 *    enforces this, because a runtime check on public code cannot be enforced.)
 *  - Entitlements can be a whole tier or per-feature grants, so a license can
 *    unlock single features.
 */

import type { ChartItem, ItemType, ReportDef, Section, Item, SubreportItem } from './schema.ts';
import manifestJson from './features.manifest.json' with { type: 'json' };

export type Tier = 'community' | 'pro' | 'enterprise';
export type FeatureModule = 'core' | 'pro';

export interface FeatureDef {
  tier: Tier;
  /** which repository/package hosts the code: public core or private pro */
  module: FeatureModule;
  status: 'implemented' | 'planned';
  description: string;
}

export interface FeatureManifest {
  manifestVersion: 1;
  tiers: Tier[];
  features: Record<string, FeatureDef>;
}

export const defaultManifest = manifestJson as unknown as FeatureManifest;

const RANK: Record<Tier, number> = { community: 0, pro: 1, enterprise: 2 };

// ---------- mapping from schema constructs to feature keys ----------
// Typed as Record<Union, string> so adding an item type or chart type without
// assigning it a feature key is a compile error.

export const ITEM_FEATURES: Record<Exclude<ItemType, 'chart'>, string> = {
  text: 'item.text', field: 'item.field', line: 'item.line', box: 'item.box',
  image: 'item.image', barcode: 'item.barcode', qrcode: 'item.qrcode',
  // charts are keyed by chartType, see CHART_FEATURES
  subreport: 'item.subreport', crosstab: 'item.crosstab', richtext: 'item.richtext',
  checkbox: 'item.checkbox', sparkline: 'item.sparkline', pagebreak: 'item.pagebreak',
};

export const CHART_FEATURES: Record<ChartItem['chartType'], string> = {
  bar: 'chart.bar', line: 'chart.line', pie: 'chart.pie', area: 'chart.area',
  donut: 'chart.donut', scatter: 'chart.scatter', radar: 'chart.radar',
  funnel: 'chart.funnel', gauge: 'chart.gauge', gantt: 'chart.gantt',
  histogram: 'chart.histogram', heatmap: 'chart.heatmap', treemap: 'chart.treemap',
  sankey: 'chart.sankey', waterfall: 'chart.waterfall',
};

export const DATASOURCE_FEATURES: Record<string, string> = {
  inline: 'datasource.inline', memory: 'datasource.memory', json: 'datasource.json',
  sql: 'datasource.sql', rest: 'datasource.rest', graphql: 'datasource.graphql',
};

/** every feature key a report definition uses (recursing into subreports) */
export function featuresUsedBy(
  def: ReportDef,
  resolve?: (ref: string) => ReportDef | undefined,
): string[] {
  const used = new Set<string>();

  const walkItem = (it: Item) => {
    if (it.type === 'chart') used.add(CHART_FEATURES[(it as ChartItem).chartType]);
    else used.add(ITEM_FEATURES[it.type]);
    if (it.conditional?.length) used.add('format.conditional');
    if (it.suppressIfDuplicated) used.add('layout.suppress-duplicates');
    if (it.type === 'subreport') {
      const ref = (it as SubreportItem).report;
      const sub = typeof ref === 'string' ? resolve?.(ref) : ref;
      if (sub) walkDef(sub);
    }
  };
  const walkSection = (s: Section | undefined) => {
    if (!s) return;
    for (const it of s.items ?? []) walkItem(it);
    if (s.underlayFollowing) used.add('layout.underlay');
    if (s.printAtBottom) used.add('layout.print-at-bottom');
  };
  const walkDef = (d: ReportDef) => {
    for (const ds of d.dataSources ?? []) {
      const k = DATASOURCE_FEATURES[ds.type];
      if (k) used.add(k);
    }
    for (const p of d.parameters ?? []) if (p.dynamicValues) used.add('param.dynamic');
    if (d.scripts && Object.values(d.scripts).some(Boolean)) used.add('script.hooks');
    const s = d.sections;
    walkSection(s.reportHeader); walkSection(s.pageHeader); walkSection(s.details);
    walkSection(s.pageFooter); walkSection(s.reportFooter);
    for (const v of [s.firstPageHeader, s.firstPageFooter, s.evenPageHeader, s.evenPageFooter]) {
      if (v) { used.add('layout.page-variants'); walkSection(v); }
    }
    if (d.pageSetup?.mirrorMargins) used.add('layout.page-variants');
    if (d.pos) used.add('export.pos-escpos');
    if ((d.pageSetup?.columns?.count ?? 1) > 1) {
      used.add('layout.multicolumn');
      if (s.details.canGrow === false) used.add('layout.labels');
    }
    const nav = JSON.stringify([d.sections, d.groups]);
    if (nav.includes('"link"')) used.add('nav.hyperlinks');
    if (nav.includes('"drill"')) used.add('nav.drill-through');
    if (nav.includes('"toggle"')) used.add('nav.toggle-visibility');
    if (nav.includes('"bookmark"')) used.add('nav.bookmarks');
    if (d.runningTotals?.length) used.add('calc.running-totals');
    if (d.groups?.length) used.add('layout.groups');
    for (const g of d.groups ?? []) {
      if (g.repeatHeader) used.add('layout.repeat-header');
      if (g.interval) used.add('group.date-intervals');
      if (g.sortBy) used.add('group.sort-by-aggregate');
      if (g.having) used.add('group.selection');
      if (g.topN) used.add('layout.group-topn');
      if (g.resetPageNumber) used.add('layout.page-number-reset');
      walkSection(g.header); walkSection(g.footer);
    }
  };

  walkDef(def);
  return [...used].sort();
}

// ---------- entitlements ----------

export class FeatureNotLicensedError extends Error {
  readonly features: { key: string; tier: Tier }[];
  constructor(features: { key: string; tier: Tier }[]) {
    super(`This report uses features that need a higher edition: ` +
      features.map(f => `${f.key} (${f.tier})`).join(', '));
    this.name = 'FeatureNotLicensedError';
    this.features = features;
  }
}

/** What the current license grants: a whole tier and/or individual features. */
export class Entitlements {
  readonly tier: Tier;
  readonly grants: ReadonlySet<string>;
  readonly manifest: FeatureManifest;

  constructor(tier: Tier = 'community', grants: Iterable<string> = [], manifest: FeatureManifest = defaultManifest) {
    this.tier = tier;
    this.grants = new Set(grants);
    this.manifest = manifest;
  }

  static community(manifest: FeatureManifest = defaultManifest) { return new Entitlements('community', [], manifest); }

  has(key: string): boolean {
    const f = this.manifest.features[key];
    if (!f) return false;
    return RANK[this.tier] >= RANK[f.tier] || this.grants.has(key);
  }

  require(key: string): void {
    if (!this.has(key)) {
      const f = this.manifest.features[key];
      throw new FeatureNotLicensedError([{ key, tier: f?.tier ?? 'enterprise' }]);
    }
  }
}

/** features a definition uses that these entitlements do not cover */
export function unlicensedFeatures(
  def: ReportDef,
  ent: Entitlements,
  resolve?: (ref: string) => ReportDef | undefined,
): { key: string; tier: Tier }[] {
  return featuresUsedBy(def, resolve)
    .filter(k => !ent.has(k))
    .map(k => ({ key: k, tier: ent.manifest.features[k]?.tier ?? 'enterprise' }));
}

export function assertLicensed(
  def: ReportDef,
  ent: Entitlements,
  resolve?: (ref: string) => ReportDef | undefined,
): void {
  const bad = unlicensedFeatures(def, ent, resolve);
  if (bad.length) throw new FeatureNotLicensedError(bad);
}

// ---------- manifest consistency ----------

/** returns a list of problems; empty means the manifest is consistent */
export function validateManifest(m: FeatureManifest): string[] {
  const problems: string[] = [];
  for (const [key, f] of Object.entries(m.features)) {
    if (!m.tiers.includes(f.tier)) problems.push(`${key}: unknown tier '${f.tier}'`);
    if (f.module !== 'core' && f.module !== 'pro') problems.push(`${key}: unknown module '${f.module}'`);
    if (f.tier === 'community' && f.module !== 'core')
      problems.push(`${key}: community features must live in the public 'core' module`);
    if (f.tier !== 'community' && f.module !== 'pro')
      problems.push(`${key}: ${f.tier} features must live in the private 'pro' module`);
  }
  return problems;
}
