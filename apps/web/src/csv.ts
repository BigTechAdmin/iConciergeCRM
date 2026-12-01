/* =============================================================================
 * csv.ts — the browser's ONE CSV helper.
 *
 * There used to be three copies of this in apps/web/src alone — MigrationWizard,
 * ImportExportWizard and RatesImport each carried their own quote-aware parser,
 * and they had already drifted (one accepted tabs, one didn't; one stripped a
 * BOM, none of them did). A parser that is copied is a parser that is fixed in
 * one place and wrong in two.
 *
 * ---- What the browser is still allowed to parse ----------------------------
 * For the MIGRATION wizard: nothing. The server owns real parsing now — the file
 * is uploaded raw, in slices, and `POST /api/migration/analyse` reports the
 * headers, the auto-mapping and the distinct lookup values from a sample. The
 * migration wizard uses only `sampleSlice()` (cut a leading sample out of the
 * text without splitting a line) and `toCsv()` (write the failed rows back out
 * so they can be corrected and re-uploaded).
 *
 * The two OTHER screens still parse in the browser because they still POST rows:
 * ImportExportWizard's `/api/imports/records` and RatesImport's rates endpoints
 * are row-at-a-time APIs for files an operator pastes or exports from a register,
 * not for a 100,000-row cutover. They share this parser rather than owning one.
 *
 * ---- Why it is a state machine and not `text.split('\n')` -------------------
 * A line break inside a quoted field — an owner name typed over two lines, an
 * address note, a legal description — is data, and every one of those appears in
 * a real council extract. Splitting on newlines first ends the row early and
 * shifts every following row by one column: the import "succeeds" and the
 * register is wrong from that row on. This mirrors apps/api/src/migration/csv.ts,
 * which is the authority.
 * ===========================================================================*/

/** Strip a UTF-8 BOM. Excel's "CSV UTF-8" writes one, and it otherwise becomes
 *  part of the first header name so nothing matches the first column. */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Parse a delimited file into rows of cells. Blank rows are dropped.
 *
 * `delimiters` defaults to comma alone; pass `[',', '\t']` where a paste out of
 * Excel is expected as well as a saved file. CRLF, LF and lone-CR endings are
 * all accepted, `""` is an escaped quote, and a newline inside quotes is data.
 */
export function parseCsv(text: string, delimiters: string[] = [',']): string[][] {
  const src = stripBom(text ?? '');
  const isDelim = (ch: string) => delimiters.includes(ch);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQ = false;

  const pushCell = () => { row.push(cell); cell = ''; };
  const pushRow = () => { pushCell(); rows.push(row); row = []; };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQ) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; }      // an escaped quote
        else inQ = false;
      } else cell += ch;                                    // newlines included
      continue;
    }
    if (ch === '"') { inQ = true; continue; }
    if (isDelim(ch)) { pushCell(); continue; }
    if (ch === '\r') { if (src[i + 1] === '\n') i++; pushRow(); continue; }
    if (ch === '\n') { pushRow(); continue; }
    cell += ch;
  }
  if (cell !== '' || row.length) pushRow();
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/** Normalise a heading for matching: case, spaces and punctuation all ignored. */
export const normHeader = (s: string) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Quote a value for output, the same rule the server's `csvCell` uses. */
export function csvCell(v: any): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /["\n\r,\t]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** Rows of cells → CSV text, with a trailing newline. */
export function toCsv(rows: Array<Array<any>>): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}

/** Offer text to the operator as a file. */
export function downloadText(fileName: string, text: string, mime = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url; a.download = fileName;
  document.body.appendChild(a); a.click(); a.remove();
  // Revoked on the next tick: revoking synchronously can beat the download in
  // Safari and produce an empty file.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * The leading slice of a file to send to `POST /api/migration/analyse`.
 *
 * A sample, not the file: the analysis runs while the operator is looking at the
 * screen, and counting the distinct values of 100,000 rows is not something to
 * make them wait for. The cut is moved back to the last line break inside the
 * limit so the sample never ends mid-row — the variety in a legacy extract lives
 * in its first few thousand rows, so nothing is lost by stopping early.
 */
export function sampleSlice(text: string, limitBytes = 512 * 1024): string {
  const src = stripBom(text ?? '');
  if (src.length <= limitBytes) return src;
  const cut = src.lastIndexOf('\n', limitBytes);
  return src.slice(0, cut > 0 ? cut + 1 : limitBytes);
}

/**
 * Cut a string into slices of at most `maxBytes` UTF-8 bytes, for the chunked
 * upload. Sliced on CHARACTERS with a byte budget rather than on bytes, because
 * cutting a multi-byte character in half would corrupt it — and a council's
 * extract carries accented names, em dashes and the odd emoji in a description.
 */
export function chunkByBytes(text: string, maxBytes: number): string[] {
  const out: string[] = [];
  const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  const bytesOf = (s: string) => (encoder ? encoder.encode(s).length : s.length);
  let start = 0;
  while (start < text.length) {
    // Start from the optimistic character count and shrink until it fits. Most
    // council extracts are near-ASCII, so this converges immediately.
    let end = Math.min(text.length, start + maxBytes);
    while (end > start + 1 && bytesOf(text.slice(start, end)) > maxBytes) {
      end = start + Math.floor((end - start) * 0.9);
    }
    // Never split a surrogate pair.
    if (end < text.length) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    }
    out.push(text.slice(start, end));
    start = end;
  }
  return out.length ? out : [''];
}
