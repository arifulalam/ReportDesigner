/**
 * Report → PDF renderer. Uses paginate() + PdfDoc to produce print-ready
 * output that matches the HTML renderer's data resolution (shared draw.ts).
 */

import type { Item, Section, Style } from './schema.ts';
import type { Band, LayoutResult, MaterializedItem } from './layout.ts';
import { paginate, pageUnits, columnSpec, isUnderlay, subreportHeight } from './paginate.ts';
import { PdfDoc, resolveFont, textWidth, type PdfFontName } from './pdf.ts';
import {
  mergedStyle, textDisplayText, fieldDisplayText, hexToRgb, borderSides, pageMetrics, truthy, toggleOf,
} from './draw.ts';
import { evaluate, interpolate, safeLink, itemLink, type EvalContext } from './expression.ts';
import { code128Rects } from './barcode.ts';
import { chartSvg, crosstabData, sparklineSvg, type CrosstabTable } from './charts.ts';
import { qrMatrix, qrRuns, QR_QUIET } from './qr.ts';
import { parseImage } from './image.ts';
import { drawSvg } from './svgdraw.ts';

type RGB = [number, number, number];

const BLACK: RGB = [0, 0, 0];
const rgb = (c: string | undefined, fallback: RGB = BLACK): RGB => hexToRgb(c) ?? fallback;

/** height of a band in pt (declared or grown by item extents) */
function bandHeight(band: Band): number {
  let h = band.section.height ?? 0;
  for (const mi of band.items) {
    let ih = mi.item.height ?? 0;
    if (mi.item.type === 'subreport' && (mi as { sub?: LayoutResult }).sub) {
      ih = subreportHeight((mi as { sub: LayoutResult }).sub, mi.item.width ?? 100);
    }
    const bottom = (mi.item.y ?? 0) + ih;
    if (bottom > h) h = bottom;
  }
  return h;
}

function fontFor(style: Style | undefined): PdfFontName {
  const fam = style?.fontFamily;
  const bold = style?.fontWeight;
  const italic = style?.fontStyle === 'italic';
  return resolveFont(fam, bold, italic);
}

function sizeFor(style: Style | undefined): number {
  return style?.fontSize ?? 10;
}

function drawBorders(doc: PdfDoc, x: number, yTop: number, w: number, h: number, style: Style | undefined): void {
  const sides = borderSides(style);
  if (!sides) return;
  const yBot = yTop - h; // PDF origin bottom-left
  const draw = (b: { style?: string; width?: number; color?: string } | undefined, x1: number, y1: number, x2: number, y2: number) => {
    if (!b || b.style === 'none') return;
    doc.line(x1, y1, x2, y2, rgb(b.color), b.width ?? 1);
  };
  draw(sides.top, x, yTop, x + w, yTop);
  draw(sides.bottom, x, yBot, x + w, yBot);
  draw(sides.left, x, yTop, x, yBot);
  draw(sides.right, x + w, yTop, x + w, yBot);
}

function drawPlaceholder(doc: PdfDoc, item: Item, ix: number, iw: number, yTop: number): void {
  const ih = item.height ?? 30;
  const y = yTop - (item.y ?? 0) - ih;
  doc.rect(ix, y, iw, ih, { stroke: [0.6, 0.6, 0.6], strokeWidth: 0.5 });
  doc.text({ text: `[${item.type}]`, x: ix + 4, y: y + ih / 2 - 3, size: 7, color: [0.45, 0.45, 0.45] });
}

const XT_SIZE = 9, XT_ROW = 16, XT_PAD = 6;

/** crosstab as a ruled table (mirrors crosstabHtml styling) */
function drawCrosstab(doc: PdfDoc, item: Parameters<typeof crosstabData>[0], ctx: EvalContext, x0: number, top: number): void {
  const t: CrosstabTable = crosstabData(item, ctx);
  const fmt = (v: number): string => Number.isInteger(v) ? String(v) : v.toFixed(2);
  const reg: PdfFontName = 'Helvetica', bold: PdfFontName = 'Helvetica-Bold';
  const corner = `${item.rows[0]?.label ?? item.rows[0]?.field ?? ''} \\ ${item.columns[0]?.label ?? item.columns[0]?.field ?? ''}`;
  const w = (s: string, f: PdfFontName): number => textWidth(s, f, XT_SIZE) + 2 * XT_PAD;
  // column widths: first (row keys), one per column, row total
  const widths: number[] = [];
  widths.push(Math.max(w(corner, bold), w('Total', bold), ...t.rows.map(r => w(r.key, bold))));
  t.columns.forEach((c, i) => {
    widths.push(Math.max(w(c, bold), w(fmt(t.colTotals[i]!), bold), ...t.rows.map(r => w(fmt(r.cells[i]!), reg))));
  });
  widths.push(Math.max(w(fmt(t.grandTotal), bold), ...t.rows.map(r => w(fmt(r.total), bold))));

  const HEAD: RGB = [0xee / 255, 0xf1 / 255, 0xf8 / 255];
  const HBORDER: RGB = [0xb8 / 255, 0xc2 / 255, 0xdd / 255];
  const BORDER: RGB = [0.8, 0.8, 0.8];
  const ROWTOT: RGB = [0xf6 / 255, 0xf8 / 255, 0xfd / 255];
  const GRAND: RGB = [0xe2 / 255, 0xe8 / 255, 0xf7 / 255];

  const rowsOut: { cells: { text: string; font: PdfFontName; align: 'left' | 'right'; fill?: RGB; border: RGB }[] }[] = [];
  rowsOut.push({ cells: [
    { text: corner, font: bold, align: 'left', fill: HEAD, border: HBORDER },
    ...t.columns.map(c => ({ text: c, font: bold, align: 'right' as const, fill: HEAD, border: HBORDER })),
    { text: '', font: bold, align: 'right', fill: HEAD, border: HBORDER },
  ] });
  for (const r of t.rows) {
    rowsOut.push({ cells: [
      { text: r.key, font: bold, align: 'left', border: BORDER },
      ...r.cells.map(c => ({ text: fmt(c), font: reg, align: 'right' as const, border: BORDER })),
      { text: fmt(r.total), font: bold, align: 'right', fill: ROWTOT, border: BORDER },
    ] });
  }
  rowsOut.push({ cells: [
    { text: 'Total', font: bold, align: 'left', fill: HEAD, border: HBORDER },
    ...t.colTotals.map(c => ({ text: fmt(c), font: bold, align: 'right' as const, fill: HEAD, border: HBORDER })),
    { text: fmt(t.grandTotal), font: bold, align: 'right', fill: GRAND, border: HBORDER },
  ] });

  rowsOut.forEach((row, ri) => {
    const yb = top - (ri + 1) * XT_ROW;
    let x = x0;
    row.cells.forEach((c, ci) => {
      const cw = widths[ci]!;
      doc.rect(x, yb, cw, XT_ROW, { fill: c.fill, stroke: c.border, strokeWidth: 0.5 });
      if (c.text !== '') {
        const tx = c.align === 'left' ? x + XT_PAD : x + cw - XT_PAD - textWidth(c.text, c.font, XT_SIZE);
        doc.text({ text: c.text, x: tx, y: yb + 5, font: c.font, size: XT_SIZE });
      }
      x += cw;
    });
  });
}

/** draw one materialized item; yTop = band top in PDF coords */
function drawItem(doc: PdfDoc, mi: MaterializedItem, x0: number, yTop: number, section?: Section): void {
  const tg = section ? toggleOf(section, mi.item) : undefined;
  if (tg && !tg.control && tg.hidden) return; // collapsed by its switch
  drawItemInner(doc, mi, x0, yTop);
  const item = mi.item;
  const url = itemLink(item, mi.ctx);
  if (url) {
    const size = sizeFor(mergedStyle(item, mi.ctx));
    const w = item.width ?? 100;
    const h = item.height ?? size * 1.35;
    doc.link(x0 + (item.x ?? 0), yTop - (item.y ?? 0) - h, w, h, url);
  }
}

function drawItemInner(doc: PdfDoc, mi: MaterializedItem, x0: number, yTop: number): void {
  const item = mi.item;
  const ctx = mi.ctx;
  const st = mergedStyle(item, ctx);
  const ix = x0 + (item.x ?? 0);
  const iw = item.width ?? 100;

  switch (item.type) {
    case 'text': {
      const s = textDisplayText(item, ctx);
      const size = sizeFor(st);
      const font = fontFor(st);
      const ih = item.height ?? size * 1.35;
      doc.text({
        text: s, x: ix, y: yTop - (item.y ?? 0) - size, font, size,
        color: rgb(st?.color), align: st?.horizontalAlign === 'right' ? 'right'
          : st?.horizontalAlign === 'center' ? 'center' : 'left',
        width: iw, wrap: true, maxHeight: ih,
      });
      drawBorders(doc, ix, yTop - (item.y ?? 0), iw, ih, st);
      break;
    }
    case 'field': {
      const s = fieldDisplayText(item, ctx, st);
      const size = sizeFor(st);
      const font = fontFor(st);
      const ih = item.height ?? size * 1.35;
      doc.text({
        text: s, x: ix, y: yTop - (item.y ?? 0) - size, font, size,
        color: rgb(st?.color), align: st?.horizontalAlign === 'right' ? 'right'
          : st?.horizontalAlign === 'center' ? 'center' : 'left',
        width: iw,
      });
      drawBorders(doc, ix, yTop - (item.y ?? 0), iw, ih, st);
      break;
    }
    case 'line': {
      const y = yTop - (item.y ?? 0);
      const color = rgb(st?.color);
      const lw = (st?.border && 'width' in st.border ? st.border.width : undefined) ?? 1;
      if ((item as { direction?: string }).direction === 'vertical') {
        doc.line(ix, y, ix, y - (item.height ?? 10), color, lw);
      } else {
        doc.line(ix, y, ix + iw, y, color, lw);
      }
      break;
    }
    case 'box': {
      const ih = item.height ?? 20;
      doc.rect(ix, yTop - (item.y ?? 0) - ih, iw, ih, {
        fill: st?.backgroundColor ? rgb(st.backgroundColor) : undefined,
        stroke: rgb(st?.border && 'color' in (st.border as object) ? (st.border as { color?: string }).color : undefined, [0, 0, 0]),
        strokeWidth: 1,
      });
      break;
    }
    case 'chart': {
      const ih = item.height ?? 180;
      const svg = chartSvg(item as Parameters<typeof chartSvg>[0], ctx, { width: item.width ?? 300, height: ih });
      drawSvg(doc, svg, ix, yTop - (item.y ?? 0));
      break;
    }
    case 'crosstab': {
      drawCrosstab(doc, item as Parameters<typeof crosstabData>[0], ctx, ix, yTop - (item.y ?? 0));
      break;
    }
    case 'image': {
      const src = (item as { source: string }).source;
      const val = src.startsWith('{') ? evaluate(src.slice(1, -1), ctx) : src;
      const key = String(val ?? '');
      const img = parseImage(key);
      if (img) {
        const ih = item.height ?? 30;
        const top = yTop - (item.y ?? 0);
        const sizing = (item as { sizing?: string }).sizing;
        const box = { x: ix, y: top - ih, w: iw, h: ih };
        if (sizing === 'stretch') { doc.image(key, img, box.x, box.y, box.w, box.h); break; }
        const sc = sizing === 'fit' ? Math.min(iw / img.width, ih / img.height) : Math.max(iw / img.width, ih / img.height);
        const dw = img.width * sc, dh = img.height * sc;
        doc.image(key, img, ix + (iw - dw) / 2, box.y + (ih - dh) / 2, dw, dh, sizing === 'fit' ? undefined : box);
        break;
      }
      drawPlaceholder(doc, item, ix, iw, yTop);
      break;
    }
    case 'sparkline': {
      drawSvg(doc, sparklineSvg(item as Parameters<typeof sparklineSvg>[0], ctx, iw, item.height ?? 16), ix, yTop - (item.y ?? 0));
      break;
    }
    case 'subreport': {
      const sub = (mi as { sub?: LayoutResult }).sub;
      const yItem = yTop - (item.y ?? 0);
      // border frame
      const frameH = mi.sub ? subreportHeight(mi.sub, iw) : (item.height ?? 40);
      if (mi.sub) {
        // nested bands stacked 1:1 inside the item box (see subreportHeight contract)
        let yb = yItem;
        for (const b of mi.sub.bands) {
          const bh = Math.max(1, bandHeight(b));
          drawSubBand(doc, b, ix, yb, iw);
          yb -= bh;
        }
      } else {
        const y = yItem - frameH;
        doc.rect(ix, y, iw, frameH, { stroke: [0.6, 0.6, 0.8], strokeWidth: 0.5 });
        doc.text({ text: '[subreport unavailable]', x: ix + 4, y: y + frameH / 2 - 3, size: 7, color: [0.45, 0.45, 0.6] });
      }
      drawBorders(doc, ix, yItem, iw, frameH, { border: { style: 'solid', width: 0.8, color: '#b8c2dd' } });
      break;
    }
    case 'barcode': {
      const v = String(evaluate((item as { value: string }).value, ctx) ?? '');
      const ih = item.height ?? 24;
      const yBarTop = yTop - (item.y ?? 0);
      for (const r of code128Rects(v, ix, yBarTop, iw, ih)) {
        doc.rect(r.x, yBarTop - ih, r.w, ih, { fill: BLACK });
      }
      // human readable text below
      doc.text({ text: v, x: ix, y: yBarTop - ih - 7, size: 6, width: iw, align: 'center', color: [0.2, 0.2, 0.2] });
      break;
    }
    case 'qrcode': {
      const ih = item.height ?? 30;
      const y = yTop - (item.y ?? 0) - ih;
      const v = String(evaluate((item as { value: string }).value, ctx) ?? '');
      const qm = qrMatrix(v);
      if (qm) {
        const side = Math.min(iw, ih), cell = side / (qm.length + 2 * QR_QUIET);
        const top = yTop - (item.y ?? 0);
        for (const [r, c, l] of qrRuns(qm)) doc.rect(ix + (QR_QUIET + c) * cell, top - (QR_QUIET + r + 1) * cell, l * cell, cell, { fill: BLACK });
        break;
      }
      doc.rect(ix, y, iw, ih, { stroke: [0.6, 0.6, 0.6], strokeWidth: 0.5 });
      doc.text({ text: `[QR] ${v}`, x: ix + 4, y: y + ih / 2 - 3, size: 7, color: [0.45, 0.45, 0.45] });
      break;
    }
    case 'checkbox': {
      const v = evaluate((item as { value: string }).value, ctx);
      const ih = item.height ?? 12;
      doc.rect(ix, yTop - (item.y ?? 0) - ih, 10, 10, { stroke: BLACK, strokeWidth: 0.8 });
      if (truthy(v)) doc.line(ix + 2, yTop - (item.y ?? 0) - 5, ix + 8, yTop - (item.y ?? 0) - 9, BLACK, 1.2);
      break;
    }
    case 'richtext': case 'pagebreak':
      break; // no-op in PDF for now
  }
}

function drawBand(doc: PdfDoc, band: Band, x0: number, yTop: number, width: number): void {
  const st = band.section.style;
  if (st?.backgroundColor) {
    const h = bandHeight(band);
    if (h > 0) doc.rect(x0, yTop - h, width, h, { fill: rgb(st.backgroundColor) });
  }
  if (band.section.bookmark) {
    const name = interpolate(band.section.bookmark, band.ctx).trim();
    if (name) doc.bookmark(name, band.type === 'groupHeader' || band.type === 'groupFooter' ? band.groupLevel ?? 1 : 0, yTop);
  }
  for (const mi of band.items) drawItem(doc, mi, x0, yTop, band.section);
  if (st?.border) drawBorders(doc, x0, yTop, width, band.section.height ?? 0, st);
}

/** draw a subreport band 1:1 inside a parent item box */
function drawSubBand(doc: PdfDoc, band: Band, x0: number, yTop: number, width: number): void {
  const st = band.section.style;
  if (st?.backgroundColor) {
    const h = Math.max(0.5, bandHeight(band));
    doc.rect(x0, yTop - h, width, h, { fill: rgb(st.backgroundColor) });
  }
  for (const mi of band.items) drawItem(doc, mi, x0, yTop, band.section);
}

export function renderPdf(result: LayoutResult): Uint8Array {
  const metrics = pageMetrics(result.def);
  const { pages } = paginate(result);

  const cols = columnSpec(result.def, metrics.contentWidth);
  const doc = new PdfDoc(result.def.name ?? 'Report');
  for (const page of pages) {
    doc.addPage();
    // PDF origin is bottom-left; we compute from the top downward.
    const topContent = metrics.height - metrics.margins.top;
    const left = result.def.pageSetup?.mirrorMargins && page.number % 2 === 0 ? metrics.margins.right : metrics.margins.left;

    const headerH = page.pageHeader && !isUnderlay(page.pageHeader) ? page.pageHeader.section.height ?? 0 : 0;
    if (page.pageHeader) {
      drawBand(doc, page.pageHeader, left, topContent, metrics.contentWidth);
    }

    // flow content bands downward from below header
    let y = topContent - headerH;
    const rows = pageUnits(page);
    for (const [ri, row] of rows.entries()) {
      if (page.gap && ri === rows.length - 1) y -= page.gap;
      const inColumns = cols.count > 1 && row[0][0].type === 'details' && !isUnderlay(row[0][0]);
      const flowH = (b: Band) => (isUnderlay(b) ? 0 : bandHeight(b));
      let h = Math.max(...row.map(c => c.reduce((a, b) => a + flowH(b), 0)));
      if (h <= 0 && !isUnderlay(row[0][0])) h = 1;
      row.forEach((stack, ci) => {
        let yy = y;
        for (const band of stack) {
          if (inColumns) drawBand(doc, band, left + ci * (cols.width + cols.gap), yy, cols.width);
          else drawBand(doc, band, left, yy, metrics.contentWidth);
          yy -= flowH(band);
        }
      });
      y -= h;
    }

    const footerH = page.pageFooter?.section.height ?? 0;
    if (page.pageFooter) {
      drawBand(doc, page.pageFooter, left, metrics.margins.bottom + footerH, metrics.contentWidth);
    }
  }

  return doc.build({ width: metrics.width, height: metrics.height });
}
