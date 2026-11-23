export interface Rect { x: number; y: number; width: number; height: number }
export interface Guide { axis: 'x' | 'y'; at: number }
export interface SnapResult { x: number; y: number; guides: Guide[] }

/**
 * Snap a moving rectangle to other items' edges/centres, the band bounds, and optionally a grid.
 * Edge snapping wins over the grid. `threshold` is in pt (callers pass 6 / zoom).
 */
export function snapRect(moving: Rect, others: Rect[], bounds: { width: number; height: number }, opts: { threshold?: number; grid?: number } = {}): SnapResult {
  const t = opts.threshold ?? 4;
  const xs = [0, bounds.width / 2, bounds.width, ...others.flatMap((o) => [o.x, o.x + o.width / 2, o.x + o.width])];
  const ys = [0, bounds.height / 2, bounds.height, ...others.flatMap((o) => [o.y, o.y + o.height / 2, o.y + o.height])];
  const best = (cands: number[], targets: number[]) => {
    let d = Infinity, hit: number | undefined;
    for (const c of cands) for (const g of targets) { const dd = g - c; if (Math.abs(dd) < Math.abs(d) && Math.abs(dd) <= t) { d = dd; hit = g; } }
    return hit === undefined ? undefined : { delta: d, at: hit };
  };
  const sx = best([moving.x, moving.x + moving.width / 2, moving.x + moving.width], xs);
  const sy = best([moving.y, moving.y + moving.height / 2, moving.y + moving.height], ys);
  let x = moving.x, y = moving.y;
  const guides: Guide[] = [];
  if (sx) { x += sx.delta; guides.push({ axis: 'x', at: sx.at }); } else if (opts.grid) x = Math.round(x / opts.grid) * opts.grid;
  if (sy) { y += sy.delta; guides.push({ axis: 'y', at: sy.at }); } else if (opts.grid) y = Math.round(y / opts.grid) * opts.grid;
  return { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, guides };
}

/** The item under (x,y), topmost (last in array) first; lines get a few pt of slack so they can be picked. */
export function hitTest(items: (Rect & { id?: string })[], x: number, y: number, slack = 3): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    const s = it.width < 4 || it.height < 4 ? slack : 0;
    if (x >= it.x - s && x <= it.x + it.width + s && y >= it.y - s && y <= it.y + it.height + s) return i;
  }
  return -1;
}

/** Ids of the items that touch the marquee rectangle (corner order does not matter). */
export function itemsInRect<T extends Rect & { id?: string }>(items: T[], a: { x: number; y: number }, b: { x: number; y: number }): string[] {
  const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x), y1 = Math.min(a.y, b.y), y2 = Math.max(a.y, b.y);
  return items.filter((i) => i.id && i.x <= x2 && i.x + i.width >= x1 && i.y <= y2 && i.y + i.height >= y1).map((i) => i.id!);
}
