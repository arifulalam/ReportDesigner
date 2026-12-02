/**
 * Shared draw helpers — used by both HTML and PDF renderers so that text
 * resolution, conditional styles, and formatting are identical across outputs.
 */

import type { Item, Section, Style, Border, FieldItem, TextItem } from './schema.ts';
import { evaluate, interpolate, formatDate, formatNumber, cultureOf, type EvalContext } from './expression.ts';

export function truthy(v: unknown): boolean {
  return v !== false && v != null && v !== 0 && v !== '';
}

/** merge base style with any matching conditional style overrides */
export function mergedStyle(item: Item, ctx: EvalContext): Style | undefined {
  let s: Style | undefined = item.style ? { ...item.style } : undefined;
  for (const c of item.conditional ?? []) {
    if (truthy(evaluate(c.expression, ctx))) {
      s = { ...(s ?? {}), ...c.style };
    }
  }
  return s;
}

/** display text for a text item ({Expr} interpolation) */
export function textDisplayText(item: TextItem, ctx: EvalContext): string {
  return item.text.includes('{') ? interpolate(item.text, ctx) : item.text;
}

/** display text for a field item (aggregate/field + format mask) */
export function fieldDisplayText(item: FieldItem, ctx: EvalContext, style?: Style): string {
  const v = evaluate(item.value, ctx);
  const fmt = style?.format;
  if (fmt && typeof v === 'number') return formatNumber(v, fmt, '', cultureOf(ctx));
  if (fmt) return formatDate(v, fmt, cultureOf(ctx));
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v ?? '');
}

export function hexToRgb(hex: string | undefined): [number, number, number] | null {
  if (!hex) return null;
  let h = hex.replace('#', '').trim();
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}

export function borderSides(style: Style | undefined): { top?: Border; right?: Border; bottom?: Border; left?: Border } | null {
  const b = style?.border;
  if (!b) return null;
  if ('style' in b || 'width' in b || 'color' in b) {
    const u = b as Border;
    return { top: u, right: u, bottom: u, left: u };
  }
  return b as { top?: Border; right?: Border; bottom?: Border; left?: Border };
}

// ---------- page metrics (shared) ----------

export interface PageMetrics {
  width: number; height: number;
  margins: { top: number; right: number; bottom: number; left: number };
  contentWidth: number; contentHeight: number;
}

export function pageMetrics(def: import('./schema.ts').ReportDef): PageMetrics {
  const ps = def.pageSetup ?? {};
  const sizeW = ps.size === 'Letter' ? 612 : ps.size === 'Legal' ? 612 : ps.size === 'A3' ? 842 : 595; // A4 default
  const sizeH = ps.size === 'Letter' ? 792 : ps.size === 'Legal' ? 1008 : ps.size === 'A3' ? 1191 : 842;
  let w = ps.width ?? sizeW, h = ps.height ?? sizeH;
  if (ps.orientation === 'landscape') [w, h] = [h, w];
  const m = ps.margins ?? { top: 36, right: 36, bottom: 36, left: 36 };
  return { width: w, height: h, margins: m, contentWidth: w - m.left - m.right, contentHeight: h - m.top - m.bottom };
}

/** the toggle role of an item inside its section: a switch (`control`) or the item a switch shows/hides; `key` is the switch's position in the section */
export function toggleOf(section: Section, item: Item): { key: number; control: boolean; hidden: boolean } | undefined {
  const items = section.items ?? [];
  if (item.toggle) return { key: items.indexOf(item), control: true, hidden: item.toggle.startHidden !== false };
  if (!item.id) return undefined;
  const j = items.findIndex((o) => o.toggle?.target === item.id);
  return j < 0 ? undefined : { key: j, control: false, hidden: items[j]!.toggle!.startHidden !== false };
}
