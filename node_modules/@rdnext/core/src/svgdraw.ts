/**
 * Mini SVG → PDF converter. Only understands the elements our own chart
 * generators emit (rect, line, polyline, polygon, circle, path with M/L/A/Z,
 * text with text-anchor / rotate). Opacity is emulated by blending with white
 * so the PDF needs no ExtGState. The Rust port must stay byte-identical.
 */

import { PdfDoc, resolveFont, textWidth } from './pdf.ts';
import { hexToRgb } from './draw.ts';

type RGB = [number, number, number];

function attrs(s: string): Record<string, string> {
  const o: Record<string, string> = {};
  for (const m of s.matchAll(/([\w:-]+)="([^"]*)"/g)) o[m[1]!] = m[2]!;
  return o;
}

function nums(s: string): number[] {
  return (s.match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? []).map(Number);
}

function unescapeXml(s: string): string {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

const r3 = (v: number): number => Math.round(v * 1000) / 1000;

function color(v: string | undefined, opacity: number, dflt: RGB | null): RGB | null {
  if (v === undefined) return blend(dflt, opacity);
  if (v === 'none') return null;
  return blend(hexToRgb(v) ?? dflt, opacity);
}

function blend(c: RGB | null, o: number): RGB | null {
  if (!c || o >= 1) return c;
  return [r3(c[0] * o + (1 - o)), r3(c[1] * o + (1 - o)), r3(c[2] * o + (1 - o))];
}

/** SVG endpoint arc (circular only) → cubic béziers, in SVG coordinates */
function arcToBeziers(x0: number, y0: number, r: number, large: number, sweep: number, x1: number, y1: number): number[][] {
  const hx = (x0 - x1) / 2, hy = (y0 - y1) / 2;
  const d2 = hx * hx + hy * hy;
  if (d2 === 0 || r <= 0) return [];
  let rr = r;
  if (d2 > rr * rr) rr = Math.sqrt(d2);
  const coef = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rr * rr - d2) / d2));
  const cxp = coef * hy, cyp = -coef * hx;
  const cx = cxp + (x0 + x1) / 2, cy = cyp + (y0 + y1) / 2;
  const t1 = Math.atan2((hy - cyp) / rr, (hx - cxp) / rr);
  const t2 = Math.atan2((-hy - cyp) / rr, (-hx - cxp) / rr);
  let dt = t2 - t1;
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  else if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9));
  const step = dt / n;
  const k = 4 / 3 * Math.tan(step / 4);
  const out: number[][] = [];
  let a = t1;
  for (let i = 0; i < n; i++) {
    const b = a + step;
    const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
    const ex = i === n - 1 ? x1 : cx + rr * cb;
    const ey = i === n - 1 ? y1 : cy + rr * sb;
    out.push([
      cx + rr * (ca - k * sa), cy + rr * (sa + k * ca),
      cx + rr * (cb + k * sb), cy + rr * (sb - k * cb),
      ex, ey,
    ]);
    a = b;
  }
  return out;
}

/**
 * Draw `svg` into the PDF with its top-left at (x, yTop) (PDF coordinates,
 * y grows upwards). 1 SVG unit = 1 pt.
 */
export function drawSvg(doc: PdfDoc, svg: string, x: number, yTop: number): void {
  const P = (sx: number, sy: number): string => `${(x + sx).toFixed(2)} ${(yTop - sy).toFixed(2)}`;
  const re = /<(rect|line|polyline|polygon|circle|path)\b([^>]*?)\/>|<text\b([^>]*)>([^<]*)<\/text>/g;
  for (const m of svg.matchAll(re)) {
    if (m[1]) {
      const tag = m[1];
      const a = attrs(m[2]!);
      const op = a['opacity'] !== undefined ? Number(a['opacity']) : 1;
      const lineLike = tag === 'line' || tag === 'polyline';
      const fill = color(a['fill'], op, lineLike ? null : [0, 0, 0]);
      const stroke = color(a['stroke'], op, null);
      const sw = a['stroke-width'] !== undefined ? Number(a['stroke-width']) : 1;
      const style = { fill: fill ?? undefined, stroke: stroke ?? undefined, strokeWidth: sw };
      switch (tag) {
        case 'rect': {
          const rx = Number(a['x'] ?? 0), ry = Number(a['y'] ?? 0);
          const rw = Number(a['width'] ?? 0), rh = Number(a['height'] ?? 0);
          if (fill || stroke) doc.rect(x + rx, yTop - ry - rh, rw, rh, style);
          break;
        }
        case 'line': {
          if (stroke) doc.line(x + Number(a['x1']), yTop - Number(a['y1']), x + Number(a['x2']), yTop - Number(a['y2']), stroke, sw);
          break;
        }
        case 'polyline': case 'polygon': {
          const v = nums(a['points'] ?? '');
          if (v.length < 4) break;
          let d = '';
          for (let i = 0; i + 1 < v.length; i += 2) d += `${P(v[i]!, v[i + 1]!)} ${i === 0 ? 'm' : 'l'} `;
          if (tag === 'polygon') d += 'h';
          doc.path(d.trim(), style);
          break;
        }
        case 'circle': {
          const cx = Number(a['cx']), cy = Number(a['cy']), r = Number(a['r']);
          const k = 0.5522847498 * r;
          const d = `${P(cx + r, cy)} m `
            + `${P(cx + r, cy + k)} ${P(cx + k, cy + r)} ${P(cx, cy + r)} c `
            + `${P(cx - k, cy + r)} ${P(cx - r, cy + k)} ${P(cx - r, cy)} c `
            + `${P(cx - r, cy - k)} ${P(cx - k, cy - r)} ${P(cx, cy - r)} c `
            + `${P(cx + k, cy - r)} ${P(cx + r, cy - k)} ${P(cx + r, cy)} c h`;
          doc.path(d, style);
          break;
        }
        case 'path': {
          const toks = (a['d'] ?? '').match(/[MLAZ]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? [];
          let d = '', i = 0, cx = 0, cy = 0;
          const num = (): number => Number(toks[i++]);
          while (i < toks.length) {
            const c = toks[i++]!.toUpperCase();
            if (c === 'M') { cx = num(); cy = num(); d += `${P(cx, cy)} m `; }
            else if (c === 'L') { cx = num(); cy = num(); d += `${P(cx, cy)} l `; }
            else if (c === 'A') {
              const r = num(); num(); num();
              const large = num(), sweep = num();
              const ex = num(), ey = num();
              const segs = arcToBeziers(cx, cy, r, large, sweep, ex, ey);
              if (segs.length === 0) d += `${P(ex, ey)} l `;
              for (const s of segs) d += `${P(s[0]!, s[1]!)} ${P(s[2]!, s[3]!)} ${P(s[4]!, s[5]!)} c `;
              cx = ex; cy = ey;
            } else if (c === 'Z') d += 'h ';
          }
          doc.path(d.trim(), style);
          break;
        }
      }
    } else {
      const a = attrs(m[3]!);
      const s = unescapeXml(m[4]!);
      if (s === '') continue;
      const size = a['font-size'] !== undefined ? Number(a['font-size']) : 10;
      const font = resolveFont(undefined, a['font-weight'] === 'bold', false);
      const fill = color(a['fill'], 1, [0, 0, 0]);
      if (!fill) continue;
      const w = textWidth(s, font, size);
      const anchor = a['text-anchor'];
      const dx = anchor === 'end' ? -w : anchor === 'middle' ? -w / 2 : 0;
      const tx = Number(a['x'] ?? 0), ty = Number(a['y'] ?? 0);
      const rot = (a['transform'] ?? '').match(/rotate\((-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\)/);
      if (rot) {
        const ang = Number(rot[1]);
        const rad = ang * Math.PI / 180;
        const sx = tx + dx * Math.cos(rad), sy = ty + dx * Math.sin(rad);
        doc.text({ text: s, x: x + sx, y: yTop - sy, font, size, color: fill, rotate: -ang });
      } else {
        doc.text({ text: s, x: x + tx + dx, y: yTop - ty, font, size, color: fill });
      }
    }
  }
}
