import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { BlobColumn, RECORD_COLUMNS, RecordsSpec, recordColumn } from '../storage/attachment-columns';
import { KNOWN_REGISTERS, normaliseRegister, registerLabel } from './record-registers';
import { classRefSql, sentenceFromMappingSql } from '../disposal/disposal.sql';
/* THE ONE PLACE RETENTION BECOMES ENGLISH. This screen used to print the class
 * number and the authority's scope note and stop, which told a records manager
 * where the mapping points and nothing about what it DOES. See below. */
import { retentionPhrase, triggerLines } from '../disposal/disposal.vocabulary';

/* =============================================================================
 * DESCRIBING A FILE AS A RECORD, AT THE MOMENT IT ARRIVES.
 *
 * ======================= WHY THIS RUNS AT UPLOAD TIME ======================
 *
 * An EDRMS does not accept files. It accepts RECORDS, and a record needs a
 * title, a date ON the document, an author, a classification, a container, a
 * security marking and a disposal class. Everything else in the EDRMS work —
 * the export, the capture queue, the wire adapter — can be built in a year and
 * applied retrospectively to everything a council holds. THIS CANNOT. A document
 * filed today with nothing but a file name and an upload timestamp is a document
 * a person has to describe by hand later, and no code written afterwards fixes
 * that. See db/migrations/0214_record_metadata.sql.
 *
 * =================== THE DECISION THAT MAKES IT SURVIVABLE =================
 *
 * Classification is DERIVED, never typed. An officer attaching a certificate to
 * a DA is never shown a function/activity list, because they would pick the
 * first plausible entry and a register full of plausible-but-wrong
 * classifications is worse than one with none — it looks finished. What the
 * officer has already told us is enough: WHICH REGISTER they are in, and WHAT
 * KIND of document it is. Those two facts select a row in
 * platform.record_class_map, which the council's records manager configures once
 * in their own thesaurus terms against their own disposal authority.
 *
 * The title is composed on the same principle: a default that is right nine
 * times in ten is what makes this survive contact with a busy officer.
 *
 * ==================== CAPTURE MUST NEVER FAIL AN UPLOAD ====================
 *
 * A metadata failure that rejects a resident's photograph is a strictly worse
 * outcome than a document with a thin description. So `capture` swallows every
 * error, logs it at error level, and returns `{ captured: false }`.
 *
 * The row is not lost by that. Nothing is written, so the document has NO
 * record_metadata row — and "no row" is exactly what the backfill's anti-join
 * looks for and what `position()` counts as uncaptured. A capture that failed
 * this morning is picked up by the next backfill pass and is visible on the
 * administration screen in the meantime. The alternative — writing a
 * placeholder row — would have been worse: it would hide the failure from the
 * one query that is meant to find it.
 *
 * TRANSACTIONS. Most write sites are already inside `tenant.withUser`, and in
 * PostgreSQL ANY failed statement aborts the whole transaction: a bare
 * try/catch around an INSERT inside somebody else's transaction is a comforting
 * lie, because every statement after it fails too with "current transaction is
 * aborted" and the upload the caller thought it had protected is lost anyway.
 * So when capture is handed a client it wraps its work in a SAVEPOINT and rolls
 * back to it. That is the same reasoning as the per-row savepoint in the
 * document migration loader, and it is the difference between "capture failed"
 * and "the attachment was not saved".
 *
 * ============ AND IT IS SENTENCED IN THE SAME OPERATION ====================
 *
 * A DOCUMENT IS SENTENCED WHEN IT ARRIVES, NOT WHEN SOMEBODY PRESSES A BUTTON.
 *
 * Capture always resolved the right disposal class into `disposal_class` and
 * then wrote no `disposal.record_sentence` row at all. Only two things ever
 * wrote one: a records officer sentencing a single record by hand, and the bulk
 * pass in disposal/sentence-backfill.service.ts — which nothing ever queued. It
 * ran from an administrator's button.
 *
 * So a resident reported a pothole with a photograph, the photograph was
 * described under the right class, and it had NO SENTENCE: on no due list, with
 * no trigger date, and nothing anywhere saying so. Documents accumulated
 * unsentenced indefinitely. Safe — a missing sentence destroys nothing early —
 * and wrong, because the council had no retention on anything it had captured
 * since go-live and would have found that out at audit.
 *
 * ONE RESOLUTION FOR BOTH HALVES. `disposal.class_for_record` (0222/0225/0233)
 * is the single expression of the precedence, and `filedUnder` below asks it
 * exactly once per document. The class it answers becomes BOTH the
 * `disposal_class` reference on the description AND the class the sentence is
 * made under. They cannot name two different classes because there is only one
 * answer, read once.
 *
 * SENTENCING MAY NOT FAIL AN UPLOAD EITHER, and the reasoning is the one above:
 * rejecting a resident's photograph because a sentence could not be composed is
 * a far worse outcome than a document the catch-up sentences twenty minutes
 * later. It gets its OWN nested savepoint inside capture's, so a sentence that
 * cannot be written loses the sentence and keeps the description — and a
 * description with no sentence row is precisely what
 * SentenceBackfillService's anti-join looks for and what its `remaining()`
 * counts. Nothing is written on failure; a placeholder sentence would hide the
 * gap from the one query meant to find it.
 *
 * WHERE NOTHING IS MAPPED, NOTHING IS SENTENCED. Not the register's catch-all,
 * not a default nobody chose. The document is counted as unmapped and shows on
 * Administration → Records & Classification as work still to do.
 * ===========================================================================*/

/** What a write site tells us. Everything but the identity is optional: the rest
 *  is derived from the row itself (see RecordsSpec.contextSql). */
export type CaptureRequest = {
  blobTable: string;
  blobColumn: string;
  rowId: string;
  /** Overrides the register the row implies. Normally omitted. */
  registerCode?: string | null;
  /** The council's own filing category, as the officer or the manifest gave it.
   *  Half of the classification key. */
  documentType?: string | null;
  title?: string | null;
  /** The date ON the document. NOT the upload date — see the column comment. */
  documentDate?: string | Date | null;
  /** Who the document came FROM. See the note in `capture`. */
  author?: string | null;
  registeredBy?: string | null;
  externalContainer?: string | null;
  sourceSystem?: string | null;
  sourceReference?: string | null;
  securityMarking?: string | null;
  metadataSource: MetadataSource;
  /** The caller's open transaction, when there is one. See the header. */
  client?: PoolClient | { query: PoolClient['query'] } | null;
};

export type MetadataSource = 'captured' | 'derived' | 'migrated' | 'edited';

/** What a row can say about itself, before anybody types anything. */
export type RowContext = {
  id: string;
  register: string | null;
  document_type: string | null;
  file_name: string | null;
  reference: string | null;
  subject: string | null;
  document_date: string | null;
  marking: string | null;
};

export type ClassMatch = {
  recordClass: string | null;
  disposalClass: string | null;
  securityMarking: string | null;
  containerPattern: string | null;
  /** True when a typed row matched; false when the register's fallback did. */
  typed: boolean;
  /** False when the register has no map row at all — the document is stored
   *  unclassified and the administration screen names the register. */
  matched: boolean;
};

/**
 * WHAT THE COUNCIL DECIDED ABOUT THIS KIND OF RECORD, for one stored file.
 *
 * The mapping a records manager set on the record's TYPE — "a Development
 * Application files at 450.12.01 and is sentenced under FA450-12.01" — or on its
 * whole REGISTER, resolved for the business record this document hangs off. See
 * db/migrations/0219, 0222, 0225 and 0234.
 *
 * `classId` and `classRef` are the SAME class, answered once by
 * disposal.class_for_record: the id is what the sentence is made under, the
 * reference is what goes onto the description, into the EDRMS export and onto a
 * destruction certificate. One resolution, so the description and the sentence
 * can never name two different classes for one document.
 */
export type TypeMapping = {
  /** 'number name' from the business classification scheme, ready to print. */
  recordClass: string | null;
  /** The container name the council's EDRMS uses for this kind of record. */
  containerPattern: string | null;
  /** What the council's EDRMS calls this kind of record — 'Correspondence',
   *  'Development Application File'. The other half of the container: a capture
   *  adapter needs both, off the same mapping row. */
  edrmsRecordType: string | null;
  /** The disposal class this document is filed under, or null where nothing in
   *  the whole precedence names a usable one — in which case it is COUNTED as
   *  unmapped and sentenced under nothing. */
  classId: string | null;
  classRef: string | null;
};

const MARKINGS = new Set(['public', 'council', 'confidential', 'closed_session']);

@Injectable()
export class RecordMetadataService {
  private readonly log = new Logger('RecordMetadata');

  constructor(private readonly tenant: TenantService) {}

  // =========================================================================
  //  Capture
  // =========================================================================
  /**
   * Describe one stored file as a record. Never throws.
   *
   * `metadata_source` is kept HONEST, because the usefulness of the whole
   * register depends on it:
   *   captured — described at the moment of upload;
   *   migrated — supplied by the council on a cutover manifest;
   *   derived  — reconstructed by the backfill from a file name and a
   *              timestamp, which is a GUESS and must be reviewable as one;
   *   edited   — corrected by a person, and never overwritten afterwards.
   *
   * An `edited` row is protected in the statement itself rather than by a
   * read-then-write, so two capture paths racing cannot both decide the row was
   * safe to overwrite.
   */
  async capture(council: string, req: CaptureRequest): Promise<{ captured: boolean; sentenced?: number; reason?: string }> {
    const r = await this.captureBatch(council, req.blobTable, req.blobColumn, [req], req.metadataSource, req.client ?? null);
    return { captured: r.captured === 1, sentenced: r.sentenced, reason: r.reason };
  }

  /**
   * Describe MANY files of the same kind in one go.
   *
   * The document migration loads a hundred files per chunk and the backfill five
   * hundred per pass; describing them one at a time would be one derive query
   * and one class lookup PER DOCUMENT, which on a 400,000-document cutover is
   * the difference between a load that finishes overnight and one that does not.
   * So: one context query for the whole batch, class lookups memoised across it
   * (a council has a few dozen mappings and they cannot change mid-batch), and
   * one INSERT.
   *
   * Same guarantee as `capture`: never throws, and rolls back to its own
   * savepoint rather than aborting the caller's transaction.
   */
  async captureBatch(
    council: string, blobTable: string, blobColumn: string,
    items: CaptureRequest[], source: MetadataSource,
    client?: { query: PoolClient['query'] } | null,
  ): Promise<{ captured: number; sentenced?: number; reason?: string }> {
    const spec = recordColumn(blobTable, blobColumn);
    if (!spec) {
      // Not an error. `property.sr_attachment.thumb_data` deliberately has no
      // records spec — it is a 64 KB copy of the photograph the `data` column
      // already holds, not a second record. See attachment-columns.ts.
      return { captured: 0, reason: 'not a record column' };
    }
    if (!items.length) return { captured: 0 };
    const runner = client ?? null;
    const sp = runner ? `sp_rec_${randomBytes(6).toString('hex')}` : null;
    try {
      if (runner && sp) await runner.query(`SAVEPOINT ${sp}`);
      try {
        const ctxs = await this.derive(council, blobTable, blobColumn, items.map((i) => i.rowId), runner);
        /* The register and the document type, settled BEFORE anything is looked
         * up, because `disposal.class_for_record` needs both. They are computed
         * by the same two expressions `composeRow` uses over the same two inputs,
         * so there is no way for the value asked about here and the value written
         * on the row to differ. */
        const keys = items.map((i) => ({
          rowId: i.rowId,
          register: normaliseRegister(i.registerCode ?? ctxs.get(i.rowId)?.register, spec.records.register),
          documentType: (i.documentType ?? ctxs.get(i.rowId)?.document_type ?? null) || null,
        }));
        // ONE query for the whole batch, not one per document. The answer depends
        // on the ROW (which service request, and therefore which request type),
        // so it cannot ride the (register, document type) cache below — but a
        // hundred documents is still one round trip.
        const mapped = await this.typeMappingFor(council, blobTable, keys, runner);
        const cache = new Map<string, ClassMatch>();
        const rows: Array<Awaited<ReturnType<RecordMetadataService['composeRow']>>> = [];
        for (const item of items) {
          rows.push(await this.composeRow(council, spec, item, ctxs.get(item.rowId) ?? null, runner, cache,
                                          mapped.get(item.rowId) ?? null));
        }

        const n = await this.insertMany(council, rows, source, runner);
        // Never inside the outer savepoint's failure path: see `sentenceCaptured`.
        const sentenced = await this.sentenceCaptured(council, blobTable, blobColumn, rows, mapped, runner);
        if (runner && sp) await runner.query(`RELEASE SAVEPOINT ${sp}`);
        return { captured: n, sentenced };
      } catch (inner) {
        // Undo only our own statements. Without this the caller's transaction is
        // already aborted and their INSERT is lost with ours.
        if (runner && sp) await runner.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        throw inner;
      }
    } catch (e: any) {
      const reason = String(e?.message || e).slice(0, 400);
      this.log.error(
        `Records metadata was not captured for ${items.length} row(s) of ${blobTable}.${blobColumn} `
        + `(first ${items[0]?.rowId}): ${reason}. The files themselves are unaffected. The rows have no `
        + `metadata, so the backfill will pick them up and they are counted as uncaptured on `
        + `Administration → Records & Classification.`);
      return { captured: 0, reason };
    }
  }

  /**
   * What the ROW says about itself. The same query serves one id from an upload
   * and five hundred from the backfill, so the two paths cannot describe a
   * document differently.
   */
  async derive(
    council: string, blobTable: string, blobColumn: string, ids: string[],
    client?: { query: PoolClient['query'] } | null,
  ): Promise<Map<string, RowContext>> {
    const out = new Map<string, RowContext>();
    const spec = recordColumn(blobTable, blobColumn);
    if (!spec || !ids.length) return out;
    const rows = await this.run<RowContext>(council, spec.records.contextSql, [ids], client);
    for (const r of rows) out.set(r.id, r);
    return out;
  }

  /**
   * WHAT THE COUNCIL DECIDED ABOUT THIS KIND OF RECORD, for a whole batch.
   *
   * The half of recordkeeping a council actually does: not "what kind of
   * document is this", which is what the classification map below asks, but
   * "what kind of RECORD does it belong to" — a Development Application, an
   * Illegal Dumping request, everything filed against a rate assessment —
   * decided once on the mapping screen and inherited by every document filed
   * against it for ever.
   *
   * IT WINS OVER THE CLASSIFICATION MAP, and that is the reconciliation between
   * the two tables, stated once here and once in disposal.class_for_record: the
   * record's own type is the more specific decision, and the classification map
   * is what answers for everything nobody has mapped.
   *
   * WHAT THIS NO LONGER ANSWERS: the DISPOSAL CLASS. It used to resolve one here
   * — the outcome's class, then the type mapping's — beside the class that
   * `disposal.class_for_record` resolved for the sentence, which is two
   * expressions of one precedence and therefore two chances to disagree. There
   * was a real disagreement in it: this read `disposal.type_sentence_for`, which
   * by design answers nothing for a REGISTER-LEVEL mapping (0225), while
   * class_for_record consults `class_for_register` and does. A council that
   * mapped its whole rate-assessment register had every rate notice DESCRIBED
   * off the classification map and SENTENCED off the register mapping. The class
   * is now resolved once, in `filedUnder`, through class_for_record and nothing
   * else.
   *
   * So this asks ONE question of the database and gets three answers off it: the
   * mapping ROW — through `disposal.type_sentence_of_record` (migration 0234),
   * which picks the same row class_for_record's type and register arms pick —
   * for the classification and the two EDRMS fields, and `class_for_record`
   * itself for the CLASS. That one class becomes both the `disposal_class`
   * reference on the description and the class the sentence is made under.
   *
   * The CLASSIFICATION is deliberately not taken from an outcome. A
   * classification is where a record files in the business classification
   * scheme — the function and the activity — and a refused application is filed
   * under development applications exactly as an approved one is. What its
   * outcome changes is how long it is kept, which is the disposal class and
   * nothing else. An outcome rule names a schedule class and never a
   * classification, so taking one from it would mean guessing at a filing place
   * the rule does not state.
   */
  async typeMappingFor(
    council: string, blobTable: string,
    keys: Array<{ rowId: string; register: string; documentType: string | null }>,
    client?: { query: PoolClient['query'] } | null,
  ): Promise<Map<string, TypeMapping>> {
    const out = new Map<string, TypeMapping>();
    if (!keys.length) return out;
    const rows = await this.run<any>(council,
      `SELECT r.row_id::text AS row_id,
              CASE WHEN cl.id IS NOT NULL THEN cl.number || ' ' || cl.name END AS record_class,
              NULLIF(btrim(COALESCE(ts.edrms_container, '')), '')   AS container,
              NULLIF(btrim(COALESCE(ts.edrms_record_type, '')), '') AS edrms_record_type,
              dc.id AS class_id,
              CASE WHEN dc.id IS NOT NULL THEN ${classRefSql('dc', 'a')} END AS class_ref
         FROM unnest($2::uuid[], $3::text[], $4::text[]) AS r(row_id, register, document_type)
         -- The mapping ROW, for the classification and the two EDRMS fields.
         LEFT JOIN disposal.type_sentence ts ON ts.id = disposal.type_sentence_of_record($1, r.row_id)
         LEFT JOIN disposal.classification cl ON cl.id = ts.classification_id
         -- THE CLASS, from the one function that expresses the precedence and
         -- from nowhere else. Not read off the mapping row above: it is only two of
         -- the four arms, and a document whose outcome has decided, or whose type
         -- is unmapped, resolves further down the chain.
         LEFT JOIN LATERAL (SELECT disposal.class_for_record($1, r.row_id,
                                                             r.register, r.document_type) AS class_id) map ON true
         -- 443 of the 1,491 published rows are HEADINGS — functions and
         -- activities that carry no period and authorise nothing. The same guard
         -- the sentencing statement carries, so a document is never DESCRIBED as
         -- filed under a class nothing would ever sentence it to.
         LEFT JOIN disposal.class     dc ON dc.id = map.class_id AND dc.is_active AND NOT dc.is_heading
         LEFT JOIN disposal.authority a  ON a.id = dc.authority_id
        WHERE ts.id IS NOT NULL OR dc.id IS NOT NULL`,
      [blobTable, keys.map((k) => k.rowId), keys.map((k) => k.register), keys.map((k) => k.documentType)],
      client);
    for (const r of rows) {
      out.set(r.row_id, {
        recordClass: r.record_class ?? null,
        containerPattern: r.container ?? null,
        edrmsRecordType: r.edrms_record_type ?? null,
        classId: r.class_id ?? null,
        classRef: r.class_ref ?? null,
      });
    }
    return out;
  }

  /**
   * SENTENCE THE DOCUMENTS THIS CAPTURE JUST DESCRIBED.
   *
   * The statement is `sentenceFromMappingSql` in disposal.sql.ts — the very same
   * one the catch-up pass runs — narrowed to the rows we just wrote. A resident's
   * photograph and a document the catch-up finds a fortnight later are therefore
   * sentenced by one arithmetic behind one class, and only one of the two would
   * ever have been checked if they were written separately.
   *
   * It reads the description back out of `platform.record_metadata` rather than
   * being handed the composed row. That is deliberate: where the stored row was
   * protected from this capture (`metadata_source = 'edited'` — a person's
   * correction outranks a re-capture, and the guard is in the INSERT statement),
   * the sentence follows the PERSON'S register and document type, not the ones
   * this capture would have written. The description on file and the sentence
   * therefore still agree.
   *
   * ================== THIS MAY NOT FAIL AN UPLOAD, EITHER ====================
   *
   * Its own SAVEPOINT, nested inside capture's. A sentence that cannot be written
   * must cost the SENTENCE and nothing else: the description stays, the file
   * stays, and the row is left with no `disposal.record_sentence` row — which is
   * exactly what SentenceBackfillService's anti-join selects and what its
   * `remaining()` counts, so the catch-up picks it up on its next sweep. Writing
   * a placeholder sentence would be worse than writing nothing, because it would
   * hide the gap from the one query meant to find it.
   *
   * Rolling back to capture's OUTER savepoint instead would throw the description
   * away with the sentence — recoverable (the records backfill would describe it
   * again) but strictly worse, and it would make a sentencing bug look like a
   * capture bug.
   */
  private async sentenceCaptured(
    council: string, blobTable: string, blobColumn: string,
    rows: Array<{ rowId: string }>, mapped: Map<string, TypeMapping>,
    client: { query: PoolClient['query'] } | null,
  ): Promise<number> {
    // Nothing mapped, nothing to sentence, and no round trip to discover it.
    // The documents are counted as unmapped, which is the honest answer.
    const ids = rows.map((r) => r.rowId).filter((id) => !!mapped.get(id)?.classId);
    if (!ids.length) return 0;
    const classIds = [...new Set(ids.map((id) => mapped.get(id)!.classId as string))];
    const sp = client ? `sp_sen_${randomBytes(6).toString('hex')}` : null;
    try {
      if (client && sp) await client.query(`SAVEPOINT ${sp}`);
      try {
        /* Every class sentenced against has its period in the trigger table
         * first. A class loaded under 0215/0216 carries it on the legacy columns
         * instead, and a due date computed from a class with no trigger rows is
         * no due date at all. One direction, idempotent, and only for the handful
         * of classes this batch actually resolved — the pass's whole-table form
         * of the same call is far too much to run on an upload. See 0220. */
        await this.run(council,
          `SELECT disposal.ensure_class_triggers(c) FROM unnest($1::uuid[]) AS t(c)`, [classIds], client);
        const done = await this.run<any>(council,
          sentenceFromMappingSql(`m.blob_table = $1 AND m.blob_column = $2 AND m.row_id = ANY($3::uuid[])`),
          [blobTable, blobColumn, ids], client);
        if (client && sp) await client.query(`RELEASE SAVEPOINT ${sp}`);
        return done.length;
      } catch (inner) {
        if (client && sp) await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        throw inner;
      }
    } catch (e: any) {
      this.log.error(
        `${ids.length} document(s) of ${blobTable}.${blobColumn} (first ${ids[0]}) were described but NOT sentenced: `
        + `${String(e?.message || e).slice(0, 400)}. The files and their descriptions are unaffected. They have no `
        + `sentence row, so the disposal catch-up will sentence them on its next sweep and they are counted as `
        + `remaining on Administration → Disposal.`);
      return 0;
    }
  }

  /**
   * The class-map lookup, with its fallback, in ONE statement.
   *
   * `document_type IS NULL` is the register's fallback row (0214). Ordering the
   * typed row first and taking one means a register whose map has both answers
   * the typed question, and a register whose map has only the fallback still
   * answers — so a document type nobody has mapped yet is classified rather than
   * dropped. The comparison is case-folded because these strings are typed by
   * officers and by cutover manifests, where "Certificate" and "certificate" are
   * the same filing category and two map rows for them would be a trap.
   */
  async classFor(
    council: string, registerCode: string, documentType: string | null,
    client?: { query: PoolClient['query'] } | null,
  ): Promise<ClassMatch> {
    const rows = await this.run<any>(council,
      `SELECT record_class, disposal_class, security_marking, container_pattern,
              (document_type IS NOT NULL) AS typed
         FROM platform.record_class_map
        WHERE is_active
          AND lower(register_code) = lower($1)
          AND (document_type IS NULL OR lower(document_type) = lower($2))
        ORDER BY (document_type IS NOT NULL) DESC
        LIMIT 1`,
      [registerCode, documentType], client);
    const r = rows[0];
    if (!r) {
      return { recordClass: null, disposalClass: null, securityMarking: null, containerPattern: null, typed: false, matched: false };
    }
    return {
      recordClass: r.record_class ?? null,
      disposalClass: r.disposal_class ?? null,
      securityMarking: r.security_marking ?? null,
      containerPattern: r.container_pattern ?? null,
      typed: !!r.typed,
      matched: true,
    };
  }

  // =========================================================================
  //  Reading and correcting
  // =========================================================================
  async get(council: string, blobTable: string, blobColumn: string, rowId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT blob_table AS "blobTable", blob_column AS "blobColumn", row_id AS "rowId",
              title, document_date AS "documentDate", author, registered_by AS "registeredBy",
              registered_at AS "registeredAt", register_code AS "registerCode",
              document_type AS "documentType", record_class AS "recordClass",
              disposal_class AS "disposalClass", security_marking AS "securityMarking",
              external_container AS "externalContainer",
              edrms_record_type AS "edrmsRecordType", source_system AS "sourceSystem",
              source_reference AS "sourceReference", custodian,
              edrms_record_number AS "edrmsRecordNumber", edrms_uri AS "edrmsUri",
              metadata_source AS "metadataSource", updated_at AS "updatedAt"
         FROM platform.record_metadata
        WHERE blob_table=$1 AND blob_column=$2 AND row_id=$3`,
      [blobTable, blobColumn, rowId]);
    return rows[0] ?? null;
  }

  /**
   * A person correcting a record. The whole point of the `edited` value: from
   * here on, no backfill and no re-derivation touches this row again.
   *
   * COALESCE on every field so a screen that sends three of them does not blank
   * the other nine — the same draft-preservation rule the resident and staff
   * request forms follow.
   *
   * Deliberately NOT settable here: `custodian`, `edrms_record_number`,
   * `edrms_uri`. Custody passes to an EDRMS only when something has actually
   * been captured there, and the CHECK on the table refuses a custodian of
   * 'edrms' with no record number precisely so that an optimistic UI cannot
   * claim it. Nothing in this half of the work has any business setting it.
   *
   * Nor is `edrms_record_type`, for a different reason: it is a decision about a
   * KIND of record, made once on the Records Mapping screen, and typing it on one
   * document would produce a register where the same kind of record captures into
   * two different EDRMS record types depending on who filed it.
   */
  async update(council: string, key: { blobTable: string; blobColumn: string; rowId: string }, patch: any, userId: string | null) {
    const marking = patch?.securityMarking && MARKINGS.has(String(patch.securityMarking)) ? String(patch.securityMarking) : null;
    // Through withUser so the acting user is set on the connection: nothing
    // audits this table today, but a correction to a record's classification is
    // exactly the kind of change a council will one day be asked to attribute,
    // and doing it on a bare pool connection would make that impossible to add.
    return this.tenant.withUser(council, userId, async (c) => {
      const rows = (await c.query<any>(
        `UPDATE platform.record_metadata
            SET title              = COALESCE(NULLIF($4, ''), title),
                document_date      = COALESCE($5::date, document_date),
                author             = COALESCE(NULLIF($6, ''), author),
                document_type      = COALESCE(NULLIF($7, ''), document_type),
                record_class       = COALESCE(NULLIF($8, ''), record_class),
                disposal_class     = COALESCE(NULLIF($9, ''), disposal_class),
                security_marking   = COALESCE($10, security_marking),
                external_container = COALESCE(NULLIF($11, ''), external_container),
                metadata_source    = 'edited',
                updated_at         = now()
          WHERE blob_table=$1 AND blob_column=$2 AND row_id=$3
          RETURNING row_id`,
        [key.blobTable, key.blobColumn, key.rowId,
         patch?.title ?? '', patch?.documentDate ?? null, patch?.author ?? '',
         patch?.documentType ?? '', patch?.recordClass ?? '', patch?.disposalClass ?? '',
         marking, patch?.externalContainer ?? ''])).rows;
      if (!rows[0]) return { ok: false as const, updated: 0 };
      return { ok: true as const, updated: 1 };
    });
  }

  /**
   * Re-apply the classification map to rows that already exist.
   *
   * A records manager who corrects the map wants the correction to reach the
   * documents already filed, otherwise the map is only ever right for documents
   * that arrive after they fixed it. This is the "re-derivation" that
   * `metadata_source='edited'` exists to survive: a row a person has corrected
   * is skipped here, in the WHERE clause, not by a check in application code
   * that a later caller could forget.
   *
   * Bounded by `limit` and reported, so a council with 400,000 documents works
   * it off in passes rather than in one lock-holding statement.
   *
   * ---- WHY IT IS TWO ROUND TRIPS AND NOT ONE STATEMENT ----------------------
   *
   * It used to refresh the class and the EDRMS record type and LEAVE THE
   * CONTAINER ALONE. A council that changes its container pattern — "Property
   * {ref}" to "PROP-{ref}", which is what happens when an EDRMS is replaced or a
   * naming convention is agreed — got every document captured after the change
   * in the new container and every document captured before it in the old one,
   * on the same file, with nothing on any screen saying so. "Apply to existing
   * documents" is the button a records manager presses precisely to stop that,
   * and it silently did not do it.
   *
   * The container cannot be computed from `platform.record_metadata` alone. It is
   * the mapping's pattern with the RECORD'S OWN BUSINESS REFERENCE substituted —
   * a property number, a booking number, an assessment number — and that
   * reference lives on the record, reachable only through the per-column
   * `contextSql` in storage/attachment-columns.ts. There is no reversing it out
   * of the stored container either: 'Property P100001' does not say which part of
   * it was the pattern.
   *
   * So the rows are selected, `derive()` — the SAME query capture uses, so the
   * two paths can never build a container differently — answers for their
   * references, and the update is applied to exactly those keys. One extra query
   * per blob COLUMN in the batch (seven in the whole product), not per document,
   * and the target set is fixed between the two statements rather than
   * re-selected, so nothing moves under the update.
   */
  async reclassify(council: string, opts: { registerCode?: string | null; limit?: number } = {}) {
    const limit = Math.min(Math.max(Number(opts.limit ?? 5000) || 5000, 1), 100_000);

    const targets = await this.tenant.query<any>(council,
      `SELECT m.blob_table, m.blob_column, m.row_id
         FROM platform.record_metadata m
        WHERE m.metadata_source <> 'edited'
          AND ($1::text IS NULL OR m.register_code = $1)
        ORDER BY m.registered_at
        LIMIT $2`, [opts.registerCode ?? null, limit]);
    if (!targets.length) return { reclassified: 0 };

    /* The record's own business reference, per blob column, from the one place
     * it is defined. A column whose contextSql answers nothing for a row leaves
     * that row's reference NULL, which is a real answer — a venue booking with no
     * business reference has no container, and the COALESCE below leaves whatever
     * the row already carries rather than blanking it. */
    const refs = new Map<string, string | null>();
    const byColumn = new Map<string, string[]>();
    // A NUL separator, for the reason composeRow's cache key uses one: it cannot
    // occur in a table name, a column name or a uuid, so two different keys can
    // never collide into one reference.
    const key = (...parts: string[]) => parts.join('\u0000');
    for (const t of targets) {
      const k = key(t.blob_table, t.blob_column);
      if (!byColumn.has(k)) byColumn.set(k, []);
      byColumn.get(k)!.push(String(t.row_id));
    }
    for (const [k, ids] of byColumn) {
      const [blobTable, blobColumn] = k.split('\u0000');
      const ctx = await this.derive(council, blobTable, blobColumn, ids);
      for (const id of ids) refs.set(key(k, id), ctx.get(id)?.reference ?? null);
    }

    const rows = await this.tenant.query<{ n: number }>(council,
      `WITH target AS (
         SELECT m.blob_table, m.blob_column, m.row_id, m.register_code, m.document_type,
                k.reference
           FROM unnest($1::text[], $2::text[], $3::uuid[], $4::text[])
                  AS k(blob_table, blob_column, row_id, reference)
           JOIN platform.record_metadata m
             ON m.blob_table = k.blob_table AND m.blob_column = k.blob_column AND m.row_id = k.row_id
          -- Re-asserted rather than assumed: a person may have corrected one of
          -- these rows between the two statements, and a correction outranks a
          -- re-derivation whichever order they arrive in.
          WHERE m.metadata_source <> 'edited'
       ), matched AS (
         -- THE SAME PRECEDENCE CAPTURE USES, AND THE SAME TWO SOURCES.
         --
         -- The CLASS comes from disposal.class_for_record, which is the one
         -- expression of the precedence and the one capture reads (see
         -- filedUnder). Anything else here would let "Apply to existing
         -- documents" quietly re-describe a document under a class the sentence
         -- does not name — and this is the screen a records manager presses after
         -- correcting a mapping, so it is the last place that should be allowed
         -- to disagree with the sentence.
         --
         -- The CLASSIFICATION and the EDRMS fields come from the mapping ROW that
         -- decided it, through disposal.type_sentence_of_record: the record type's
         -- own mapping, then its register's. Without the type mapping this would
         -- put the register catch-all back over every description the mappings
         -- produced.
         SELECT t.*,
                COALESCE(tm.record_class, c.record_class)      AS record_class,
                -- The class's own reference where a class resolved, otherwise
                -- whatever reference the classification map named. A council that
                -- typed 'FA450 12.3.1' into the map years ago and never pointed it
                -- at a loaded class keeps their own words, and is still counted as
                -- having nothing to sentence with.
                COALESCE(filed.class_ref, c.disposal_class)    AS disposal_class,
                tm.edrms_record_type,
                /* THE EDRMS CONTAINER, BUILT THE WAY CAPTURE BUILDS IT.
                 *
                 * composeRow: the type mapping's container where the council named
                 * one, otherwise the class map's pattern; '{ref}' replaced by the
                 * record's own business reference; with no pattern the bare
                 * reference IS the container, which is what a council with no
                 * naming convention wants. Same order, same 400-character bound,
                 * so a document described at capture and one re-described here
                 * cannot end up in two different containers on the same file.
                 *
                 * NULL where there is no reference to put in one — which is a real
                 * answer (a venue booking carries no business reference) and is
                 * why the UPDATE below coalesces rather than assigning. */
                left(CASE WHEN COALESCE(tm.container_pattern, c.container_pattern) IS NOT NULL
                            AND t.reference IS NOT NULL
                          THEN replace(COALESCE(tm.container_pattern, c.container_pattern), '{ref}', t.reference)
                          ELSE t.reference END, 400)          AS external_container,
                c.security_marking
           FROM target t
           LEFT JOIN LATERAL (
                SELECT record_class, disposal_class, security_marking, container_pattern
                  FROM platform.record_class_map cm
                 WHERE cm.is_active
                   AND lower(cm.register_code) = lower(t.register_code)
                   AND (cm.document_type IS NULL OR lower(cm.document_type) = lower(t.document_type))
                 ORDER BY (cm.document_type IS NOT NULL) DESC
                 LIMIT 1) c ON true
           LEFT JOIN LATERAL (
                SELECT ${classRefSql('dc', 'a')} AS class_ref
                  FROM disposal.class dc
                  JOIN disposal.authority a ON a.id = dc.authority_id
                 WHERE dc.id = disposal.class_for_record(t.blob_table, t.row_id,
                                                         t.register_code, t.document_type)
                   AND dc.is_active AND NOT dc.is_heading) filed ON true
           LEFT JOIN LATERAL (
                SELECT CASE WHEN cl.id IS NOT NULL THEN cl.number || ' ' || cl.name END AS record_class,
                       NULLIF(btrim(COALESCE(ts.edrms_record_type, '')), '') AS edrms_record_type,
                       NULLIF(btrim(COALESCE(ts.edrms_container, '')), '')   AS container_pattern
                  FROM disposal.type_sentence ts
                  LEFT JOIN disposal.classification cl ON cl.id = ts.classification_id
                 WHERE ts.id = disposal.type_sentence_of_record(t.blob_table, t.row_id)) tm ON true
       )
       UPDATE platform.record_metadata m
          SET record_class     = matched.record_class,
              disposal_class   = matched.disposal_class,
              -- COALESCE for the same reason the capture INSERT uses one: a
              -- mapping row removed after documents were captured into an EDRMS
              -- must not strip the record type off them.
              edrms_record_type = COALESCE(matched.edrms_record_type, m.edrms_record_type),
              -- THE CONTAINER, REFRESHED. Without this, a council that changed a
              -- container pattern had every document captured after the change in
              -- the new container and every one before it in the old, on the same
              -- file, with nothing saying so — and this is the button they press
              -- to stop exactly that.
              --
              -- COALESCE, not a plain assignment, for the reason above it: where
              -- the record answers no business reference there is nothing to build
              -- a container from, and blanking one a cutover manifest supplied
              -- would lose the only pointer back into the system it came from.
              external_container = COALESCE(matched.external_container, m.external_container),
              -- A class-map marking OVERRIDES the one the row implied (an HR
              -- file inside the staff register); no marking on the class leaves
              -- the row's own marking alone rather than blanking it, because
              -- NOT NULL and 'council' is not the same statement as "unknown".
              security_marking = COALESCE(matched.security_marking, m.security_marking),
              updated_at       = now()
         FROM matched
        WHERE m.blob_table = matched.blob_table
          AND m.blob_column = matched.blob_column
          AND m.row_id = matched.row_id
          AND (m.record_class IS DISTINCT FROM matched.record_class
            OR m.disposal_class IS DISTINCT FROM matched.disposal_class
            OR m.edrms_record_type IS DISTINCT FROM COALESCE(matched.edrms_record_type, m.edrms_record_type)
            OR m.external_container IS DISTINCT FROM COALESCE(matched.external_container, m.external_container)
            OR m.security_marking IS DISTINCT FROM COALESCE(matched.security_marking, m.security_marking))
        RETURNING 1 AS n`,
      [targets.map((t: any) => t.blob_table), targets.map((t: any) => t.blob_column),
       targets.map((t: any) => t.row_id),
       targets.map((t: any) => refs.get(key(t.blob_table, t.blob_column, String(t.row_id))) ?? null)]);
    return { reclassified: rows.length };
  }

  // =========================================================================
  //  The classification map — what a records manager configures
  // =========================================================================
  /**
   * The map, with the REAL disposal class each mapping points at.
   *
   * `disposal_class` (free text) and `disposal_class_id` (migration 0216) are
   * both here on purpose. The id is what sentences a record — it resolves to a
   * retention period, a trigger and a disposal action. The text is what leaves
   * LGERP: it goes onto platform.record_metadata, into the EDRMS export and into
   * the disposal register, all of which are read by systems and people who have
   * never heard of our uuid. `saveClassMap` maintains the text from the class so
   * the two cannot disagree.
   *
   * The authority's number, the class's own words and its load state come back
   * with it, because "1.1.1" on its own tells a records manager nothing and a
   * class of an authority that was never loaded must not look like a finished
   * mapping.
   */
  async listClassMap(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT m.id, m.register_code AS "registerCode", m.document_type AS "documentType",
              m.record_class AS "recordClass", m.disposal_class AS "disposalClass",
              m.security_marking AS "securityMarking", m.container_pattern AS "containerPattern",
              m.note, m.is_active AS "isActive",
              (m.document_type IS NULL) AS "isFallback",
              m.disposal_class_id AS "disposalClassId",
              c.class_no      AS "disposalClassNo",
              c.description   AS "disposalClassDescription",
              c.retention_years AS "disposalRetentionYears",
              c.requires_review AS "disposalRequiresReview",
              c.disposal_action AS "disposalAction",
              t.label         AS "disposalTriggerLabel",
              -- A class may run from SEVERAL dates, and 36 of the 1,048 classes
              -- in the ten published authorities do (0218). retention_years
              -- above is NULL for every one of them on purpose, so a screen that
              -- shows only that column would show a mapping's retention as blank
              -- rather than as "25 years after Date of Birth, or 7 years after
              -- Termination Date — whichever is later". A heading is not a
              -- disposal class at all and authorises nothing.
              disposal.class_trigger_json(c.id) AS "disposalTriggers",
              c.use_earliest  AS "disposalUseEarliest",
              c.is_heading    AS "disposalIsHeading",
              a.number        AS "disposalAuthority",
              a.status        AS "disposalAuthorityStatus",
              a.class_load_state AS "disposalAuthorityLoadState"
         FROM platform.record_class_map m
         LEFT JOIN disposal.class       c ON c.id = m.disposal_class_id
         LEFT JOIN disposal.authority   a ON a.id = c.authority_id
         LEFT JOIN disposal.trigger_kind t ON t.code = c.trigger_code
        ORDER BY m.register_code, (m.document_type IS NOT NULL), m.document_type`);

    /* --------------------------------------------------------------------
     * WHAT THE MAPPING ACTUALLY DOES, AS A SENTENCE.
     *
     * "FA450 12.01" is not something a records manager can check against a
     * legal instrument. "Destroy 7 years after the Completed Date" is — and it
     * is the ONE thing this screen is for: proving that what a document type is
     * mapped to says what the council thinks it says. The class DESCRIPTION was
     * already here and is the authority's scope note, which is legal text about
     * what belongs in the class, not about how long it is kept.
     *
     * Built with `retentionPhrase` — disposal.vocabulary.ts, the one place
     * retention becomes English — rather than with a second phrasing composed
     * here, because a screen that said "destroy after 7 years" where the due
     * list says "destroy 7 years after the property is sold" would be two
     * products' worth of wording for one class, and the difference between them
     * is a decade of retention on the classes that run from two dates.
     * ------------------------------------------------------------------ */
    return rows.map((r) => ({
      ...r,
      disposalPhrase: r.disposalClassId
        ? retentionPhrase({
            disposalAction: r.disposalAction, requiresReview: r.disposalRequiresReview,
            retentionYears: r.disposalRetentionYears, triggers: r.disposalTriggers,
            useEarliest: r.disposalUseEarliest, triggerLabel: r.disposalTriggerLabel,
          })
        : null,
      /* Every leg of a multi-date class with its own words. 36 of the 1,048
         shipped classes run from more than one date, and a mapping screen that
         showed only the first leg would state a destruction date that can be
         eighteen years early. */
      disposalLegs: r.disposalClassId ? triggerLines({ triggers: r.disposalTriggers }) : [],
    }));
  }

  async saveClassMap(council: string, userId: string | null, dto: any) {
    const register = normaliseRegister(dto?.registerCode, '');
    if (!register) throw new Error('A register is required');
    const docType = String(dto?.documentType ?? '').trim() || null;
    const recordClass = String(dto?.recordClass ?? '').trim();
    if (!recordClass) throw new Error('A record class is required — it is what an EDRMS files the document under');
    const marking = dto?.securityMarking && MARKINGS.has(String(dto.securityMarking)) ? String(dto.securityMarking) : null;
    const disposalClassId = String(dto?.disposalClassId ?? '').trim() || null;
    return this.tenant.withUser(council, userId, async (c) => {
      /* ----------------------------------------------------------------------
       * THE FREE-TEXT REFERENCE IS MAINTAINED FROM THE CLASS, NEVER BESIDE IT.
       *
       * Before migration 0216 `disposal_class` was typed by hand, and it stays —
       * it is what travels onto every document's records metadata, into the EDRMS
       * export and onto a destruction certificate, where "FA450 12.3.1" is
       * meaningful and a uuid is not.
       *
       * Once a real class is chosen, the text is DERIVED from it rather than left
       * to be typed as well. Two hand-maintained copies of the same fact is how a
       * council ends up with a mapping whose id says FA450 12.3.1 and whose label
       * says GA28 8.4.2, and the label is the half that reaches the EDRMS.
       * -------------------------------------------------------------------- */
      let disposalText: string | null = dto?.disposalClass || null;
      if (disposalClassId) {
        const cls = (await c.query(
          `SELECT c.class_no, a.number FROM disposal.class c
             JOIN disposal.authority a ON a.id = c.authority_id WHERE c.id = $1`, [disposalClassId])).rows[0];
        if (!cls) throw new Error('That disposal class no longer exists. Choose one from an authority whose classes have been loaded.');
        disposalText = `${cls.number} ${cls.class_no}`;
      }
      if (dto?.id) {
        const r = await c.query(
          `UPDATE platform.record_class_map
              SET register_code=$2, document_type=$3, record_class=$4, disposal_class=$5,
                  security_marking=$6, container_pattern=$7, note=$8, is_active=$9,
                  disposal_class_id=$10, updated_at=now()
            WHERE id=$1 RETURNING id`,
          [dto.id, register, docType, recordClass, disposalText, marking,
           dto?.containerPattern || null, dto?.note || null, dto?.isActive !== false, disposalClassId]);
        return { id: r.rows[0]?.id ?? null };
      }
      // The two partial unique indexes are what refuse a second fallback row for
      // a register (0214). ON CONFLICT names them explicitly rather than relying
      // on a composite UNIQUE that would not fire — in PostgreSQL NULL does not
      // collide with itself, which is how this project got fifteen fallbacks for
      // one register three times before.
      const conflict = docType
        ? `ON CONFLICT (register_code, document_type) WHERE document_type IS NOT NULL`
        : `ON CONFLICT (register_code) WHERE document_type IS NULL`;
      const r = await c.query(
        `INSERT INTO platform.record_class_map
           (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note, is_active, disposal_class_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ${conflict} DO UPDATE
            SET record_class=EXCLUDED.record_class, disposal_class=EXCLUDED.disposal_class,
                security_marking=EXCLUDED.security_marking, container_pattern=EXCLUDED.container_pattern,
                note=EXCLUDED.note, is_active=EXCLUDED.is_active,
                disposal_class_id=EXCLUDED.disposal_class_id, updated_at=now()
         RETURNING id`,
        [register, docType, recordClass, disposalText, marking,
         dto?.containerPattern || null, dto?.note || null, dto?.isActive !== false, disposalClassId]);
      return { id: r.rows[0].id };
    });
  }

  /**
   * Remove a mapping. A register's FALLBACK row is refused: without it a
   * document type nobody has mapped lands unclassified, silently, and the
   * register looks finished. Deactivate the typed rows instead.
   */
  async deleteClassMap(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const row = (await c.query(`SELECT register_code, document_type FROM platform.record_class_map WHERE id=$1`, [id])).rows[0];
      if (!row) return { ok: false, message: 'That mapping no longer exists.' };
      if (row.document_type === null) {
        return {
          ok: false,
          message: `“${registerLabel(row.register_code)}” needs a default classification: it is what applies when a `
            + `document type is not one the map names, and without it those documents are stored unclassified. `
            + `Change it instead of deleting it.`,
        };
      }
      await c.query(`DELETE FROM platform.record_class_map WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  // =========================================================================
  //  Where the council actually is
  // =========================================================================
  /**
   * The capture position, for the administration screen and for anybody about to
   * quote a council for an EDRMS migration.
   *
   * `uncaptured` is one anti-join per record column. It is a scan, and it is
   * deliberately here rather than avoided: an administration screen that loads
   * in two seconds and tells the truth is worth more than one that loads
   * instantly and cannot answer the only question a records officer has.
   */
  async position(council: string) {
    const summary = (await this.tenant.query<any>(council,
      `SELECT count(*)::int                                                  AS total,
              count(*) FILTER (WHERE metadata_source = 'derived')::int        AS derived,
              count(*) FILTER (WHERE metadata_source = 'migrated')::int       AS migrated,
              count(*) FILTER (WHERE metadata_source = 'edited')::int         AS edited,
              count(*) FILTER (WHERE metadata_source = 'captured')::int       AS captured,
              count(*) FILTER (WHERE record_class IS NULL)::int               AS unclassified,
              count(*) FILTER (WHERE custodian = 'edrms')::int                AS inEdrms
         FROM platform.record_metadata`))[0];

    const byRegister = await this.tenant.query<any>(council,
      `SELECT m.register_code AS "registerCode",
              count(*)::int AS documents,
              count(*) FILTER (WHERE m.metadata_source = 'derived')::int AS derived,
              count(*) FILTER (WHERE m.record_class IS NULL)::int        AS unclassified
         FROM platform.record_metadata m
        GROUP BY m.register_code
        ORDER BY count(*) DESC`);

    const columns: Array<{ table: string; column: string; label: string; files: number; uncaptured: number }> = [];
    let uncaptured = 0;
    for (const col of RECORD_COLUMNS) {
      const r = (await this.tenant.query<any>(council,
        `SELECT count(*)::int AS files,
                count(*) FILTER (WHERE m.row_id IS NULL)::int AS uncaptured
           FROM ${col.table} t
           LEFT JOIN platform.record_metadata m
                  ON m.blob_table = $1 AND m.blob_column = $2 AND m.row_id = t.id
          WHERE ${col.records.presentSql}`,
        [col.table, col.column]))[0];
      columns.push({ table: col.table, column: col.column, label: col.label, files: r.files, uncaptured: r.uncaptured });
      uncaptured += r.uncaptured;
    }

    // Which registers have no default classification. The seed ships one for
    // every register LGERP knows about; this names the ones a council has
    // deleted or that a new register has arrived without.
    const mapped = new Set((await this.tenant.query<any>(council,
      `SELECT lower(register_code) AS r FROM platform.record_class_map WHERE document_type IS NULL AND is_active`))
      .map((r) => r.r));
    const seen = new Set<string>([...KNOWN_REGISTERS, ...byRegister.map((r: any) => r.registerCode)]);
    const missingFallback = [...seen].filter((r) => !mapped.has(String(r).toLowerCase())).sort();

    // The one number that says how far a council is from an EDRMS migration.
    // The shipped map ships with NO disposal classes on purpose (see
    // db/seed/0095_record_classification.sql): a disposal class is a reference
    // into a legal instrument and LGERP has no business inventing one. This is
    // the list a records manager works through at implementation.
    const noDisposal = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM platform.record_class_map
        WHERE is_active AND (disposal_class IS NULL OR btrim(disposal_class) = '')`))[0].n;

    // The same question asked of the REAL class rather than the label (0216). A
    // mapping can carry a typed reference and still not sentence anything, which
    // is precisely the state a council upgrading into the disposal module is in:
    // the label was filled in years ago and there is no class behind it. Both
    // numbers are reported because they mean different work.
    const noDisposalClass = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM platform.record_class_map
        WHERE is_active AND disposal_class_id IS NULL`))[0].n;

    return { ...summary, uncaptured, columns, byRegister, missingFallback,
             mappingsWithoutDisposal: noDisposal, mappingsWithoutDisposalClass: noDisposalClass };
  }

  // =========================================================================
  //  Internals
  // =========================================================================
  /** Run on the caller's transaction when there is one, otherwise on the pool. */
  private async run<T>(council: string, sql: string, params: any[], client?: { query: PoolClient['query'] } | null): Promise<T[]> {
    if (client) return (await client.query(sql, params)).rows as T[];
    return this.tenant.query<T>(council, sql, params);
  }

  /**
   * Everything one record_metadata row needs, resolved. Shared by capture, the
   * migration loader and the backfill so that a document cannot be described
   * differently depending on which of them saw it first.
   *
   * `cache` memoises the class lookup across one batch. It is deliberately
   * per-call rather than a service-level cache: a records manager who corrects
   * the map must see the correction on the very next upload, and a stale
   * classification is a retention decision made on out-of-date rules.
   */
  async composeRow(
    council: string, spec: BlobColumn & { records: RecordsSpec }, req: CaptureRequest,
    ctx: RowContext | null, client: { query: PoolClient['query'] } | null,
    cache?: Map<string, ClassMatch>,
    /** The mapping on this record's own TYPE, where the council has set one.
     *  Optional so every existing caller (the migration loader, the backfill,
     *  the tests) keeps working exactly as it did and simply gets the
     *  classification map, which is what it got before. */
    typeMapping?: TypeMapping | null,
  ) {
    const register = normaliseRegister(req.registerCode ?? ctx?.register, spec.records.register);
    const documentType = (req.documentType ?? ctx?.document_type ?? null) || null;
    // A separator that cannot occur in a register code or a document type, so
    // two different keys can never collide into one cached classification.
    const cacheKey = `${register}\u0000${(documentType ?? '').toLowerCase()}`;
    let cls = cache?.get(cacheKey);
    if (!cls) {
      cls = await this.classFor(council, register, documentType, client);
      cache?.set(cacheKey, cls);
    }

    const reference = (req.externalContainer ?? ctx?.reference ?? null) || null;
    const documentDate = toDate(req.documentDate ?? ctx?.document_date ?? null);

    // The row's own marking, unless the class map has an opinion — a whole class
    // can be more sensitive than the register it sits in. An explicit marking
    // from the write site beats both, because the write site knows things the
    // row does not.
    const marking = pickMarking(req.securityMarking) ?? pickMarking(cls.securityMarking) ?? pickMarking(ctx?.marking) ?? 'council';

    const title = (req.title && String(req.title).trim())
      || composeTitle({
        documentType,
        registerLabel: registerLabel(register) || spec.records.registerLabel,
        subject: ctx?.subject ?? reference,
        fileName: ctx?.file_name ?? null,
        documentDate,
      });

    /* ------------------------------------------------------------------------
     * THE RECORD'S OWN TYPE BEATS THE REGISTER'S CLASSIFICATION MAP.
     *
     * "A Development Application files at 450.12.01" is a decision about THIS
     * record; "planning documents file at X" is what answers for the ones nobody
     * has decided about. So a type mapping, where the council has set one,
     * supplies the classification — and only where it actually names one: a
     * mapping that records nothing but the EDRMS record type leaves the
     * classification to the map rather than blanking it, because "no opinion"
     * and "unclassified" are not the same statement.
     *
     * The DISPOSAL CLASS is not decided here at all any more. What is set below
     * is the classification map's reference, and `captureBatch` overwrites it
     * with the reference of the class `disposal.class_for_record` actually
     * resolved — the same class the sentence is made under. One resolution, so
     * the description and the sentence cannot name two different classes; see
     * the header and `filedUnder`.
     *
     * The SECURITY MARKING is deliberately NOT taken from here. A marking is a
     * fact about the document (a photo a resident can already see is public; a
     * personnel document is confidential), not about the kind of record it
     * belongs to, and the classification map is where a council raises a whole
     * class. Letting the type mapping override it would make one resident's
     * photograph confidential because of what somebody typed on a request type.
     * ---------------------------------------------------------------------- */
    const recordClass = typeMapping?.recordClass ?? cls.recordClass;
    /* THE CLASS THE SENTENCE IS MADE UNDER, WRITTEN AS A PERSON READS IT.
     *
     * `classRef` is the reference of the class `disposal.class_for_record`
     * actually resolved — the same one `sentenceCaptured` sentences to. Where it
     * resolved nothing, the classification map's own text stands: a council that
     * typed 'FA450 12.3.1' into the map years ago and never pointed it at a
     * loaded class keeps their own words on the document, and is still correctly
     * counted as having nothing to sentence it with. */
    const disposalClass = typeMapping?.classRef ?? cls.disposalClass;

    // The EDRMS container, from the type mapping's container where the council
    // named one, otherwise from the class's pattern. 'Property {ref}' becomes
    // 'Property P100001'. With no pattern the bare business reference is the
    // container, which is what a council with no naming convention wants.
    const pattern = typeMapping?.containerPattern ?? cls.containerPattern;
    const container = pattern && reference
      ? pattern.replace(/\{ref\}/g, reference).slice(0, 400)
      : reference;

    return {
      blobTable: req.blobTable,
      blobColumn: req.blobColumn,
      rowId: req.rowId,
      title: title.slice(0, 400),
      documentDate,
      /**
       * AUTHOR IS LEFT BLANK UNLESS SOMEBODY ACTUALLY KNOWS IT.
       *
       * The uploader is not the author: an officer who scans a resident's letter
       * is not its author, and writing their name here would make the register
       * confidently wrong about every document in it. It is also the one field
       * that would put a RESIDENT'S NAME into a table an export walks, on a
       * service request that may later be corroborated by a second household —
       * and a duplicate report must never reveal the first reporter. So it is
       * populated only from a cutover manifest or from a person typing it.
       */
      author: (req.author && String(req.author).trim().slice(0, 200)) || null,
      registeredBy: req.registeredBy || null,
      registerCode: register,
      documentType,
      recordClass,
      disposalClass,
      securityMarking: marking,
      externalContainer: container,
      /**
       * WHAT THE COUNCIL'S EDRMS CALLS THIS KIND OF RECORD.
       *
       * The other branch of the requirement — "classified correctly, OR mapped
       * to the correct EDRMS". `disposal.type_sentence` has carried it beside the
       * container since 0219 as "the same decision, asked once", and only the
       * container ever reached the document: the record type stayed on a
       * configuration screen, so a council running Content Manager had half the
       * answer on the document and half somewhere the export does not walk.
       *
       * Only from the mapping. There is no sensible default and inventing one
       * would name a record type in somebody else's system that may not exist.
       */
      edrmsRecordType: typeMapping?.edrmsRecordType ?? null,
      sourceSystem: req.sourceSystem || null,
      sourceReference: req.sourceReference || null,
    };
  }

  /**
   * Write rows. One statement whatever the count, because the backfill's whole
   * affordability is that five hundred documents cost one round trip.
   *
   * The conflict clause is where `metadata_source` earns its keep:
   *
   *   derived  — DO NOTHING. The backfill is a guess and must never overwrite
   *              anything, captured or edited. It only ever fills gaps.
   *   others   — DO UPDATE, but only where the stored row is not 'edited'. A
   *              person's correction outranks a re-run of a manifest and
   *              outranks a second capture. The guard is IN THE STATEMENT, so
   *              two paths racing cannot both conclude it was safe.
   */
  async insertMany(
    council: string, rows: Array<Awaited<ReturnType<RecordMetadataService['composeRow']>>>,
    source: MetadataSource, client: { query: PoolClient['query'] } | null,
  ): Promise<number> {
    if (!rows.length) return 0;
    const conflict = source === 'derived'
      ? `ON CONFLICT (blob_table, blob_column, row_id) DO NOTHING`
      : `ON CONFLICT (blob_table, blob_column, row_id) DO UPDATE
            SET title              = EXCLUDED.title,
                document_date      = EXCLUDED.document_date,
                author             = COALESCE(EXCLUDED.author, platform.record_metadata.author),
                register_code      = EXCLUDED.register_code,
                document_type      = EXCLUDED.document_type,
                record_class       = EXCLUDED.record_class,
                disposal_class     = EXCLUDED.disposal_class,
                security_marking   = EXCLUDED.security_marking,
                external_container = EXCLUDED.external_container,
                -- COALESCE, not a plain overwrite: a council that has configured
                -- an EDRMS record type on the mapping and later removes the
                -- mapping row should not have the record type silently stripped
                -- off documents that were already captured into that system.
                edrms_record_type  = COALESCE(EXCLUDED.edrms_record_type, platform.record_metadata.edrms_record_type),
                source_system      = COALESCE(EXCLUDED.source_system, platform.record_metadata.source_system),
                source_reference   = COALESCE(EXCLUDED.source_reference, platform.record_metadata.source_reference),
                metadata_source    = EXCLUDED.metadata_source,
                updated_at         = now()
          WHERE platform.record_metadata.metadata_source <> 'edited'`;

    const cols = <T,>(f: (r: any) => T) => rows.map(f);
    const res = await this.run<any>(council,
      `INSERT INTO platform.record_metadata
         (blob_table, blob_column, row_id, title, document_date, author, registered_by,
          register_code, document_type, record_class, disposal_class, security_marking,
          external_container, edrms_record_type, source_system, source_reference, metadata_source)
       SELECT * FROM unnest(
         $1::text[], $2::text[], $3::uuid[], $4::text[], $5::date[], $6::text[], $7::uuid[],
         $8::text[], $9::text[], $10::text[], $11::text[], $12::text[], $13::text[], $14::text[],
         $15::text[], $16::text[], $17::text[])
       ${conflict}
       RETURNING 1 AS n`,
      [cols((r) => r.blobTable), cols((r) => r.blobColumn), cols((r) => r.rowId),
       cols((r) => r.title), cols((r) => r.documentDate), cols((r) => r.author), cols((r) => r.registeredBy),
       cols((r) => r.registerCode), cols((r) => r.documentType), cols((r) => r.recordClass),
       cols((r) => r.disposalClass), cols((r) => r.securityMarking), cols((r) => r.externalContainer),
       cols((r) => r.edrmsRecordType), cols((r) => r.sourceSystem), cols((r) => r.sourceReference),
       rows.map(() => source)],
      client);
    return res.length;
  }
}

/* ---------------------------------------------------------------------------
 * Helpers
 * ------------------------------------------------------------------------ */

/** 'YYYY-MM-DD' or null. Dates come back from pg as strings (see
 *  tenant.service.ts) and arrive from manifests as either. */
function toDate(v: string | Date | null | undefined): string | null {
  if (!v) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  const s = String(v).trim();
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

function pickMarking(v: string | null | undefined): string | null {
  const s = String(v ?? '').trim();
  return MARKINGS.has(s) ? s : null;
}

/**
 * THE DEFAULT TITLE.
 *
 *   's10.7 certificate — 12 Smith Street — 14/08/2019'
 *
 * Composed from what the register already knows: the kind of document, the
 * record it is filed against, and the date on it. A default that is right nine
 * times in ten is what makes this survive contact with a busy officer — one
 * that is usually wrong trains people to retype every title, and then nobody
 * types any of them.
 *
 * The fallbacks are ordered by how much they actually tell somebody:
 *   document type  →  what kind of thing this is;
 *   register       →  when there is a subject to pair it with;
 *   file name      →  when there is neither, because 'rates-notice-2021' is
 *                     still better than 'Property'.
 * The extension is dropped: '.pdf' in a record title is noise.
 */
export function composeTitle(p: {
  documentType: string | null;
  registerLabel: string;
  subject: string | null;
  fileName: string | null;
  documentDate: string | null;
}): string {
  const type = (p.documentType ?? '').trim();
  const subject = (p.subject ?? '').trim();
  const stem = (p.fileName ?? '').trim().replace(/\.[A-Za-z0-9]{1,8}$/, '').replace(/[_-]+/g, ' ').trim();
  const date = p.documentDate ? auDate(p.documentDate) : '';

  const head = type || (subject ? p.registerLabel : (stem || p.registerLabel));
  const parts = [head];
  if (subject) parts.push(subject);
  if (date) parts.push(date);
  const title = parts.filter(Boolean).join(' — ').trim();
  // NOT NULL on the column, and a record with no title at all is a record
  // nobody can find. There is always something.
  return title || stem || p.registerLabel || 'Document';
}

/** dd/mm/yyyy — what a NSW council writes on a document. */
function auDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}
