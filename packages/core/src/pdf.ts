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
  private marks: { name: string; level: number; page: number; y: number }[] = [];
  private usedFonts = new Set<PdfFontName>();
  title: string;

  constructor(title = 'Report') { this.title = title; }

  addPage(): void {
    if (this.current) { this.pages.push(this.current); this.pageLinks.push(this.currentLinks); }
    this.current = [];
    this.currentLinks = [];
  }

  /** a bookmark at height y of the current page: a named destination and an outline entry (level 0 nests under the previous entry) */
  bookmark(name: string, level: number, y: number): void {
    this.ensure();
    this.marks.push({ name, level, page: this.pages.length, y });
  }

  /** a clickable URI rectangle on the current page (x, y = lower left corner) */
  link(x: number, y: number, w: number, h: number, url: string): void {
    this.ensure();
    const f = (v: number): string => v.toFixed(2);
    const target = url.startsWith('#') ? `/Dest (${escapeText(uriEncode(url.slice(1)))})` : `/A << /S /URI /URI (${escapeText(uriEncode(url))}) >>`;
    this.currentLinks.push(`<< /Type /Annot /Subtype /Link /Rect [${f(x)} ${f(y)} ${f(x + w)} ${f(y + h)}] /Border [0 0 0] ${target} >>`);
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

    // outline (document map) objects come after everything else, so the numbers of the other objects do not change
    const smaskCount = this.images.filter(i => i.img.smask).length;
    const baseTotal = fontObjStart + fontNames.length + this.images.length + smaskCount;
    const outline = buildOutline(this.marks);
    const outlineRoot = baseTotal;
    const outlineCount = outline.length ? 1 + outline.length : 0;
    const dests = [...new Map(this.marks.map(m => [uriEncode(m.name), m] as const)).entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const destY = (m: { y: number }): string => m.y.toFixed(2);
    const catalogExtra = (outline.length ? ` /Outlines ${outlineRoot} 0 R /PageMode /UseOutlines` : '') +
      (dests.length ? ` /Names << /Dests << /Names [${dests.map(([k, m]) => `(${escapeText(k)}) [${3 + m.page * 2} 0 R /XYZ 0 ${destY(m)} null]`).join(' ')}] >> >>` : '');
    // 1 catalog
    w.mark();
    w.write(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R${catalogExtra} >>\nendobj\n`);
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
    if (outline.length) {
      w.mark();
      const tops = outline.map((e, i) => [e, i] as const).filter(([e]) => e.parent === undefined);
      w.write(`${outlineRoot} 0 obj\n<< /Type /Outlines /First ${outlineRoot + 1 + tops[0][1]} 0 R /Last ${outlineRoot + 1 + tops[tops.length - 1][1]} 0 R /Count ${outline.length} >>\nendobj\n`);
    }
    outline.forEach((e, i) => {
      w.mark();
      const num = outlineRoot + 1 + i;
      const ref = (j: number | undefined): string => (j === undefined ? '' : ` ${outlineRoot + 1 + j} 0 R`);
      const m = this.marks[e.mark];
      const links = (e.parent === undefined ? '/Parent ' + outlineRoot + ' 0 R' : '/Parent' + ref(e.parent)) +
        (e.prev !== undefined ? ' /Prev' + ref(e.prev) : '') + (e.next !== undefined ? ' /Next' + ref(e.next) : '') +
        (e.first !== undefined ? ' /First' + ref(e.first) + ' /Last' + ref(e.last) + ` /Count ${e.count}` : '');
      w.write(`${num} 0 obj\n<< /Title <${pdfUtf16(m.name)}> ${links} /Dest [${3 + m.page * 2} 0 R /XYZ 0 ${destY(m)} null] >>\nendobj\n`);
    });
    const total = baseTotal + outlineCount;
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

interface OutlineEntry { mark: number; parent?: number; prev?: number; next?: number; first?: number; last?: number; count: number }

/** the nesting of the outline entries (one per mark, in order): an entry goes under the closest earlier entry of a lower level */
function buildOutline(marks: { level: number }[]): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  const levels: number[] = [];
  const stack: number[] = [];
  let lastGroup = 0;
  marks.forEach((m, i) => {
    // an entry without a level (a plain section) is a child of the latest group entry
    const level = m.level > 0 ? m.level : lastGroup + 1;
    if (m.level > 0) lastGroup = m.level;
    levels.push(level);
    while (stack.length && levels[stack[stack.length - 1]] >= level) stack.pop();
    const parent = stack.length ? stack[stack.length - 1] : undefined;
    const e: OutlineEntry = { mark: i, count: 0, ...(parent !== undefined ? { parent } : {}) };
    const sibling = out.filter(o => o.parent === parent).pop();
    if (sibling) { sibling.next = i; e.prev = sibling === undefined ? undefined : out.indexOf(sibling); }
    if (parent !== undefined) { const p = out[parent]; if (p.first === undefined) p.first = i; p.last = i; }
    out.push(e);
    for (let a: number | undefined = parent; a !== undefined; a = out[a].parent) out[a].count++;
    stack.push(i);
  });
  return out;
}

/** a PDF text string as UTF-16BE hex (without the angle brackets) */
function pdfUtf16(s: string): string {
  let h = 'FEFF';
  for (let i = 0; i < s.length; i++) h += s.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  return h;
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
