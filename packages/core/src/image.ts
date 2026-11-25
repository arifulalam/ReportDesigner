/**
 * Image sniffing for PDF embedding. No decoding: JPEG is passed through as
 * DCTDecode; non-interlaced PNG (grey, RGB, palette — no alpha) is passed
 * through as FlateDecode with a PNG predictor. Anything else returns null and
 * the renderers fall back to a labelled placeholder.
 */

export interface PdfImage {
  kind: 'jpeg' | 'png';
  width: number;
  height: number;
  /** PDF colour space token: /DeviceGray, /DeviceRGB or an /Indexed array */
  colorSpace: string;
  bpc: number;
  colors: number;          // PNG predictor Colors
  data: Uint8Array;        // JPEG file, or concatenated PNG IDAT stream (or re-encoded pixels)
  predictor: boolean;      // PNG predictor on `data` (pass-through); false for re-encoded pixels
  smask?: Uint8Array;      // zlib stream of 8-bit alpha, one byte per pixel
}

// ---- minimal zlib: inflate for PNG alpha, stored-block deflate for re-encoding ----

function inflateRaw(src: Uint8Array, pos: number, max: number): Uint8Array | null {
  const out = new Uint8Array(max);
  let o = 0, bit = 0, cur = 0, nb = 0;
  const need = (n: number): number => {
    while (nb < n) { if (pos >= src.length) throw new Error('eof'); cur |= src[pos++]! << nb; nb += 8; }
    const v = cur & ((1 << n) - 1); cur >>>= n; nb -= n; return v;
  };
  void bit;
  const build = (lens: number[]): { count: number[]; sym: number[] } => {
    const count = new Array<number>(16).fill(0), offs = new Array<number>(16).fill(0), sym = new Array<number>(lens.length).fill(0);
    for (const l of lens) count[l]!++;
    count[0] = 0;
    for (let i = 1; i < 16; i++) offs[i] = offs[i - 1]! + count[i - 1]!;
    lens.forEach((l, i) => { if (l) sym[offs[l]!++] = i; });
    return { count, sym };
  };
  const decode = (h: { count: number[]; sym: number[] }): number => {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len < 16; len++) {
      code |= need(1);
      const c = h.count[len]!;
      if (code - c < first) return h.sym[index + (code - first)]!;
      index += c; first += c; first <<= 1; code <<= 1;
    }
    throw new Error('bad code');
  };
  const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const fixedL = build([...new Array(144).fill(8), ...new Array(112).fill(9), ...new Array(24).fill(7), ...new Array(8).fill(8)]);
  const fixedD = build(new Array(30).fill(5));
  try {
    let last = 0;
    while (!last) {
      last = need(1);
      const type = need(2);
      if (type === 0) {
        cur = 0; nb = 0;
        const len = src[pos]! | (src[pos + 1]! << 8);
        pos += 4;
        if (o + len > max || pos + len > src.length) return null;
        out.set(src.subarray(pos, pos + len), o); o += len; pos += len;
      } else if (type === 1 || type === 2) {
        let lh = fixedL, dh = fixedD;
        if (type === 2) {
          const nlen = need(5) + 257, ndist = need(5) + 1, ncode = need(4) + 4;
          const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
          const cl = new Array<number>(19).fill(0);
          for (let i = 0; i < ncode; i++) cl[order[i]!] = need(3);
          const ch = build(cl);
          const lens: number[] = [];
          while (lens.length < nlen + ndist) {
            const sym = decode(ch);
            if (sym < 16) lens.push(sym);
            else {
              let prev = 0, rep: number;
              if (sym === 16) { prev = lens[lens.length - 1]!; rep = 3 + need(2); }
              else if (sym === 17) rep = 3 + need(3);
              else rep = 11 + need(7);
              for (let k = 0; k < rep; k++) lens.push(prev);
            }
          }
          lh = build(lens.slice(0, nlen)); dh = build(lens.slice(nlen));
        }
        for (;;) {
          const sym = decode(lh);
          if (sym < 256) { if (o >= max) return null; out[o++] = sym; }
          else if (sym === 256) break;
          else {
            const li = sym - 257;
            if (li >= 29) return null;
            const len = LBASE[li]! + need(LEXT[li]!);
            const di = decode(dh);
            if (di >= 30) return null;
            const dist = DBASE[di]! + need(DEXT[di]!);
            if (dist > o || o + len > max) return null;
            for (let k = 0; k < len; k++) { out[o] = out[o - dist]!; o++; }
          }
        }
      } else return null;
    }
  } catch { return null; }
  return o === max ? out : null;
}

/** inflate a zlib stream whose decompressed size must be exactly `size` */
export function zlibInflate(src: Uint8Array, size: number): Uint8Array | null {
  if (src.length < 2 || (src[0]! & 0x0f) !== 8) return null;
  return inflateRaw(src, 2, size);
}

/** zlib stream made of stored blocks (no compression) */
export function zlibStored(data: Uint8Array): Uint8Array {
  const blocks = Math.max(1, Math.ceil(data.length / 65535));
  const out = new Uint8Array(2 + data.length + blocks * 5 + 4);
  out[0] = 0x78; out[1] = 0x01;
  let o = 2;
  for (let b = 0; b < blocks; b++) {
    const chunk = data.subarray(b * 65535, Math.min(data.length, (b + 1) * 65535));
    const n = chunk.length;
    out[o++] = b === blocks - 1 ? 1 : 0;
    out[o++] = n & 255; out[o++] = n >> 8; out[o++] = ~n & 255; out[o++] = (~n >> 8) & 255;
    out.set(chunk, o); o += n;
  }
  let a = 1, bsum = 0;
  for (const v of data) { a = (a + v) % 65521; bsum = (bsum + a) % 65521; }
  const ad = ((bsum << 16) | a) >>> 0;
  out[o++] = ad >>> 24; out[o++] = (ad >>> 16) & 255; out[o++] = (ad >>> 8) & 255; out[o++] = ad & 255;
  return out;
}

function unfilter(raw: Uint8Array, w: number, h: number, bpp: number): Uint8Array | null {
  const stride = w * bpp;
  const out = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)]!;
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp]! : 0;
      const b = y > 0 ? out[(y - 1) * stride + x]! : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp]! : 0;
      let v = row[x]!;
      switch (ft) {
        case 0: break;
        case 1: v += a; break;
        case 2: v += b; break;
        case 3: v += (a + b) >> 1; break;
        case 4: { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; break; }
        default: return null;
      }
      out[y * stride + x] = v & 255;
    }
  }
  return out;
}

function b64decode(s: string): Uint8Array | null {
  try {
    const bin = atob(s.replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}

/** bytes from a data URI or bare base64; null if not decodable */
export function imageBytes(source: string): Uint8Array | null {
  let s = source.trim();
  if (s.startsWith('data:')) {
    const i = s.indexOf(',');
    if (i < 0 || !/;base64\s*$/i.test(s.slice(0, i))) return null;
    s = s.slice(i + 1);
  } else if (!/^[A-Za-z0-9+/=\s]{16,}$/.test(s)) return null;
  return b64decode(s);
}

const u32 = (b: Uint8Array, i: number): number => ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;

function parsePng(b: Uint8Array): PdfImage | null {
  let pos = 8;
  let w = 0, h = 0, depth = 0, ct = -1, interlace = 1;
  const idat: Uint8Array[] = [];
  let plte: Uint8Array | null = null;
  let seenEnd = false;
  while (pos + 8 <= b.length) {
    const len = u32(b, pos);
    const type = String.fromCharCode(b[pos + 4]!, b[pos + 5]!, b[pos + 6]!, b[pos + 7]!);
    const body = b.subarray(pos + 8, pos + 8 + len);
    if (body.length < len) return null;
    if (type === 'IHDR') { w = u32(body, 0); h = u32(body, 4); depth = body[8]!; ct = body[9]!; interlace = body[12]!; }
    else if (type === 'PLTE') plte = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') { seenEnd = true; break; }
    pos += 12 + len;
  }
  if (!seenEnd || !w || !h || interlace !== 0 || idat.length === 0) return null;
  if ((ct === 4 || ct === 6) && depth === 8) {
    const bpp = ct === 4 ? 2 : 4;
    const total0 = idat.reduce((n, c) => n + c.length, 0);
    const z = new Uint8Array(total0);
    let zo = 0;
    for (const c of idat) { z.set(c, zo); zo += c.length; }
    const raw = zlibInflate(z, h * (1 + w * bpp));
    if (!raw) return null;
    const px = unfilter(raw, w, h, bpp);
    if (!px) return null;
    const cc = bpp - 1;
    const color = new Uint8Array(w * h * cc), alpha = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      for (let k = 0; k < cc; k++) color[i * cc + k] = px[i * bpp + k]!;
      alpha[i] = px[i * bpp + cc]!;
    }
    return { kind: 'png', width: w, height: h, colorSpace: cc === 1 ? '/DeviceGray' : '/DeviceRGB', bpc: 8, colors: cc, data: zlibStored(color), predictor: false, smask: zlibStored(alpha) };
  }
  let colors: number, colorSpace: string;
  if (ct === 0 && [1, 2, 4, 8, 16].includes(depth)) { colors = 1; colorSpace = '/DeviceGray'; }
  else if (ct === 2 && (depth === 8 || depth === 16)) { colors = 3; colorSpace = '/DeviceRGB'; }
  else if (ct === 3 && [1, 2, 4, 8].includes(depth) && plte && plte.length % 3 === 0 && plte.length > 0) {
    colors = 1;
    let hex = '';
    for (const v of plte) hex += v.toString(16).padStart(2, '0');
    colorSpace = `[/Indexed /DeviceRGB ${plte.length / 3 - 1} <${hex}>]`;
  } else return null;
  const total = idat.reduce((n, c) => n + c.length, 0);
  const data = new Uint8Array(total);
  let o = 0;
  for (const c of idat) { data.set(c, o); o += c.length; }
  return { kind: 'png', width: w, height: h, colorSpace, bpc: depth, colors, data, predictor: true };
}

function parseJpeg(b: Uint8Array): PdfImage | null {
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1]!;
    if (m === 0xff) { i++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
      const bpc = b[i + 4]!, h = (b[i + 5]! << 8) | b[i + 6]!, w = (b[i + 7]! << 8) | b[i + 8]!, comps = b[i + 9]!;
      if (bpc !== 8 || !w || !h || (comps !== 1 && comps !== 3)) return null;
      return { kind: 'jpeg', width: w, height: h, colorSpace: comps === 1 ? '/DeviceGray' : '/DeviceRGB', bpc: 8, colors: comps, data: b, predictor: false };
    }
    i += 2 + len;
  }
  return null;
}

/** parse a data URI / base64 image source; null when unsupported */
export function parseImage(source: string): PdfImage | null {
  const b = imageBytes(source);
  if (!b || b.length < 12) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return parsePng(b);
  if (b[0] === 0xff && b[1] === 0xd8) return parseJpeg(b);
  return null;
}
