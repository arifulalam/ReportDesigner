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
import type { PageSetup, Section } from './schema.ts';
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
  /** page number shown by PageNum() / TotalPages() in headers and footers (restarts after a resetPageNumber group) */
  pageNum?: number;
  pageTotal?: number;
  /** a resetPageNumber group header starts this page */
  resets?: boolean;
  /** column mode only: for each unit of `bands`, the number of bands stacked in each of its columns (all counts sum to bands.length) */
  units?: number[][];
  /** re-materialized page header/footer items with this page's numbering ctx */
  pageHeader?: Band;
  pageFooter?: Band;
}

/** an underlay band takes no room in the flow: it is drawn behind the band that follows it, from the same top edge */
export const isUnderlay = (b: Band): boolean => b.section.underlayFollowing === true;

export interface ColumnSpec { count: number; gap: number; width: number; down: boolean }

/** Column geometry for a report: `count` 1 means a plain single-column flow. */
export function columnSpec(def: import('./schema.ts').ReportDef, contentWidth: number): ColumnSpec {
  const count = Math.max(1, Math.floor(def.pageSetup?.columns?.count ?? 1));
  const gap = count > 1 ? Math.max(0, def.pageSetup?.columns?.gap ?? 0) : 0;
  return { count, gap, width: (contentWidth - gap * (count - 1)) / count, down: count > 1 && def.pageSetup?.columns?.direction === 'down' };
}

/** A page's bands split into units (rows), each a list of columns, each a vertical stack of bands. Without column mode every band is its own unit. */
export function pageUnits(page: Page): Band[][][] {
  if (!page.units) return page.bands.map(b => [[b]]);
  const out: Band[][][] = [];
  let i = 0;
  for (const u of page.units) {
    const cols: Band[][] = [];
    for (const n of u) { cols.push(page.bands.slice(i, i + n)); i += n; }
    out.push(cols);
  }
  return out;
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
  // variants: the first physical page and even pages may carry their own header/footer (first wins; a missing variant falls back to the plain one)
  const pick = (first: Section | undefined, even: Section | undefined, plain: Section | undefined, n: number) =>
    (n === 1 ? first : undefined) ?? (n % 2 === 0 ? even : undefined) ?? plain;
  const headerAt = (n: number) => pick(def.sections.firstPageHeader, def.sections.evenPageHeader, headerDef, n);
  const footerAt = (n: number) => pick(def.sections.firstPageFooter, def.sections.evenPageFooter, footerDef, n);
  const reserve = (s: Section | undefined) => (s?.underlayFollowing ? 0 : s?.height ?? 0);
  /** room for content on the page being filled (its number is the count of finished pages + 1) */
  const usableAt = (n: number) => contentH - reserve(headerAt(n)) - reserve(footerAt(n));

  // content bands: strip the original pageHeader/pageFooter emissions
  const content: Band[] = result.bands.filter(b => b.type !== 'pageHeader' && b.type !== 'pageFooter');

  // precompute heights
  const heights = new Map<Band, number>();
  for (const b of content) heights.set(b, isUnderlay(b) ? 0 : estimateBandHeight(b));

  // column mode: consecutive details bands are packed into rows of up to `count`; a row is as tall as its tallest band
  const cols = columnSpec(def, pageW - m.left - m.right);
  const columnMode = cols.count > 1;
  interface Unit { bands: Band[]; run?: boolean }
  const units: Unit[] = [];
  for (const b of content) {
    const last = units[units.length - 1];
    const isDet = columnMode && b.type === 'details' && !isUnderlay(b);
    const joins = isDet && last && last.bands[0].type === 'details' && !b.section.newPageBefore;
    if (joins && cols.down) last.bands.push(b);
    else if (joins && last.bands.length < cols.count) last.bands.push(b);
    else units.push({ bands: [b], ...(isDet && cols.down ? { run: true } : {}) });
  }
  const unitH = units.map(u => Math.max(...u.bands.map(b => heights.get(b)!)));

  // track group keep-together: a groupHeader band followed by its first details band
  const mustPairWithNext = (b: Band): boolean => {
    if (isUnderlay(b)) return true;
    if (b.type === 'groupHeader' && (b.section.keepTogether || groupKeepTogether(result, b))) return true;
    return false;
  };

  const pages: Page[] = [];
  let current: Band[] = [];
  let out: number[][] = [];
  let used = 0;
  let placed = 0;
  let resets = false;

  let gap = 0;
  const flush = () => {
    if (current.length) { pages.push({ number: pages.length + 1, bands: current, ...(columnMode ? { units: out } : {}), ...(gap > 0 ? { gap } : {}), ...(resets ? { resets } : {}) }); current = []; out = []; used = 0; placed = 0; resets = false; }
    gap = 0;
  };

  // groups whose header is open (printed, footer not yet reached); those flagged repeatHeader are printed again on every new page
  let open: Band[] = [];
  const resetsNumbering = (hb: Band) => result.def.groups?.find(g => (g.name ?? g.field) === hb.groupName)?.resetPageNumber === true;
  const repeats = (hb: Band) => result.def.groups?.find(g => (g.name ?? g.field) === hb.groupName)?.repeatHeader === true;

  // a new page: repeat the headers of the groups we are still inside (outer groups only when b opens a new inner group)
  const fillRepeats = (b: Band) => {
    for (const hb of open) {
      if (!repeats(hb)) continue;
      if (b.type === 'groupHeader' && (hb.groupLevel ?? 0) >= (b.groupLevel ?? 0)) continue;
      current.push(hb); out.push([1]); used += heights.get(hb)!;
    }
  };
  const place = (columns: Band[][], h: number) => {
    for (const c of columns) current.push(...c);
    out.push(columns.map(c => c.length));
    used += h;
    placed++;
  };

  for (let i = 0; i < units.length; i++) {
    const unit = units[i].bands;
    const b = unit[0];
    const h = unitH[i];

    // forced breaks
    const resetsHere = b.type === 'groupHeader' && resetsNumbering(b);
    if ((b.section.newPageBefore || resetsHere) && current.length) flush();

    if (units[i].run) {
      // newspaper columns: fill each column to the page's remaining height, then the next column; a full page starts the next one
      let idx = 0;
      while (idx < unit.length) {
        if (!current.length && pages.length) fillRepeats(unit[idx]);
        const avail = usableAt(pages.length + 1) - used;
        if (placed > 0 && heights.get(unit[idx])! > avail) { flush(); continue; }
        const block: Band[][] = [];
        let blockH = 0;
        for (let c = 0; c < cols.count && idx < unit.length; c++) {
          const col: Band[] = [];
          let colH = 0;
          while (idx < unit.length) {
            const bh = heights.get(unit[idx])!;
            if (colH + bh > avail && !(col.length === 0 && block.length === 0)) break;
            col.push(unit[idx++]); colH += bh;
          }
          if (!col.length) break;
          block.push(col); blockH = Math.max(blockH, colH);
        }
        place(block, blockH);
        if (idx < unit.length) flush();
      }
      continue;
    }

    const pair = mustPairWithNext(b) ? (unitH[i + 1] ?? 0) : 0;
    const needed = h + pair;

    if (used + needed > usableAt(pages.length + 1) && current.length) flush();

    if (!current.length && pages.length) fillRepeats(b);

    if (resetsHere) resets = true;
    place(unit.map(x => [x]), h);
    if (b.type === 'groupHeader') open = [...open.filter(x => (x.groupLevel ?? 0) < (b.groupLevel ?? 0)), b];
    else if (b.type === 'groupFooter') open = open.filter(x => (x.groupLevel ?? 0) < (b.groupLevel ?? 0));

    if (b.section.printAtBottom) { gap = Math.max(0, usableAt(pages.length + 1) - used); flush(); continue; }
    if (b.section.newPageAfter) flush();
  }
  flush();

  // if nothing at all, still one blank page
  if (!pages.length) pages.push({ number: 1, bands: [] });

  // second pass: with total pages known, rebuild page header/footer per page
  const totalPages = pages.length;
  // number pages within segments: a new segment starts at page 1 and at every page opened by a resetPageNumber group
  const starts = pages.map((p, i) => i).filter(i => i === 0 || pages[i].resets);
  starts.forEach((st, k) => {
    const end = starts[k + 1] ?? pages.length;
    for (let i = st; i < end; i++) { pages[i].pageNum = i - st + 1; pages[i].pageTotal = end - st; }
  });

  for (const page of pages) {
    const hd = headerAt(page.number), fd = footerAt(page.number);
    if (hd) {
      const ctx = numberingCtx(result, page.pageNum!, page.pageTotal!);
      page.pageHeader = { type: 'pageHeader', section: hd, ctx, items: rematerialize(hd, ctx) };
    }
    if (fd) {
      const ctx = numberingCtx(result, page.pageNum!, page.pageTotal!);
      page.pageFooter = { type: 'pageFooter', section: fd, ctx, items: rematerialize(fd, ctx) };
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
