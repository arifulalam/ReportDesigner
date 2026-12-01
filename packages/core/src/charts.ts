/**
 * SVG chart engine — zero dependencies.
 *
 * Charts aggregate rows over the current band scope: categoryField buckets
 * rows, valueExpression (an aggregate like "Sum(Amount)") evaluates per bucket.
 * Output is standalone <svg> that works in HTML, and can be embedded in PDF
 * later via vector replay.
 */

import type { ChartItem, SparklineItem, Style } from './schema.ts';
import { evaluate, interpolate, type EvalContext } from './expression.ts';

export interface ChartData {
  categories: string[];
  /** one series per name (single series when seriesField absent) */
  series: { name: string; values: number[] }[];
}

function getPath(obj: any, path: string) {
  return path.split('.').reduce((o: any, k) => (o == null ? undefined : o[k]), obj);
}

export function chartData(item: ChartItem, ctx: EvalContext): ChartData {
  const rows = ctx.rows ?? [];
  const rowCtx = (r: Record<string, unknown>): EvalContext => ({ ...ctx, row: r });

  // bucket by category
  const catOrder: unknown[] = [];
  const catMap = new Map<unknown, Record<string, unknown>[]>();
  for (const r of rows) {
    const key = item.categoryField.includes('(')
      ? evaluate(item.categoryField, rowCtx(r))
      : getPath(r, item.categoryField);
    if (!catMap.has(key)) { catMap.set(key, []); catOrder.push(key); }
    catMap.get(key)!.push(r);
  }

  // series split
  const seriesNames: unknown[] = [];
  const seriesMap = new Map<unknown, Map<unknown, number>>();
  for (const cat of catOrder) {
    for (const r of catMap.get(cat)!) {
      const sKey = item.seriesField
        ? (item.seriesField.includes('(') ? evaluate(item.seriesField, rowCtx(r)) : getPath(r, item.seriesField))
        : '__single__';
      if (!seriesMap.has(sKey)) { seriesMap.set(sKey, new Map()); seriesNames.push(sKey); }
      const v = Number(evaluate(item.valueExpression, { ...ctx, row: r, rows: [r] }));
      const m = seriesMap.get(sKey)!;
      m.set(cat, (m.get(cat) ?? 0) + (isNaN(v) ? 0 : v));
    }
  }

  // value expression is usually an aggregate — evaluate per bucket with bucket rows
  // (the per-row accumulation above handles Sum; for Avg/Min/Max recompute per bucket)
  const series = seriesNames.map(sName => ({
    name: String(sName),
    values: catOrder.map(cat => {
      const bucket = catMap.get(cat)!;
      // filter bucket to this series when seriesField is used
      const sRows = item.seriesField
        ? bucket.filter(r => {
            const sKey = item.seriesField!.includes('(') ? evaluate(item.seriesField!, rowCtx(r)) : getPath(r, item.seriesField!);
            return sKey === sName;
          })
        : bucket;
      const agg = item.valueExpression.includes('(')
        ? evaluate(item.valueExpression, { ...ctx, rows: sRows })
        : Number(getPath(sRows[0] ?? {}, item.valueExpression)) || 0;
      return isNaN(agg) ? 0 : agg;
    }),
  }));

  return { categories: catOrder.map(c => String(c)), series };
}

// ---------- palette ----------

const PALETTE = ['#4e79a7', '#f28e2b', '#e15759', '#76b7b2', '#59a14f', '#edc948', '#b07aa1', '#ff9da7', '#9c755f', '#bab0ac'];

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export interface SvgOpts { width: number; height: number; title?: string; }

export function chartSvg(item: ChartItem, ctx: EvalContext, opts: SvgOpts): string {
  const data = chartData(item, ctx);
  const { width: W, height: H } = opts;
  const title = item.title ? interpolate(item.title, ctx) : '';

  switch (item.chartType) {
    case 'pie': case 'donut': return pieSvg(data, W, H, title, item.chartType === 'donut');
    case 'line': case 'area': return lineSvg(data, W, H, title, item.chartType === 'area');
    case 'radar': return radarSvg(data, W, H, title);
    case 'funnel': return funnelSvg(data, W, H, title);
    case 'gauge': return gaugeSvg(data, W, H, title, item.min ?? 0, item.max ?? 100);
    case 'waterfall': return waterfallSvg(data, W, H, title);
    case 'heatmap': return heatmapSvg(data, W, H, title);
    case 'treemap': return treemapSvg(data, W, H, title);
    case 'scatter': return scatterSvg(data, W, H, title);
    case 'histogram': return histogramSvg(data, W, H, title);
    case 'gantt': case 'sankey':
      return placeholderSvg(W, H, `${item.chartType} chart (roadmap)`, title);
    default: return barSvg(data, W, H, title);
  }
}

function header(title: string, W: number): string {
  return title ? `<text x="${W / 2}" y="14" text-anchor="middle" font-size="11" font-weight="bold" fill="#333">${esc(title)}</text>` : '';
}

function barSvg(data: ChartData, W: number, H: number, title: string): string {
  const m = { top: title ? 24 : 10, right: 12, bottom: 34, left: 46 };
  const iw = Math.max(10, W - m.left - m.right), ih = Math.max(10, H - m.top - m.bottom);
  const nCats = Math.max(1, data.categories.length);
  const maxV = Math.max(1e-9, ...data.series.flatMap(s => s.values.map(Math.abs)));
  const slot = iw / nCats;
  const barW = Math.max(4, (slot * 0.7) / data.series.length);
  const ticks = 4;

  let g = '';
  // gridlines + y labels
  for (let t = 0; t <= ticks; t++) {
    const v = (maxV / ticks) * t;
    const y = m.top + ih - (v / maxV) * ih;
    g += `<line x1="${m.left}" y1="${y}" x2="${m.left + iw}" y2="${y}" stroke="#e5e5e5" stroke-width="1"/>`;
    g += `<text x="${m.left - 4}" y="${y + 3}" text-anchor="end" font-size="8" fill="#666">${fmtTick(v)}</text>`;
  }
  // bars
  data.series.forEach((s, si) => {
    s.values.forEach((v, ci) => {
      const x = m.left + ci * slot + slot * 0.15 + si * barW;
      const bh = (Math.abs(v) / maxV) * ih;
      g += `<rect x="${x}" y="${m.top + ih - bh}" width="${barW - 1}" height="${Math.max(0.5, bh)}" fill="${PALETTE[si % PALETTE.length]}"/>`;
    });
  });
  // x labels (rotate when crowded)
  const rot = nCats > 6;
  data.categories.forEach((c, ci) => {
    const x = m.left + ci * slot + slot / 2;
    if (rot) g += `<text x="${x}" y="${m.top + ih + 8}" text-anchor="end" font-size="8" fill="#444" transform="rotate(-40 ${x} ${m.top + ih + 8})">${esc(c)}</text>`;
    else g += `<text x="${x}" y="${m.top + ih + 12}" text-anchor="middle" font-size="8" fill="#444">${esc(c)}</text>`;
  });
  // legend
  if (data.series.length > 1) g += legendSvg(data.series.map(s => s.name), m.left, m.top + ih + 24);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${header(title, W)}${g}</svg>`;
}

function lineSvg(data: ChartData, W: number, H: number, title: string, area: boolean): string {
  const m = { top: title ? 24 : 10, right: 12, bottom: 34, left: 46 };
  const iw = Math.max(10, W - m.left - m.right), ih = Math.max(10, H - m.top - m.bottom);
  const nCats = Math.max(1, data.categories.length);
  const maxV = Math.max(1e-9, ...data.series.flatMap(s => s.values.map(Math.abs)));
  const px = (ci: number) => m.left + (nCats === 1 ? iw / 2 : (ci / (nCats - 1)) * iw);
  const py = (v: number) => m.top + ih - (v / maxV) * ih;
  const ticks = 4;

  let g = '';
  for (let t = 0; t <= ticks; t++) {
    const v = (maxV / ticks) * t;
    g += `<line x1="${m.left}" y1="${py(v)}" x2="${m.left + iw}" y2="${py(v)}" stroke="#e5e5e5"/>`;
    g += `<text x="${m.left - 4}" y="${py(v) + 3}" text-anchor="end" font-size="8" fill="#666">${fmtTick(v)}</text>`;
  }
  data.series.forEach((s, si) => {
    const pts = s.values.map((v, ci) => `${px(ci)},${py(v)}`).join(' ');
    if (area) g += `<polygon points="${m.left},${m.top + ih} ${pts} ${m.left + iw},${m.top + ih}" fill="${PALETTE[si % PALETTE.length]}" opacity="0.25"/>`;
    g += `<polyline points="${pts}" fill="none" stroke="${PALETTE[si % PALETTE.length]}" stroke-width="2"/>`;
    s.values.forEach((v, ci) => g += `<circle cx="${px(ci)}" cy="${py(v)}" r="2.5" fill="${PALETTE[si % PALETTE.length]}"/>`);
  });
  const rot = nCats > 6;
  data.categories.forEach((c, ci) => {
    if (rot) g += `<text x="${px(ci)}" y="${m.top + ih + 8}" text-anchor="end" font-size="8" fill="#444" transform="rotate(-40 ${px(ci)} ${m.top + ih + 8})">${esc(c)}</text>`;
    else g += `<text x="${px(ci)}" y="${m.top + ih + 12}" text-anchor="middle" font-size="8" fill="#444">${esc(c)}</text>`;
  });
  if (data.series.length > 1) g += legendSvg(data.series.map(s => s.name), m.left, m.top + ih + 24);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${header(title, W)}${g}</svg>`;
}

function pieSvg(data: ChartData, W: number, H: number, title: string, donut: boolean): string {
  // single-series: first series' values per category
  const vals = data.series[0]?.values ?? [];
  const total = vals.reduce((a, b) => a + Math.abs(b), 0);
  const cx = W / 2, cy = title ? H / 2 + 8 : H / 2;
  const r = Math.min(W, H) / 2 - 20;
  let g = header(title, W);
  if (total <= 0) return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${g}</svg>`;
  let a0 = -Math.PI / 2;
  vals.forEach((v, i) => {
    const frac = Math.abs(v) / total;
    const a1 = a0 + frac * 2 * Math.PI;
    const large = frac > 0.5 ? 1 : 0;
    const x0 = cx + r * Math.cos(a0), y0 = cy + r * Math.sin(a0);
    const x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
    if (donut) {
      const rIn = r * 0.55;
      const xi1 = cx + rIn * Math.cos(a1), yi1 = cy + rIn * Math.sin(a1);
      const xi0 = cx + rIn * Math.cos(a0), yi0 = cy + rIn * Math.sin(a0);
      g += `<path d="M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1} L ${xi1} ${yi1} A ${rIn} ${rIn} 0 ${large} 0 ${xi0} ${yi0} Z" fill="${PALETTE[i % PALETTE.length]}"/>`;
    } else {
      g += `<path d="M ${cx} ${cy} L ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1} Z" fill="${PALETTE[i % PALETTE.length]}"/>`;
    }
    const am = (a0 + a1) / 2;
    const lx = cx + (r + 12) * Math.cos(am), ly = cy + (r + 12) * Math.sin(am);
    g += `<text x="${lx}" y="${ly}" text-anchor="${Math.cos(am) > 0 ? 'start' : 'end'}" font-size="8" fill="#444">${esc(data.categories[i])} ${Math.round(frac * 100)}%</text>`;
    a0 = a1;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${g}</svg>`;
}

/** coordinates rounded to 1/1000 so trig noise (6e-17) never prints as an exponent */
const q = (x: number): number => Math.round(x * 1000) / 1000;

function radarSvg(data: ChartData, W: number, H: number, title: string): string {
  const nAx = data.categories.length;
  let g = header(title, W);
  if (nAx === 0) return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${g}</svg>`;
  const multi = data.series.length > 1;
  const cx = W / 2, cy = (title ? H / 2 + 8 : H / 2) - (multi ? 6 : 0);
  const R = Math.min(W, H) / 2 - 26 - (multi ? 6 : 0);
  const maxV = Math.max(1e-9, ...data.series.flatMap(s => s.values.map(Math.abs)));
  const ang = (i: number) => -Math.PI / 2 + (2 * Math.PI * i) / nAx;
  const xy = (i: number, f: number): [number, number] => [q(cx + R * f * Math.cos(ang(i))), q(cy + R * f * Math.sin(ang(i)))];
  const pt = (i: number, f: number) => xy(i, f).join(',');
  for (let ring = 1; ring <= 4; ring++) {
    g += `<polygon points="${data.categories.map((_, i) => pt(i, ring / 4)).join(' ')}" fill="none" stroke="#e5e5e5"/>`;
  }
  data.categories.forEach((c, i) => {
    g += `<line x1="${q(cx)}" y1="${q(cy)}" x2="${xy(i, 1)[0]}" y2="${xy(i, 1)[1]}" stroke="#cccccc"/>`;
    const cs = Math.cos(ang(i));
    const lx = q(cx + (R + 8) * cs), ly = q(cy + (R + 8) * Math.sin(ang(i)) + 3);
    g += `<text x="${lx}" y="${ly}" text-anchor="${cs > 0.01 ? 'start' : cs < -0.01 ? 'end' : 'middle'}" font-size="8" fill="#444">${esc(c)}</text>`;
  });
  data.series.forEach((s, si) => {
    const pts = data.categories.map((_, i) => pt(i, Math.abs(s.values[i] ?? 0) / maxV)).join(' ');
    g += `<polygon points="${pts}" fill="${PALETTE[si % PALETTE.length]}" opacity="0.25"/>`;
    g += `<polygon points="${pts}" fill="none" stroke="${PALETTE[si % PALETTE.length]}" stroke-width="2"/>`;
  });
  if (multi) g += legendSvg(data.series.map(s => s.name), 8, H - 14);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${g}</svg>`;
}

function funnelSvg(data: ChartData, W: number, H: number, title: string): string {
  const vals = (data.series[0]?.values ?? []).map(Math.abs);
  let g = header(title, W);
  const maxV = Math.max(...vals, 0);
  if (!vals.length || maxV <= 0) return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${g}</svg>`;
  const top = title ? 24 : 10, ih = Math.max(10, H - top - 10), iw = Math.max(10, W - 20);
  const sh = ih / vals.length;
  vals.forEach((v, i) => {
    const w0 = (v / maxV) * iw, w1 = ((i + 1 < vals.length ? vals[i + 1] : v) / maxV) * iw;
    const y0 = top + i * sh, y1 = y0 + sh - 1;
    g += `<polygon points="${q(W / 2 - w0 / 2)},${q(y0)} ${q(W / 2 + w0 / 2)},${q(y0)} ${q(W / 2 + w1 / 2)},${q(y1)} ${q(W / 2 - w1 / 2)},${q(y1)}" fill="${PALETTE[i % PALETTE.length]}"/>`;
    g += `<text x="${q(W / 2)}" y="${q(y0 + sh / 2 + 2)}" text-anchor="middle" font-size="8" fill="#ffffff">${esc(data.categories[i])}: ${fmtTick(v)}</text>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${g}</svg>`;
}

function gaugeSvg(data: ChartData, W: number, H: number, title: string, min: number, max: number): string {
  const v = data.series[0]?.values[0] ?? 0;
  const span = max - min;
  const f = span > 0 ? Math.min(1, Math.max(0, (v - min) / span)) : 0;
  const top = title ? 24 : 10;
  const r = Math.max(10, Math.min((W - 24) / 2, H - top - 22));
  const cx = W / 2, cy = top + r, rin = r * 0.7;
  let g = header(title, W);
  g += `<path d="M ${q(cx - r)} ${q(cy)} A ${q(r)} ${q(r)} 0 0 1 ${q(cx + r)} ${q(cy)} L ${q(cx + rin)} ${q(cy)} A ${q(rin)} ${q(rin)} 0 0 0 ${q(cx - rin)} ${q(cy)} Z" fill="#e5e5e5"/>`;
  if (f > 0) {
    const a = Math.PI + f * Math.PI;
    g += `<path d="M ${q(cx - r)} ${q(cy)} A ${q(r)} ${q(r)} 0 0 1 ${q(cx + r * Math.cos(a))} ${q(cy + r * Math.sin(a))} L ${q(cx + rin * Math.cos(a))} ${q(cy + rin * Math.sin(a))} A ${q(rin)} ${q(rin)} 0 0 0 ${q(cx - rin)} ${q(cy)} Z" fill="${PALETTE[0]}"/>`;
  }
  g += `<text x="${q(cx)}" y="${q(cy - 4)}" text-anchor="middle" font-size="14" font-weight="bold" fill="#333">${fmtTick(v)}</text>`;
  g += `<text x="${q(cx - (r + rin) / 2)}" y="${q(cy + 11)}" text-anchor="middle" font-size="8" fill="#666">${fmtTick(min)}</text>`;
  g += `<text x="${q(cx + (r + rin) / 2)}" y="${q(cy + 11)}" text-anchor="middle" font-size="8" fill="#666">${fmtTick(max)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${g}</svg>`;
}

function waterfallSvg(data: ChartData, W: number, H: number, title: string): string {
  const vals = data.series[0]?.values ?? [];
  const m = { top: title ? 24 : 10, right: 12, bottom: 34, left: 46 };
  const iw = Math.max(10, W - m.left - m.right), ih = Math.max(10, H - m.top - m.bottom);
  const steps: [number, number][] = [];
  let cum = 0, lo = 0, hi = 0;
  for (const v of vals) { const a = cum; cum += v; steps.push([a, cum]); lo = Math.min(lo, a, cum); hi = Math.max(hi, a, cum); }
  const span = Math.max(hi - lo, 1e-9);
  const py = (v: number) => m.top + ih - ((v - lo) / span) * ih;
  const n = vals.length + 1, slot = iw / n, bw = slot * 0.7;
  let g = header(title, W);
  for (let t = 0; t <= 4; t++) {
    const v = lo + (span / 4) * t;
    g += `<line x1="${m.left}" y1="${q(py(v))}" x2="${m.left + iw}" y2="${q(py(v))}" stroke="#e5e5e5"/>`;
    g += `<text x="${m.left - 4}" y="${q(py(v) + 3)}" text-anchor="end" font-size="8" fill="#666">${fmtTick(v)}</text>`;
  }
  const bars = [...steps, [0, cum] as [number, number]];
  bars.forEach(([a, b], i) => {
    const x = m.left + i * slot + slot * 0.15;
    const fill = i === n - 1 ? PALETTE[0] : b >= a ? '#59a14f' : '#e15759';
    g += `<rect x="${q(x)}" y="${q(py(Math.max(a, b)))}" width="${q(bw)}" height="${q(Math.max(0.5, Math.abs(py(a) - py(b))))}" fill="${fill}"/>`;
  });
  const labels = [...data.categories, 'Total'];
  const rot = n > 6;
  labels.forEach((c, i) => {
    const x = q(m.left + i * slot + slot / 2);
    if (rot) g += `<text x="${x}" y="${m.top + ih + 8}" text-anchor="end" font-size="8" fill="#444" transform="rotate(-40 ${x} ${m.top + ih + 8})">${esc(c)}</text>`;
    else g += `<text x="${x}" y="${m.top + ih + 12}" text-anchor="middle" font-size="8" fill="#444">${esc(c)}</text>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${g}</svg>`;
}

function heatmapSvg(data: ChartData, W: number, H: number, title: string): string {
  const nC = data.categories.length, nS = data.series.length;
  let g = header(title, W);
  if (!nC || !nS) return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${g}</svg>`;
  const m = { top: title ? 24 : 10, right: 12, bottom: 34, left: 60 };
  const iw = Math.max(10, W - m.left - m.right), ih = Math.max(10, H - m.top - m.bottom);
  const cw = iw / nC, ch = ih / nS;
  const all = data.series.flatMap(s => s.values);
  const lo = Math.min(...all), hi = Math.max(...all), span = hi - lo;
  const mix = (t: number) => '#' + [[222, 8], [235, 81], [247, 156]].map(([a, b]) => Math.round(a + (b - a) * t).toString(16).padStart(2, '0')).join('');
  data.series.forEach((s, si) => {
    const y = m.top + si * ch;
    g += `<text x="${m.left - 4}" y="${q(y + ch / 2 + 3)}" text-anchor="end" font-size="8" fill="#444">${esc(s.name === '__single__' ? '' : s.name)}</text>`;
    s.values.forEach((v, ci) => {
      const t = span > 0 ? (v - lo) / span : 0;
      const x = m.left + ci * cw;
      g += `<rect x="${q(x)}" y="${q(y)}" width="${q(cw - 1)}" height="${q(ch - 1)}" fill="${mix(t)}"/>`;
      if (cw >= 24 && ch >= 11) g += `<text x="${q(x + cw / 2)}" y="${q(y + ch / 2 + 3)}" text-anchor="middle" font-size="7" fill="${t > 0.55 ? '#ffffff' : '#333333'}">${fmtTick(v)}</text>`;
    });
  });
  const rot = nC > 6;
  data.categories.forEach((c, ci) => {
    const x = q(m.left + ci * cw + cw / 2);
    if (rot) g += `<text x="${x}" y="${m.top + ih + 8}" text-anchor="end" font-size="8" fill="#444" transform="rotate(-40 ${x} ${m.top + ih + 8})">${esc(c)}</text>`;
    else g += `<text x="${x}" y="${m.top + ih + 12}" text-anchor="middle" font-size="8" fill="#444">${esc(c)}</text>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${g}</svg>`;
}

function treemapSvg(data: ChartData, W: number, H: number, title: string): string {
  const items = (data.series[0]?.values ?? []).map((v, i) => ({ i, v: Math.abs(v) })).filter(x => x.v > 0).sort((a, b) => b.v - a.v);
  let g = header(title, W);
  const top = title ? 24 : 10;
  const place = (list: { i: number; v: number }[], x: number, y: number, w: number, h: number): void => {
    if (list.length === 1) {
      const { i, v } = list[0];
      g += `<rect x="${q(x)}" y="${q(y)}" width="${q(w)}" height="${q(h)}" fill="${PALETTE[i % PALETTE.length]}" stroke="#ffffff"/>`;
      if (w > 40 && h > 14) g += `<text x="${q(x + 3)}" y="${q(y + 10)}" font-size="8" fill="#ffffff">${esc(data.categories[i])} ${fmtTick(v)}</text>`;
      return;
    }
    let total = 0;
    for (const e of list) total += e.v;
    let acc = 0, best = 1, bestD = Infinity;
    for (let k = 1; k < list.length; k++) {
      acc += list[k - 1].v;
      const d = Math.abs(acc - total / 2);
      if (d < bestD) { bestD = d; best = k; }
    }
    let s1 = 0;
    for (let k = 0; k < best; k++) s1 += list[k].v;
    if (w >= h) {
      const w1 = (w * s1) / total;
      place(list.slice(0, best), x, y, w1, h); place(list.slice(best), x + w1, y, w - w1, h);
    } else {
      const h1 = (h * s1) / total;
      place(list.slice(0, best), x, y, w, h1); place(list.slice(best), x, y + h1, w, h - h1);
    }
  };
  if (items.length) place(items, 10, top, Math.max(10, W - 20), Math.max(10, H - top - 10));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${g}</svg>`;
}

/** x = the category read as a number (its position when it is not one), y = the value; one dot colour per series */
function scatterSvg(data: ChartData, W: number, H: number, title: string): string {
  const m = { top: title ? 24 : 10, right: 12, bottom: 34, left: 46 };
  const iw = Math.max(10, W - m.left - m.right), ih = Math.max(10, H - m.top - m.bottom);
  const pts = data.series.map(s => s.values.map((v, i) => { const x = Number(data.categories[i]); return [isNaN(x) ? i : x, v] as [number, number]; }));
  let xlo = Infinity, xhi = -Infinity, ylo = 0, yhi = 0;
  for (const s of pts) for (const [x, y] of s) { xlo = Math.min(xlo, x); xhi = Math.max(xhi, x); ylo = Math.min(ylo, y); yhi = Math.max(yhi, y); }
  if (xlo === Infinity) { xlo = 0; xhi = 1; }
  const xs = Math.max(xhi - xlo, 1e-9), ys = Math.max(yhi - ylo, 1e-9);
  const px = (x: number) => m.left + ((x - xlo) / xs) * iw, py = (y: number) => m.top + ih - ((y - ylo) / ys) * ih;
  let g = header(title, W);
  for (let t = 0; t <= 4; t++) {
    const v = ylo + (ys / 4) * t, u = xlo + (xs / 4) * t;
    g += `<line x1="${m.left}" y1="${q(py(v))}" x2="${m.left + iw}" y2="${q(py(v))}" stroke="#e5e5e5"/>`;
    g += `<text x="${m.left - 4}" y="${q(py(v) + 3)}" text-anchor="end" font-size="8" fill="#666">${fmtTick(v)}</text>`;
    g += `<text x="${q(px(u))}" y="${m.top + ih + 12}" text-anchor="middle" font-size="8" fill="#444">${fmtTick(u)}</text>`;
  }
  pts.forEach((s, si) => s.forEach(([x, y]) => { g += `<circle cx="${q(px(x))}" cy="${q(py(y))}" r="3" fill="${PALETTE[si % PALETTE.length]}" fill-opacity="0.8"/>`; }));
  if (data.series.length > 1) g += legendSvg(data.series.map(s => s.name), m.left, m.top + ih + 24);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${g}</svg>`;
}

/** how the values (one per category) are distributed: equal-width bins, Sturges' count (1 + ceil(log2 n)) */
function histogramSvg(data: ChartData, W: number, H: number, title: string): string {
  const vals = data.series[0]?.values ?? [];
  const m = { top: title ? 24 : 10, right: 12, bottom: 34, left: 46 };
  const iw = Math.max(10, W - m.left - m.right), ih = Math.max(10, H - m.top - m.bottom);
  let g = header(title, W);
  if (!vals.length) return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${g}</svg>`;
  let bins = 1;
  for (let c = 1; c < vals.length; c *= 2) bins++;
  const lo = Math.min(...vals), hi = Math.max(...vals), width = (hi - lo) / bins;
  const counts = new Array<number>(bins).fill(0);
  for (const v of vals) counts[width > 0 ? Math.min(bins - 1, Math.floor((v - lo) / width)) : 0]++;
  const top = Math.max(...counts), slot = iw / bins;
  const py = (c: number) => m.top + ih - (c / top) * ih;
  for (let t = 0; t <= 4; t++) {
    const c = (top / 4) * t;
    g += `<line x1="${m.left}" y1="${q(py(c))}" x2="${m.left + iw}" y2="${q(py(c))}" stroke="#e5e5e5"/>`;
    g += `<text x="${m.left - 4}" y="${q(py(c) + 3)}" text-anchor="end" font-size="8" fill="#666">${fmtTick(c)}</text>`;
  }
  counts.forEach((c, i) => { g += `<rect x="${q(m.left + i * slot)}" y="${q(py(c))}" width="${q(slot - 1)}" height="${q(Math.max(0, m.top + ih - py(c)))}" fill="${PALETTE[0]}"/>`; });
  for (let i = 0; i < bins; i++) {
    const x = q(m.left + i * slot);
    g += `<text x="${x}" y="${m.top + ih + 12}" text-anchor="middle" font-size="8" fill="#444">${fmtTick(lo + i * width)}</text>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${g}</svg>`;
}

function legendSvg(names: string[], x: number, y: number): string {
  return names.map((n, i) =>
    `<rect x="${x + i * 90}" y="${y}" width="8" height="8" fill="${PALETTE[i % PALETTE.length]}"/><text x="${x + i * 90 + 12}" y="${y + 8}" font-size="8" fill="#444">${esc(n)}</text>`
  ).join('');
}

function placeholderSvg(W: number, H: number, label: string, title: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" fill="#fafafa" stroke="#ccc"/>
  ${header(title, W)}
  <text x="${W / 2}" y="${H / 2}" text-anchor="middle" font-size="10" fill="#999">${esc(label)}</text></svg>`;
}

function fmtTick(v: number): string {
  if (Math.abs(v) >= 1_000_000) return (v / 1_000_000).toFixed(1) + 'M';
  if (Math.abs(v) >= 1_000) return (v / 1_000).toFixed(1) + 'k';
  return String(Math.round(v * 100) / 100);
}

// ---------- crosstab (pivot) ----------

import type { CrosstabItem } from './schema.ts';

export interface CrosstabTable {
  /** column keys in order */
  columns: string[];
  /** one row per row-key: { key, cells: values aligned to columns, total } */
  rows: { key: string; cells: number[]; total: number }[];
  colTotals: number[];
  grandTotal: number;
}

export function crosstabData(item: CrosstabItem, ctx: EvalContext): CrosstabTable {
  const rows = ctx.rows ?? [];
  const rowCtx = (r: Record<string, unknown>): EvalContext => ({ ...ctx, row: r });
  const rowField = item.rows[0]?.field ?? '';
  const colField = item.columns[0]?.field ?? '';
  const valExpr = item.values[0]?.expression ?? 'Count()';

  const rowKeys: unknown[] = [], colKeys: unknown[] = [];
  const cellRows = new Map<unknown, Map<unknown, Record<string, unknown>[]>>();
  for (const r of rows) {
    const rk = rowField.includes('(') ? evaluate(rowField, rowCtx(r)) : getPath(r, rowField);
    const ck = colField.includes('(') ? evaluate(colField, rowCtx(r)) : getPath(r, colField);
    if (!cellRows.has(rk)) { cellRows.set(rk, new Map()); rowKeys.push(rk); }
    if (!cellRows.get(rk)!.has(ck)) {
      cellRows.get(rk)!.set(ck, []);
      if (!colKeys.includes(ck)) colKeys.push(ck);
    }
    cellRows.get(rk)!.get(ck)!.push(r);
  }

  const table: CrosstabTable = {
    columns: colKeys.map(String),
    rows: [],
    colTotals: colKeys.map(() => 0),
    grandTotal: 0,
  };
  for (const rk of rowKeys) {
    const cells = colKeys.map(ck => {
      const bucket = cellRows.get(rk)!.get(ck) ?? [];
      const v = valExpr.includes('(')
        ? Number(evaluate(valExpr, { ...ctx, rows: bucket })) || 0
        : Number(getPath(bucket[0] ?? {}, valExpr)) || 0;
      return v;
    });
    const total = cells.reduce((a, b) => a + b, 0);
    cells.forEach((c, i) => table.colTotals[i] += c);
    table.grandTotal += total;
    table.rows.push({ key: String(rk), cells, total });
  }
  return table;
}

export function crosstabHtml(item: CrosstabItem, ctx: EvalContext): string {
  const t = crosstabData(item, ctx);
  const fmt = (v: number) => Number.isInteger(v) ? String(v) : v.toFixed(2);
  const th = `<th style="background:#eef1f8;border:0.5pt solid #b8c2dd;padding:3pt 6pt;font-size:9pt;text-align:left;">${esc(item.rows[0]?.label ?? item.rows[0]?.field ?? '')} \\ ${esc(item.columns[0]?.label ?? item.columns[0]?.field ?? '')}</th>`;
  const colHead = t.columns.map(c => `<th style="background:#eef1f8;border:0.5pt solid #b8c2dd;padding:3pt 6pt;font-size:9pt;text-align:right;">${esc(c)}</th>`).join('');
  const body = t.rows.map(r => `
    <tr><td style="border:0.5pt solid #ccc;padding:3pt 6pt;font-size:9pt;font-weight:bold;">${esc(r.key)}</td>${r.cells.map(c => `<td style="border:0.5pt solid #ccc;padding:3pt 6pt;font-size:9pt;text-align:right;">${fmt(c)}</td>`).join('')}<td style="border:0.5pt solid #ccc;padding:3pt 6pt;font-size:9pt;text-align:right;background:#f6f8fd;font-weight:bold;">${fmt(r.total)}</td></tr>`).join('');
  const totals = `<tr><td style="border:0.5pt solid #b8c2dd;padding:3pt 6pt;font-size:9pt;font-weight:bold;background:#eef1f8;">Total</td>${t.colTotals.map(c => `<td style="border:0.5pt solid #b8c2dd;padding:3pt 6pt;font-size:9pt;text-align:right;background:#eef1f8;font-weight:bold;">${fmt(c)}</td>`).join('')}<td style="border:0.5pt solid #b8c2dd;padding:3pt 6pt;font-size:9pt;text-align:right;background:#e2e8f7;font-weight:bold;">${fmt(t.grandTotal)}</td></tr>`;
  return `<table style="border-collapse:collapse;">${th}${colHead}${body}${totals}</table>`;
}

// ---------- sparkline ----------

/** tiny inline chart over the rows in scope: `line` (default), `bar` or `winloss` */
export function sparklineSvg(item: SparklineItem, ctx: EvalContext, w: number, h: number): string {
  const vals = (ctx.rows ?? [])
    .map(r => Number(item.valueField.includes('(') ? evaluate(item.valueField, { ...ctx, row: r }) : getPath(r, item.valueField)))
    .filter(v => Number.isFinite(v));
  const f = (v: number): string => v.toFixed(2);
  const pad = 2, iw = w - 2 * pad, ih = h - 2 * pad, n = vals.length;
  const open = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`;
  if (n === 0) return `${open}</svg>`;
  const type = item.sparkType ?? 'line';
  let body = '';
  if (type === 'line') {
    if (n === 1) body = `<circle cx="${f(w / 2)}" cy="${f(h / 2)}" r="1.5" fill="#e15759"/>`;
    else {
      const lo = Math.min(...vals), hi = Math.max(...vals);
      const pts = vals.map((v, i) => [pad + (i * iw) / (n - 1), hi === lo ? h / 2 : pad + (hi - v) / (hi - lo) * ih] as const);
      body = `<polyline points="${pts.map(([x, y]) => `${f(x)},${f(y)}`).join(' ')}" fill="none" stroke="#4e79a7" stroke-width="1"/>`
        + `<circle cx="${f(pts[n - 1]![0])}" cy="${f(pts[n - 1]![1])}" r="1.5" fill="#e15759"/>`;
    }
  } else if (type === 'bar') {
    const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
    const slot = iw / n, bw = slot * 0.8;
    if (hi !== lo) {
      const y = (v: number): number => pad + (hi - v) / (hi - lo) * ih;
      vals.forEach((v, i) => {
        const y0 = y(Math.max(v, 0)), hh = y(Math.min(v, 0)) - y0;
        if (hh > 0) body += `<rect x="${f(pad + i * slot + slot * 0.1)}" y="${f(y0)}" width="${f(bw)}" height="${f(hh)}" fill="${v >= 0 ? '#4e79a7' : '#e15759'}"/>`;
      });
    }
  } else {
    const slot = iw / n, bw = slot * 0.8, half = ih / 2 - 1;
    vals.forEach((v, i) => {
      if (v === 0 || half <= 0) return;
      body += `<rect x="${f(pad + i * slot + slot * 0.1)}" y="${f(v > 0 ? h / 2 - half : h / 2)}" width="${f(bw)}" height="${f(half)}" fill="${v > 0 ? '#59a14f' : '#e15759'}"/>`;
    });
  }
  return `${open}${body}</svg>`;
}
