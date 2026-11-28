/**
 * Pagination — flows materialized bands into discrete pages.
 *
 * Model: every band has an estimated height (pt). A page has fixed content
 * height (page height − margins). PageHeader/PageFooter bands repeat on every
 * page. Band rules honored:
 *   - keepTogether: band must not split (we never split bands mid-item, but
 *     a details+its group header stay together when group.keepTogether)
 *   - section.newPageBefore / newPageAfter force breaks
 *   - group.keepTogether: a group header + first detail stay on same page
 *
 * Page numbering is injected as variables __pageNum / __totalPages so
 * expressions like PageNum() work in page headers/footers. Total pages
 * requires two passes — we know the page count only after flowing.
 */

import type { Band, LayoutResult, MaterializedItem } from './layout.ts';
import type { PageSetup } from './schema.ts';
import { evaluate, type EvalContext } from './expression.ts';
import { pageMetrics } from './draw.ts';

/**
 * Stacked height of a resolved subreport.
 *
 * Contract (shared by every renderer): a subreport is drawn 1:1 in its own
 * coordinate space whose width is the subreport item's width. Nothing is
 * scaled — the subreport's own pageSetup is ignored — so fonts and row
 * heights are identical in HTML and PDF. Content wider than the item box is
 * clipped by the box.
 */
export function subreportHeight(sub: LayoutResult, _width?: number): number {
  let total = 0;
  for (const b of sub.bands) {
    let h = b.section.height ?? 0;
    for (const mi of b.items) h = Math.max(h, (mi.item.y ?? 0) + (mi.item.height ?? 0));
    total += h;
  }
  return Math.max(1, total);
}

export interface Page {
  number: number;
  bands: Band[];
  /** extra space (pt) left above the last band when that band is printed at the bottom of the page */
  gap?: number;
  /** re-materialized page header/footer items with this page's numbering ctx */
  pageHeader?: Band;
  pageFooter?: Band;
}

export interface PaginateResult {
  pages: Page[];
  totalPages: number;
}

// ---------- height estimation ----------

/** rough line height for a font size in pt */
function lineHeight(fontSize = 10): number {
  return fontSize * 1.35;
}

/**
 * Estimate band height in pt. Absolute-positioned items mean the band height
 * is driven by the section's declared height (Crystal model), growing only if
 * a text item overflows below it.
 */
export function estimateBandHeight(band: Band): number {
  const declared = band.section.height ?? 0;
  let maxBottom = declared;
  for (const mi of band.items) {
    const it = mi.item;
    const top = it.y ?? 0;
    let h = it.height ?? 0;
    // resolved subreports contribute their stacked height scaled to item width
    if (it.type === 'subreport' && (mi as { sub?: import('./layout.ts').LayoutResult }).sub) {
      h = subreportHeight((mi as { sub: import('./layout.ts').LayoutResult }).sub, it.width ?? 100);
    }
    // text grows with content when no height or canGrow
    if ((it.type === 'text' || it.type === 'field') && (h === 0 || band.section.canGrow !== false)) {
      const fontSize = (it.style?.fontSize as number) ?? 10;
      const text = it.type === 'text'
        ? it.text
        : String(mi.ctx.row ? '' : ''); // field length unknown pre-render; assume fits
      if (it.type === 'text') {
        const w = it.width ?? 400;
        const charsPerLine = Math.max(8, Math.floor(w / (fontSize * 0.55)));
        const lines = Math.max(1, Math.ceil(text.length / charsPerLine));
        h = lines * lineHeight(fontSize);
      }
    }
    maxBottom = Math.max(maxBottom, top + h);
  }
  return Math.max(declared, maxBottom) + (band.section.style?.padding != null
    ? (Array.isArray(band.section.style.padding) ? band.section.style.padding[0] + band.section.style.padding[2] : band.section.style.padding * 2)
    : 0);
}

// ---------- pagination ----------

export function paginate(result: LayoutResult): PaginateResult {
  const def = result.def;
  const ps: PageSetup = def.pageSetup ?? {};
  const sizeW = ps.size === 'Letter' ? 612 : ps.size === 'Legal' ? 612 : ps.size === 'A3' ? 842 : 595;
  const sizeH = ps.size === 'Letter' ? 792 : ps.size === 'Legal' ? 1008 : ps.size === 'A3' ? 1191 : 842;
  let pageW = ps.width ?? sizeW, pageH = ps.height ?? sizeH;
  if (ps.orientation === 'landscape') [pageW, pageH] = [pageH, pageW];
  const m = ps.margins ?? { top: 36, right: 36, bottom: 36, left: 36 };
  const contentH = pageH - m.top - m.bottom;

  // pull out repeating sections from the band stream (they were emitted once at top)
  const headerDef = def.sections.pageHeader;
  const footerDef = def.sections.pageFooter;
  const headerH = headerDef?.height ?? 0;
  const footerH = footerDef?.height ?? 0;
  const usable = contentH - headerH - footerH;

  // content bands: strip the original pageHeader/pageFooter emissions
  const content: Band[] = result.bands.filter(b => b.type !== 'pageHeader' && b.type !== 'pageFooter');

  // precompute heights
  const heights = new Map<Band, number>();
  for (const b of content) heights.set(b, estimateBandHeight(b));

  // track group keep-together: a groupHeader band followed by its first details band
  const mustPairWithNext = (b: Band): boolean => {
    if (b.type === 'groupHeader' && (b.section.keepTogether || groupKeepTogether(result, b))) return true;
    return false;
  };

  const pages: Page[] = [];
  let current: Band[] = [];
  let used = 0;

  let gap = 0;
  const flush = () => {
    if (current.length) { pages.push({ number: pages.length + 1, bands: current, ...(gap > 0 ? { gap } : {}) }); current = []; used = 0; }
    gap = 0;
  };

  // groups whose header is open (printed, footer not yet reached); those flagged repeatHeader are printed again on every new page
  let open: Band[] = [];
  const repeats = (hb: Band) => result.def.groups?.find(g => (g.name ?? g.field) === hb.groupName)?.repeatHeader === true;

  for (let i = 0; i < content.length; i++) {
    const b = content[i];
    const h = heights.get(b)!;

    // forced breaks
    if (b.section.newPageBefore && current.length) flush();

    const pair = mustPairWithNext(b) ? (heights.get(content[i + 1]) ?? 0) : 0;
    const needed = h + pair;

    if (used + needed > usable && current.length) flush();

    if (!current.length && pages.length) {
      // a new page: repeat the headers of the groups we are still inside (outer groups only when b opens a new inner group)
      for (const hb of open) {
        if (!repeats(hb)) continue;
        if (b.type === 'groupHeader' && (hb.groupLevel ?? 0) >= (b.groupLevel ?? 0)) continue;
        current.push(hb); used += heights.get(hb)!;
      }
    }

    current.push(b);
    used += h;
    if (b.type === 'groupHeader') open = [...open.filter(x => (x.groupLevel ?? 0) < (b.groupLevel ?? 0)), b];
    else if (b.type === 'groupFooter') open = open.filter(x => (x.groupLevel ?? 0) < (b.groupLevel ?? 0));

    if (b.section.printAtBottom) { gap = Math.max(0, usable - used); flush(); continue; }
    if (b.section.newPageAfter) flush();
  }
  flush();

  // if nothing at all, still one blank page
  if (!pages.length) pages.push({ number: 1, bands: [] });

  // second pass: with total pages known, rebuild page header/footer per page
  const totalPages = pages.length;
  for (const page of pages) {
    if (headerDef) {
      const ctx = numberingCtx(result, page.number, totalPages);
      page.pageHeader = { type: 'pageHeader', section: headerDef, ctx, items: rematerialize(headerDef, ctx) };
    }
    if (footerDef) {
      const ctx = numberingCtx(result, page.number, totalPages);
      page.pageFooter = { type: 'pageFooter', section: footerDef, ctx, items: rematerialize(footerDef, ctx) };
    }
  }

  return { pages, totalPages };
}

function groupKeepTogether(result: LayoutResult, band: Band): boolean {
  // find the group def matching this header band by name
  const g = result.def.groups?.find(g => (g.name ?? g.field) === band.groupName);
  return g?.keepTogether ?? false;
}

function numberingCtx(result: LayoutResult, pageNum: number, totalPages: number): EvalContext {
  return {
    ...result.bands[0]?.ctx,
    rows: [],
    variables: {
      ...(result.bands[0]?.ctx.variables ?? {}),
      __pageNum: pageNum,
      __totalPages: totalPages,
    },
  };
}

function rematerialize(section: import('./schema.js').Section, ctx: EvalContext): MaterializedItem[] {
  return (section.items ?? []).map(item => ({ item, ctx }));
}
