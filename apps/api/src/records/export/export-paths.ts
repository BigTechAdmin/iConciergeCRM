/* =============================================================================
 * export-paths.ts — TURNING A RECORD INTO A FOLDER AND A FILE NAME.
 *
 * The export's whole promise is that a records officer can open the destination
 * in Explorer and recognise their own filing:
 *
 *     files/Property/P100001/2019-08-14 s10.7 certificate.pdf
 *
 * Every piece of that comes from data a person typed. A document title is
 * free text an officer entered on a busy Tuesday, or — worse — text a RESIDENT
 * entered when they attached a photograph to a service request. So a title is
 * untrusted input that is about to become a path, which is the oldest hole
 * there is.
 *
 * WHAT IS BEING PREVENTED, EXACTLY
 * -----------------------------------------------------------------------------
 *   • Traversal. A title of `../../../etc/cron.d/x` must not escape, and neither
 *     must the Windows spelling `..\..\x`. Separators and dot segments are
 *     removed here, and export-destination.ts checks containment again after
 *     resolving — belt and braces, because a sanitiser is code and containment
 *     is a measurement.
 *   • WINDOWS RESERVED DEVICE NAMES. `CON`, `PRN`, `AUX`, `NUL`, `COM1..9`,
 *     `LPT1..9` are devices, not files, on every version of Windows — and they
 *     are reserved WITH AN EXTENSION TOO, so `CON.pdf` is the console. A council
 *     opening the export on Windows would get an unopenable or hanging entry,
 *     and a copy of the folder would fail mid-way with an error naming nothing
 *     useful. `CON` is exported as `CON_`.
 *   • TRAILING DOTS AND SPACES. Windows silently strips them when creating a
 *     file, so `Rates notice .pdf` and `Rates notice.pdf` become the same file —
 *     a silent overwrite that only happens on the council's machine and never on
 *     ours. Stripped here so the collision is resolved deliberately instead.
 *   • OVER-LONG PATHS. The classic Windows limit is 260 characters for a FULL
 *     path and long-path support is off by default on plenty of council SOEs.
 *     Segments are capped and the total is capped, and the cap is applied to the
 *     BYTES of the name, not its characters, because a name may be non-ASCII.
 *   • CONTROL CHARACTERS AND NUL, which are legal in a database column and not
 *     in a file name.
 *
 * WHAT IS DELIBERATELY *NOT* PREVENTED
 * -----------------------------------------------------------------------------
 * Non-ASCII is kept. A council's records contain names with accents and
 * apostrophes, and mangling `O'Brien` or `Ngā` into ASCII would make the export
 * less recognisable, not safer — the danger in a path is structure (separators,
 * dot segments, device names, length), not alphabet.
 * ===========================================================================*/

/** Reserved DOS device names. Reserved with any extension, and case-insensitive. */
const WINDOWS_RESERVED = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

/** How long one folder or file name may be, in BYTES. 96 leaves a deep-ish tree
 *  (files/<register>/<container>/<name>) inside a sane full-path budget while
 *  keeping a real title readable rather than truncated to a stub. */
export const MAX_SEGMENT_BYTES = 96;

/** How long the whole relative path may be, in bytes — `files/` included. The
 *  260-character Windows budget minus generous room for wherever a council
 *  copies the export to. */
export const MAX_RELATIVE_BYTES = 180;

/** Truncate to a byte budget without splitting a multi-byte character in half —
 *  half a character is not a character, and some tools refuse the file. */
function clampBytes(s: string, max: number): string {
  if (Buffer.byteLength(s, 'utf8') <= max) return s;
  let out = '';
  let used = 0;
  for (const ch of s) {                       // iterates by code point, not unit
    const n = Buffer.byteLength(ch, 'utf8');
    if (used + n > max) break;
    out += ch;
    used += n;
  }
  return out;
}

/**
 * One folder or file name, made safe. Never returns an empty string: a row whose
 * every naming field is blank still has to land somewhere, and a silent skip is
 * the outcome this whole feature exists to avoid.
 */
export function sanitiseSegment(raw: string | null | undefined, fallback = 'untitled'): string {
  let s = String(raw ?? '');
  // Separators and the characters Windows refuses outright. Replaced with a
  // space rather than deleted, so "Smith/Jones" reads as two words instead of
  // one invented one. A hyphen is deliberately NOT in this list: it is how a
  // date is written, and turning 2019-08-14 into "2019 08 14" would make every
  // name in the export worse to no purpose.
  s = s.replace(/[\\/:*?"<>|]+/g, ' ');
  // Control characters and NUL are legal in a text column and not in a file
  // name, so they go too.
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u001f\u007f]+/g, ' ');
  // A run of dots collapses to one. `..` inside a longer name cannot traverse
  // anything — the separators are already gone — but a name reading
  // "`.. .. .. etc cron.d pwned`" is a name somebody has to think about, and a
  // file name should not need thinking about.
  s = s.replace(/\.{2,}/g, '.');
  s = s.replace(/\s+/g, ' ').trim();
  // And a lone dot segment cannot survive as a name of its own.
  if (s === '.' || s === '..') s = '';
  // Trailing dots and spaces: Windows strips them when creating the file, so two
  // names that differ only there would collide there and not here.
  s = s.replace(/[. ]+$/g, '');
  s = clampBytes(s, MAX_SEGMENT_BYTES).replace(/[. ]+$/g, '').trim();
  if (!s) s = fallback;
  // Reserved with any extension: `CON`, `CON.pdf`, `con.tar.gz` are all the
  // console. The suffix is added rather than the name replaced, so the officer
  // can still see what the document was called.
  const stem = s.split('.')[0].toLowerCase();
  if (WINDOWS_RESERVED.has(stem)) s = `${s.slice(0, stem.length)}_${s.slice(stem.length)}`;
  return s;
}

/** The extension to give an exported file, WITHOUT the dot. Taken from the
 *  stored file name, because that is what the council uploaded; a name with no
 *  usable extension gets one from the mime type, and failing that `bin` — an
 *  extensionless file in an EDRMS ingest is a file nobody can open. */
export function extensionFor(fileName: string | null | undefined, mime: string | null | undefined): string {
  // THE BASENAME FIRST, and this is not tidiness. The stored file name is often
  // the document TITLE, which is free text — a title of `../../../etc/cron.d/pwned`
  // has its last dot inside `cron.d`, so a naive lastIndexOf('.') produced the
  // extension `.dpwned`. The file was contained and safe and it was also not a
  // PDF any more: it would not open on a council PC and the document importer
  // refused it on the way back in, which is how the round-trip test found it.
  const name = String(fileName ?? '').replace(/\\/g, '/').split('/').pop() || '';
  const dot = name.lastIndexOf('.');
  if (dot > 0 && dot < name.length - 1) {
    const ext = name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (ext && ext.length <= 8) return ext;
  }
  const m = String(mime ?? '').toLowerCase();
  const byMime: Record<string, string> = {
    'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/tiff': 'tif',
    'image/gif': 'gif', 'image/bmp': 'bmp', 'image/webp': 'webp', 'text/plain': 'txt', 'text/csv': 'csv',
    'application/msword': 'doc', 'application/rtf': 'rtf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.ms-excel': 'xls',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'message/rfc822': 'eml', 'application/vnd.ms-outlook': 'msg',
  };
  return byMime[m] || 'bin';
}

/**
 * The relative path for one document, as SEGMENTS (never a joined string — a
 * joined string is a thing somebody parses back apart with the wrong separator).
 *
 *     ['files', 'Property', 'P100001', '2019-08-14 s10.7 certificate.pdf']
 *
 * The container is what an EDRMS will use as its folder, so it leads the tree;
 * a record with no container at all goes under `_Unfiled`, named so it sorts to
 * the top and a records officer sees it first — those are the rows that need a
 * decision before the migration, not after.
 */
export function documentSegments(row: {
  registerCode?: string | null;
  externalContainer?: string | null;
  documentDate?: string | null;
  title?: string | null;
  fileName?: string | null;
  mimeType?: string | null;
}): string[] {
  const register = sanitiseSegment(row.registerCode, 'Unclassified');
  const container = sanitiseSegment(row.externalContainer, '_Unfiled');
  const date = String(row.documentDate ?? '').slice(0, 10);
  const datePart = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
  const ext = extensionFor(row.fileName, row.mimeType);
  // The title carries the date in front of it, so a container folder sorts in
  // date order in Explorer with no sorting decision by the person looking at it.
  const stem = sanitiseSegment([datePart, String(row.title ?? '').trim() || String(row.fileName ?? '').replace(/\.[^.]*$/, '')]
    .filter(Boolean).join(' '), datePart || 'document');
  // The extension is appended AFTER the segment was sanitised and clamped, so a
  // very long title cannot push the extension off the end of the name.
  let leaf = `${stem}.${ext}`;
  // And the whole relative path has its own budget: if the tree is deep and the
  // names are long, the LEAF is what gives way, because the folders are what a
  // person navigates by.
  const fixed = Buffer.byteLength(`files/${register}/${container}/`, 'utf8');
  const room = Math.max(12, MAX_RELATIVE_BYTES - fixed - ext.length - 1);
  if (Buffer.byteLength(leaf, 'utf8') > MAX_RELATIVE_BYTES - fixed) {
    leaf = `${clampBytes(stem, room).replace(/[. ]+$/g, '') || 'document'}.${ext}`;
  }
  return ['files', register, container, leaf];
}

/**
 * Make a relative path unique within one export, DETERMINISTICALLY.
 *
 * Two documents with the same title on the same day against the same property is
 * not an edge case — it is a council that scanned both sides of a letter. The
 * loser must not overwrite the winner (an export that silently loses documents
 * is worse than no export), and the answer must not depend on timing, so it is
 * the position in a stable ordering that decides: the first row processed keeps
 * the name, the second becomes `... (2)`, the third `... (3)`.
 *
 * `claimed` is compared CASE-INSENSITIVELY because Windows and macOS file
 * systems are: `Rates.pdf` and `rates.pdf` are one file there and two here, and
 * the one that lost would vanish on the council's own machine rather than ours.
 */
export function claimUniquePath(claimed: Set<string>, segments: string[]): string[] {
  const key = (segs: string[]) => segs.join('/').toLowerCase();
  if (!claimed.has(key(segments))) { claimed.add(key(segments)); return segments; }
  const leaf = segments[segments.length - 1];
  const dot = leaf.lastIndexOf('.');
  const stem = dot > 0 ? leaf.slice(0, dot) : leaf;
  const ext = dot > 0 ? leaf.slice(dot) : '';
  for (let n = 2; n < 10_000; n++) {
    const candidate = [...segments.slice(0, -1), `${stem} (${n})${ext}`];
    if (!claimed.has(key(candidate))) { claimed.add(key(candidate)); return candidate; }
  }
  // Ten thousand documents with one name against one container. Not reachable in
  // practice, and a thrown error is better than a silent overwrite.
  throw new Error(`Could not find a unique file name for ${segments.join('/')}`);
}
