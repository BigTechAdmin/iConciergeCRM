import { RECORD_COLUMNS, RecordColumn } from '../../storage/attachment-columns';

/* =============================================================================
 * HOW A RECORD IS ACTUALLY DESTROYED, TABLE BY TABLE.
 *
 * ======================= "DESTROYED" IS NOT "THE BYTES WENT" ================
 *
 * The bytes are the obvious half. The half that gets forgotten is everything
 * BESIDE the bytes that still describes what the document was:
 *
 *   • `platform.record_metadata.title` is composed to be useful and is
 *     therefore identifying by design — 's10.7 certificate — 12 Smith Street —
 *     14/08/2019'. Leaving it behind after a destruction is a resident's
 *     address sitting in a register the council has certified as empty.
 *   • the blob row's own `file_name` carries the same thing, typed by an
 *     officer or supplied on a cutover manifest.
 *
 * So a destruction that clears a `bytea` and leaves the row is a destruction
 * that did not destroy. Every strategy below deals with all three: the bytes
 * (wherever they are), the row's own description, and the records metadata.
 *
 * ================= WHY TWO STRATEGIES AND NOT ONE ==========================
 *
 * For six of the seven blob columns the ROW IS THE DOCUMENT: an attachment row
 * exists in order to hold a file, and when the file is lawfully destroyed the
 * row has nothing left to be. It goes.
 *
 * `property.venue_booking.insurance_doc` is the exception and it is not an
 * awkward special case — it is the shape the erasure plan already deals with
 * (erasure.plan.ts, the `files` field on a `clear`). The record is the
 * CERTIFICATE OF CURRENCY; the row is a hall booking, which is a different
 * record with a different retention and is nobody's business to destroy because
 * an insurance certificate fell due. So the file columns are cleared and the
 * booking survives.
 *
 * ================= A NEW BLOB COLUMN CANNOT BE FORGOTTEN ====================
 *
 * `UNDISPOSABLE_COLUMNS` is the same device attachment-columns.ts uses for
 * `UNDECIDED_COLUMNS`, and for the same reason: the alternative to an empty
 * list is an invisible one. An eighth blob column added without a strategy here
 * would be sentenced, would fall due, would be proposed — and would then fail
 * or, worse, be reported as destroyed while its bytes sat on a share. The
 * disposal suite fails while this list is not empty, so whoever adds the column
 * decides here what destroying one of its files means.
 * ===========================================================================*/

export type DestroyMode = 'delete_row' | 'clear_columns';

export interface DisposalTarget {
  table: string;
  column: string;
  /** The blob column spec, for the storage/key/name columns. */
  col: RecordColumn;
  mode: DestroyMode;
  /**
   * On `clear_columns`, every column that must be emptied — the bytes, the
   * external pointer, AND the name and content type, which describe the
   * document just as surely as its contents do.
   *
   * As assignments rather than a column list, because `insurance_storage` is
   * NOT NULL and is half of a CHECK constraint (0212): a file column set to
   * NULL beside a storage column left saying 'filesystem' is a row the database
   * refuses, and the destruction would fail on the constraint instead of
   * happening. Emptied means back to the shipped state — bytes in the database,
   * and no bytes.
   */
  clear?: string[];
  /** Why this table is destroyed the way it is. Printed nowhere; read by the
   *  next person to touch this file, which is the point. */
  why: string;
}

const CLEAR_VENUE = [
  'insurance_doc = NULL',
  'insurance_doc_name = NULL',
  'insurance_doc_type = NULL',
  'insurance_storage = \'database\'',
  'insurance_storage_key = NULL',
  'insurance_storage_sealed = NULL',
];

/* The sent copy of an email keeps ONE ROW PER ATTACHMENT for the life of the
 * message, and `omitted_reason` is the column migration 0276 built to say why a
 * row has no bytes: it already distinguishes "only the manifest was ever kept"
 * (over the per-message ceiling) from "the bytes were disposed of under the
 * archive retention". A lawful destruction under a disposal authority is a third
 * reason and it is spelled out in the same place, because the staff screen prints
 * whatever this column says and an officer reading "no longer held" with no
 * reason concludes the archive is broken.
 *
 * `byte_length` is NOT NULL and stays: it is how large the document was, which is
 * part of the record that it existed, and it identifies nobody. */
const CLEAR_SENT = [
  'content = NULL',
  'filename = NULL',
  'content_type = NULL',
  'sha256 = NULL',
  `omitted_reason = 'This file was destroyed under the council''s disposal authority, in an authorised disposal run. `
  + `The message it was sent with is still held; what was destroyed is the document that travelled with it. The run, `
  + `the classification it was destroyed under, who authorised it and when are on the disposal certificate.'`,
];

const MODES: Record<string, { mode: DestroyMode; clear?: string[]; why: string }> = {
  'property.sr_attachment|data': {
    mode: 'delete_row',
    why: 'The row exists to hold one photograph or document on a service request. Deleting it also takes '
      + '`thumb_data` — the 64 KB rendering of the same picture — which is exactly right: attachment-columns.ts '
      + 'declares the thumbnail as not a second record, so it must not survive the record it is a copy of.',
  },
  'property.attachment|content': {
    mode: 'delete_row',
    why: 'The generic attachment row is the document: file name, field code, document date and the bytes. '
      + 'Nothing else hangs off it.',
  },
  'property.hr_document|data': {
    mode: 'delete_row',
    why: 'A personnel document row is the document. A row with no file is legitimate BEFORE the scan arrives '
      + '(org.service.ts), but a row whose file has been lawfully destroyed is not a placeholder for anything.',
  },
  'property.waste_attachment|data': {
    mode: 'delete_row',
    why: 'A booking photograph. The booking itself is a separate record with its own retention.',
  },
  'property.kb_attachment|data': {
    mode: 'delete_row',
    why: 'A knowledge base attachment is the document; the article is a separate record.',
  },
  'property.sent_message_attachment|content': {
    mode: 'clear_columns', clear: CLEAR_SENT,
    why: 'THE ROW IS NOT THE DOCUMENT HERE EITHER, and for a sharper reason than the venue booking. The record being '
      + 'disposed of is the file that travelled out with an email — a statement of account, a tax invoice, a '
      + 'certificate. The ROW is one line of the MESSAGE, and the message is a different record with a different '
      + 'lifetime: it is bounded by SENT_MESSAGE_RETENTION_DAYS and disposed of as a whole by the archive\'s own sweep '
      + '(migration 0276), which nothing here may pre-empt. Deleting the row would take a line out of a message the '
      + 'council still holds, and the staff screen would then show three attachments where four were sent — which 0276 '
      + 'says in as many words is worse than showing three and a line saying what the fourth was. So the bytes go and '
      + 'the LINE stays, saying what was there and what happened to it. The DESCRIPTION goes with the bytes, for the '
      + 'reason at the top of this file: the file name and the checksum describe a document as surely as its contents '
      + 'do, and this product cannot promise what a future sender will attach or what it will call it. What is left — '
      + 'the ordinal, the size and the sentence in `omitted_reason` — is the record that a document was sent and '
      + 'lawfully destroyed, which is what a disposal is supposed to leave behind. The rest is on the disposal '
      + 'certificate: the run, the class, who authorised it and when.',
  },
  'property.venue_booking|insurance_doc': {
    mode: 'clear_columns', clear: CLEAR_VENUE,
    why: 'THE ROW IS NOT THE DOCUMENT. The record being disposed of is the certificate of currency; the row is a '
      + 'hall booking, which is a different record under a different class. Destroying the booking because its '
      + 'insurance certificate fell due would be a destruction nobody authorised.',
  },
};

export const DISPOSAL_TARGETS: DisposalTarget[] = RECORD_COLUMNS
  .filter((c) => MODES[`${c.table}|${c.column}`])
  .map((c) => {
    const m = MODES[`${c.table}|${c.column}`];
    return { table: c.table, column: c.column, col: c, mode: m.mode, clear: m.clear, why: m.why };
  });

/** Record columns with no destruction strategy. Must stay empty — see header. */
export const UNDISPOSABLE_COLUMNS: RecordColumn[] =
  RECORD_COLUMNS.filter((c) => !MODES[`${c.table}|${c.column}`]);

export function disposalTarget(table: string, column: string): DisposalTarget | undefined {
  return DISPOSAL_TARGETS.find((t) => t.table === table && t.column === column);
}

/**
 * "Does this row still hold a file, and where are its bytes?" — read BEFORE
 * anything is destroyed, because afterwards there is nothing left pointing at
 * the object on the share.
 *
 * `presentSql` and not `data IS NOT NULL`: a file that lives on a share leaves
 * the column NULL, and a check that only looked at the column would report
 * every relocated document as already gone and mark the item `skipped_changed`
 * — a run that quietly destroyed nothing and said it had.
 */
export function rowStateSql(t: DisposalTarget): string {
  const ext = t.col.external;
  return `
    SELECT t.id,
           ${ext ? `t.${ext.storageCol}::text` : `'database'::text`} AS storage,
           ${ext ? `t.${ext.keyCol}::text` : `NULL::text`}           AS storage_key,
           ${t.col.sizeCol ? `t.${t.col.sizeCol}::bigint` : `NULL::bigint`} AS byte_size,
           ${t.col.checksumCol ? `t.${t.col.checksumCol}::text` : `NULL::text`} AS checksum,
           t.${t.col.nameCol}::text AS file_name,
           (${t.col.records.presentSql}) AS present
      FROM ${t.table} t
     WHERE t.id = $1::uuid`;
}

/** The destruction itself, as one statement. */
export function destroySql(t: DisposalTarget): string {
  if (t.mode === 'delete_row') return `DELETE FROM ${t.table} WHERE id = $1::uuid`;
  return `UPDATE ${t.table} SET ${(t.clear || []).join(', ')} WHERE id = $1::uuid`;
}
