/**
 * Code 128 barcode encoder (subset B) — pure TS, zero deps.
 *
 * Produces the module-width sequence (bars/spaces alternating, starting with
 * a bar). Renderers draw odd indices as bars. Includes mandatory check digit
 * (mod 103) and stop pattern. Quiet zones are a renderer concern (10 modules
 * recommended each side).
 */

// Standard Code 128 patterns: each value's 11 modules as alternating
// bar/space widths; stop pattern has 13 modules (7 digits).
const CODE128_PATTERNS: string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312',
  '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222',
  '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131',
  '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321',
  '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121',
  '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321',
  '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224',
  '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114',
  '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112',
  '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113',
  '114311', '411113', '411311', '113141', '114131', '311141', '411131',
  '211412', // 103 start A
  '211214', // 104 start B
  '211232', // 105 start C
  '2331112', // 106 stop
];

export interface Code128BarPattern {
  /** alternating bar/space module widths, starting with a bar */
  widths: number[];
  totalModules: number;
}

export function code128Encode(input: string): Code128BarPattern {
  if (!input.length) throw new Error('Code128: empty input');
  const values: number[] = [104]; // Start B
  for (const ch of input) {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 126) throw new Error(`Code128B cannot encode U+${c.toString(16)} ('${ch}')`);
    values.push(c - 32);
  }
  let sum = 104;
  for (let i = 1; i < values.length; i++) sum += values[i] * i;
  values.push(sum % 103); // check digit
  values.push(106);       // stop

  const widths: number[] = [];
  let totalModules = 0;
  for (const v of values) {
    const p = CODE128_PATTERNS[v];
    if (!p) throw new Error(`Code128: missing pattern for value ${v}`);
    for (const d of p) { widths.push(Number(d)); totalModules += Number(d); }
  }
  return { widths, totalModules };
}

/** SVG fragment: black bars scaled to fit width × height (quiet zones included) */
export function code128Svg(value: string, width: number, height: number): string {
  const { widths, totalModules } = code128Encode(value);
  const quiet = 10;
  const scale = width / (totalModules + quiet * 2);
  let x = quiet * scale;
  let bars = '';
  for (let i = 0; i < widths.length; i++) {
    const w = widths[i] * scale;
    if (i % 2 === 0) bars += `<rect x="${x.toFixed(2)}" y="0" width="${w.toFixed(2)}" height="${height}" fill="#000"/>`;
    x += w;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${bars}</svg>`;
}

/** bar x/width pairs in pt for PDF rendering (quiet zones included) */
export function code128Rects(value: string, x0: number, yTop: number, width: number, height: number): { x: number; w: number }[] {
  const { widths, totalModules } = code128Encode(value);
  const quiet = 10;
  const scale = width / (totalModules + quiet * 2);
  let x = x0 + quiet * scale;
  const out: { x: number; w: number }[] = [];
  for (let i = 0; i < widths.length; i++) {
    const w = widths[i] * scale;
    if (i % 2 === 0) out.push({ x, w });
    x += w;
  }
  return out;
}
