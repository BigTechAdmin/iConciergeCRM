import { deflateRawSync } from 'node:zlib';
import { currentMarking, markingHex } from './marking';

/* Build 34 (item 26): the council's security classification in the printed
   header and footer of every sheet. "&&" is how a literal ampersand is written there. */
function markingFooter(): string {
  const m = currentMarking();
  if (!m) return '';
  const t = `&amp;C&amp;"Arial,Bold"&amp;K${markingHex(m)}${m.label.slice(0, 80).replace(/&/g, '&amp;&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')}`;
  return `<pageMargins left="0.7" right="0.7" top="0.9" bottom="0.9" header="0.3" footer="0.3"/><headerFooter><oddHeader>${t}</oddHeader><oddFooter>${t}</oddFooter></headerFooter>`;
}

/* =============================================================================
 * A REAL EXCEL FILE, WRITTEN WITH THE STANDARD LIBRARY AND NOTHING ELSE.
 *
 * ============================== WHY THIS EXISTS ==============================
 *
 * A council asked for exports "to Excel", and this product ships with eleven
 * runtime dependencies and a rule about not adding a twelfth without a reason
 * that survives an argument. An .xlsx spreadsheet library is a large dependency
 * tree, vendored into every delivery and carried through every security
 * review, to produce a file format that is a zip of six small XML documents.
 *
 * So it is written here. `node:zlib` is in Node; the rest is the ZIP container,
 * which is about seventy lines, and the SpreadsheetML those documents contain,
 * which is about the same.
 *
 * ========================== WHY NOT JUST SHIP CSV ============================
 *
 * CSV is offered as well and several people will prefer it. It is not a
 * substitute:
 *
 *   Excel reads a CSV through its import heuristics, which is where a leading
 *   zero on a property number is silently dropped, "PROC-01-2" becomes a date,
 *   and a description with a comma in it reaches a council officer in two
 *   columns. A real sheet declares the type of every cell and none of that
 *   happens.
 *
 *   A CSV is one table. A process map is a register, a list of steps, the
 *   records each step makes and the handoffs between lanes, and those are four
 *   tables that belong in one file rather than four downloads.
 *
 * ========================== WHAT IS DELIBERATELY ABSENT ======================
 *
 * No formulas, no charts, no images, no merged cells, no colour beyond a bold
 * header row, and no shared-string table. Every one of those is a feature
 * somebody could ask for later, and each is a reason for this file to become
 * the thing it was written to avoid. What it does is put typed values in
 * labelled columns on named sheets, which is what an export is for.
 *
 * ============================ FORMULA INJECTION ==============================
 *
 * Every string cell is written as an inline string, and any value that begins
 * with =, +, - or @ is marked as text. A cell starting with `=` in a spreadsheet
 * is a formula, and a council importing an export of its own data should not be
 * able to have `=cmd|...` run because somebody typed it into a step description.
 *
 * THE MARK IS A STYLE, NOT A CHARACTER, and that distinction was got wrong here
 * once. This used to write an apostrophe into the text on the reasoning that the
 * apostrophe is Excel's "this is text" marker and is not displayed. That is true
 * of an apostrophe TYPED INTO EXCEL: the application strips it and sets
 * `quotePrefix` on the cell's format. It is not true of one stored in the file,
 * where the apostrophe is simply part of the string and is shown. So a phone
 * number came out as `'+61 2 9999 0000`, a negative amount that postgres had
 * returned as a string came out as `'-1250.00`, and a step written as a bullet
 * came out as `'- Check the form is signed`. Every one of them then carried the
 * apostrophe into whatever the council imported the file into next.
 *
 * It is now what Excel itself uses: style 2, which is `quotePrefix="1"`. The
 * value is stored clean, Excel refuses to evaluate it, and nothing is displayed
 * that nobody typed.
 * ===========================================================================*/

export type SheetColumn = {
  /** The heading, as a person reads it. */
  header: string;
  /** Width in characters. Left out, a width is guessed from the heading. */
  width?: number;
};

export type Sheet = {
  /** Up to 31 characters, and Excel refuses : \ / ? * [ ] — cleaned here. */
  name: string;
  columns: SheetColumn[];
  /** One array per row, in column order. null and undefined leave a cell empty. */
  rows: Array<Array<string | number | boolean | null | undefined>>;
};

/* ---------------------------------------------------------------------------
 * THE ZIP CONTAINER
 *
 * Stored in the order Excel expects to find them, with [Content_Types].xml
 * first. Everything is deflated; a stored (uncompressed) entry would be valid
 * too, but these are XML and they compress to about a tenth.
 *
 * No zip64, no encryption, no directory entries. A spreadsheet of a council's
 * processes is measured in kilobytes, and the 4 GB limits that zip64 exists for
 * are not reachable from here.
 * ------------------------------------------------------------------------- */

/** CRC-32, the one the ZIP format wants. Table built once, on first use. */
let CRC_TABLE: Uint32Array | null = null;
function crc32(buf: Buffer): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export type Entry = { name: string; data: Buffer };

export function zip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  /* A fixed timestamp rather than `now`.
     Two exports of unchanged data should be the same bytes, so that a council
     diffing yesterday's export against today's sees the data change and not the
     clock. 1 January 1980 is the earliest the DOS date format can express and
     is the conventional choice for a reproducible archive. */
  const dosTime = 0;
  const dosDate = 33;   // (1980-1980)<<9 | 1<<5 | 1

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const deflated = deflateRawSync(e.data, { level: 9 });
    const crc = crc32(e.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);    // local file header signature
    local.writeUInt16LE(20, 4);            // version needed
    local.writeUInt16LE(0x0800, 6);        // flags: UTF-8 names
    local.writeUInt16LE(8, 8);             // method: deflate
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);            // no extra field
    locals.push(local, nameBuf, deflated);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);  // central directory signature
    central.writeUInt16LE(20, 4);          // version made by
    central.writeUInt16LE(20, 6);          // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(deflated.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);          // extra
    central.writeUInt16LE(0, 32);          // comment
    central.writeUInt16LE(0, 34);          // disk number
    central.writeUInt16LE(0, 36);          // internal attributes
    central.writeUInt32LE(0, 38);          // external attributes
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + deflated.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);                        // this disk
  end.writeUInt16LE(0, 6);                        // disk with central directory
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);                       // no archive comment

  return Buffer.concat([...locals, centralBuf, end]);
}

/* ---------------------------------------------------------------------------
 * THE SPREADSHEET
 * ------------------------------------------------------------------------- */

/** XML text escaping, plus the control characters XML 1.0 cannot carry at all.
 *  A stray 0x00 or 0x1F inside a pasted description makes the whole workbook
 *  unopenable, and "Excel says the file is corrupt" is not a fault anybody can
 *  trace back to one character in one step description. */
function esc(v: string): string {
  return v
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** A1, B1 … Z1, AA1. Excel's column letters, which run out at 26 and carry. */
function cellRef(col: number, row: number): string {
  let s = '';
  let n = col;
  while (n >= 0) { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; }
  return s + row;
}

/** Excel refuses these in a sheet name, and silently truncates past 31. Doing
 *  it here means a caller's heading never produces an unopenable file. */
function sheetName(name: string, index: number): string {
  const clean = String(name || '').replace(/[:\\/?*[\]]/g, ' ').trim().slice(0, 31);
  return clean || `Sheet${index + 1}`;
}

function sheetXml(s: Sheet): string {
  const cols = s.columns.map((c, i) =>
    `<col min="${i + 1}" max="${i + 1}" width="${c.width ?? Math.min(60, Math.max(10, c.header.length + 4))}" customWidth="1"/>`).join('');

  const header = `<row r="1">` + s.columns.map((c, i) =>
    `<c r="${cellRef(i, 1)}" t="inlineStr" s="1"><is><t xml:space="preserve">${esc(c.header)}</t></is></c>`).join('') + `</row>`;

  const body = s.rows.map((row, r) => {
    const cells = row.map((v, i) => {
      if (v === null || v === undefined || v === '') return '';
      const ref = cellRef(i, r + 2);
      if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"><v>${v}</v></c>`;
      if (typeof v === 'boolean') return `<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>`;
      let text = String(v);
      /* A number that is not finite is not a number anybody wants in a cell.
         `NaN` and `Infinity` reached here as those literal WORDS in a text cell,
         which reads as data and is not. An empty cell says the same thing
         honestly. */
      if (typeof v === 'number') return '';
      /* Excel refuses a cell at 32,768 characters and offers to repair the
         workbook, which loses the sheet rather than the cell. A step's
         instructions are unbounded text and somebody will paste a procedure
         into one. Truncated with an ellipsis so it is visibly cut rather than
         quietly short. */
      if (text.length > 32767) text = text.slice(0, 32766) + '…';
      /* See the header: a leading =, +, - or @ makes a spreadsheet cell a
         formula, and this data came out of a database that a member of the
         public can put text into. Style 2 is `quotePrefix`, which is how Excel
         marks a cell as text - the value itself stays exactly as it was. */
      const quoted = /^[=+\-@]/.test(text);
      return `<c r="${ref}"${quoted ? ' s="2"' : ''} t="inlineStr"><is><t xml:space="preserve">${esc(text)}</t></is></c>`;
    }).join('');
    return `<row r="${r + 2}">${cells}</row>`;
  }).join('');

  /* The header row is frozen and filtered. Both are one attribute and both are
     the first thing anybody does by hand to a sheet of four hundred rows. */
  const lastCol = cellRef(Math.max(0, s.columns.length - 1), 1).replace(/\d+$/, '');
  const dim = `A1:${lastCol}${s.rows.length + 1}`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="${dim}"/>
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
${cols ? `<cols>${cols}</cols>` : ''}
<sheetData>${header}${body}</sheetData>
<autoFilter ref="${dim}"/>
${markingFooter()}
</worksheet>`;
}

/**
 * Build a .xlsx workbook.
 *
 * Returns the bytes. The caller sets the filename and the content type:
 * `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.
 */
export function buildXlsx(sheets: Sheet[]): Buffer {
  const list = sheets.length ? sheets : [{ name: 'Sheet1', columns: [{ header: '' }], rows: [] }];
  const names = list.map((s, i) => sheetName(s.name, i));

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${list.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n')}
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('\n')}
<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  /* Three styles: the default, a bold one for the header row, and a text-marked
     one for a value that would otherwise be read as a formula. Anything more is
     where a spreadsheet writer turns into a spreadsheet library. */
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" quotePrefix="1"/></cellXfs>
</styleSheet>`;

  return zip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbook, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(styles, 'utf8') },
    ...list.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: Buffer.from(sheetXml(s), 'utf8') })),
  ]);
}

export const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/* =============================================================================
 * READING A WORKBOOK (build 46, demo D2: the migration wizard takes .xlsx as
 * well as CSV). The zip is read from its central directory with zlib, which is
 * all an .xlsx needs: stored or deflated entries, no encryption. Each sheet
 * comes back as rows of text; a number formatted as a date comes back as
 * DD/MM/YYYY, which is what the wizard's day-first date reading expects.
 * ===========================================================================*/
import { inflateRawSync } from 'zlib';

export function unzip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('This is not a workbook (.xlsx) file.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    const lnlen = buf.readUInt16LE(local + 26), lxlen = buf.readUInt16LE(local + 28);
    const data = buf.slice(local + 30 + lnlen + lxlen, local + 30 + lnlen + lxlen + csize);
    if (method === 0) out.set(name, data); else if (method === 8) out.set(name, inflateRawSync(data));
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

const xmlText = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(Number(d))).replace(/&amp;/g, '&');
const colIndex = (ref: string) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };

export function readXlsx(buf: Buffer): Array<{ name: string; rows: string[][] }> {
  const z = unzip(buf);
  const get = (n: string) => z.get(n)?.toString('utf8') || '';
  const shared = [...get('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => xmlText([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
  const styles = get('xl/styles.xml');
  const custom = new Map([...styles.matchAll(/<numFmt numFmtId="(\d+)" formatCode="([^"]*)"/g)].map((m) => [Number(m[1]), m[2]]));
  const xfs = ((styles.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/) || [])[1] || '').match(/<xf [^>]*>/g) || [];
  const isDateStyle = xfs.map((x) => { const id = Number((x.match(/numFmtId="(\d+)"/) || [])[1] || 0); return (id >= 14 && id <= 22) || (id >= 45 && id <= 47) || /[dy]/i.test((custom.get(id) || '').replace(/"[^"]*"|\[[^\]]*\]/g, '')); });
  const rels = new Map([...get('xl/_rels/workbook.xml.rels').matchAll(/<Relationship [^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const sheets: Array<{ name: string; rows: string[][] }> = [];
  for (const m of get('xl/workbook.xml').matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
    const target = String(rels.get(m[2]) || '').replace(/^\/?xl\//, '');
    const xml = get(`xl/${target}`);
    const rows: string[][] = [];
    for (const r of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const row: string[] = [];
      for (const c of r[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1]; const body = c[2] || '';
        const ref = (attrs.match(/r="([A-Z]+\d+)"/) || [])[1];
        const t = (attrs.match(/t="(\w+)"/) || [])[1];
        const s = Number((attrs.match(/s="(\d+)"/) || [])[1] || -1);
        const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        let val = '';
        if (t === 's') val = shared[Number(v)] ?? '';
        else if (t === 'inlineStr') val = xmlText([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(''));
        else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
        else if (v != null && s >= 0 && isDateStyle[s] && /^\d+(\.\d+)?$/.test(v)) {
          const d = new Date(Math.round((Number(v) - 25569) * 86400000));
          val = `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
        } else val = v != null ? xmlText(v) : '';
        const idx = ref ? colIndex(ref) : row.length;
        while (row.length < idx) row.push('');
        row[idx] = val;
      }
      rows.push(row);
    }
    sheets.push({ name: xmlText(m[1]), rows });
  }
  return sheets;
}

/** Rows as CSV text, quoted where needed, for the migration wizard. */
export function rowsToCsv(rows: string[][]): string {
  const q = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return rows.filter((r) => r.some((x) => String(x || '').trim())).map((r) => r.map((x) => q(String(x ?? ''))).join(',')).join('\r\n');
}
