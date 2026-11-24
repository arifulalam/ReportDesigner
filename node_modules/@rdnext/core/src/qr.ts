/**
 * QR Code encoder — byte mode, error-correction level M, versions 1–10
 * (up to 213 bytes of UTF-8). Pure integer arithmetic so the Rust port is
 * byte-identical. Returns the module matrix without a quiet zone.
 */

// [ecCodewordsPerBlock, group1Blocks, group1DataCw, group2Blocks, group2DataCw]
const M_TABLE: number[][] = [
  [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0], [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37], [26, 4, 43, 1, 44],
];
const ALIGN: number[][] = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

export const QR_MAX_BYTES = 213;

const EXP = new Array<number>(512), LOG = new Array<number>(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
})();

function rsGenerator(deg: number): number[] {
  let g = [1];
  for (let i = 0; i < deg; i++) {
    const next = new Array<number>(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) {
      next[j] = next[j]! ^ g[j]!;
      next[j + 1] = next[j + 1]! ^ EXP[(LOG[g[j]!]! + i) % 255]!;
    }
    g = next;
  }
  return g;
}

function rsRemainder(data: number[], deg: number): number[] {
  const gen = rsGenerator(deg);
  const rem = new Array<number>(deg).fill(0);
  for (const b of data) {
    const f = b ^ rem[0]!;
    rem.shift(); rem.push(0);
    if (f !== 0) for (let i = 0; i < deg; i++) rem[i] = rem[i]! ^ EXP[(LOG[f]! + LOG[gen[i + 1]!]!) % 255]!;
  }
  return rem;
}

function utf8(s: string): number[] { return Array.from(new TextEncoder().encode(s)); }

/** remainder of value·x^degree divided by `poly` (BCH check bits) */
function bch(value: number, poly: number, degree: number): number {
  let v = value << degree;
  for (let i = 30; i >= degree; i--) if ((v >> i) & 1) v ^= poly << (i - degree);
  return v;
}

function maskBit(m: number, r: number, c: number): boolean {
  switch (m) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function penalty(m: boolean[][]): number {
  const n = m.length;
  let p = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < n; a++) {
      let run = 1;
      for (let b = 1; b < n; b++) {
        const cur = pass === 0 ? m[a]![b]! : m[b]![a]!, prev = pass === 0 ? m[a]![b - 1]! : m[b - 1]![a]!;
        if (cur === prev) { run++; if (run === 5) p += 3; else if (run > 5) p += 1; } else run = 1;
      }
    }
  }
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) {
    const v = m[r]![c]!;
    if (v === m[r]![c + 1] && v === m[r + 1]![c] && v === m[r + 1]![c + 1]) p += 3;
  }
  const pat1 = [true, false, true, true, true, false, true, false, false, false, false];
  const pat2 = [false, false, false, false, true, false, true, true, true, false, true];
  for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < n; a++) for (let b = 0; b + 11 <= n; b++) {
      let f1 = true, f2 = true;
      for (let k = 0; k < 11; k++) {
        const v = pass === 0 ? m[a]![b + k]! : m[b + k]![a]!;
        if (v !== pat1[k]) f1 = false;
        if (v !== pat2[k]) f2 = false;
      }
      if (f1) p += 40;
      if (f2) p += 40;
    }
  }
  let dark = 0;
  for (const row of m) for (const v of row) if (v) dark++;
  const total = n * n;
  p += 10 * Math.floor(Math.abs(dark * 20 - total * 10) / total);
  return p;
}

/** Encode `text`; returns null when it does not fit (> 213 UTF-8 bytes). */
export function qrMatrix(text: string): boolean[][] | null {
  const bytes = utf8(text);
  let version = 0;
  for (let v = 1; v <= 10; v++) {
    const t = M_TABLE[v - 1]!;
    const cap = t[1]! * t[2]! + t[3]! * t[4]!;
    const lenBits = v < 10 ? 8 : 16;
    if (Math.ceil((4 + lenBits + bytes.length * 8) / 8) <= cap) { version = v; break; }
  }
  if (!version) return null;
  const t = M_TABLE[version - 1]!;
  const dataCw = t[1]! * t[2]! + t[3]! * t[4]!;

  // bit stream
  const bits: number[] = [];
  const put = (val: number, len: number): void => { for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1); };
  put(0b0100, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, dataCw * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) { let v = 0; for (let k = 0; k < 8; k++) v = (v << 1) | bits[i + k]!; data.push(v); }
  for (let pad = 0xec; data.length < dataCw; pad ^= 0xec ^ 0x11) data.push(pad);

  // blocks + error correction
  const blocks: number[][] = [];
  let pos = 0;
  for (let g = 0; g < 2; g++) {
    const count = t[1 + g * 2]!, size = t[2 + g * 2]!;
    for (let i = 0; i < count; i++) { blocks.push(data.slice(pos, pos + size)); pos += size; }
  }
  const ecs = blocks.map(b => rsRemainder(b, t[0]!));
  const out: number[] = [];
  const maxLen = Math.max(...blocks.map(b => b.length));
  for (let i = 0; i < maxLen; i++) for (const b of blocks) if (i < b.length) out.push(b[i]!);
  for (let i = 0; i < t[0]!; i++) for (const e of ecs) out.push(e[i]!);

  // function patterns
  const n = 17 + 4 * version;
  const mod: boolean[][] = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const fn: boolean[][] = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const set = (r: number, c: number, v: boolean): void => { mod[r]![c] = v; fn[r]![c] = true; };
  const finder = (r0: number, c0: number): void => {
    for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
      const r = r0 + dr, c = c0 + dc;
      if (r < 0 || c < 0 || r >= n || c >= n) continue;
      const on = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      set(r, c, on);
    }
  };
  finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
  for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const al = ALIGN[version - 1]!;
  for (const r of al) for (const c of al) {
    const last = al[al.length - 1]!;
    if ((r === 6 && c === 6) || (r === 6 && c === last) || (r === last && c === 6)) continue;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
      set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
  }
  set(n - 8, 8, true); // dark module
  // reserve format areas
  for (let i = 0; i < 9; i++) { if (!fn[8]![i]) set(8, i, false); if (!fn[i]![8]) set(i, 8, false); }
  for (let i = 0; i < 8; i++) { set(8, n - 1 - i, false); set(n - 1 - i, 8, false); }
  set(n - 8, 8, true);
  if (version >= 7) {
    const info = bch(version, 0x1f25, 12) | (version << 12);
    for (let i = 0; i < 18; i++) {
      const bit = ((info >> i) & 1) === 1;
      const a = Math.floor(i / 3), b = (i % 3) + n - 11;
      set(a, b, bit); set(b, a, bit);
    }
  }

  // data placement (zig-zag)
  const dbits: boolean[] = [];
  for (const cw of out) for (let i = 7; i >= 0; i--) dbits.push(((cw >> i) & 1) === 1);
  const place = (mask: number): boolean[][] => {
    const m = mod.map(r => r.slice());
    let k = 0;
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let v = 0; v < n; v++) {
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          const up = ((right + 1) & 2) === 0;
          const r = up ? n - 1 - v : v;
          if (fn[r]![c]) continue;
          const bit = k < dbits.length ? dbits[k]! : false;
          k++;
          m[r]![c] = bit !== maskBit(mask, r, c);
        }
      }
    }
    // format info (level M = 00)
    const fmt = (bch((0b00 << 3) | mask, 0x537, 10) | (((0b00 << 3) | mask) << 10)) ^ 0x5412;
    const f = (i: number): boolean => ((fmt >> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) m[i]![8] = f(i);
    m[7]![8] = f(6); m[8]![8] = f(7); m[8]![7] = f(8);
    for (let i = 9; i < 15; i++) m[8]![14 - i] = f(i);
    for (let i = 0; i < 8; i++) m[8]![n - 1 - i] = f(i);
    for (let i = 8; i < 15; i++) m[n - 15 + i]![8] = f(i);
    m[n - 8]![8] = true;
    return m;
  };
  let best: boolean[][] | null = null, bestP = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const m = place(mask);
    const p = penalty(m);
    if (p < bestP) { bestP = p; best = m; }
  }
  return best;
}

export const QR_QUIET = 4;

/** horizontal runs of dark modules as [row, col, length] */
export function qrRuns(m: boolean[][]): Array<[number, number, number]> {
  const runs: Array<[number, number, number]> = [];
  for (let r = 0; r < m.length; r++) {
    let c = 0;
    while (c < m.length) {
      if (!m[r]![c]) { c++; continue; }
      const s = c;
      while (c < m.length && m[r]![c]) c++;
      runs.push([r, s, c - s]);
    }
  }
  return runs;
}

/** QR as an inline SVG of `side` pt including the quiet zone; null if the text is too long */
export function qrSvg(text: string, side: number): string | null {
  const m = qrMatrix(text);
  if (!m) return null;
  const n = m.length;
  const d = qrRuns(m).map(([r, c, l]) => `M${c} ${r}h${l}v1h-${l}z`).join('');
  const vb = n + 2 * QR_QUIET;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="${-QR_QUIET} ${-QR_QUIET} ${vb} ${vb}" shape-rendering="crispEdges"><path d="${d}" fill="#000"/></svg>`;
}
