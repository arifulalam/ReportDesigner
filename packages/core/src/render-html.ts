/**
 * HTML renderer — turns materialized bands into standalone HTML.
 * Absolute-positioned items inside bands (Crystal-style canvas model).
 */

import type { Band, LayoutResult, MaterializedItem } from './layout.ts';
import type { Item, Style, Border, Section } from './schema.ts';
import { evaluate, interpolate, uriEncode, safeLink, itemLink, formatDate, formatNumber, cultureOf, type EvalContext } from './expression.ts';
import { paginate, pageUnits, columnSpec, isUnderlay, type Page } from './paginate.ts';
import { chartSvg, crosstabHtml, sparklineSvg } from './charts.ts';
import { qrSvg } from './qr.ts';
import { code128Svg } from './barcode.ts';
import { pageMetrics, toggleOf } from './draw.ts';

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function borderCss(b: Border | undefined, side?: string): string {
  if (!b || b.style === 'none') return '';
  const target = side ? `border-${side}` : 'border';
  return `${target}:${Number.isFinite(Number(b.width ?? 1)) ? Number(b.width ?? 1) : 1}pt ${cssWord(b.style ?? 'solid') || 'solid'} ${cssColor(b.color ?? '#000') || '#000'};`;
}

/** CSS values come from the report definition, which may be user supplied: only plain colours, keywords and font names are written */
const cssWord = (v: unknown): string => (typeof v === 'string' && /^[A-Za-z-]{1,30}$/.test(v) ? v : '');
function cssColor(v: unknown): string {
  if (typeof v !== 'string') return '';
  const c = v.trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(c) || /^[A-Za-z]{1,30}$/.test(c)) return c;
  if (/^(rgb|rgba|hsl|hsla)\([0-9.,%/\s-]+\)$/i.test(c)) return c;
  return '';
}
function cssFont(v: unknown): string {
  return typeof v === 'string' && v.length <= 200 && !/[;{}()<>\\:/@!\u0000-\u001f\u007f-\u009f]/.test(v) ? v : '';
}

function styleCss(s: Style | undefined): string {
  if (!s) return '';
  let css = '';
  if (cssFont(s.fontFamily)) css += `font-family:${cssFont(s.fontFamily)};`;
  if (s.fontSize) css += `font-size:${s.fontSize}pt;`;
  if (typeof s.fontWeight === 'number' ? Number.isFinite(s.fontWeight) && s.fontWeight : cssWord(s.fontWeight)) css += `font-weight:${typeof s.fontWeight === 'number' ? s.fontWeight : cssWord(s.fontWeight)};`;
  if (cssWord(s.fontStyle)) css += `font-style:${cssWord(s.fontStyle)};`;
  if (cssWord(s.textDecoration)) css += `text-decoration:${cssWord(s.textDecoration)};`;
  if (cssColor(s.color)) css += `color:${cssColor(s.color)};`;
  if (cssColor(s.backgroundColor)) css += `background-color:${cssColor(s.backgroundColor)};`;
  if (cssWord(s.horizontalAlign)) css += `text-align:${cssWord(s.horizontalAlign)};`;
  if (s.verticalAlign) {
    css += `display:flex;flex-direction:column;justify-content:${
      s.verticalAlign === 'middle' ? 'center' : s.verticalAlign === 'bottom' ? 'flex-end' : 'flex-start'};`;
  }
  if (s.padding != null) {
    css += Array.isArray(s.padding)
      ? `padding:${s.padding.map(p => p + 'pt').join(' ')};`
      : `padding:${s.padding}pt;`;
  }
  if (s.border) {
    if ('style' in s.border || 'width' in s.border || 'color' in s.border) {
      css += borderCss(s.border as Border);
    } else {
      const b = s.border as { top?: Border; right?: Border; bottom?: Border; left?: Border };
      css += borderCss(b.top, 'top') + borderCss(b.right, 'right')
           + borderCss(b.bottom, 'bottom') + borderCss(b.left, 'left');
    }
  }
  return css;
}

function mergedStyle(item: Item, ctx: EvalContext): Style | undefined {
  let s = item.style ? { ...item.style } : undefined;
  for (const c of item.conditional ?? []) {
    const v = evaluate(c.expression, ctx);
    if (v !== false && v != null && v !== 0 && v !== '') {
      s = { ...(s ?? {}), ...c.style };
    }
  }
  return s;
}

/** hyperlinks wrap the item in an anchor that generates no box of its own, so the item keeps its absolute position */
const BOOKMARK_ID = 'rdn-bm-';

function itemHtml(item: Item, ctx: EvalContext, mi?: MaterializedItem, tg?: { key: number; control: boolean; hidden: boolean }): string {
  const inner = itemHtmlInner(item, ctx, mi);
  // a switch is a label around a hidden checkbox; its target is hidden by CSS while the box is unchecked (see the :has rules in renderHtml)
  if (tg?.control) return `<label class="rdn-tgl" style="display:contents;cursor:pointer"><input type="checkbox" class="rdn-tgc" data-i="${tg.key}"${tg.hidden ? '' : ' checked'} style="display:none">${inner}</label>`;
  if (tg) return `<span class="rdn-tgt" data-i="${tg.key}" style="display:contents">${itemHtmlLinked(item, ctx, inner)}</span>`;
  return itemHtmlLinked(item, ctx, inner);
}

function itemHtmlLinked(item: Item, ctx: EvalContext, inner: string): string {
  const url = itemLink(item, ctx);
  // "#name" points at a bookmark
  const href = url.startsWith('#') ? '#' + BOOKMARK_ID + uriEncode(url.slice(1)) : url;
  return url ? `<a href="${esc(href)}" style="display:contents">${inner}</a>` : inner;
}

function itemHtmlInner(item: Item, ctx: EvalContext, mi?: MaterializedItem): string {
  const st = mergedStyle(item, ctx);
  const pos = `position:absolute;left:${item.x ?? 0}pt;top:${item.y ?? 0}pt;` +
    (item.width ? `width:${item.width}pt;` : '') +
    (item.height ? `min-height:${item.height}pt;` : '');
  const css = pos + styleCss(st);

  switch (item.type) {
    case 'text': {
      const txt = item.text.includes('{') ? interpolate(item.text, ctx) : item.text;
      const format = st?.format;
      return `<div style="${css}">${esc(txt)}</div>`;
    }
    case 'field': {
      const v = evaluate(item.value, ctx);
      let txt: string;
      const fmt = st?.format;
      if (fmt && typeof v === 'number') txt = formatNumber(v, fmt, '', cultureOf(ctx));
      else if (fmt) txt = formatDate(v, fmt, cultureOf(ctx));
      else if (v instanceof Date) txt = v.toISOString().slice(0, 10);
      else txt = String(v ?? '');
      return `<div style="${css}">${esc(txt)}</div>`;
    }
    case 'line':
      return `<div style="${css}border-top:1pt solid ${st?.color ?? '#000'};"></div>`;
    case 'box':
      return `<div style="${css}border:${st?.border && 'style' in st.border ? '' : '1pt solid #000'}"></div>`;
    case 'image': {
      const src = item.source.startsWith('{') ? evaluate(item.source.slice(1, -1), ctx) : item.source;
      return `<img src="${esc(src)}" style="${css}object-fit:${item.sizing === 'fit' ? 'contain' : item.sizing === 'stretch' ? 'fill' : 'cover'};"/>`;
    }
    case 'checkbox': {
      const v = evaluate(item.value, ctx);
      return `<div style="${css}">${v ? '☑' : '☐'}</div>`;
    }
    case 'barcode': {
      const v = evaluate(item.value, ctx);
      return `<div style="${css}">${code128Svg(String(v ?? ''), item.width ?? 120, item.height ?? 24)}</div>`;
    }
    case 'qrcode': {
      const v = evaluate(item.value, ctx);
      const svg = qrSvg(v === null || v === undefined ? '' : String(v), Math.min(item.width ?? 30, item.height ?? 30));
      if (svg) return `<div style="${css}">${svg}</div>`;
      return `<div style="${css}font-family:monospace;border:1pt dashed #999;text-align:center;">[QR] ${esc(v)}</div>`;
    }
    case 'chart': {
      const svg = chartSvg(item, ctx, { width: item.width ?? 300, height: item.height ?? 180 });
      return `<div style="${css}">${svg}</div>`;
    }
    case 'crosstab': return `<div style="${css}">${crosstabHtml(item, ctx)}</div>`;
    case 'subreport': {
      const sub = (mi as { sub?: LayoutResult }).sub;
      if (!sub) return `<div style="${css}border:1pt dotted #99c;color:#99c;font-size:8pt;">[subreport unavailable]</div>`;
      // 1:1 inside the item box, same contract as the PDF renderer (see subreportHeight)
      const subW = item.width ?? pageMetrics(sub.def).contentWidth;
      const inner = sub.bands.map(b => bandHtml(b, subW)).join('\n');
      return `<div style="${css}border:1pt solid #b8c2dd;overflow:hidden;">
        <div style="width:${subW}pt;">${inner}</div>
      </div>`;
    }
    case 'sparkline': return `<div style="${css}">${sparklineSvg(item, ctx, item.width ?? 60, item.height ?? 16)}</div>`;
    case 'richtext': return `<div style="${css}">${item.html}</div>`;
    case 'pagebreak': return `<div style="page-break-after:always;"></div>`;
    default: return '';
  }
}

const BAND_CLASS: Record<Band['type'], string> = {
  reportHeader: 'rdn-report-header',
  pageHeader: 'rdn-page-header',
  groupHeader: 'rdn-group-header',
  details: 'rdn-details',
  groupFooter: 'rdn-group-footer',
  pageFooter: 'rdn-page-footer',
  reportFooter: 'rdn-report-footer',
};

function bandHtml(band: Band, pageWidth: number, noShrink = false): string {
  // auto height: declared height, grown by item extents (incl. subreports)
  let h = band.section.height ?? 0;
  for (const mi of band.items) {
    let ih = mi.item.height ?? 0;
    if (mi.item.type === 'subreport' && (mi as { sub?: LayoutResult }).sub) {
      ih = 0; // subreport container grows with its inner flow content
    }
    const bottom = (mi.item.y ?? 0) + ih;
    if (bottom > h) h = bottom;
  }
  const sectionCss = `position:relative;${noShrink ? 'flex:none;' : ''}width:${pageWidth}pt;min-height:${h}pt;` + styleCss(band.section.style);
  const body = band.items.map(mi => itemHtml(mi.item, mi.ctx, mi, toggleOf(band.section, mi.item))).join('\n      ');
  const gAttr = band.groupName ? ` data-group="${esc(band.groupName)}" data-value="${esc(band.groupValue instanceof Date ? (Number.isNaN(band.groupValue.getTime()) ? 'Invalid Date' : band.groupValue.toISOString()) : band.groupValue)}"` : '';
  const bm = band.section.bookmark ? interpolate(band.section.bookmark, band.ctx).trim() : '';
  const idAttr = bm ? ` id="${esc(BOOKMARK_ID + uriEncode(bm))}"` : '';
  const html = `    <div class="rdn-band ${BAND_CLASS[band.type]}"${idAttr}${gAttr} style="${sectionCss}">
      ${body}
    </div>`;
  if (!isUnderlay(band)) return html;
  // underlay: a zero-height slot in the flow; the band hangs from its top edge (a page footer rises from its bottom edge) and paints behind what follows
  const edge = band.type === 'pageFooter' ? 'bottom:0' : 'top:0';
  return `    <div class="rdn-underlay ${BAND_CLASS[band.type]}" style="position:relative;flex:none;height:0;width:${pageWidth}pt;z-index:-1">
      <div style="position:absolute;left:0;${edge}">
${html}
      </div>
    </div>`;
}

/** rewrite page-numbering variables into a page header/footer band's contexts */
function withPageNumbers(band: Band, pageNum: number, totalPages: number): Band {
  const renumber = (ctx: EvalContext): EvalContext => ({
    ...ctx,
    variables: { ...ctx.variables, __pageNum: pageNum, __totalPages: totalPages },
  });
  return {
    ...band,
    ctx: renumber(band.ctx),
    items: band.items.map(mi => ({ item: mi.item, ctx: renumber(mi.ctx) })),
  };
}

function pageHtml(page: Page, totalPages: number, contentW: number, cols: ReturnType<typeof columnSpec>, swap?: { top: number; right: number; bottom: number; left: number }): string {
  const parts: string[] = [];
  if (page.pageHeader) parts.push(bandHtml(withPageNumbers(page.pageHeader, page.pageNum ?? page.number, page.pageTotal ?? totalPages), contentW));
  const rows = pageUnits(page);
  parts.push(rows.map((row, i) => {
    const gap = page.gap && i === rows.length - 1 ? `    <div class="rdn-gap" style="height:${page.gap}pt"></div>\n` : '';
    if (cols.count > 1 && row[0][0].type === 'details' && !isUnderlay(row[0][0])) {
      const inner = row.map(c => `      <div class="rdn-col" style="flex:none;width:${cols.width}pt">\n${c.map(b => bandHtml(b, cols.width)).join('\n')}\n      </div>`).join('\n');
      return gap + `    <div class="rdn-row" style="display:flex;align-items:flex-start;gap:${cols.gap}pt;width:${contentW}pt">\n${inner}\n    </div>`;
    }
    return gap + bandHtml(row[0][0], contentW);
  }).join('\n'));
  if (page.pageFooter) parts.push(bandHtml(withPageNumbers(page.pageFooter, page.pageNum ?? page.number, page.pageTotal ?? totalPages), contentW));
  const hasUnderlay = page.bands.some(isUnderlay) || (page.pageHeader && isUnderlay(page.pageHeader)) || (page.pageFooter && isUnderlay(page.pageFooter));
  // mirrored margins: on even pages the inner and outer margins trade places
  const style = [swap && page.number % 2 === 0 ? `padding:${swap.top}pt ${swap.left}pt ${swap.bottom}pt ${swap.right}pt` : '', hasUnderlay ? 'isolation:isolate' : ''].filter(Boolean).join(';');
  return `  <div class="rdn-page" data-page="${page.number}"${style ? ` style="${style}"` : ''}>
${parts.join('\n')}
  </div>`;
}

export function renderHtml(result: LayoutResult): string {
  const def = result.def;
  const ps = def.pageSetup ?? {};
  const sizeW = ps.size === 'Letter' ? 612 : ps.size === 'Legal' ? 612 : ps.size === 'A3' ? 842 : 595; // A4 default
  const sizeH = ps.size === 'Letter' ? 792 : ps.size === 'Legal' ? 1008 : ps.size === 'A3' ? 1191 : 842;
  let w = ps.width ?? sizeW, h = ps.height ?? sizeH;
  if (ps.orientation === 'landscape') [w, h] = [h, w];
  const m = ps.margins ?? { top: 36, right: 36, bottom: 36, left: 36 };
  const contentW = w - m.left - m.right;

  const { pages, totalPages } = paginate(result);
  const pagesHtml = pages.map(p => pageHtml(p, totalPages, contentW, columnSpec(def, contentW), ps.mirrorMargins ? m : undefined)).join('\n');

  const toggleKeys = [...new Set([...pagesHtml.matchAll(/class="rdn-tgt" data-i="(\d+)"/g)].map((x) => Number(x[1])))].sort((a, b) => a - b);
  const toggleCss = toggleKeys.map((k) => `\n  .rdn-band:has(>label>.rdn-tgc[data-i="${k}"]:not(:checked))>.rdn-tgt[data-i="${k}"] { display:none !important; }`).join('');

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<title>${esc(def.name ?? 'Report')}</title>
<style>
  body { background:#eee; margin:0; padding:16pt; font-family:'Segoe UI',Arial,sans-serif; }
  .rdn-page { background:#fff; margin:0 auto 16pt; box-shadow:0 1pt 4pt rgba(0,0,0,.3);
              width:${w}pt; height:${h}pt; box-sizing:border-box;
              padding:${m.top}pt ${m.right}pt ${m.bottom}pt ${m.left}pt;
              display:flex; flex-direction:column; overflow:hidden; }
  .rdn-band { overflow:hidden; page-break-inside:avoid; }
  .rdn-details { border-bottom:0.25pt solid #eee; }
  .rdn-page-footer { margin-top:auto; }${toggleCss}
  @media print { body { background:#fff; padding:0; } .rdn-page { box-shadow:none; margin:0; page-break-after:always; } }
</style></head><body>
${pagesHtml}
</body></html>`;
}
