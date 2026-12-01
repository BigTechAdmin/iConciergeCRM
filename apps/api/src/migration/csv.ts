/* =============================================================================
 * csv.ts — THE CSV parser. One of them.
 *
 * There were five hand-written parsers in this product (two in the staff app,
 * one in the rates screen, one in ImportsService, one in the command-line rate
 * roll), all slightly different, and one of them wrong in a way that quietly
 * corrupts data: ImportsService split the whole file on /\r?\n/ BEFORE doing
 * quote-aware parsing, so a line break inside a quoted field — an owner name
 * typed over two lines, an address note, a legal description, all common in a
 * legacy extract — ended the row early and shifted every following row by one.
 * The load "succeeded"; the register was wrong from that row on.
 *
 * A CSV is a character stream with a state machine, not a list of lines. This
 * parser is that state machine, and it is the only one on the server.
 *
 * It handles, because real council extracts contain all of them:
 *   - a UTF-8 BOM at the start of the file (Excel's "CSV UTF-8" writes one);
 *   - CRLF, LF and lone-CR line endings, including inside quoted fields;
 *   - doubled quotes ("" ) as an escaped quote;
 *   - comma, tab, semicolon and pipe delimiters, sniffed from the header;
 *   - a trailing newline, or its absence;
 *   - completely blank lines (skipped — Excel loves to add them).
 *
 * It deliberately does NOT trim quoted values (a legacy system that padded a
 * fixed-width field and then quoted it meant the padding) but does trim unquoted
 * ones, which is what every other parser here did and what operators expect.
 * ===========================================================================*/

export type ParsedCsv = {
  headers: string[];
  rows: string[][];
  delimiter: string;
  /** Rows whose cell count differs from the header — reported, not silently padded. */
  raggedRows: Array<{ row: number; cells: number }>;
};

const DELIMITERS = [',', '\t', ';', '|'];

/** Strip a UTF-8 BOM. Excel writes one on "CSV UTF-8"; it becomes part of the
 *  first header name and then nothing matches the first column. */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Guess the delimiter from the FIRST LOGICAL LINE (quote-aware, so a comma
 * inside a quoted header doesn't win). The candidate that yields the most
 * fields wins; comma breaks a tie because it is what a template produces.
 */
export function sniffDelimiter(text: string): string {
  const line = firstLogicalLine(stripBom(text));
  let best = ',', bestCount = 0;
  for (const d of DELIMITERS) {
    const count = splitLine(line, d).length;
    if (count > bestCount) { best = d; bestCount = count; }
  }
  return bestCount > 1 ? best : ',';
}

/** The first row of the file as raw text, respecting quotes. */
function firstLogicalLine(text: string): string {
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') { if (inQ && text[i + 1] === '"') i++; else inQ = !inQ; }
    else if (!inQ && (ch === '\n' || ch === '\r')) return text.slice(0, i);
  }
  return text;
}

/** Split ONE already-isolated line. Used only by the delimiter sniff. */
function splitLine(line: string, delim: string): string[] {
  const out: string[] = []; let cur = ''; let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false; } else cur += ch; }
    else if (ch === '"') inQ = true;
    else if (ch === delim) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * Parse a whole delimited file into a header and rows.
 *
 * `delimiter` may be omitted, in which case it is sniffed. Blank rows are
 * dropped. A row with a different number of cells from the header is KEPT
 * (short cells read as empty, extra cells are ignored) and reported in
 * `raggedRows` — a council's extract with one bad line should not fail the
 * other 99,999, but nobody should have to discover the bad line themselves.
 */
export function parseDelimited(text: string, delimiter?: string): ParsedCsv {
  const src = stripBom(text ?? '');
  const delim = delimiter || sniffDelimiter(src);

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQ = false;
  let quoted = false;          // this cell was quoted → keep its whitespace

  const pushCell = () => { row.push(quoted ? cell : cell.trim()); cell = ''; quoted = false; };
  const pushRow = () => {
    pushCell();
    if (row.some((c) => c !== '')) rows.push(row);
    row = [];
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQ) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; }   // escaped quote
        else inQ = false;
      } else {
        // A newline INSIDE quotes is data. This is the bug the old server-side
        // parser had: it had already cut the file into lines by this point.
        cell += ch;
      }
      continue;
    }
    if (ch === '"') { inQ = true; quoted = true; continue; }
    if (ch === delim) { pushCell(); continue; }
    if (ch === '\r') { if (src[i + 1] === '\n') i++; pushRow(); continue; }
    if (ch === '\n') { pushRow(); continue; }
    cell += ch;
  }
  if (cell !== '' || row.length) pushRow();

  const headers = (rows.shift() ?? []).map((h) => h.trim());
  const raggedRows: Array<{ row: number; cells: number }> = [];
  rows.forEach((r, i) => { if (r.length !== headers.length) raggedRows.push({ row: i + 1, cells: r.length }); });
  return { headers, rows, delimiter: delim, raggedRows };
}

/** Quote a value for output. Shared by every template and export. */
export function csvCell(v: string): string {
  return /["\n\r,\t]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}

// ---------------------------------------------------------------------------
//  Value coercion — the other half of "mapping"
// ---------------------------------------------------------------------------

export type CoerceOptions = {
  /** 'DMY' (a NSW council extract, almost always), 'MDY', or 'ISO'. */
  dateFormat?: 'DMY' | 'MDY' | 'ISO';
  /** Per-field value mapping: { ratingCategory: { RES: 'RESIDENTIAL' } }. */
  valueMap?: Record<string, Record<string, string>>;
  /**
   * Which DECLARED document source folder this file's paths are relative to —
   * `src1`, chosen from the list the server publishes. Only the document
   * manifest uses it, and it is an ID rather than a path on purpose: see
   * document-source.ts. A folder that is not one of the administrator's declared
   * roots cannot be named into existence here.
   */
  sourceRoot?: string;
};

const TRUE_WORDS = new Set(['y', 'yes', 't', 'true', '1', 'on']);
const FALSE_WORDS = new Set(['n', 'no', 'f', 'false', '0', 'off', '']);

/** Their Y/N (and Yes/True/1) vs our boolean. Returns null when unrecognised. */
export function toBoolean(raw: string): boolean | null {
  const v = String(raw ?? '').trim().toLowerCase();
  if (TRUE_WORDS.has(v)) return true;
  if (FALSE_WORDS.has(v)) return false;
  return null;
}

/**
 * Their 01/07/2020 vs our ISO. The ambiguity between DD/MM and MM/DD cannot be
 * resolved per value — 01/07 is valid either way — so it is a decision the
 * operator makes ONCE for the file, and this honours it. An unambiguous ISO
 * value (2020-07-01) is accepted whatever the setting, because it cannot mean
 * anything else.
 */
export function toIsoDate(raw: string, fmt: CoerceOptions['dateFormat'] = 'DMY'): string | null {
  const v = String(raw ?? '').trim();
  if (!v) return null;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(v);
  if (iso) return pad(iso[1], iso[2], iso[3]);
  const parts = /^(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{1,4})$/.exec(v);
  if (!parts) return null;
  let [, a, b, c] = parts;
  if (a.length === 4) return pad(a, b, c);                 // 2020/07/01
  let day: string, month: string, year: string;
  if (fmt === 'MDY') { month = a; day = b; year = c; }
  else { day = a; month = b; year = c; }
  if (year.length === 2) year = String(Number(year) >= 70 ? 1900 + Number(year) : 2000 + Number(year));
  return pad(year, month, day);
}

function pad(y: string, m: string, d: string): string | null {
  const Y = Number(y), M = Number(m), D = Number(d);
  if (!Y || M < 1 || M > 12 || D < 1 || D > 31) return null;
  return `${String(Y).padStart(4, '0')}-${String(M).padStart(2, '0')}-${String(D).padStart(2, '0')}`;
}

/** Money and numbers, tolerant of $, commas, spaces and (123.45) for negative. */
export function toNumber(raw: string): number | null {
  let v = String(raw ?? '').trim();
  if (v === '') return null;
  let sign = 1;
  if (/^\(.*\)$/.test(v)) { sign = -1; v = v.slice(1, -1); }
  v = v.replace(/[$,\s]/g, '');
  if (v.startsWith('-')) { sign *= -1; v = v.slice(1); }
  if (!/^\d*\.?\d+$/.test(v)) return null;
  const n = Number(v) * sign;
  return isFinite(n) ? Math.round(n * 100) / 100 : null;
}

/** Apply the operator's value mapping for one field, if any. */
export function mapValue(field: string, raw: string, opts: CoerceOptions): string {
  const table = opts.valueMap?.[field];
  if (!table) return raw;
  const key = String(raw ?? '').trim();
  if (Object.prototype.hasOwnProperty.call(table, key)) return table[key];
  const ci = Object.keys(table).find((k) => k.toLowerCase() === key.toLowerCase());
  return ci !== undefined ? table[ci] : raw;
}
