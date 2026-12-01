import { csvCell } from '../migration/csv';

/* =============================================================================
 * drop-sidecar.ts — WHAT IS WRITTEN BESIDE THE DOCUMENT.
 *
 * -----------------------------------------------------------------------------
 * A DOCUMENT WITH NO METADATA IS A FILE, AND AN EDRMS THAT INGESTS ONE INVENTS
 * THE METADATA FROM THE FILENAME
 * -----------------------------------------------------------------------------
 * Migration 0238 makes that structural (`edrms_drop_has_metadata_chk`: there is
 * no configuration of this adapter with neither a sidecar nor a manifest). This
 * file is the other half of it: everything an ingestion needs to file the
 * document as a RECORD, written in the dialect the ingestion reads.
 *
 * It is pure. No filesystem, no database, no Nest — given a record and a profile
 * it returns text, which is what lets the whole shape be asserted in a test
 * without a drop folder, an EDRMS or a council.
 *
 * -----------------------------------------------------------------------------
 * WHAT IS DELIBERATELY NOT IN HERE: ANY WAY BACK INTO LGERP
 * -----------------------------------------------------------------------------
 * No download URL, no record id, no host name, no API path. A sidecar is a file
 * that lands in a council's records system and is read for the next twenty years
 * by people and tools that have nothing to do with this product, and a link back
 * into LGERP would be a link that stops working the day the server is renamed —
 * or, worse, one that still works and hands a reader the authenticated route to a
 * document whose custody has since passed to the EDRMS. The `capture_token` is
 * the only LGERP-side identifier that crosses, and it exists so a RETURN FILE can
 * be matched, not so anything can be fetched.
 *
 * -----------------------------------------------------------------------------
 * FIELD NAMES ARE A TABLE, NOT A BRANCH
 * -----------------------------------------------------------------------------
 * Every ingestion spells these differently, and a fifth profile must be one entry
 * in FIELD_NAMES rather than a fifth arm in three functions. See the note on each
 * profile for how sure we actually are of its names, which varies and is said out
 * loud: a wrong field name that looks official is worse than a generic one a
 * consultant remaps, because the generic one gets remapped and the official-
 * looking one gets believed.
 * ===========================================================================*/

/** The ingestion profiles migration 0238's `edrms_drop_profile_chk` allows. */
export type DropProfile = 'generic' | 'content_manager' | 'objective' | 'technologyone';

/**
 * ONE DOCUMENT, AS THE EDRMS WILL HOLD IT.
 *
 * Everything here is either a fact about the bytes or something a person or a
 * mapping decided. Nothing is derived at write time from configuration that could
 * since have changed — the writer reads these off the document's own description,
 * for the same reason the export does (records-export.service.ts: "an index that
 * disagrees with the document's own description is two answers to one question").
 */
export type CaptureRecord = {
  /** LGERP's own identifier for this capture, and the only thing in here that
   *  points back at us. Carried in the filename, the sidecar and the manifest so
   *  a return file can be matched after an ingestion has renamed everything. */
  token: string;
  /** Where the document is, RELATIVE TO THE DROP ROOT, with forward slashes. Never
   *  absolute: migration 0238 says why — this is read on a screen and exported in
   *  a CSV, and the internal layout of the council's file share is not the records
   *  officer's to hold. */
  documentPath: string;

  title: string;
  /** The date ON the document, ISO, not the date it was uploaded. */
  documentDate: string | null;
  /** The person or external party the document came FROM. Not the uploader. */
  author: string | null;

  register: string | null;
  documentType: string | null;
  /** What the council's EDRMS calls this kind of record ("Correspondence",
   *  "Development Application File"). Empty where the council has not said, which
   *  is a different statement from any particular type and stays different. */
  edrmsRecordType: string | null;
  recordClass: string | null;
  disposalClass: string | null;
  /**
   * The retention, as one sentence a records officer can check against the
   * published authority: "Destroy 7 years after the property is sold". Built by
   * disposal.vocabulary.ts's `retentionPhrase`, which is the same sentence the
   * disposal screens show — two renderings of a retention period is how two parts
   * of a council end up believing different destruction dates.
   */
  retentionStatement: string | null;
  /** What the retention period runs FROM, in the authority's own noun. */
  disposalTrigger: string | null;

  /** Where the EDRMS files it. */
  container: string | null;
  /**
   * The council's own reference for the business record this document hangs off —
   * a property number, an assessment number, a service request reference.
   *
   * The same value as `container` today, because migration 0214 made the business
   * reference the container. They are two fields anyway: the container is an
   * instruction to the EDRMS about where to put this, and the business reference
   * is a fact about what it belongs to, and a council that later files by year or
   * by function separates them without the sidecar changing shape.
   */
  businessReference: string | null;

  /** What the council's EDRMS calls the access this marking implies — from
   *  `access_control_map`. Rule 3: never guessed, never defaulted. */
  accessControl: string | null;
  /** LGERP's own marking, carried beside it so the mapping can be checked. */
  securityMarking: string | null;

  fileName: string | null;
  mimeType: string | null;
  /** Of the PLAINTEXT bytes that were written, computed from what landed on the
   *  disk rather than from what the register expected. */
  checksumSha256: string;
  byteSize: number;

  sourceSystem: string | null;
  sourceReference: string | null;
};

/** Everything the sidecar needs that is not about the document itself. */
export type SidecarConfig = {
  profile: DropProfile;
  council?: string | null;
  /** The LGERP build that wrote it. On the sidecar because "which build wrote
   *  this" is the first question asked about a file that arrived in an
   *  unexpected shape, and the file has to be able to answer it alone. */
  build?: string | null;
};

/* ---------------------------------------------------------------------------
 * 1. The field names
 * ------------------------------------------------------------------------- */

/** The fields, in the order they appear in a manifest and a sidecar. The path
 *  leads, because every bulk loader on the market needs to be told which column
 *  is the document before it can be told anything else. */
export type CaptureField = keyof typeof GENERIC_FIELD_NAMES;

/**
 * THE GENERIC NAMES, WHICH ARE THE EXPORT'S NAMES.
 *
 * Deliberately the same headings as `INDEX_COLUMNS` in
 * records/export/records-export.service.ts wherever the two carry the same fact.
 * A council that has already had a consultant map the export's index.csv into
 * their loader has done this work once; a second set of headings for the same
 * columns would make them do it twice and would make the two files look like they
 * describe different things.
 */
export const GENERIC_FIELD_NAMES = {
  documentPath: 'File Path',
  token: 'LGERP Token',
  title: 'Document Title',
  documentDate: 'Document Date',
  author: 'Author',
  register: 'Register',
  documentType: 'Document Type',
  edrmsRecordType: 'EDRMS Record Type',
  recordClass: 'Record Class',
  disposalClass: 'Disposal Class',
  retentionStatement: 'Retention',
  disposalTrigger: 'Disposal Trigger',
  container: 'External Container',
  businessReference: 'Business Reference',
  accessControl: 'Access Control',
  securityMarking: 'Security Marking',
  fileName: 'File Name',
  mimeType: 'Mime Type',
  checksumSha256: 'Checksum SHA-256',
  byteSize: 'Byte Size',
  sourceSystem: 'Source System',
  sourceReference: 'Source Reference',
} as const;

export const CAPTURE_FIELDS = Object.keys(GENERIC_FIELD_NAMES) as CaptureField[];

/**
 * ONE ENTRY PER PROFILE. A fifth ingestion is one entry here and nothing else.
 *
 * `overrides` is what this profile calls a field INSTEAD of the generic name;
 * anything not listed keeps the generic name. `note` says how much of the naming
 * we actually know, and is shown on the configuration screen — EDRMS.md's own
 * position is that we do not over-claim about products we have not run, and a
 * profile that silently used invented vendor names would be exactly that claim
 * made where nobody can see it.
 */
export const FIELD_NAMES: Record<DropProfile, { note: string; overrides: Partial<Record<CaptureField, string>> }> = {
  generic: {
    note:
      'Neutral headings, the same ones the records export writes in index.csv. Every ingestion on the market accepts a delimited '
      + 'index plus files on disk; your records consultant maps these names to your system\'s properties once.',
    overrides: {},
  },
  content_manager: {
    /* THE FIVE NAMES EDRMS.md ALREADY COMMITS TO, AND NOT ONE MORE.
     *
     * EDRMS.md's "Loading it into an EDRMS" section states the DataPort mapping
     * this product stands behind: the file path to the document, Title to the
     * record title, Date Created — NOT Date Registered, which is the entire point
     * of carrying the document's own date — Classification, Retention Schedule and
     * Container. Those are here.
     *
     * Everything else keeps its generic name ON PURPOSE. We have not run DataPort
     * (EDRMS.md says so in as many words), and a plausible-looking vendor property
     * name is worse than a generic one: a consultant remaps 'Business Reference'
     * because it obviously needs remapping, and accepts 'Client Reference' because
     * it looks like it came from the manual. */
    note:
      'Content Manager (OpenText / TRIM) via DataPort. The document path, Title, Date Created, Classification, Retention Schedule and '
      + 'Container use Content Manager\'s own property names; the remaining columns keep neutral names for your consultant to map in the '
      + 'DataPort configuration. LGERP has not been run against DataPort and does not pretend otherwise.',
    overrides: {
      title: 'Title',
      documentDate: 'Date Created',
      recordClass: 'Classification',
      disposalClass: 'Retention Schedule',
      container: 'Container',
    },
  },
  objective: {
    /* NO OVERRIDES, AND THAT IS A DECISION RATHER THAN AN OMISSION.
     *
     * Same reasoning as attachment-columns.ts's `notARecord`: silence must not
     * mean "nobody got to it". We do not have Objective to test against, so every
     * field keeps the neutral name and the note says why — the profile still
     * changes the sidecar format, the manifest dialect and the completion marker,
     * which is the part of an ingestion's shape we CAN be sure about. */
    note:
      'Objective. The sidecar and manifest shape is set for Objective\'s ingestion; the column names are neutral because LGERP has not '
      + 'been run against Objective and will not invent property names that look official. Map them once in your ingestion configuration.',
    overrides: {},
  },
  technologyone: {
    note:
      'TechnologyOne ECM. The sidecar and manifest shape is set for its ingestion; the column names are neutral because LGERP has not '
      + 'been run against TechnologyOne ECM and will not invent property names that look official. Map them once in your ingestion '
      + 'configuration.',
    overrides: {},
  },
};

/** What this profile calls one field. */
export function fieldName(profile: DropProfile, field: CaptureField): string {
  const p = FIELD_NAMES[profile] ?? FIELD_NAMES.generic;
  return p.overrides[field] ?? GENERIC_FIELD_NAMES[field];
}

/* ---------------------------------------------------------------------------
 * 2. Values
 * ------------------------------------------------------------------------- */

/**
 * One field's value as text, or null where there is nothing to say.
 *
 * NULL AND EMPTY STRING ARE NOT THE SAME THING and are not collapsed. 0234's
 * header makes the point about `edrms_record_type` and it holds for every column
 * here: "nobody has told us what this is called" and "it is called Correspondence"
 * are different statements. The JSON and XML sidecars OMIT a null field for that
 * reason; a manifest is a grid and has to leave the cell empty, which is the one
 * place the distinction is genuinely lost and is why the sidecar exists.
 */
function valueOf(rec: CaptureRecord, field: CaptureField): string | null {
  const raw = (rec as Record<string, unknown>)[field];
  if (raw == null) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? String(raw) : null;
  const s = String(raw).trim();
  return s === '' ? null : s;
}

/* ---------------------------------------------------------------------------
 * 3. JSON
 * ------------------------------------------------------------------------- */

/**
 * The sidecar as JSON: a flat object of field name to value, plus a small
 * envelope saying what wrote it.
 *
 * Flat on purpose. An ingestion's field mapping is a list of names, and a nested
 * shape would make every council's configuration contain a path expression —
 * which is a small language, evaluated by the thing that decides where a
 * council's documents go, for no benefit at all.
 */
export function sidecarJson(rec: CaptureRecord, cfg: SidecarConfig): string {
  const fields: Record<string, string> = {};
  for (const f of CAPTURE_FIELDS) {
    const v = valueOf(rec, f);
    if (v !== null) fields[fieldName(cfg.profile, f)] = v;
  }
  return JSON.stringify({
    lgerpDrop: 1,
    profile: cfg.profile,
    council: cfg.council ?? null,
    build: cfg.build ?? null,
    writtenAt: new Date().toISOString(),
    /* Repeated outside `fields` as well as inside it. `fields` is remapped by
     * whoever configures the ingestion and may end up under any name at all; the
     * return matcher needs one place the token is always spelled the same. */
    captureToken: rec.token,
    fields,
  }, null, 2);
}

/* ---------------------------------------------------------------------------
 * 4. XML
 * ------------------------------------------------------------------------- */

/**
 * XML escaping, by hand, because there is no XML library here and adding one is
 * not available — this product installs from a zip onto a council PC that may
 * have no internet, and every dependency is a thing that has to be there.
 *
 * All five predefined entities, including `'` and `"`: attributes are not used
 * below, but an escaper that is only correct for text content is one edit away
 * from being used in an attribute and silently producing malformed XML.
 *
 * Control characters are STRIPPED rather than escaped. XML 1.0 has no way to
 * represent most of them — `&#x1;` is not well-formed — so a document title that
 * picked up a stray control character from a legacy extract would otherwise
 * produce a sidecar the council's parser rejects, which fails the document at the
 * ingestion rather than here. Tab, carriage return and line feed are legal and
 * are kept.
 */
export function escapeXml(value: string): string {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * A field name as an XML element name, derived MECHANICALLY from the profile's
 * name rather than stored a second time.
 *
 * 'Date Created' is a legal column heading and not a legal element name, so one
 * of the two spellings has to be derived from the other — and deriving the
 * element from the heading means a profile is still ONE entry in FIELD_NAMES. Two
 * stored spellings of one field is two things to keep in step, and the one that
 * drifts is always the one nobody looks at.
 */
export function xmlElementName(name: string): string {
  const cleaned = String(name ?? '').replace(/[^A-Za-z0-9]+/g, ' ').trim()
    .split(' ')
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : ''))
    .join('');
  // An element name may not begin with a digit, and a field named only in digits
  // would otherwise produce XML nothing can parse.
  return /^[A-Za-z_]/.test(cleaned) ? cleaned : `F${cleaned || 'ield'}`;
}

export function sidecarXml(rec: CaptureRecord, cfg: SidecarConfig): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    // A neutral root element. A vendor-specific root is exactly the kind of
    // authoritative-looking guess FIELD_NAMES refuses to make — see the profile
    // notes there.
    '<Record>',
    `  <CaptureToken>${escapeXml(rec.token)}</CaptureToken>`,
  ];
  for (const f of CAPTURE_FIELDS) {
    const v = valueOf(rec, f);
    if (v === null) continue;                    // see valueOf: absent is not empty
    const el = xmlElementName(fieldName(cfg.profile, f));
    lines.push(`  <${el}>${escapeXml(v)}</${el}>`);
  }
  lines.push(`  <WrittenBy>LGERP${cfg.build ? ' ' + escapeXml(cfg.build) : ''}</WrittenBy>`);
  lines.push('</Record>');
  return lines.join('\n') + '\n';
}

/* ---------------------------------------------------------------------------
 * 5. The batch manifest
 * ------------------------------------------------------------------------- */

/** The manifest of one batch: the header the profile spells, and one row per
 *  document, in the same field order as the sidecars beside them. */
export function manifestRows(recs: CaptureRecord[], cfg: SidecarConfig): { header: string[]; rows: string[][] } {
  const header = CAPTURE_FIELDS.map((f) => fieldName(cfg.profile, f));
  const rows = recs.map((r) => CAPTURE_FIELDS.map((f) => valueOf(r, f) ?? ''));
  return { header, rows };
}

export type ManifestFormat = 'csv' | 'tsv_utf16';

/**
 * ESCAPING FOR THE TAB DIALECT, WHICH HAS NO QUOTING TO FALL BACK ON.
 *
 * The published NSW State Archives authorities are Excel "Unicode Text" — UTF-16LE
 * with a BOM, tab separated, one physical line per row — and they carry embedded
 * line breaks and tabs as the literal two characters `\r`, `\n` and `\t` rather
 * than quoting them. `unescapeExport` in disposal/authority-file.ts is the reading
 * half of exactly that convention; this is its inverse, so the dialect LGERP
 * WRITES and the dialect LGERP READS are one convention rather than two.
 *
 * The assertion afterwards is not decoration. A raw tab that slipped through would
 * not fail: it would split one row into two, so the second half of a document's
 * metadata would be read as a whole record of its own — a record filed under
 * another document's title, in another document's container, under another
 * document's retention. Refusing the batch is recoverable; a silently corrupted
 * row in a council's EDRMS is not.
 */
function escapeTsv(value: string): string {
  const out = String(value ?? '')
    // The backslash goes first, and this is the one place the encoding goes
    // beyond what the published authorities do. They never contain a literal
    // backslash so they never needed it; a document title can ("C:\temp scan"),
    // and left alone a reader undoing this escaping would turn `\t` in the middle
    // of a title into a TAB — which splits the row, which is the corruption the
    // whole function exists to prevent.
    .replace(/\\/g, '\\\\')
    .replace(/\r\n/g, '\\r\\n')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
  if (/[\t\r\n]/.test(out)) {
    throw new Error('Refusing to write a manifest row containing a tab or a line break that could not be escaped — it would be read as two records.');
  }
  return out;
}

/**
 * The manifest as bytes.
 *
 *   'csv'        UTF-8 WITH A BOM, CRLF, RFC4180 quoting. The BOM is what makes
 *                Excel on a council PC open a UTF-8 file as UTF-8 instead of as
 *                the machine's ANSI code page, which is how "Ngā" becomes "NgÄ"
 *                in a records officer's reconciliation spreadsheet. Quoting is
 *                `csvCell` from migration/csv.ts — the one CSV dialect on the
 *                server, for the reason that file's header gives.
 *   'tsv_utf16'  UTF-16LE with a BOM, tab separated, CRLF — Excel's "Unicode
 *                Text", which is the shape Content Manager's world writes and
 *                reads, and the shape the published authorities arrive in.
 */
export function encodeManifest(header: string[], rows: string[][], format: ManifestFormat): Buffer {
  if (format === 'tsv_utf16') {
    const text = [header, ...rows].map((r) => r.map(escapeTsv).join('\t')).join('\r\n') + '\r\n';
    return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  }
  const text = [header, ...rows].map((r) => r.map((c) => csvCell(String(c ?? ''))).join(',')).join('\r\n') + '\r\n';
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
}

/** The file extension a manifest of this dialect is written under. `.txt` for the
 *  tab dialect because that is what Excel's "Unicode Text" is called and what a
 *  records officer will be told to look for; `.tsv` would be tidier and would be
 *  the thing nobody recognises. */
export function manifestExtension(format: ManifestFormat): string {
  return format === 'tsv_utf16' ? 'txt' : 'csv';
}
