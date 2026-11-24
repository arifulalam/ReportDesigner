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
  data: Uint8Array;        // JPEG file, or concatenated PNG IDAT stream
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
  return { kind: 'png', width: w, height: h, colorSpace, bpc: depth, colors, data };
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
      return { kind: 'jpeg', width: w, height: h, colorSpace: comps === 1 ? '/DeviceGray' : '/DeviceRGB', bpc: 8, colors: comps, data: b };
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
