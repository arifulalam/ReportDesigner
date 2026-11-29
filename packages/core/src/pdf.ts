/**
 * Minimal zero-dependency PDF writer (PDF 1.4).
 *
 * Supports: pages (A4/Letter/Legal/A3/custom, portrait/landscape), text with
 * the base-14 fonts (Helvetica family + Courier), text width measurement and
 * word wrap, lines, filled/stroked rects, RGB colors, right/center alignment.
 * Output is uncompressed streams — small reports stay readable and diffable;
 * compression can be added later without changing the API.
 */

import type { PdfImage } from './image.ts';
import { uriEncode } from './expression.ts';

// ---------- low-level objects ----------

interface PdfObject { [k: string]: unknown }

class Writer {
  private chunks: number[] = [];
  private offsets: number[] = [];
  write(s: string | Uint8Array): void {
    const bytes = typeof s === 'string' ? new TextEncoder().encode(s) : s;
    for (const b of bytes) this.chunks.push(b);
  }
  offset(): number { return this.chunks.length; }
  mark(): number { this.offsets.push(this.offset()); return this.offsets.length; }
  build(): Uint8Array { return new Uint8Array(this.chunks); }
  objectOffsets(): number[] { return this.offsets; }
}

function escapeText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

// Transliterate to ASCII — base-14 fonts + WinAnsiEncoding are single-byte,
// and we write streams as UTF-8, so any non-ASCII must become an ASCII
// equivalent or a placeholder. (Full Unicode support needs embedded fonts — later.)
const TRANSLIT: Record<string, string> = {
  '•': '*', '·': '*', '–': '-', '—': '-', '―': '-', '−': '-',
  '≥': '>=', '≤': '<=', '≠': '!=', '≈': '~', '±': '+/-',
  '‘': "'", '’': "'", '“': '"', '”': '"',
  '…': '...', '×': 'x', '÷': '/', '°': ' deg',
  '€': 'EUR', '£': 'GBP', '¥': 'JPY', '©': '(c)', '®': '(R)', '™': '(TM)',
};

function toLatin1(s: string): string {
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp <= 0x7f) { out += ch; continue; }
    if (TRANSLIT[ch]) { out += TRANSLIT[ch]; continue; }
    if (cp >= 0xa0 && cp <= 0xff) {
      // Latin-1 range: write as ASCII fallback anyway (UTF-8 would be 2 bytes)
      out += '?';
      continue;
    }
    out += '?';
  }
  return out;
}

// ---------- base-14 font metrics (Helvetica/Courier widths, 1/1000 em) ----------

const HELV_WIDTHS: Record<string, number> = {
  ' ': 278, '!': 278, '"': 355, '#': 556, '$': 556, '%': 889, '&': 667, "'": 191, '(': 333, ')': 333,
  '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278, '0': 556, '1': 556, '2': 556, '3': 556,
  '4': 556, '5': 556, '6': 556, '7': 556, '8': 556, '9': 556, ':': 278, ';': 278, '<': 584, '=': 584,
  '>': 584, '?': 556, '@': 1015, 'A': 667, 'B': 667, 'C': 722, 'D': 722, 'E': 667, 'F': 611, 'G': 778,
  'H': 722, 'I': 278, 'J': 500, 'K': 667, 'L': 556, 'M': 833, 'N': 722, 'O': 778, 'P': 667, 'Q': 778,
  'R': 722, 'S': 667, 'T': 611, 'U': 722, 'V': 667, 'W': 944, 'X': 667, 'Y': 667, 'Z': 611,
  '[': 278, '\\': 278, ']': 278, '^': 469, '_': 556, '`': 333, 'a': 556, 'b': 556, 'c': 500, 'd': 556,
  'e': 556, 'f': 278, 'g': 556, 'h': 556, 'i': 222, 'j': 222, 'k': 500, 'l': 222, 'm': 833, 'n': 556,
  'o': 556, 'p': 556, 'q': 556, 'r': 333, 's': 500, 't': 278, 'u': 556, 'v': 500, 'w': 722, 'x': 500,
  'y': 500, 'z': 500, '{': 334, '|': 260, '}': 334, '~': 584,
  '•': 350,
};
// bold: use same table *1.08 as approximation, except we have real values for common ones
const HELV_BOLD_FACTOR = 1.08;

export type PdfFontName =
  | 'Helvetica' | 'Helvetica-Bold' | 'Helvetica-Oblique' | 'Helvetica-BoldOblique'
  | 'Courier' | 'Courier-Bold' | 'Courier-Oblique' | 'Courier-BoldOblique'
  | 'Times-Roman' | 'Times-Bold' | 'Times-Italic' | 'Times-BoldItalic';

interface FontInfo { base: string; bold: boolean; italic: boolean; mono: boolean; }

export const FONTS: Record<string, FontInfo> = {
  Helvetica: { base: 'Helvetica', bold: false, italic: false, mono: false },
  'Helvetica-Bold': { base: 'Helvetica', bold: true, italic: false, mono: false },
  'Helvetica-Oblique': { base: 'Helvetica', bold: false, italic: true, mono: false },
  'Helvetica-BoldOblique': { base: 'Helvetica', bold: true, italic: true, mono: false },
  Courier: { base: 'Courier', bold: false, italic: false, mono: true },
  'Courier-Bold': { base: 'Courier', bold: true, italic: false, mono: true },
  'Courier-Oblique': { base: 'Courier', bold: false, italic: true, mono: true },
  'Courier-BoldOblique': { base: 'Courier', bold: true, italic: true, mono: true },
  'Times-Roman': { base: 'Times-Roman', bold: false, italic: false, mono: false },
  'Times-Bold': { base: 'Times-Roman', bold: true, italic: false, mono: false },
  'Times-Italic': { base: 'Times-Roman', bold: false, italic: true, mono: false },
  'Times-BoldItalic': { base: 'Times-Roman', bold: true, italic: true, mono: false },
};

/** map CSS-ish family + weight + italic to a base-14 font */
export function resolveFont(family: string | undefined, bold: boolean | string | number | undefined, italic: boolean | undefined): PdfFontName {
  const fam = (family ?? 'Helvetica').toLowerCase();
  const mono = fam.includes('mono') || fam.includes('courier');
  const serif = fam.includes('times') || fam.includes('serif') || fam.includes('georgia');
  const isBold = bold === true || bold === 'bold' || (typeof bold === 'number' && bold >= 600);
  if (mono) return isBold ? (italic ? 'Courier-BoldOblique' : 'Courier-Bold') : (italic ? 'Courier-Oblique' : 'Courier');
  if (serif) return isBold ? (italic ? 'Times-BoldItalic' : 'Times-Bold') : (italic ? 'Times-Italic' : 'Times-Roman');
  return isBold ? (italic ? 'Helvetica-BoldOblique' : 'Helvetica-Bold') : (italic ? 'Helvetica-Oblique' : 'Helvetica');
}

export function textWidth(text: string, font: PdfFontName, size: number): number {
  const info = FONTS[font];
  if (info.mono) return text.length * 600 * size / 1000; // Courier fixed 600/1000
  const table = HELV_WIDTHS;
  const factor = info.base === 'Times-Roman' ? 0.92 : 1; // rough Times scaling
  let w = 0;
  for (const ch of toLatin1(text)) {
    const cw = table[ch] ?? 556;
    w += info.bold ? cw * HELV_BOLD_FACTOR : cw;
  }
  return w * factor * size / 1000;
}

// ---------- document builder ----------

export interface TextOptions {
  text: string;
  x: number; y: number;                 // baseline position, pt, origin bottom-left
  font?: PdfFontName;
  size?: number;
  color?: [number, number, number];
  align?: 'left' | 'right' | 'center';
  width?: number;                       // for align/wrap
  wrap?: boolean;
  lineHeight?: number;                  // multiplier, default 1.2
  maxHeight?: number;                   // clip after this height (pt)
  rotate?: number;                      // degrees counter-clockwise around (x, y); single line only
}

export class PdfDoc {
  private pages: string[][] = [];       // content ops per page
  private current: string[] | null = null;
  private pageLinks: string[][] = [];    // link annotations per page
  private currentLinks: string[] = [];
  private usedFonts = new Set<PdfFontName>();
  title: string;

  constructor(title = 'Report') { this.title = title; }

  addPage(): void {
    if (this.current) { this.pages.push(this.current); this.pageLinks.push(this.currentLinks); }
    this.current = [];
    this.currentLinks = [];
  }

  /** a clickable URI rectangle on the current page (x, y = lower left corner) */
  link(x: number, y: number, w: number, h: number, url: string): void {
    this.ensure();
    const f = (v: number): string => v.toFixed(2);
    this.currentLinks.push(`<< /Type /Annot /Subtype /Link /Rect [${f(x)} ${f(y)} ${f(x + w)} ${f(y + h)}] /Border [0 0 0] /A << /S /URI /URI (${escapeText(uriEncode(url))}) >> >>`);
  }

  private ensure(): string[] {
    if (!this.current) this.addPage();
    return this.current!;
  }

  private images: { key: string; img: PdfImage }[] = [];

  /** draw an image; `clip` restricts to the (x,y,w,h) box (used for cover sizing) */
  image(key: string, img: PdfImage, x: number, y: number, w: number, h: number, clip?: { x: number; y: number; w: number; h: number }): void {
    const ops = this.ensure();
    let idx = this.images.findIndex(i => i.key === key);
    if (idx < 0) { this.images.push({ key, img }); idx = this.images.length - 1; }
    const f = (v: number): string => v.toFixed(2);
    const pre = clip ? `${f(clip.x)} ${f(clip.y)} ${f(clip.w)} ${f(clip.h)} re W n ` : '';
    ops.push(`q ${pre}${f(w)} 0 0 ${f(h)} ${f(x)} ${f(y)} cm /Im${idx + 1} Do Q`);
  }

  text(opts: TextOptions): void {
    const ops = this.ensure();
    const font = opts.font ?? 'Helvetica';
    const size = opts.size ?? 10;
    this.usedFonts.add(font);
    const s = String(opts.text ?? '');
    const lh = (opts.lineHeight ?? 1.2) * size;

    let lines: string[];
    if (opts.wrap && opts.width) {
      lines = wrapText(s, font, size, opts.width);
      if (opts.maxHeight) {
        const maxLines = Math.max(1, Math.floor(opts.maxHeight / lh));
        lines = lines.slice(0, maxLines);
      }
    } else {
      lines = [s];
    }

    let y = opts.y;
    for (const line of lines) {
      let tx = opts.x;
      if (opts.align === 'right' && opts.width != null) {
        tx = opts.x + opts.width - textWidth(line, font, size);
      } else if (opts.align === 'center' && opts.width != null) {
        tx = opts.x + (opts.width - textWidth(line, font, size)) / 2;
      }
      const [r, g, b] = opts.color ?? [0, 0, 0];
      let tm = `1 0 0 1 ${tx.toFixed(2)} ${y.toFixed(2)}`;
      if (opts.rotate) {
        const rad = opts.rotate * Math.PI / 180;
        const c = Math.cos(rad), s = Math.sin(rad);
        tm = `${c.toFixed(4)} ${s.toFixed(4)} ${(-s).toFixed(4)} ${c.toFixed(4)} ${tx.toFixed(2)} ${y.toFixed(2)}`;
      }
      ops.push(`BT /${font} ${size} Tf ${r} ${g} ${b} rg ${tm} Tm (${escapeText(toLatin1(line))}) Tj ET`);
      y -= lh;
    }
  }

  line(x1: number, y1: number, x2: number, y2: number, color: [number, number, number] = [0, 0, 0], widthPt = 1): void {
    const ops = this.ensure();
    const [r, g, b] = color;
    ops.push(`${r} ${g} ${b} RG ${widthPt} w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  }

  rect(x: number, y: number, w: number, h: number, opts: {
    fill?: [number, number, number];
    stroke?: [number, number, number];
    strokeWidth?: number;
  } = {}): void {
    const ops = this.ensure();
    let pre = '';
    if (opts.fill) { const [r, g, b] = opts.fill; pre += `${r} ${g} ${b} rg `; }
    if (opts.stroke) { const [r, g, b] = opts.stroke; pre += `${r} ${g} ${b} RG ${opts.strokeWidth ?? 1} w `; }
    const op = opts.fill && opts.stroke ? 'B' : opts.fill ? 'f' : 'S';
    ops.push(`${pre}${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re ${op}`);
  }

  /** fill and/or stroke a raw path (`d` is PDF path operators, e.g. "0 0 m 10 0 l h") */
  path(d: string, opts: {
    fill?: [number, number, number];
    stroke?: [number, number, number];
    strokeWidth?: number;
  } = {}): void {
    if (!opts.fill && !opts.stroke) return;
    const ops = this.ensure();
    let pre = '';
    if (opts.fill) { const [r, g, b] = opts.fill; pre += `${r} ${g} ${b} rg `; }
    if (opts.stroke) { const [r, g, b] = opts.stroke; pre += `${r} ${g} ${b} RG ${opts.strokeWidth ?? 1} w `; }
    const op = opts.fill && opts.stroke ? 'B' : opts.fill ? 'f' : 'S';
    ops.push(`${pre}${d} ${op}`);
  }

  /** build final PDF bytes */
  build(pageSize: { width: number; height: number }): Uint8Array {
    if (this.current) { this.pages.push(this.current); this.pageLinks.push(this.currentLinks); this.current = null; }

    const w = new Writer();
    w.write('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

    // object layout:
    // 1: Catalog, 2: Pages, 3..: Page objects + content streams, then fonts
    const fontNames = [...this.usedFonts];
    const fontObjStart = 3 + this.pages.length * 2;
    const imgObjStart = fontObjStart + fontNames.length;

    // 1 catalog
    w.mark();
    w.write('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    // 2 pages
    const pageObjNums = this.pages.map((_, i) => 3 + i * 2);
    w.mark();
    w.write(`2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map(n => `${n} 0 R`).join(' ')}] /Count ${this.pages.length} >>\nendobj\n`);

    this.pages.forEach((ops, i) => {
      const num = 3 + i * 2;
      const contentNum = num + 1;
      w.mark();
      const xobjDict = this.images.length ? ` /XObject << ${this.images.map((_, k) => `/Im${k + 1} ${imgObjStart + k} 0 R`).join(' ')} >>` : '';
      const fontDict = fontNames.map(f => `/${f} ${fontObjStart + fontNames.indexOf(f)} 0 R`).join(' ');
      w.write(`${num} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageSize.width} ${pageSize.height}] /Resources << /Font << ${fontDict} >>${xobjDict} >> /Contents ${contentNum} 0 R${this.pageLinks[i]?.length ? ` /Annots [${this.pageLinks[i].join(' ')}]` : ''} >>\nendobj\n`);
      w.mark();
      const stream = ops.join('\n');
      w.write(`${contentNum} 0 obj\n<< /Length ${new TextEncoder().encode(stream).length} >>\nstream\n${stream}\nendstream\nendobj\n`);
    });

    fontNames.forEach((f, i) => {
      w.mark();
      w.write(`${fontObjStart + i} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /${FONTS[f].base} /Encoding /WinAnsiEncoding >>\nendobj\n`);
    });

    this.images.forEach(({ img }, k) => {
      w.mark();
      const smaskIdx = this.images.slice(0, k).filter(i => i.img.smask).length;
      const sref = img.smask ? ` /SMask ${imgObjStart + this.images.length + smaskIdx} 0 R` : '';
      const flate = img.kind === 'png'
        ? `/Filter /FlateDecode${img.predictor ? ` /DecodeParms << /Predictor 15 /Colors ${img.colors} /BitsPerComponent ${img.bpc} /Columns ${img.width} >>` : ''}${sref}`
        : '/Filter /DCTDecode';
      w.write(`${imgObjStart + k} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace ${img.colorSpace} /BitsPerComponent ${img.bpc} ${flate} /Length ${img.data.length} >>\nstream\n`);
      w.write(img.data);
      w.write('\nendstream\nendobj\n');
    });
    const smaskStart = imgObjStart + this.images.length;
    let sm = 0;
    this.images.forEach(({ img }) => {
      if (!img.smask) return;
      w.mark();
      w.write(`${smaskStart + sm} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${img.smask.length} >>\nstream\n`);
      w.write(img.smask);
      w.write('\nendstream\nendobj\n');
      sm++;
    });
    const total = fontObjStart + fontNames.length + this.images.length + sm;
    const maxObj = total - 1;
    // xref
    const xrefStart = w.offset();
    let xref = `xref\n0 ${total}\n0000000000 65535 f \n`;
    for (const off of w.objectOffsets()) xref += `${String(off).padStart(10, '0')} 00000 n \n`;
    w.write(xref);
    w.write(`trailer\n<< /Size ${total} /Root 1 0 R /Info << /Title (${escapeText(this.title)}) /Producer (rdnext) >> >>\nstartxref\n${xrefStart}\n%%EOF`);

    return w.build();
  }
}

export function wrapText(text: string, font: PdfFontName, size: number, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(w => w.length);
  const lines: string[] = [];
  let cur = '';
  for (const word of words) {
    const cand = cur ? cur + ' ' + word : word;
    if (textWidth(cand, font, size) <= maxWidth || !cur) cur = cand;
    else { lines.push(cur); cur = word; }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}
