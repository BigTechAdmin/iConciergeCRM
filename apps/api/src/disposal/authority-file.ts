/* =============================================================================
 * authority-file.ts — READING A LEGAL INSTRUMENT AS IT WAS PUBLISHED.
 *
 * NSW State Archives issue a retention and disposal authority as two exports,
 * and a council downloads them from the authority's own page:
 *
 *   THE SCHEDULE        the retention rules. What is kept, for how long, from
 *                       what event, and what happens at the end.
 *   THE CLASSIFICATION  the business classification scheme. The named, numbered
 *                       tree an officer actually files into, each entry pointing
 *                       at the schedule class that follows from it.
 *
 * Both come out of the records system as Excel "Unicode Text": UTF-16LE with a
 * byte-order mark, TAB separated, one physical line per row, with embedded line
 * breaks written as the literal two characters \ r rather than as real ones.
 *
 * ============ WHY THIS FILE EXISTS RATHER THAN A COLUMN MAPPING =============
 *
 * Every other dataset in this product is a council's own extract, and the
 * migration wizard's job there is to cope with the fact that no two councils
 * name a column the same way. An authority is the opposite: it is a LEGAL
 * INSTRUMENT with a fixed, published shape, and the columns are the same in
 * every one of the ten authorities a NSW council runs. There is nothing to map,
 * and offering a mapping screen would invite somebody to point "Retain Style" at
 * "Retention (years)" and turn "required as State archives" into "destroy after
 * one year".
 *
 * So the shape is asserted instead: a file whose columns are not the published
 * ones is REFUSED, and the refusal names what was expected and what arrived.
 *
 * ======================= THE TRANSCRIPTION RULES ============================
 *
 * This module transcribes. It does not interpret, correct, tidy or normalise
 * away. Every one of the following is a real property of the real files, was
 * verified across all 1,491 schedule rows and 1,472 classification rows, and is
 * handled here because getting it wrong is a wrong retention period:
 *
 *  1. TWO BOOLEAN DIALECTS. Eight files write True/False; FA450 and GA37 write
 *     TRUE/FALSE. They are compared case-insensitively, and an unrecognised word
 *     is an ERROR rather than a false. Reading `TRUE` as false would turn
 *     "required as State archives" into "destroy", which is the single worst bug
 *     available in this format.
 *
 *  2. MONTHS ARE REAL. Six classes are 1, 3 or 6 months, not whole years. A
 *     months value dropped is a destruction due immediately.
 *
 *  3. ZERO IS AN INSTRUCTION. 289 trigger legs carry a period of zero years and
 *     zero months — "destroy at the trigger date itself". That is not "no period
 *     recorded", and the two must never collapse into one another.
 *
 *  4. A CLASS MAY HAVE MORE THAN ONE TRIGGER, and 36 of them do. The authority's
 *     word is "whichever is the longer", and every row carries
 *     `Use Earliest Disposal Date = False` to say so. See migration 0218.
 *
 *  5. FAR-FUTURE END DATES ARE THE EXPORT'S "NO END" SENTINEL. 21110102,
 *     21110103, 21110109, 21110110, 21510109, 23110107 and their neighbours are
 *     not a considered opinion that an authority expires in the 22nd century;
 *     they are what the source system writes for "no end date". Anything at or
 *     past NO_END_SENTINEL_YEAR is read as no end, so a screen does not tell a
 *     records officer their authority lapses in 2111.
 *
 *  6. EMBEDDED LINE BREAKS AND TABS ARE ESCAPED, not quoted. The export writes
 *     them as the literal characters \ r \ n and \ t. Decoding those back is not
 *     interpretation — it is the inverse of the encoding the export applied, and
 *     leaving them would put "\r\n" on screen in the middle of the authority's
 *     own scope note.
 *
 * ============================ WHERE IT IS USED ==============================
 *
 * ONE parser, three callers, deliberately:
 *   • disposal.loaders.ts — a council uploading a fresh authority;
 *   • db/gen-authority-seed.js — generating the shipped seed from db/authorities;
 *   • db/authorityloadtest.js — asserting what the shipped seed contains.
 *
 * If the loader and the generator each had their own parser they would
 * eventually disagree, and the disagreement would be a retention period. So this
 * file has no Nest dependency and imports only the shared delimited-text parser,
 * which is what lets a plain `node` script in db/ require the compiled version.
 * ===========================================================================*/

import { parseDelimited } from '../migration/csv';

/* ---------------------------------------------------------------------------
 * 1. Bytes → text
 * ------------------------------------------------------------------------ */

/**
 * Decode an authority export whatever encoding it arrived in.
 *
 * A council downloads the authority and uploads it UNCHANGED, so UTF-16LE with
 * a BOM is the NORMAL case, not the exotic one — that is simply what Excel's
 * "Unicode Text (*.txt)" writes. The staged copies in db/authorities/ have been
 * converted to UTF-8, so both must work and must produce identical rows.
 *
 * UTF-16BE is handled too. It is not what Excel writes, but a file that has been
 * through a conversion tool sometimes is, and a BE file read as LE is not
 * garbled in a way anybody would notice quickly — every character comes out as a
 * CJK ideograph and the column count collapses to one, which reads as "this file
 * has no header row" and sends an operator looking in the wrong place.
 */
export function decodeAuthorityBytes(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.toString('utf16le').slice(1);
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return swap16(buf).toString('utf16le').slice(1);
  // No BOM, but every second byte is NUL: UTF-16LE written without one.
  if (looksLikeUtf16le(buf)) return buf.toString('utf16le');
  return stripLeadingBom(buf.toString('utf8'));
}

function swap16(buf: Buffer): Buffer {
  const out = Buffer.from(buf);
  for (let i = 0; i + 1 < out.length; i += 2) { const t = out[i]; out[i] = out[i + 1]; out[i + 1] = t; }
  return out;
}

function looksLikeUtf16le(buf: Buffer): boolean {
  const n = Math.min(buf.length, 512);
  if (n < 4 || n % 2) return false;
  let nulOdd = 0;
  for (let i = 1; i < n; i += 2) if (buf[i] === 0) nulOdd++;
  return nulOdd > n / 4;
}

/** U+FEFF at the front becomes part of the first header name, and then nothing
 *  matches the first column. Stripped here as well as in csv.ts because this
 *  path may be handed text that never went through that one. */
export function stripLeadingBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Repair text that was UTF-16 bytes decoded as if it were single-byte.
 *
 * This is the shape a UTF-16 authority arrives in through the MIGRATION WIZARD,
 * because the browser reads the chosen file as text and the upload endpoint
 * takes a JSON string, not bytes. What lands on the server is the real
 * characters with a NUL between every one of them — and a tab-separated file in
 * that state parses as ONE enormous column, so every row is reported as ragged
 * and not one field resolves.
 *
 * Detected rather than assumed: a real authority export contains no NUL at all,
 * so "more than a handful of NULs, most of them at odd offsets" is unambiguous.
 * A file that merely contains a stray NUL is left alone.
 */
export function repairUtf16Text(text: string): string {
  const probe = text.slice(0, 512);
  if (!probe.includes('\u0000')) return text;
  let nulOdd = 0, nulEven = 0;
  for (let i = 0; i < probe.length; i++) if (probe.charCodeAt(i) === 0) (i % 2 ? nulOdd++ : nulEven++);
  if (nulOdd + nulEven < probe.length / 4) return text;
  // Drop the NULs from whichever half carries them, then the leading BOM byte
  // pair that survived as U+00FF U+00FE.
  const keepEven = nulOdd >= nulEven;
  let out = '';
  for (let i = 0; i < text.length; i++) if ((i % 2 === 0) === keepEven) out += text[i];
  // The BOM's two bytes became two characters (U+00FF U+00FE); dropping every
  // second one leaves ONE of them at the front, which would otherwise become part
  // of the first column heading — and then nothing matches the Triggers column
  // and every class reads as a heading with no retention period at all.
  return stripLeadingBom(out.replace(/^[\u00ff\u00fe\ufeff]+/, ''));
}

/** Everything above, in the order a caller wants it, from either a Buffer (a
 *  file on disk) or a string (an upload). */
export function decodeAuthorityText(input: Buffer | string): string {
  return typeof input === 'string' ? repairUtf16Text(stripLeadingBom(input)) : decodeAuthorityBytes(input);
}

/* ---------------------------------------------------------------------------
 * 2. The two published column sets
 * ------------------------------------------------------------------------ */

/** The schedule export's columns, in the published order. */
export const SCHEDULE_COLUMNS = [
  'Triggers', 'Active date range', 'Schedule Number', 'Title', 'Notes', 'Source',
  'Agency Specific', 'Retain Style', 'Retain Jurisdictions',
  'Can Only Dispose Inactive records', 'Ignore Disposal Triggers with a blank Due Date',
  'Use Earliest Disposal Date', 'Parent Schedule', 'Unique Identifier',
] as const;

/**
 * The classification export's columns that carry meaning.
 *
 * The published file has 41 columns; 27 of them are the Home:/Owner:/Approver:
 * contact blocks the records system emits for every export and which are EMPTY
 * in all 1,472 rows of all eight schemes. They are not required, and a council
 * whose export omits them (or carries a different set of them) must still load.
 * So the check is on the columns that MEAN something, not on the column count.
 */
export const CLASSIFICATION_COLUMNS = [
  'Active date range', 'Name', 'Expanded Level Number', 'Retention Schedule',
  'Record Security', 'Sub classification Pattern', 'Record Pattern', 'Notes',
  'Approved', 'Parent classification', 'Record Class', 'Number', 'Unique Identifier',
] as const;

/** Which of the two an export is, judged by its columns rather than its name —
 *  a council renames a download, and `FA450 (1).txt` says nothing. */
export function detectAuthorityFileKind(headers: string[]): 'schedule' | 'classification' | null {
  const have = new Set(headers.map(normHeader));
  if (['Triggers', 'Schedule Number', 'Retain Style'].every((h) => have.has(normHeader(h)))) return 'schedule';
  if (['Name', 'Retention Schedule', 'Number'].every((h) => have.has(normHeader(h)))) return 'classification';
  return null;
}

const normHeader = (s: string) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * The sentence a refusal reads.
 *
 * Named separately because it is the message an operator acts on: which columns
 * were expected, which of them are missing, and what the file actually had. A
 * refusal that says only "unexpected columns" sends somebody to open the file in
 * Excel and compare 41 headings by eye.
 */
export function columnRefusal(kind: 'schedule' | 'classification', headers: string[]): string | null {
  const want = kind === 'schedule' ? SCHEDULE_COLUMNS : CLASSIFICATION_COLUMNS;
  const have = new Set(headers.map(normHeader));
  const missing = want.filter((w) => !have.has(normHeader(w)));
  if (!missing.length) return null;
  return `This does not look like a State Archives ${kind} export. `
    + `It is missing ${missing.length} required column(s): ${missing.join(', ')}. `
    + `The ${kind} export has these columns: ${want.join(', ')}. `
    + `The file supplied has: ${headers.filter(Boolean).slice(0, 20).join(', ')}${headers.length > 20 ? `, and ${headers.length - 20} more` : ''}. `
    + `Download the authority again from State Archives and upload it unchanged — an authority is a legal instrument and LGERP will not guess which of your columns is the retention period.`;
}

/* ---------------------------------------------------------------------------
 * 3. Value decoding
 * ------------------------------------------------------------------------ */

/**
 * The export's escaping, undone.
 *
 * The published files write an embedded line break as the two characters \ and
 * r followed by \ and n, a tab as \ and t, and (three times in GA28) a semicolon
 * inside a trigger's user-defined name as \ and ;. Left alone, the authority's
 * own scope note reads "...boundaries, \r\n\r\nSee General Retention..." on
 * screen. Undoing an encoding is not interpretation.
 */
export function unescapeExport(s: string): string {
  return String(s ?? '')
    .replace(/\\r\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\;/g, ';')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

/**
 * True/False, TRUE/FALSE — and NOTHING ELSE.
 *
 * Returns null for a word neither dialect uses, and every caller treats null as
 * an ERROR rather than as false. `toBoolean()` in csv.ts accepts Y/N/1/0/on/off
 * and reads an EMPTY cell as false, which is right for a council's own extract
 * and wrong here: an empty "Retain Style"-adjacent flag in a legal instrument is
 * a file we do not understand, not a false.
 */
export function authorityBool(raw: string): boolean | null {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'true') return true;
  if (v === 'false') return false;
  return null;
}

/**
 * Past this year, a date is the export's "no end" sentinel rather than a date.
 *
 * The files carry end dates of 21110102, 21110110, 21510109, 22101229, 23110107
 * and 24101225 — over a thousand rows of them, all on authorities issued in
 * 2024 and 2025. They are what the source records system writes when an entry
 * has no end date. Read literally they would make every screen say the authority
 * is current, which is true, and every export say it lapses in 2111, which is
 * noise a records officer would have to learn to ignore.
 */
export const NO_END_SENTINEL_YEAR = 2100;

/** `YYYYMMDD` → `YYYY-MM-DD`, or null for blank / unparseable / sentinel. */
export function authorityDate(raw: string, opts: { sentinelIsNull?: boolean } = {}): string | null {
  const v = String(raw ?? '').trim();
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (!m) return null;
  const [, y, mo, d] = m;
  const Y = Number(y);
  if (Y < 1800 || Number(mo) < 1 || Number(mo) > 12 || Number(d) < 1 || Number(d) > 31) return null;
  if (opts.sentinelIsNull && Y >= NO_END_SENTINEL_YEAR) return null;
  return `${y}-${mo}-${d}`;
}

/** `20250218|21110102` → { from: '2025-02-18', to: null }. */
export function parseActiveRange(raw: string): { from: string | null; to: string | null } {
  const parts = String(raw ?? '').split('|');
  return {
    from: authorityDate(parts[0] ?? ''),
    to: authorityDate(parts[1] ?? '', { sentinelIsNull: true }),
  };
}

/* ---------------------------------------------------------------------------
 * 4. Triggers
 * ------------------------------------------------------------------------ */

export type AuthorityTrigger = {
  /** 'destroy' or 'state_archive' — disposal.class_trigger.action. */
  action: 'destroy' | 'state_archive';
  years: number;
  months: number;
  /** The record date the period runs from, in the authority's own terms. */
  triggerField: string;
  /** The name of that date where the field is 'UserDefined'. */
  userDateName: string | null;
  rounding: string;
};

/** The export's two disposal words. Anything else is refused rather than guessed. */
const TRIGGER_ACTIONS: Record<string, 'destroy' | 'state_archive'> = {
  destroyed: 'destroy',
  archived: 'state_archive',
};

/**
 * `Destroyed;7;0;UserDefined;NoRounding;;Completed Date;` — and, pipe-separated,
 * up to three of them on one class.
 *
 * The eight semicolon components are, in order:
 *   0 action   1 years   2 months   3 field   4 rounding   5 (unused)
 *   6 user-defined date name   7 (unused, always empty)
 *
 * Components 5 and 7 are empty in all 1,087 trigger legs across the ten
 * authorities. They are still REQUIRED to be there: a leg with a different
 * number of components is a format we have not seen, and reading it positionally
 * anyway is how a rounding rule becomes a retention period.
 */
export function parseTriggers(raw: string): AuthorityTrigger[] {
  const cell = String(raw ?? '').trim();
  if (!cell) return [];
  return cell.split('|').filter((s) => s.trim() !== '').map((leg, i) => {
    const parts = leg.split(';');
    if (parts.length !== 8) {
      throw new Error(
        `Trigger ${i + 1} of this class is "${leg}", which has ${parts.length} parts rather than the 8 a State Archives export writes `
        + `(action;years;months;field;rounding;;name;). LGERP will not read a period out of a shape it does not recognise.`);
    }
    const action = TRIGGER_ACTIONS[parts[0].trim().toLowerCase()];
    if (!action) {
      throw new Error(
        `Trigger ${i + 1} of this class says "${parts[0]}". A State Archives export says Destroyed or Archived, and those mean opposite things — `
        + `one destroys the record and one keeps it for ever as a State archive.`);
    }
    const years = intPart(parts[1], 'years', i);
    const months = intPart(parts[2], 'months', i);
    const field = parts[3].trim();
    if (!field) throw new Error(`Trigger ${i + 1} of this class names no date to run from.`);
    const name = unescapeExport(parts[6] || '').trim();
    if (field === 'UserDefined' && !name) {
      throw new Error(`Trigger ${i + 1} of this class runs from a user-defined date but does not say which one.`);
    }
    return {
      action, years, months,
      triggerField: field,
      userDateName: field === 'UserDefined' ? name : (name || null),
      rounding: parts[4].trim() || 'NoRounding',
    };
  });
}

function intPart(raw: string, what: string, i: number): number {
  const v = String(raw ?? '').trim();
  if (!/^\d+$/.test(v)) {
    throw new Error(
      `Trigger ${i + 1} of this class gives "${raw}" as its ${what}. It must be a whole number — `
      + `zero is a real instruction here (destroy at the trigger date itself) and blank is not.`);
  }
  return Number(v);
}

/**
 * The name a records officer knows this trigger by: the authority's user-defined
 * date name where there is one, otherwise the system field.
 *
 * This is the value that lands in `disposal.class.trigger_code`, and it is the
 * SAME rule `disposal.sync_class_summary()` uses in migration 0218 — stated here
 * so the loader and the database cannot disagree about what a class's single
 * trigger is called.
 */
export const triggerCode = (t: AuthorityTrigger): string => t.userDateName || t.triggerField;

/* ---------------------------------------------------------------------------
 * 5. A schedule row → a disposal class
 * ------------------------------------------------------------------------ */

export type AuthorityClass = {
  authorityNumber: string;
  classNo: string;
  parentClassNo: string | null;
  title: string;
  description: string | null;
  /** The Triggers cell VERBATIM. See the note in scheduleRowToClass. */
  retentionNote: string | null;
  disposalAction: string;
  triggers: AuthorityTrigger[];
  isHeading: boolean;
  requiresReview: boolean;
  useEarliest: boolean;
  retainStyle: number | null;
  retainJurisdictions: string | null;
  agencySpecific: boolean | null;
  onlyDisposeInactive: boolean | null;
  ignoreBlankDueDate: boolean | null;
  sourcePublisher: string | null;
  activeFrom: string | null;
  activeTo: string | null;
  sourceIdentifier: string | null;
  /** The single-trigger summary, computed by the same rule as sync_class_summary. */
  summaryYears: number | null;
  summaryTrigger: string;
};

/**
 * `Retain Style` 1 means REQUIRED AS STATE ARCHIVES.
 *
 * 148 of the 1,491 rows carry it, and 148 trigger legs say `Archived` — the
 * counts agree exactly. The ROWS do not: three GA28 classes are Retain Style 1
 * with no trigger at all, and three others are Retain Style 0 with an `Archived`
 * trigger. So neither column may be derived from the other; both are stored, and
 * the disposal action is taken from the TRIGGER, which is the operative part.
 */
const RETAIN_STYLE_STATE_ARCHIVE = 1;

/**
 * A `.00` tail is the authority's own way of writing a structural node, a
 * function or an activity rather than a class of record: FA450-01.00, GA28-01.00.00.
 *
 * 425 rows are shaped that way and NOT ONE of them carries a trigger, which is
 * what makes this a fact about the file rather than a convention we imposed.
 *
 * It is NOT the heading rule, and it never was: FA404-01.01 and FA404-01.02 have
 * children without a `.00` tail, and FA404-01.01.00 has a `.00` tail and no
 * children at all. It is kept for the one thing it is good for, which is telling
 * a section title from a leaf entry when deciding `requires_review`.
 */
export const isStructuralNode = (classNo: string): boolean =>
  /(^|\.)00$/.test(String(classNo).split('-').slice(1).join('-'));

/* ---------------------------------------------------------------------------
 * "NO TRIGGER" IS NOT THE SAME AS "NOT A DISPOSAL CLASS". See migration 0223.
 *
 * A heading is an entry that HAS CHILDREN. That is a fact about the authority's
 * own tree; the old rule ("it carries no disposal trigger") was an inference
 * from what an entry does not compute, and it misfiled 17 ordinary leaf entries
 * of the ten published authorities as headings. Three of those are Retain Style
 * 1 (GA28-01.00.03, GA28-10.13.01, GA28-15.14.03, all "Required as State
 * archives"), and nothing can be sentenced to a heading, so records the
 * authority requires to be KEPT FOR EVER had nowhere to be sentenced and fell
 * through to whatever default their register carried.
 *
 * Whether a row has children cannot be seen from the row. It is a fact about the
 * whole file, so `parseAuthorityFile` works it out once and marks each row with
 * it, and `scheduleRowToClass` reads the mark. A SYMBOL rather than a column,
 * because the rows are handed to the caller as the published columns and a
 * seventeenth column appearing among them is the kind of thing that ends up in a
 * mapping screen.
 *
 * A row that arrives WITHOUT the mark, as it does from the migration wizard,
 * which maps its own cells and builds a row at a time, falls back to the `.00`
 * tail. That is not as good, and it is still safe in the only direction that
 * matters: the worst it does is call a leaf a heading, which makes a class
 * unselectable, never a record destroyable.
 * ------------------------------------------------------------------------- */
const HAS_CHILDREN = Symbol('lgerp: some other row of this file names this row as its parent');

/** Mark every schedule row with whether another row names it as its parent. */
function markChildren(rows: Array<Record<string, string>>): void {
  const parents = new Set<string>();
  for (const r of rows) {
    const p = String(r['Parent Schedule'] ?? '').trim().toUpperCase();
    if (p) parents.add(p);
  }
  for (const r of rows) {
    const no = String(r['Schedule Number'] ?? '').trim().toUpperCase();
    Object.defineProperty(r, HAS_CHILDREN, { value: !!no && parents.has(no), enumerable: false });
  }
}

/** The mark, or null where this row did not come from a whole file. */
function markedHasChildren(row: Record<string, string>): boolean | null {
  const v = (row as unknown as Record<symbol, unknown>)[HAS_CHILDREN];
  return typeof v === 'boolean' ? v : null;
}

/**
 * @param hasChildren Overrides the file-level mark. Only a caller that holds
 *   every row of the file may pass it, because getting it wrong here is what
 *   makes a class unsentenceable.
 */
export function scheduleRowToClass(row: Record<string, string>, hasChildren?: boolean): AuthorityClass {
  const classNo = String(row['Schedule Number'] ?? '').trim();
  if (!classNo) throw new Error('This row has no Schedule Number, which is how the authority identifies a class.');
  const dash = classNo.indexOf('-');
  if (dash <= 0) {
    throw new Error(
      `"${classNo}" is not a State Archives schedule number. They are written AUTHORITY-CLASS, e.g. FA450-01.02 or GA28-15.07.01, `
      + `and the authority is read from the part before the dash — there is no separate authority column to fall back on.`);
  }
  const authorityNumber = classNo.slice(0, dash).toUpperCase();

  const triggers = parseTriggers(row['Triggers'] ?? '');
  const isHeading = hasChildren ?? markedHasChildren(row) ?? isStructuralNode(classNo);
  /* A leaf entry that expresses its retention in prose rather than as a
   * computable period. 17 of the 1,491 published rows are one. */
  const noComputablePeriod = triggers.length === 0;

  // A class whose triggers disagree about the action is refused: "destroy it or
  // keep it for ever as a State archive" is not something to average, and no row
  // in the ten published authorities does it.
  const actions = new Set(triggers.map((t) => t.action));
  if (actions.size > 1) {
    throw new Error(
      `Class ${classNo} has triggers that disagree about what happens at the end of the period — `
      + `${[...actions].join(' and ')}. One destroys the record and one keeps it for ever; there is no answer between them.`);
  }

  const retainStyle = intOrNull(row['Retain Style']);
  /* WHAT THE SEVENTEEN BECOME, AND WHY BOTH ANSWERS ARE SAFE. Migration 0223
   * says it of the register; this says it of the file, and the two must agree.
   *   Retain Style 1  -> required_as_state_archive. Never destroyed, no due date
   *     to compute, and selectable, which is the entire point.
   *   anything else   -> retain_in_agency, and `requires_review` below. The
   *     authority's instruction for these is a sentence a person must read, not
   *     an arithmetic one.
   * Neither can be destroyed automatically: the correction only ever makes a
   * class selectable, never a record destroyable. */
  const disposalAction = isHeading ? 'retain_in_agency'
    : actions.has('state_archive') ? 'required_as_state_archive'
    : noComputablePeriod
      ? (retainStyle === RETAIN_STYLE_STATE_ARCHIVE ? 'required_as_state_archive' : 'retain_in_agency')
    : 'destroy';

  const range = parseActiveRange(row['Active date range'] ?? '');

  // The summary columns, by the SAME rule as disposal.sync_class_summary(): the
  // one trigger where there is one, and nothing where there are several. NULL
  // rather than "the first of them" is the point — see migration 0218.
  const summaryYears = triggers.length === 1
    ? triggers[0].years + Math.floor(triggers[0].months / 12)
    : null;
  // 'never' follows from carrying no trigger, not from being a heading: a leaf
  // entry with no computable period runs from no date either, and reading one as
  // 'multiple' would send disposal.due_on_multi looking for legs it does not have.
  const summaryTrigger = noComputablePeriod ? 'never'
    : triggers.length === 1 ? triggerCode(triggers[0])
    : 'multiple';

  return {
    authorityNumber,
    classNo,
    parentClassNo: (row['Parent Schedule'] ?? '').trim() || null,
    title: unescapeExport(row['Title'] ?? ''),
    description: unescapeExport(row['Notes'] ?? '') || null,
    /* THE AUTHORITY'S OWN WORDS FOR THE RETENTION, VERBATIM.
     *
     * `retention_note` is shown beside the sentence LGERP computes so a records
     * officer can see the two agree — which only works if it is a SEPARATE
     * witness. A note rendered from the same parsed triggers would agree with
     * the computed sentence by construction and prove nothing, so this is the
     * Triggers cell exactly as the export wrote it, checkable character for
     * character against the published spreadsheet. */
    retentionNote: (row['Triggers'] ?? '').trim() || null,
    disposalAction,
    triggers,
    isHeading,
    /* `requires_review` IS WHAT STOPS A CLASS EVER FALLING DUE ON ITS OWN. See
     * disposal.sentence_state. A leaf entry whose retention is prose gets it;
     * one that is Required as State archives does not need it, because that
     * action has no due date to compute in the first place.
     *
     * On a HEADING it is inert (nothing may be sentenced to one) and it is left
     * exactly as the load wrote it, which is what migration 0223 does to an
     * upgraded council's rows. A fresh install and an upgraded one have to agree
     * row for row, and this is one of the columns they would otherwise differ on
     * for FA404-01.01 and FA404-01.02. */
    requiresReview: isHeading
      ? !isStructuralNode(classNo)
      : noComputablePeriod && retainStyle !== RETAIN_STYLE_STATE_ARCHIVE,
    // False on every one of the 1,491 rows: the LATEST trigger governs
    // ("whichever is the longer"). Carried anyway because the format carries it
    // and an authority that means the earliest must not be read as the longest.
    useEarliest: requiredBool(row, 'Use Earliest Disposal Date', classNo),
    retainStyle,
    retainJurisdictions: (row['Retain Jurisdictions'] ?? '').trim() || null,
    agencySpecific: optionalBool(row, 'Agency Specific', classNo),
    onlyDisposeInactive: optionalBool(row, 'Can Only Dispose Inactive records', classNo),
    ignoreBlankDueDate: optionalBool(row, 'Ignore Disposal Triggers with a blank Due Date', classNo),
    sourcePublisher: (row['Source'] ?? '').trim() || null,
    activeFrom: range.from,
    activeTo: range.to,
    sourceIdentifier: (row['Unique Identifier'] ?? '').trim() || null,
    summaryYears,
    summaryTrigger,
  };
}

/** A cross-check worth stating: Retain Style 1 and an `Archived` trigger must
 *  agree in TOTAL across a whole authority set, even where they disagree row by
 *  row. Used by the loader's report and by the test. */
export const isStateArchiveStyle = (c: AuthorityClass): boolean => c.retainStyle === RETAIN_STYLE_STATE_ARCHIVE;
export const hasArchiveTrigger = (c: AuthorityClass): boolean => c.triggers.some((t) => t.action === 'state_archive');

function intOrNull(raw: string): number | null {
  const v = String(raw ?? '').trim();
  return /^-?\d+$/.test(v) ? Number(v) : null;
}

function requiredBool(row: Record<string, string>, col: string, classNo: string): boolean {
  const v = authorityBool(row[col] ?? '');
  if (v === null) {
    throw new Error(
      `Class ${classNo}: "${col}" is "${row[col]}", which is neither True nor False. `
      + `State Archives exports write these two ways — True/False and TRUE/FALSE — and LGERP accepts both, `
      + `but it will not read a word it does not know as False: on this column that would silently change what happens to the records.`);
  }
  return v;
}

function optionalBool(row: Record<string, string>, col: string, classNo: string): boolean | null {
  if (!(col in row) || String(row[col] ?? '').trim() === '') return null;
  return requiredBool(row, col, classNo);
}

/* ---------------------------------------------------------------------------
 * 6. A classification row → a classification entry
 * ------------------------------------------------------------------------ */

export type AuthorityClassification = {
  /** Derived from the schedule reference where there is one. May be null for the
   *  four entries that carry none; the caller supplies the file's authority. */
  authorityNumber: string | null;
  number: string;
  name: string;
  parentNumber: string | null;
  levelNumber: string | null;
  scheduleClassNo: string | null;
  notes: string | null;
  recordPattern: string | null;
  subPattern: string | null;
  approved: boolean;
  activeFrom: string | null;
  activeTo: string | null;
  sourceIdentifier: string | null;
};

export function classificationRowToRecord(row: Record<string, string>): AuthorityClassification {
  const number = String(row['Number'] ?? '').trim();
  if (!number) throw new Error('This row has no Number, which is what an officer quotes and what the scheme is keyed by.');
  const sched = String(row['Retention Schedule'] ?? '').trim() || null;
  const range = parseActiveRange(row['Active date range'] ?? '');
  const approved = authorityBool(row['Approved'] ?? '');
  if (approved === null && String(row['Approved'] ?? '').trim() !== '') {
    throw new Error(`Classification ${number}: "Approved" is "${row['Approved']}", which is neither True nor False.`);
  }
  return {
    // FA450-01.02 → FA450. Null where the entry carries no schedule reference at
    // all — four of the 1,472 do, and they are the two scheme roots of FA404 and
    // FA428 plus one child of each. Guessing an authority for them from the
    // number would be inventing a link the published scheme does not make.
    authorityNumber: sched && sched.includes('-') ? sched.slice(0, sched.indexOf('-')).toUpperCase() : null,
    number,
    name: unescapeExport(row['Name'] ?? ''),
    parentNumber: String(row['Parent classification'] ?? '').trim() || null,
    levelNumber: String(row['Expanded Level Number'] ?? '').trim() || null,
    scheduleClassNo: sched,
    notes: unescapeExport(row['Notes'] ?? '') || null,
    recordPattern: String(row['Record Pattern'] ?? '').trim() || null,
    subPattern: String(row['Sub classification Pattern'] ?? '').trim() || null,
    approved: approved !== false,
    activeFrom: range.from,
    activeTo: range.to,
    sourceIdentifier: String(row['Unique Identifier'] ?? '').trim() || null,
  };
}

/* ---------------------------------------------------------------------------
 * 7. A whole file
 * ------------------------------------------------------------------------ */

export type ParsedAuthorityFile = {
  kind: 'schedule' | 'classification';
  headers: string[];
  /** Rows keyed by the published column names, undecoded. */
  rows: Array<Record<string, string>>;
  /** Rows whose cell count differs from the header row, with the file line they
   *  are on. Surfaced rather than silently padded: a short row in a legal
   *  instrument is a row whose retention period has moved into another column,
   *  and an operator has to be told WHICH line to look at. */
  raggedRows: Array<{ line: number; cells: number }>;
};

/** The file line a parsed row came from. The header is line 1 and every row of a
 *  State Archives export is one physical line — embedded breaks are written as
 *  the literal characters \r\n, which is why they can be counted this simply. */
export const lineOfRow = (index: number): number => index + 2;

/**
 * Bytes or text in, rows out — with the column check applied.
 *
 * TAB is passed explicitly rather than sniffed. The sniff picks whichever
 * delimiter yields the most fields on the header line, and an authority's Notes
 * column is full of commas and semicolons; on a one-column malformed file it
 * would happily choose a comma and produce a header nobody recognises. The
 * published format is tab-separated, so say so.
 */
export function parseAuthorityFile(input: Buffer | string): ParsedAuthorityFile {
  const text = decodeAuthorityText(input);
  if (!text.trim()) throw new Error('That file is empty.');
  const parsed = parseDelimited(text, '\t');
  const kind = detectAuthorityFileKind(parsed.headers);
  if (!kind) {
    throw new Error(
      `That file is not a State Archives authority export. A SCHEDULE export begins with the columns ${SCHEDULE_COLUMNS.slice(0, 4).join(', ')}…; `
      + `a CLASSIFICATION export carries ${CLASSIFICATION_COLUMNS.slice(0, 4).join(', ')}…. `
      + `This file's columns are: ${parsed.headers.filter(Boolean).slice(0, 15).join(', ') || '(none — it has no header row)'}.`);
  }
  const refusal = columnRefusal(kind, parsed.headers);
  if (refusal) throw new Error(refusal);

  const rows = parsed.rows.map((cells) => {
    const o: Record<string, string> = {};
    parsed.headers.forEach((h, i) => { o[h] = cells[i] ?? ''; });
    return o;
  });
  // WHICH ROWS ARE HEADINGS IS A FACT ABOUT THE WHOLE FILE, so it is settled
  // here, once, while every row is in hand. See HAS_CHILDREN above for what goes
  // wrong when it is inferred one row at a time.
  if (kind === 'schedule') markChildren(rows);
  return {
    kind, headers: parsed.headers, rows,
    // `row` from the CSV parser counts data rows; the operator is looking at a
    // file whose first line is the header.
    raggedRows: (parsed.raggedRows ?? []).map((r) => ({ line: lineOfRow(r.row - 1), cells: r.cells })),
  };
}

/* ---------------------------------------------------------------------------
 * 7b. THE TWO REFUSALS THAT ARE DECISIONS ABOUT THE WHOLE FILE
 *
 * Neither can be seen one row at a time, and neither may be discovered halfway
 * through writing a legal instrument. They are here rather than in either
 * loader because BOTH doors onto a load — the migration wizard and the
 * Disposal Authorities screen — have to refuse the same files for the same
 * reasons and say so in the same words.
 * ------------------------------------------------------------------------- */

/**
 * A published authority does not contain the same class twice, and does not
 * contain two authorities.
 *
 * A duplicate would load quietly, with the second row silently overwriting the
 * first and the survivor decided by row order. A file carrying two authorities
 * would load half of each and mark BOTH fully loaded — which is what unblocks
 * disposal.
 */
export function scheduleFileRefusal(rows: Array<{ line: number; classNo: string }>): string | null {
  const seen = new Map<string, number[]>();
  for (const r of rows) {
    const no = String(r.classNo ?? '').trim().toUpperCase();
    if (!no) continue;
    const at = seen.get(no) ?? [];
    at.push(r.line);
    seen.set(no, at);
  }
  const dupes = [...seen.entries()].filter(([, l]) => l.length > 1);
  if (dupes.length) {
    return `This export names the same schedule class more than once: `
      + `${dupes.slice(0, 8).map(([k, l]) => `${k} (rows ${l.join(', ')})`).join('; ')}`
      + `${dupes.length > 8 ? ` and ${dupes.length - 8} more` : ''}. `
      + `A published authority does not contain a class twice, so this file has been edited or two authorities have been pasted together. `
      + `Download it again from State Archives and upload it unchanged.`;
  }
  const authorities = new Set([...seen.keys()].map((k) => k.split('-')[0]).filter(Boolean));
  if (authorities.size > 1) {
    return `This file contains classes from ${authorities.size} different authorities (${[...authorities].sort().join(', ')}). `
      + `State Archives publish one export per authority, and loading them together would mark every one of them fully loaded `
      + `while each held only part of its class list — which is what unblocks disposal. Load one authority at a time.`;
  }
  if (!authorities.size) {
    return 'Not one row of this file has a schedule number, so there is nothing to load and no authority to load it under.';
  }
  return null;
}

/** Two entries with one number means an officer filing there would get whichever
 *  the database returned first — and so would the sentence that follows from it. */
export function classificationFileRefusal(rows: Array<{ line: number; number: string }>): string | null {
  const seen = new Map<string, number[]>();
  for (const r of rows) {
    const n = String(r.number ?? '').trim().toUpperCase();
    if (!n) continue;
    const at = seen.get(n) ?? [];
    at.push(r.line);
    seen.set(n, at);
  }
  const dupes = [...seen.entries()].filter(([, l]) => l.length > 1);
  if (!dupes.length) return null;
  return `This scheme names the same classification number more than once: `
    + `${dupes.slice(0, 8).map(([k, l]) => `${k} (rows ${l.join(', ')})`).join('; ')}`
    + `${dupes.length > 8 ? ` and ${dupes.length - 8} more` : ''}. `
    + `Two entries with one number means an officer filing there would get whichever the database returned first, and so would the sentence that follows from it.`;
}

/* ---------------------------------------------------------------------------
 * 8. The whole shipped set
 * ------------------------------------------------------------------------ */

/**
 * The ten authorities LGERP ships, and the file each half comes from.
 *
 * GDA8 and GDA17 have a schedule and NO classification file: State Archives did
 * not publish one for either, and the absence is recorded here rather than left
 * to be discovered as a missing file. A council that obtains one loads it
 * through the ordinary loader.
 *
 * The `number` is taken from the class numbers INSIDE each file, not from the
 * file name: GDA_8_Schedule.txt contains classes numbered GDA08-00.00.00, so the
 * authority is GDA08. Naming it GDA8 because the file is called that would make
 * every class fail to resolve against its own authority.
 */
export const SHIPPED_AUTHORITIES: Array<{
  number: string; title: string; kind: 'functional' | 'general';
  scheduleFile: string; classificationFile: string | null; expectedClasses: number;
}> = [
  { number: 'FA450', title: 'Functional Retention and Disposal Authority — Local Government',
    kind: 'functional', scheduleFile: 'FA450_Schedules.txt', classificationFile: 'FA_450_Classification.txt', expectedClasses: 122 },
  { number: 'GA28', title: 'General Retention and Disposal Authority — Administrative Records',
    kind: 'general', scheduleFile: 'GA_28_Schedule.txt', classificationFile: 'GA_28_Classification.txt', expectedClasses: 1016 },
  { number: 'FA367', title: 'Functional Retention and Disposal Authority — Water Supply and Wastewater Management',
    kind: 'functional', scheduleFile: 'FA_367_Schedule.txt', classificationFile: 'FA_367_Classification.txt', expectedClasses: 95 },
  { number: 'GA37', title: 'General Retention and Disposal Authority — Retailing of Energy and Associated Products and Services',
    kind: 'general', scheduleFile: 'GA_37_Schedule.txt', classificationFile: 'GA_37_Classification.txt', expectedClasses: 82 },
  { number: 'GA40', title: 'General Retention and Disposal Authority — Provision of Energy Transmission and Distribution Services',
    kind: 'general', scheduleFile: 'GA_40_Schedule.txt', classificationFile: 'GA_40_Classification.txt', expectedClasses: 72 },
  { number: 'FA402', title: 'Functional Retention and Disposal Authority — Cultural, Recreational and Sporting Institutions',
    kind: 'functional', scheduleFile: 'FA_402_Schedule.txt', classificationFile: 'FA_402_Classification.txt', expectedClasses: 60 },
  { number: 'FA404', title: 'Functional Retention and Disposal Authority — Provision and Regulation of Childcare Services',
    kind: 'functional', scheduleFile: 'FA_404_Schedule.txt', classificationFile: 'FA_404_Classification.txt', expectedClasses: 15 },
  { number: 'GDA08', title: 'General Disposal Authority — Imaged Records (GDA8)',
    kind: 'general', scheduleFile: 'GDA_8_Schedule.txt', classificationFile: null, expectedClasses: 13 },
  { number: 'FA428', title: 'Functional Retention and Disposal Authority — Cemeteries and Crematoria Operations',
    kind: 'functional', scheduleFile: 'FA_428_Schedule.txt', classificationFile: 'FA_428_Classification.txt', expectedClasses: 11 },
  { number: 'GDA17', title: 'General Disposal Authority — Patient/Client Records (GDA17)',
    kind: 'general', scheduleFile: 'GDA_17_Schedule.txt', classificationFile: null, expectedClasses: 5 },
];

/** 1,491 classes across the ten. Stated once so the generator, the seed and the
 *  test all quote the same number and a silent drop cannot pass unnoticed. */
export const SHIPPED_CLASS_TOTAL = SHIPPED_AUTHORITIES.reduce((n, a) => n + a.expectedClasses, 0);
