/* =============================================================================
 * csv-encoding.mjs — WHAT CHARACTER SET A COUNCIL'S EXPORT IS ACTUALLY IN.
 *
 * ============================== WHY THIS EXISTS ==============================
 *
 * Every screen in this product that opens a CSV used to call `file.text()` or
 * `FileReader.readAsText()`. Both decode as UTF-8, unconditionally and silently.
 *
 * Almost no council export is UTF-8. Authority, Civica, TechnologyOne, Pathway
 * and twenty years of Access databases and Excel "Save as CSV" on an Australian
 * Windows desktop all write **Windows-1252**, a single-byte codepage. When that
 * is decoded as UTF-8 every byte above 0x7F is invalid, and the decoder does not
 * complain — it substitutes U+FFFD. So:
 *
 *     Smith’s Farm, Café      becomes     Smith<?>s Farm, Caf<?>
 *     Ó Briain                becomes     <?> Briain
 *     Ratepayer – final notice            Ratepayer <?> final notice
 *
 * and the council's names, addresses, document titles and filing categories come
 * across corrupted, permanently, with nothing on any screen saying so. It is
 * found months later by the ratepayer whose name is wrong on their notice.
 *
 * This is a migration, so it happens once and it is not re-run.
 *
 * ============================== THE DECISION =================================
 *
 * In order, and every step is a fact rather than a guess except the last:
 *
 *   1. A UTF-8 BOM (EF BB BF) — Excel's "CSV UTF-8" writes one. Say UTF-8.
 *   2. A UTF-16 BOM (FF FE / FE FF) — Excel's "Unicode Text (*.txt)" writes one,
 *      and councils do send those. Decode accordingly.
 *   3. Otherwise decode as UTF-8 **strictly**. Valid UTF-8 is overwhelmingly
 *      unlikely to be anything else: multi-byte UTF-8 sequences are a narrow
 *      shape and arbitrary Windows-1252 text does not accidentally form them.
 *   4. If strict UTF-8 throws, the file is not UTF-8. Decode it as Windows-1252,
 *      which is the codepage this product's users actually have. (Latin-1 is a
 *      subset of it for everything a council types, so this covers both.)
 *
 * The answer is returned beside the text so a screen can SAY what it decided.
 * A silent guess is how you end up arguing about it afterwards.
 *
 * Plain .mjs rather than .ts, with no imports, so the release gate can load this
 * exact module and test the decision table against real byte sequences — see
 * db/encodingtest.js. A rule about character sets that is only ever exercised by
 * a person opening a file is a rule nobody is watching.
 * ===========================================================================*/

/** What `decodeCsvBytes` concluded, for the screen to report. */
export const ENCODING_LABEL = {
  'utf-8': 'UTF-8',
  'utf-8-bom': 'UTF-8 (with byte-order mark)',
  'utf-16le': 'UTF-16, little-endian',
  'utf-16be': 'UTF-16, big-endian',
  'windows-1252': 'Windows-1252 (Western European)',
};

const startsWith = (bytes, ...sig) => sig.every((b, i) => bytes[i] === b);

/**
 * Decode a CSV file's bytes to text, choosing the character set rather than
 * assuming one.
 *
 * @param {ArrayBuffer|Uint8Array} input the file's raw bytes
 * @returns {{ text: string, encoding: string, label: string, guessed: boolean }}
 *   `guessed` is true only in the Windows-1252 case, which is the one decision
 *   here that is an inference rather than a signature.
 */
export function decodeCsvBytes(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const answer = (encoding, text, guessed = false) => ({
    encoding, text, label: ENCODING_LABEL[encoding] || encoding, guessed,
  });

  if (startsWith(bytes, 0xef, 0xbb, 0xbf)) {
    // The BOM itself is left on: csv.ts strips it, and stripping it in two
    // places is how one of them stops being true.
    return answer('utf-8-bom', new TextDecoder('utf-8').decode(bytes));
  }
  if (startsWith(bytes, 0xff, 0xfe)) return answer('utf-16le', new TextDecoder('utf-16le').decode(bytes.subarray(2)));
  if (startsWith(bytes, 0xfe, 0xff)) return answer('utf-16be', new TextDecoder('utf-16be').decode(bytes.subarray(2)));

  try {
    return answer('utf-8', new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return answer('windows-1252', new TextDecoder('windows-1252').decode(bytes), true);
  }
}

/**
 * Read a File (or Blob) the way every import screen in this product should.
 * One function, so there is one answer to "what character set was that".
 *
 * @param {Blob} file
 * @returns {Promise<{ text: string, encoding: string, label: string, guessed: boolean }>}
 */
export async function readCsvFile(file) {
  return decodeCsvBytes(await file.arrayBuffer());
}

/** One sentence for the screen, or null when there is nothing worth saying. */
export function encodingNotice(result) {
  if (!result || !result.guessed) return null;
  return `This file is not UTF-8, so it was read as ${result.label}. `
    + 'That is what Excel and most council systems write. Check that names with accents or apostrophes look right before you load it.';
}
