import { deflateSync, inflateSync } from 'node:zlib';
import { currentMarking, markingRgb } from './marking';

/* =============================================================================
 * A REAL PDF, WRITTEN WITH THE STANDARD LIBRARY AND NOTHING ELSE.
 *
 * ============================== WHY THIS EXISTS ==============================
 *
 * Until now this product produced no PDF at all. Every document it generates —
 * the rate notice, the tax invoice, the statement of account, the s10.7
 * certificate, the business paper, the certificate of disposal — is HTML with a
 * "Print / Save as PDF" button on it, and the note in
 * correspondence/correspondence.service.ts said so in as many words: "NO PDF
 * LIBRARY, AND NONE IS COMING."
 *
 * That was a defensible decision and it stopped being the right one. Browser
 * print-to-PDF is a person at a keyboard choosing a printer, which is fine for
 * one rate notice and is not a document the council can ATTACH TO AN EMAIL, post
 * to a mail house, file in its EDRMS, or hand to an auditor. The council's own
 * requirements ask for PDF output by name in eleven places, and what this product
 * was emailing instead was .html files: a statement of account that opens in a
 * browser, renders differently in each one, and cannot be signed.
 *
 * ========================= WHY IT IS WRITTEN BY HAND ========================
 *
 * The rule in this product is that a twelfth runtime dependency needs a reason
 * that survives an argument. The precedent is common/xlsx.ts, which writes a real
 * Excel file — a zip of XML parts, CRC-32 and deflate by hand — out of node:zlib
 * and nothing else, for exactly this reason. A PDF is a simpler format than
 * XLSX: a handful of indirect objects, a cross-reference table, and a content
 * stream of positioned text.
 *
 * The honest version of the trade-off, because it is not free:
 *
 *   • pdfkit and puppeteer each do far more than this. puppeteer would lay out
 *     the existing HTML and CSS exactly as the browser does, which is the one
 *     thing this cannot do — it brings a 150MB headless browser with it, which is
 *     not something to put inside a council's offline install.
 *   • WHAT THIS DOES NOT DO: no CSS, no floats, no page-break control beyond
 *     "start a new page when the next block does not fit", no embedded fonts, no
 *     right-to-left text, no SVG. Text is Helvetica, Helvetica-Bold and
 *     Helvetica-Oblique, which every PDF reader has built in, and the character
 *     set is WinAnsi (Latin-1 plus the usual typographic punctuation). A glyph
 *     outside that set is transliterated rather than dropped silently — see
 *     winAnsi() below, which is where that honesty lives.
 *   • SO THE HTML REMAINS THE RICH FORM of every document. The PDF is the
 *     portable one. Both are generated from the same source, which is what stops
 *     them disagreeing about the money.
 *
 * ============================ THE SHAPE OF THE API ==========================
 *
 * A document is a list of BLOCKS, and this file turns blocks into bytes. It knows
 * nothing about councils, invoices or HTML: common/html-print.ts is what reads
 * this product's own printed HTML and produces the blocks, and it is a separate
 * file so that a caller who wants to build a document directly can.
 * ===========================================================================*/

/* ---------------------------------------------------------------------------
 * 1. FONT METRICS.
 *
 * The widths of the three base-14 fonts used here, in 1/1000 em, for the
 * printable ASCII range. These are the Adobe Core 14 metrics every PDF reader
 * already holds, which is why no font file is embedded and why the file is
 * fifteen kilobytes rather than four hundred.
 *
 * Measuring matters more than it looks: without it there is no line wrapping, no
 * right-aligned column of money that lines up, and no way to know a heading has
 * run past the margin. Nothing else in this product measures text at all.
 * ------------------------------------------------------------------------- */
const W_HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const W_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

/** The style of a run of text. Oblique shares Helvetica's widths exactly. */
export type Style = 'regular' | 'bold' | 'italic';

/**
 * Width of one WinAnsi byte in 1/1000 em.
 *
 * Above 126 the metrics are not tabulated here one by one, because in Helvetica
 * an accented letter is exactly as wide as the letter under it (é is e, Ä is A),
 * which is a property of the font and not an approximation. The handful of
 * punctuation characters that are NOT a letter get their real width; anything
 * else falls back to the width of the character WinAnsi maps it from, and
 * failing that to a lowercase n.
 */
function byteWidth(b: number, style: Style): number {
  const table = style === 'bold' ? W_BOLD : W_HELV;
  if (b >= 32 && b <= 126) return table[b - 32];
  const punct: Record<number, number> = {
    0x80: 556, 0x82: 222, 0x83: 333, 0x84: 333, 0x85: 1000, 0x86: 556, 0x87: 556,
    0x88: 333, 0x89: 1000, 0x8b: 333, 0x91: 222, 0x92: 222, 0x93: 333, 0x94: 333,
    0x95: 350, 0x96: 556, 0x97: 1000, 0x9b: 333, 0xa0: 278, 0xa9: 737, 0xae: 737,
    0xb0: 400, 0xb7: 278, 0xd7: 584, 0xf7: 584,
  };
  if (punct[b] !== undefined) return punct[b];
  // A Latin-1 letter: measure the unaccented letter it is built on.
  const base = LATIN1_BASE[b];
  if (base) return byteWidth(base.charCodeAt(0), style);
  return table['n'.charCodeAt(0) - 32];
}

/** Which ASCII letter each Latin-1 accented letter is built on. */
const LATIN1_BASE: Record<number, string> = (() => {
  const m: Record<number, string> = {};
  const add = (from: number, to: number, letters: string) => {
    for (let i = 0; i + from <= to; i++) m[from + i] = letters[i] ?? letters[letters.length - 1];
  };
  add(0xc0, 0xc5, 'AAAAAA'); m[0xc6] = 'A'; m[0xc7] = 'C';
  add(0xc8, 0xcb, 'EEEE'); add(0xcc, 0xcf, 'IIII');
  m[0xd0] = 'D'; m[0xd1] = 'N'; add(0xd2, 0xd6, 'OOOOO'); m[0xd8] = 'O';
  add(0xd9, 0xdc, 'UUUU'); m[0xdd] = 'Y'; m[0xde] = 'P'; m[0xdf] = 'B';
  add(0xe0, 0xe5, 'aaaaaa'); m[0xe6] = 'a'; m[0xe7] = 'c';
  add(0xe8, 0xeb, 'eeee'); add(0xec, 0xef, 'iiii');
  m[0xf0] = 'o'; m[0xf1] = 'n'; add(0xf2, 0xf6, 'ooooo'); m[0xf8] = 'o';
  add(0xf9, 0xfc, 'uuuu'); m[0xfd] = 'y'; m[0xfe] = 'p'; m[0xff] = 'y';
  return m;
})();

/**
 * Unicode to the WinAnsiEncoding bytes a base-14 font can actually show.
 *
 * WHAT HAPPENS TO A CHARACTER THAT HAS NO BYTE. It is TRANSLITERATED, not
 * dropped: an em dash becomes a WinAnsi em dash, a curly quote a curly quote, and
 * a Chinese character or an emoji becomes '?'. The alternative — writing the byte
 * anyway — renders as a random accented letter in the middle of a council's
 * invoice, which is worse than a question mark because nobody can see that it is
 * wrong. Nothing here throws: a document that will not print because of one
 * character in a note is a worse outcome than a question mark in it.
 */
export function winAnsi(s: string): Buffer {
  const out: number[] = [];
  const MAP: Record<string, number> = {
    '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85,
    '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a,
    '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92,
    '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97,
    '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c,
    'ž': 0x9e, 'Ÿ': 0x9f,
  };
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c === 9) { out.push(32); continue; }                 // tab reads as a space
    if (c >= 32 && c <= 126) { out.push(c); continue; }
    if (MAP[ch] !== undefined) { out.push(MAP[ch]); continue; }
    if (c >= 0xa0 && c <= 0xff) { out.push(c); continue; }
    out.push(63);                                            // '?' — see above
  }
  return Buffer.from(out);
}

/** Width of a string at a size, in points. */
export function textWidth(s: string, size: number, style: Style = 'regular'): number {
  const b = winAnsi(s);
  let w = 0;
  for (const byte of b) w += byteWidth(byte, style);
  return (w * size) / 1000;
}

/**
 * Break a string into lines that fit a width, on spaces.
 *
 * A single word longer than the line — a 60-character URL, a reference with no
 * spaces in it — is broken mid-word rather than allowed to run off the page,
 * because a document whose right margin a reference disappears past is a document
 * that lost information.
 */
export function wrapText(s: string, maxWidth: number, size: number, style: Style = 'regular'): string[] {
  const lines: string[] = [];
  for (const para of String(s ?? '').split('\n')) {
    const words = para.split(/\s+/).filter((w) => w.length);
    if (!words.length) { lines.push(''); continue; }
    let line = '';
    for (const word of words) {
      const trial = line ? `${line} ${word}` : word;
      if (textWidth(trial, size, style) <= maxWidth || !line) {
        if (textWidth(trial, size, style) <= maxWidth) { line = trial; continue; }
        // The word alone is too wide. Break it at the last character that fits.
        let chunk = '';
        for (const ch of word) {
          if (textWidth(chunk + ch, size, style) > maxWidth && chunk) { lines.push(chunk); chunk = ch; }
          else chunk += ch;
        }
        line = chunk;
        continue;
      }
      lines.push(line);
      line = word;
    }
    if (line) lines.push(line);
  }
  return lines;
}

/* ---------------------------------------------------------------------------
 * 2. THE DOCUMENT MODEL.
 * ------------------------------------------------------------------------- */

/** A run of text in one style, so a sentence can carry a bold figure in it. */
export interface Run { text: string; style?: Style; }

export type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'para'; runs: Run[] }
  | { kind: 'list'; items: Run[][]; ordered?: boolean }
  | { kind: 'table'; head?: string[]; rows: Run[][][]; align?: Array<'left' | 'right'> }
  | { kind: 'rule' }
  | { kind: 'spacer'; height?: number }
  | { kind: 'image'; png: Buffer; widthPt: number }
  | { kind: 'pagebreak' };

export interface PdfDocOptions {
  /** The document's title, in the PDF metadata and at the top of page one. */
  title: string;
  /** Who produced it, for the metadata. */
  author?: string;
  /** A line under the title on page one, usually the council's name. */
  masthead?: string | null;
  /** Printed small at the foot of every page, left of the page number. */
  footer?: string | null;
  /** Build 46: A4 landscape (a purchase order in the wide layout). */
  landscape?: boolean;
}

/* A4 at 72 points to the inch, and the margins the one paged-media stylesheet in
   this product already uses (governance/governance-print.ts: 18mm 16mm 20mm). */
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MM = 72 / 25.4;
const MARGIN_TOP = 18 * MM;
const MARGIN_SIDE = 16 * MM;
const MARGIN_BOTTOM = 20 * MM;
const CONTENT_W = PAGE_W - MARGIN_SIDE * 2;

const SIZE = { h1: 17, h2: 13.5, h3: 11.5, body: 9.5, table: 8.5, small: 7.5 };
const LEAD = 1.35;

/* ---------------------------------------------------------------------------
 * 3. PNG DECODING, so a QR code can travel into the PDF.
 *
 * The one image this product puts on a printed document is the BPAY QR code on a
 * rate notice, produced by `qrcode` as a PNG data URL. A rate notice without it
 * is a rate notice a ratepayer cannot pay from their phone, so it is worth the
 * sixty lines: inflate the IDAT, undo the row filters, and write the pixels into
 * the PDF as a FlateDecode image.
 *
 * Deliberately narrow. Colour types 0 (grey), 2 (RGB), 3 (palette) and 6 (RGBA)
 * at 8 bits, non-interlaced. Anything else returns null and the caller leaves the
 * image out rather than writing a broken object into the file.
 * ------------------------------------------------------------------------- */
interface Decoded { width: number; height: number; rgb: Buffer; }

function decodePng(png: Buffer): Decoded | null {
  try {
    if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) return null;
    let pos = 8;
    let width = 0, height = 0, depth = 0, colour = 0, interlace = 0;
    const idat: Buffer[] = [];
    let palette: Buffer | null = null;
    while (pos + 8 <= png.length) {
      const len = png.readUInt32BE(pos);
      const type = png.toString('latin1', pos + 4, pos + 8);
      const data = png.subarray(pos + 8, pos + 8 + len);
      if (type === 'IHDR') {
        width = data.readUInt32BE(0); height = data.readUInt32BE(4);
        depth = data[8]; colour = data[9]; interlace = data[12];
      } else if (type === 'PLTE') palette = Buffer.from(data);
      else if (type === 'IDAT') idat.push(Buffer.from(data));
      else if (type === 'IEND') break;
      pos += 12 + len;
    }
    if (!width || !height || depth !== 8 || interlace !== 0) return null;
    const channels = colour === 0 ? 1 : colour === 2 ? 3 : colour === 3 ? 1 : colour === 4 ? 2 : colour === 6 ? 4 : 0;
    if (!channels) return null;
    if (colour === 3 && !palette) return null;
    const raw = inflateSync(Buffer.concat(idat));
    const stride = width * channels;
    const out = Buffer.alloc(width * height * 3);
    const prev = Buffer.alloc(stride);
    const cur = Buffer.alloc(stride);
    let p = 0;
    for (let y = 0; y < height; y++) {
      if (p >= raw.length) return null;
      const filter = raw[p++];
      raw.copy(cur, 0, p, p + stride);
      p += stride;
      // The five PNG row filters, undone in place.
      for (let i = 0; i < stride; i++) {
        const a = i >= channels ? cur[i - channels] : 0;
        const b = prev[i];
        const c = i >= channels ? prev[i - channels] : 0;
        switch (filter) {
          case 0: break;
          case 1: cur[i] = (cur[i] + a) & 0xff; break;
          case 2: cur[i] = (cur[i] + b) & 0xff; break;
          case 3: cur[i] = (cur[i] + ((a + b) >> 1)) & 0xff; break;
          case 4: {
            const pp = a + b - c;
            const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
            cur[i] = (cur[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
            break;
          }
          default: return null;
        }
      }
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 3;
        if (colour === 3) {
          const idx = cur[x] * 3;
          out[o] = palette![idx]; out[o + 1] = palette![idx + 1]; out[o + 2] = palette![idx + 2];
        } else if (colour === 0 || colour === 4) {
          const g = cur[x * channels];
          out[o] = g; out[o + 1] = g; out[o + 2] = g;
        } else {
          const i = x * channels;
          out[o] = cur[i]; out[o + 1] = cur[i + 1]; out[o + 2] = cur[i + 2];
        }
      }
      cur.copy(prev);
    }
    return { width, height, rgb: out };
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------------------
 * 4. THE WRITER.
 * ------------------------------------------------------------------------- */

/** Escape the three characters that end a PDF string early. */
function pdfStr(s: string): string {
  return `(${winAnsi(s).toString('latin1').replace(/[\\()]/g, (m) => '\\' + m).replace(/[\r\n]/g, ' ')})`;
}

interface PageOps { ops: string[]; images: Array<{ name: string; decoded: Decoded }>; }

/**
 * Lay a list of blocks out onto A4 pages and return the PDF bytes.
 *
 * One pass, top to bottom, with a page break taken when the next piece does not
 * fit. A table's header row is reprinted on each page it continues onto, because
 * a column of figures with no headings above it on page three is a column nobody
 * can read.
 */
export function buildPdf(blocks: Block[], opts: PdfDocOptions): Buffer {
  const PW = opts.landscape ? PAGE_H : PAGE_W, PH = opts.landscape ? PAGE_W : PAGE_H, CW = PW - MARGIN_SIDE * 2;
  const pages: PageOps[] = [];
  let page: PageOps = { ops: [], images: [] };
  let y = MARGIN_TOP;
  let imageSeq = 0;

  const newPage = () => { pages.push(page); page = { ops: [], images: [] }; y = MARGIN_TOP; };
  const room = (h: number) => PH - MARGIN_BOTTOM - y >= h;
  const need = (h: number) => { if (!room(h) && (page.ops.length || pages.length === 0)) newPage(); };

  const FONT = { regular: '/F1', bold: '/F2', italic: '/F3' };
  const draw = (text: string, x: number, size: number, style: Style, colour?: string) => {
    if (!text) return;
    page.ops.push('BT');
    if (colour) page.ops.push(`${colour} rg`);
    page.ops.push(`${FONT[style]} ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${(PH - y).toFixed(2)} Tm ${pdfStr(text)} Tj`);
    if (colour) page.ops.push('0 0 0 rg');
    page.ops.push('ET');
  };
  const runsToLines = (runs: Run[], width: number, size: number): Array<Array<{ t: string; s: Style }>> => {
    /* Runs are wrapped as one stream so a bold figure in the middle of a sentence
       does not force a line break where there is none in the text. */
    const words: Array<{ t: string; s: Style; space: boolean }> = [];
    for (const r of runs) {
      const parts = String(r.text ?? '').split(/(\s+)/);
      for (const p of parts) {
        if (!p) continue;
        if (/^\s+$/.test(p)) { if (words.length) words[words.length - 1].space = true; continue; }
        words.push({ t: p, s: r.style ?? 'regular', space: false });
      }
    }
    const lines: Array<Array<{ t: string; s: Style }>> = [];
    let line: Array<{ t: string; s: Style }> = [];
    let w = 0;
    for (const word of words) {
      const piece = word.t + (word.space ? ' ' : '');
      const pw = textWidth(piece, size, word.s);
      if (w + pw > width && line.length) { lines.push(line); line = []; w = 0; }
      line.push({ t: piece, s: word.s });
      w += pw;
    }
    if (line.length) lines.push(line);
    return lines.length ? lines : [[]];
  };
  const drawLine = (line: Array<{ t: string; s: Style }>, x: number, size: number) => {
    let cx = x;
    for (const piece of line) { draw(piece.t, cx, size, piece.s); cx += textWidth(piece.t, size, piece.s); }
  };

  /* The title block, once, at the top of page one. */
  if (opts.masthead) {
    draw(opts.masthead, MARGIN_SIDE, SIZE.small, 'bold', '0.35 0.35 0.35');
    y += SIZE.small * LEAD + 2;
  }
  {
    const lines = wrapText(opts.title, CW, SIZE.h1, 'bold');
    for (const l of lines) { y += SIZE.h1; draw(l, MARGIN_SIDE, SIZE.h1, 'bold'); y += SIZE.h1 * (LEAD - 1); }
    y += 4;
    page.ops.push(`${MARGIN_SIDE.toFixed(2)} ${(PH - y).toFixed(2)} m ${(PW - MARGIN_SIDE).toFixed(2)} ${(PH - y).toFixed(2)} l 0.75 w 0.6 0.6 0.6 RG S 0 0 0 RG`);
    y += 10;
  }

  for (const b of blocks) {
    if (b.kind === 'pagebreak') { newPage(); continue; }
    if (b.kind === 'spacer') { y += b.height ?? 6; continue; }
    if (b.kind === 'rule') {
      need(8);
      y += 4;
      page.ops.push(`${MARGIN_SIDE.toFixed(2)} ${(PH - y).toFixed(2)} m ${(PW - MARGIN_SIDE).toFixed(2)} ${(PH - y).toFixed(2)} l 0.5 w 0.8 0.8 0.8 RG S 0 0 0 RG`);
      y += 6;
      continue;
    }
    if (b.kind === 'heading') {
      const size = b.level === 1 ? SIZE.h2 : b.level === 2 ? SIZE.h3 : SIZE.body;
      const lines = wrapText(b.text, CW, size, 'bold');
      need(size * LEAD * lines.length + 8);
      y += 7;
      for (const l of lines) { y += size; draw(l, MARGIN_SIDE, size, 'bold', '0.12 0.22 0.30'); y += size * (LEAD - 1); }
      y += 2;
      continue;
    }
    if (b.kind === 'para') {
      const lines = runsToLines(b.runs, CW, SIZE.body);
      for (const l of lines) {
        need(SIZE.body * LEAD);
        y += SIZE.body;
        drawLine(l, MARGIN_SIDE, SIZE.body);
        y += SIZE.body * (LEAD - 1);
      }
      y += 3;
      continue;
    }
    if (b.kind === 'list') {
      let n = 0;
      for (const item of b.items) {
        n++;
        const bullet = b.ordered ? `${n}.` : '•';
        const indent = 14;
        const lines = runsToLines(item, CW - indent, SIZE.body);
        for (let i = 0; i < lines.length; i++) {
          need(SIZE.body * LEAD);
          y += SIZE.body;
          if (i === 0) draw(bullet, MARGIN_SIDE, SIZE.body, 'regular');
          drawLine(lines[i], MARGIN_SIDE + indent, SIZE.body);
          y += SIZE.body * (LEAD - 1);
        }
      }
      y += 4;
      continue;
    }
    if (b.kind === 'image') {
      const decoded = decodePng(b.png);
      if (!decoded) continue;                      // see the note on decodePng
      const w = Math.min(b.widthPt || 90, CW);
      const h = (decoded.height / decoded.width) * w;
      need(h + 6);
      y += h;
      const name = `/Im${++imageSeq}`;
      page.images.push({ name, decoded });
      page.ops.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${MARGIN_SIDE.toFixed(2)} ${(PH - y).toFixed(2)} cm ${name} Do Q`);
      y += 6;
      continue;
    }
    /* A TABLE. Column widths are proportional to the widest cell in each column,
       measured, and then squeezed to the content width — which is the only way a
       column of dollar figures and a column of narrations can share a page
       without one of them wrapping every row. */
    const cols = Math.max(b.head?.length ?? 0, ...b.rows.map((r) => r.length), 1);
    const flat = (cell: Run[] | undefined) => (cell ?? []).map((r) => r.text).join('');
    const widths: number[] = [];
    for (let c = 0; c < cols; c++) {
      let w = b.head?.[c] ? textWidth(b.head[c], SIZE.table, 'bold') : 0;
      for (const r of b.rows) w = Math.max(w, Math.min(textWidth(flat(r[c]), SIZE.table), CW / 2));
      widths.push(Math.max(w + 10, 24));
    }
    const total = widths.reduce((s, w) => s + w, 0);
    const scale = total > CW ? CW / total : 1;
    const colW = widths.map((w) => w * scale);
    const xOf = (c: number) => MARGIN_SIDE + colW.slice(0, c).reduce((s, w) => s + w, 0);
    const align = (c: number) => b.align?.[c] ?? 'left';

    const drawHead = () => {
      if (!b.head?.length) return;
      need(SIZE.table * LEAD + 4);
      y += SIZE.table + 1;
      for (let c = 0; c < cols; c++) {
        const t = b.head[c] ?? '';
        const w = textWidth(t, SIZE.table, 'bold');
        draw(t, align(c) === 'right' ? xOf(c) + colW[c] - w - 4 : xOf(c) + 2, SIZE.table, 'bold', '0.35 0.35 0.35');
      }
      y += 3;
      page.ops.push(`${MARGIN_SIDE.toFixed(2)} ${(PH - y).toFixed(2)} m ${(MARGIN_SIDE + colW.reduce((s, w) => s + w, 0)).toFixed(2)} ${(PH - y).toFixed(2)} l 0.6 w 0.55 0.55 0.55 RG S 0 0 0 RG`);
      y += 3;
    };
    y += 4;
    drawHead();
    for (const row of b.rows) {
      const cellLines: Array<Array<Array<{ t: string; s: Style }>>> = [];
      for (let c = 0; c < cols; c++) cellLines.push(runsToLines(row[c] ?? [], colW[c] - 6, SIZE.table));
      const h = Math.max(...cellLines.map((l) => l.length)) * SIZE.table * LEAD;
      if (!room(h + 2)) { newPage(); drawHead(); }
      const top = y;
      for (let c = 0; c < cols; c++) {
        y = top;
        for (const l of cellLines[c]) {
          y += SIZE.table;
          if (align(c) === 'right') {
            const w = l.reduce((s, p) => s + textWidth(p.t, SIZE.table, p.s), 0);
            drawLine(l, xOf(c) + colW[c] - w - 4, SIZE.table);
          } else drawLine(l, xOf(c) + 2, SIZE.table);
          y += SIZE.table * (LEAD - 1);
        }
      }
      y = top + h;
      page.ops.push(`${MARGIN_SIDE.toFixed(2)} ${(PH - y).toFixed(2)} m ${(MARGIN_SIDE + colW.reduce((s, w) => s + w, 0)).toFixed(2)} ${(PH - y).toFixed(2)} l 0.4 w 0.88 0.88 0.88 RG S 0 0 0 RG`);
      y += 2;
    }
    y += 6;
  }
  pages.push(page);

  /* ---- The foot of every page, once the page count is known -------------- */
  const n = pages.length;
  /* Build 34 (item 26): the council's security classification, centred at the
     head and the foot of every page, in its colour. */
  const marking = currentMarking();
  pages.forEach((p, i) => {
    if (marking) {
      const text = marking.label.slice(0, 80);
      const mw = textWidth(text, SIZE.small + 1, 'bold');
      const mx = ((PW - mw) / 2).toFixed(2);
      for (const my of [MARGIN_TOP - 22, PH - MARGIN_BOTTOM + 24]) {
        p.ops.push(`BT ${markingRgb(marking)} rg`);
        p.ops.push(`/F2 ${SIZE.small + 1} Tf 1 0 0 1 ${mx} ${(PH - my).toFixed(2)} Tm ${pdfStr(text)} Tj`);
        p.ops.push('ET 0 0 0 rg');
      }
    }
    const fy = PH - MARGIN_BOTTOM + 12;
    const label = `Page ${i + 1} of ${n}`;
    const lw = textWidth(label, SIZE.small);
    p.ops.push('BT 0.45 0.45 0.45 rg');
    p.ops.push(`/F1 ${SIZE.small} Tf 1 0 0 1 ${((PW - lw) / 2).toFixed(2)} ${(PH - fy).toFixed(2)} Tm ${pdfStr(label)} Tj`);
    p.ops.push('ET 0 0 0 rg');
    if (opts.footer) {
      p.ops.push('BT 0.45 0.45 0.45 rg');
      p.ops.push(`/F1 ${SIZE.small} Tf 1 0 0 1 ${MARGIN_SIDE.toFixed(2)} ${(PH - fy).toFixed(2)} Tm ${pdfStr(opts.footer)} Tj`);
      p.ops.push('ET 0 0 0 rg');
    }
  });

  return assemble(pages, opts);
}

/**
 * The file itself: a header, a body of indirect objects, a cross-reference table
 * and a trailer. Byte offsets are recorded as each object is written, because the
 * xref table is a list of them and a PDF with a wrong offset opens in nothing.
 */
function assemble(pages: PageOps[], opts: PdfDocOptions): Buffer {
  const PW = opts.landscape ? PAGE_H : PAGE_W, PH = opts.landscape ? PAGE_W : PAGE_H;
  const chunks: Buffer[] = [];
  const offsets: number[] = [0];
  let length = 0;
  const push = (s: string | Buffer) => {
    const b = typeof s === 'string' ? Buffer.from(s, 'latin1') : s;
    chunks.push(b); length += b.length;
  };
  const obj = (body: string | Buffer, id: number) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
    push(body);
    push('\nendobj\n');
  };

  /* Object numbering, decided up front so /Kids and /Parent can refer to each
     other: 1 catalogue, 2 pages, 3-5 fonts, 6 info, then per page a page object,
     a content stream and its images. */
  const FIRST_PAGE = 7;
  const perPage = pages.map((p) => 2 + p.images.length);
  const pageObjId: number[] = [];
  let next = FIRST_PAGE;
  for (let i = 0; i < pages.length; i++) { pageObjId.push(next); next += perPage[i]; }
  const total = next - 1;

  push('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');

  obj(`<< /Type /Catalog /Pages 2 0 R >>`, 1);
  obj(`<< /Type /Pages /Count ${pages.length} /Kids [${pageObjId.map((id) => `${id} 0 R`).join(' ')}] >>`, 2);
  obj(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`, 3);
  obj(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>`, 4);
  obj(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>`, 5);
  const now = new Date();
  const two = (v: number) => String(v).padStart(2, '0');
  const stamp = `D:${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
    + `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  obj(`<< /Title ${pdfStr(opts.title)} /Author ${pdfStr(opts.author || 'LGERP')} /Producer ${pdfStr('LGERP')} /CreationDate (${stamp}) >>`, 6);

  pages.forEach((p, i) => {
    const pid = pageObjId[i];
    const contentId = pid + 1;
    const imageIds = p.images.map((_, k) => pid + 2 + k);
    const xobjects = p.images.length
      // `im.name` already carries its leading slash: a dictionary KEY is a name
      // object, and writing `Im1 5 0 R` instead of `/Im1 5 0 R` is a syntax error
      // that most readers report as "XObject 'Im1' is unknown" — the image is in
      // the file, correctly encoded, and nothing will draw it.
      ? ` /XObject << ${p.images.map((im, k) => `${im.name} ${imageIds[k]} 0 R`).join(' ')} >>`
      : '';
    obj(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW.toFixed(2)} ${PH.toFixed(2)}] `
      + `/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >>${xobjects} >> /Contents ${contentId} 0 R >>`, pid);
    const stream = deflateSync(Buffer.from(p.ops.join('\n'), 'latin1'), { level: 9 });
    offsets[contentId] = length;
    push(`${contentId} 0 obj\n<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`);
    push(stream);
    push('\nendstream\nendobj\n');
    p.images.forEach((im, k) => {
      const data = deflateSync(im.decoded.rgb, { level: 9 });
      const id = imageIds[k];
      offsets[id] = length;
      push(`${id} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${im.decoded.width} /Height ${im.decoded.height} `
        + `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`);
      push(data);
      push('\nendstream\nendobj\n');
    });
  });

  const xref = length;
  push(`xref\n0 ${total + 1}\n`);
  push('0000000000 65535 f \n');
  for (let i = 1; i <= total; i++) push(`${String(offsets[i] ?? 0).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${total + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  return Buffer.concat(chunks);
}

export const PDF_CONTENT_TYPE = 'application/pdf';
