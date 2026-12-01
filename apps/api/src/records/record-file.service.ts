import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CLASS_COLUMNS, classRef } from '../disposal/disposal.sql';
import { withClassPhrase } from '../disposal/disposal.vocabulary';
import { KNOWN_REGISTERS, normaliseRegister, registerLabel } from './record-registers';
/* THE RECORD-LEVEL ANSWER, FROM THE ONE PLACE IT IS COMPOSED.
 *
 * This list is drawn on twelve registers; the Records classification & disposal
 * panel is drawn on two. So on ten of them a document's own "Filed under" was
 * visible and the answer to "what is this RECORD classified as, and how long is
 * it kept" was nowhere at all. Carrying it on this response is what gives all
 * twelve the same answer in the same words, for the price of two small
 * statements and no second walk. See disposal/record-headline.ts. */
import { isRecordsRegister, recordHeadline } from '../disposal/record-headline';
import { FILE_PARTS, fileRegisterOf, isPartEntity, partsOf } from './file-parts';
import { fileDocumentsCte } from './file-documents.sql';
import { FileRegistryService } from './file-registry.service';

/* =============================================================================
 * THE FILE.
 *
 * ========================== WHAT THIS ANSWERS ===============================
 *
 * "Everything on this record's file" — attached to the record itself, and to
 * anything raised under it — with, for each document: what it is, WHAT RAISED IT,
 * when, who by, how big, and what it is classified as and how long it is kept.
 *
 * A records specialist asked for it in these words:
 *
 *      "there may be all sorts of documents that are raised against that
 *       development application. All of them need to be registered correctly in
 *       the records tab, but also must sit within that development application…
 *       how do they access those documents if they don't have an existing EDRMS
 *       where there is integration?"
 *
 * An EDRMS gives a council the container. Without one, this is it.
 *
 * ==================== THE THING IT MUST NOT DO ==============================
 *
 * Return `property.attachment WHERE entity_code = 'planning_application'` and
 * call that the file. The referral response is on `da_referral`, the submission
 * on `da_submission`, the inspection report on `da_inspection`, the notification
 * letter on the correspondence that generated it. A tab showing four documents on
 * a file of eleven is worse than no tab at all: nothing looks wrong, and a
 * council answers a subpoena incompletely without knowing it did.
 *
 * So the set is `records.file_members()` — the file plus every part — and the FROM
 * clause is built from the one list of blob columns rather than from a join
 * written here. See records/file-documents.sql.ts for both.
 *
 * ============================== THE COST ====================================
 *
 * ONE statement per file view, whatever the file holds. The descent costs one
 * indexed lookup per KIND of part (nine for a development application); the
 * documents are then found by joining the blob tables to that small set through
 * `idx_attachment_register_record`. A DA with three hundred documents runs the
 * same statements as a DA with three — asserted in db/recordfiletest.js by
 * counting transactions on the database either side of the call, which is the
 * only measurement that cannot be argued with.
 *
 * ======================= NOTHING HERE IS RESIDENT-FACING ====================
 *
 * A file carries a neighbour's submission, an officer's inspection notes and a
 * party's contact details. It is reached on the staff module's own view
 * permission (planning.view for a DA), never by the portal, and no resident route
 * reads any of it. db/recordfiletest.js asserts that a resident portal session
 * cannot reach this endpoint at all — a submission on a DA is very often from a
 * member of the public, and their name and their words are not another
 * applicant's to read.
 * ===========================================================================*/

/** Filters a caller may narrow a file by. Everything is optional; a file with no
 *  filters is the whole file, which is the state an officer starts in. */
export interface FileQuery {
  /** One part's entity code ('da_referral'), or 'file' for the record's own
   *  documents. Anything else is ignored rather than refused: a stale filter
   *  from a bookmark should show the file, not an error. */
  part?: string | null;
  /** A disposal class id — "show me everything filed at 450.12.01". */
  classId?: string | null;
  /** Free text over the file name, the part it was raised on and the records
   *  title. This IS the search within the file. */
  q?: string | null;
  /**
   * MAY THIS PERSON PUT A DOCUMENT ON THIS FILE?
   *
   * Decided by the controller from the same permission the ONE uploader
   * (`POST /api/attachments`) will actually apply — the owning module's `.edit`
   * — and carried back on the response so a screen offers an upload control only
   * where the upload will succeed.
   *
   * It is answered here rather than on the screen because the screen kept
   * getting it wrong, and the two ways of getting it wrong are both bad. A rate
   * assessment's file was drawn with `canEdit={false}` written into the
   * component, so an officer holding `rates.edit` could see documents on an
   * assessment and not file one — "see, don't file". Guessing the other way
   * gives a viewer an upload control that answers 403, which reads as a broken
   * product rather than as a permission boundary. The server already knows the
   * answer; nothing else has to keep a copy of the rule.
   */
  canFile?: boolean;
}

@Injectable()
export class RecordFileService {
  constructor(
    private readonly tenant: TenantService,
    private readonly registry: FileRegistryService,
  ) {}

  /**
   * Is this something that HAS a file?
   *
   * A records register does. So does a part — opening the file of an orphaned
   * referral (one whose application_id is null) has to work, or a document
   * attached to it would exist and be reachable from nowhere. `records.file_of`
   * makes an orphan its own file for exactly that reason, and this must agree.
   */
  static fileEntityFor(raw: string): string | null {
    const k = normaliseRegister(raw, '');
    if (!k) return null;
    if (KNOWN_REGISTERS.includes(k) || isPartEntity(k)) return k;
    return null;
  }

  /** The register a file's documents are described and sentenced under. */
  static registerFor(raw: string): string {
    return fileRegisterOf(raw);
  }

  // =========================================================================
  //  The file
  // =========================================================================
  async file(council: string, registerRaw: string, recordId: string, q: FileQuery = {}) {
    const entity = RecordFileService.fileEntityFor(registerRaw);
    if (!entity) {
      throw new BadRequestException(
        `"${registerRaw}" is not a record LGERP keeps a file for. Files are the records registers `
        + `(records/record-registers.ts) and the parts raised on them (records/file-parts.ts).`);
    }
    if (!/^[0-9a-f-]{36}$/i.test(String(recordId ?? ''))) {
      throw new BadRequestException('A file is identified by its record id.');
    }
    // The walk reads records.file_parent, so the registry has to be in the
    // database before the first file view of the process — otherwise the descent
    // finds no parts and the file looks complete while being three quarters
    // empty, which is the one failure mode this whole package exists to end.
    await this.registry.ensure(council);

    const register = fileRegisterOf(entity);
    /* WHY A PART GETS NO RECORD-LEVEL ANSWER, rather than a plausible one.
     *
     * The headline resolves the record's own TYPE from its id, and an orphaned
     * referral's id is not an application's. Asked about a part, the resolution
     * would find no type, fall through to the register default and print that as
     * the answer, while every document on the part carries the class its real
     * parent's type gives it. That is two spellings of one decision on one
     * screen, which is the defect this whole area exists to end, so the honest
     * answer for a fragment is nothing at all. The screen already has `isPart`
     * and offers the way up to the file that does have the answer. */
    const headline = entity === register && isRecordsRegister(register)
      ? await recordHeadline(this.tenant, council, register, recordId)
      : null;
    const [documents, members] = await Promise.all([
      this.documents(council, entity, recordId),
      this.members(council, entity, recordId),
    ]);

    const filtered = applyFilters(documents, q);

    return {
      file: {
        entity,
        /** What the documents are DESCRIBED under, which is the file's register
         *  even when the file is an orphaned part — see fileRegisterOf. */
        register,
        registerLabel: registerLabel(register),
        recordId,
        /** True when this file is itself a part of something bigger, so a screen
         *  can offer the way up rather than presenting a fragment as the whole. */
        isPart: entity !== register,
        /** Whether the person asking may add a document — the module's own
         *  `.edit`, decided by the controller from the same map the uploader
         *  enforces. See FileQuery.canFile. */
        canFile: q.canFile === true,
      },
      /* ------------------------------------------------------------------
       * WHAT THE RECORD ITSELF IS FILED AS.
       *
       * The same four facts, under the same four names, as
       * `GET /api/disposal/record/...`, because they come out of the same
       * function. A screen can therefore print the record-level answer from
       * either response with one component and cannot make the two disagree.
       * Null on a part's file, for the reason given where they are read.
       * ---------------------------------------------------------------- */
      route: headline?.route ?? [],
      recordType: headline?.recordType ?? null,
      mapping: headline?.mapping ?? null,
      outcome: headline?.outcome ?? null,
      /**
       * WHERE A NEW DOCUMENT CAN GO. The file itself first, then each part that
       * exists on it — this is what the upload control offers, and it is why
       * attaching the referral response to the referral is one choice rather
       * than a different screen.
       */
      attachTo: [
        { entityCode: entity, recordId, label: 'The file itself', partLabel: null as string | null },
        ...members.filter((m) => m.depth > 0).map((m) => ({
          entityCode: m.memberEntity,
          recordId: m.memberRecordId,
          label: m.partName ? `${m.partLabel} — ${m.partName}` : m.partLabel,
          partLabel: m.partLabel,
        })),
      ],
      /** Every kind of part this register CAN have, whether or not one exists.
       *  An empty Referrals list is a fact about this application, not about the
       *  product, and a screen that cannot say so reads as broken. */
      partKinds: partsOf(entity).map((p) => ({ entityCode: p.childEntity, label: p.label, partLabel: p.partLabel })),
      documents: filtered,
      /** The filter controls, with counts, built from the WHOLE file rather than
       *  from the filtered set — a facet that vanishes when you use it is a
       *  filter nobody can get back out of. */
      facets: facets(documents),
      totals: totals(documents, filtered, governingClass(headline)),
    };
  }

  /** The file's parts, for the upload control and for the empty states. */
  private async members(council: string, entity: string, recordId: string) {
    return this.tenant.query<any>(council,
      `SELECT member_entity AS "memberEntity", member_record_id AS "memberRecordId",
              part_label AS "partLabel", part_name AS "partName", depth
         FROM records.file_members($1, $2::uuid)
        ORDER BY depth, part_label, part_name`,
      [entity, recordId]);
  }

  /**
   * EVERY DOCUMENT ON THE FILE, WITH WHAT RAISED IT AND WHAT IT IS FILED AS.
   *
   * One statement. The class shown is the EFFECTIVE one: the class the document
   * actually carries where it has been sentenced, and what
   * `disposal.class_for_record` would give it where it has not — so a file
   * uploaded five minutes ago says "will be filed at 450.12.01" rather than
   * showing a blank an officer cannot act on. `overridden` is what separates the
   * two facts a records officer needs kept apart: the mapping, and a decision
   * somebody made by hand.
   *
   * The retention sentence is composed by disposal.vocabulary.ts and by nothing
   * else. A class with two legs rendered as one of them is a destruction date
   * years early on a screen whose whole purpose is to be checked.
   */
  private async documents(council: string, entity: string, recordId: string) {
    const { sql, used } = fileDocumentsCte(entity);
    if (!used) return [];
    const rows = await this.tenant.query<any>(council,
      `${sql}
       SELECT d.blob_table AS "blobTable", d.blob_column AS "blobColumn", d.row_id AS "rowId",
              d.file_name  AS "fileName", d.mime_type AS "contentType", d.byte_size AS "byteSize",
              d.raised_at  AS "raisedAt",
              d.part_entity AS "partEntity", d.part_label AS "partLabel", d.part_name AS "partName",
              d.depth,
              -- The route that serves the bytes, with the row id in it. Built
              -- here rather than on the screen: the screen would need its own map
              -- of six blob tables to six controllers, and the seventh would be
              -- a file with no way to open it.
              CASE WHEN d.download_path IS NOT NULL
                   THEN replace(d.download_path, ':id', d.row_id::text) END AS "downloadPath",
              (d.mime_type LIKE 'image/%') AS "isImage",
              COALESCE(up.display_name, m.author)   AS "raisedBy",
              (m.row_id IS NOT NULL) AS described,
              m.title, m.document_type AS "documentType", m.document_date AS "documentDate",
              m.security_marking AS "marking",
              -- WHICH SYSTEM IS ANSWERABLE FOR THIS DOCUMENT. Once custodian
              -- reads 'edrms' the council's records system owns the disposal and
              -- what LGERP holds is a cache, so this list must not offer to
              -- record a trigger date against it: the date would be written into
              -- a sentence that no longer governs anything.
              m.custodian, m.edrms_record_number AS "edrmsRecordNumber",
              s.state, s.sentence_source AS "sentenceSource", s.due_on AS "dueOn",
              s.sentenced_at AS "sentencedAt", su.display_name AS "sentencedBy", s.note,
              (s.sentence_source = 'manual') AS overridden,
              (s.row_id IS NOT NULL) AS sentenced,
              ${CLASS_COLUMNS}
         FROM doc d
         LEFT JOIN platform.record_metadata m
                ON m.blob_table = d.blob_table AND m.blob_column = d.blob_column AND m.row_id = d.row_id
         LEFT JOIN disposal.record_sentence s
                ON s.blob_table = d.blob_table AND s.blob_column = d.blob_column AND s.row_id = d.row_id
         /* THE CLASS THE DOCUMENT CARRIES, OR — for one nothing has sentenced
          * yet — THE ONE THE PASS WOULD ACTUALLY APPLY.
          *
          * Two different facts, resolved separately, because only one of them is
          * a promise:
          *
          *   s.class_id      A FACT. The document carries this class: a person or
          *                   the pass put it there and the disposal register
          *                   names it. It is shown as it stands even if the class
          *                   has since been switched off, because that is what the
          *                   record says and hiding it would make a sentence
          *                   somebody has to answer for disappear from the screen.
          *
          *   class_for_record  A PROMISE — "will be filed as". It has to survive
          *                   the guard the sentencing statement applies AFTERWARDS
          *                   (dc.is_active AND NOT dc.is_heading, in
          *                   sentence-backfill.service.ts and in
          *                   record-metadata.service.ts). Without it, a
          *                   classification map pointed at a HEADING — 443 of the
          *                   1,491 published rows are functions and activities,
          *                   which carry no period and authorise nothing — or at a
          *                   class a council has since switched off made the file
          *                   say "will be filed as X" for a class that would never
          *                   be applied to anything. The counts on the Records tab
          *                   were honest about it (they count exactly that record
          *                   as UNMAPPED); only this per-row promise was not, so
          *                   an officer read "will be filed as 450.09.08" beside a
          *                   number telling them nothing was mapped.
          *
          * Resolved in a LATERAL rather than inside the COALESCE so the guard
          * cannot leak onto the carried class. */
         LEFT JOIN LATERAL (
           SELECT COALESCE(
                    s.class_id,
                    (SELECT pc.id FROM disposal.class pc
                      WHERE pc.id = disposal.class_for_record(d.blob_table, d.row_id,
                                                              m.register_code, m.document_type)
                        AND pc.is_active AND NOT pc.is_heading)) AS class_id) eff ON true
         LEFT JOIN disposal.class c ON c.id = eff.class_id
         LEFT JOIN disposal.authority a ON a.id = c.authority_id
         LEFT JOIN platform.app_user up ON up.id = d.raised_by
         LEFT JOIN platform.app_user su ON su.id = s.sentenced_by
        -- Date order, newest first. A file is read from the top by somebody
        -- asking what has happened lately; the file name breaks the tie so two
        -- documents uploaded in the same second do not swap places between two
        -- loads of the same screen.
        ORDER BY d.raised_at DESC NULLS LAST, d.file_name`,
      [entity, recordId]);

    return rows.map((r) => ({
      ...withClassPhrase(r),
      classRef: r.classId ? classRef(r.authority, r.classNo) : null,
      /** True where the document has NOT been sentenced and the class shown is
       *  what the mapping WOULD give it. The screen says "will be filed as",
       *  because a promise and a fact are not the same evidence. */
      prospective: !r.sentenced && !!r.classId,
    }));
  }
}

/* ---------------------------------------------------------------------------
 * FILTERING, IN THE API RATHER THAN IN SQL.
 *
 * A file is tens of documents, not thousands: the biggest DA a council has still
 * fits in one response, and the whole set has to be fetched anyway to build the
 * facet counts honestly. Pushing the filters into the query would mean a second
 * query for the counts, and two queries that can disagree about the same file.
 *
 * If a council ever holds a file large enough for this to matter, the fix is
 * paging in `records.file_members` — not a filter here that quietly reports on a
 * slice.
 * ------------------------------------------------------------------------- */
function applyFilters(rows: any[], q: FileQuery) {
  let out = rows;
  const part = String(q?.part ?? '').trim().toLowerCase();
  if (part === 'file') out = out.filter((r) => r.depth === 0);
  else if (part && (isPartEntity(part) || FILE_PARTS.some((p) => p.childEntity === part))) {
    out = out.filter((r) => r.partEntity === part);
  }
  const cls = String(q?.classId ?? '').trim();
  if (cls) out = out.filter((r) => String(r.classId ?? '') === cls);
  const text = String(q?.q ?? '').trim().toLowerCase();
  if (text) {
    out = out.filter((r) => [r.fileName, r.title, r.partLabel, r.partName, r.documentType, r.classRef, r.className]
      .some((v) => String(v ?? '').toLowerCase().includes(text)));
  }
  return out;
}

/** What the file can be narrowed by, counted over the WHOLE file. */
function facets(rows: any[]) {
  const parts = new Map<string, { key: string; label: string; count: number }>();
  const classes = new Map<string, { key: string; label: string; count: number }>();
  for (const r of rows) {
    const pKey = r.depth === 0 ? 'file' : String(r.partEntity);
    const pLabel = r.depth === 0 ? 'The file itself' : String(r.partLabel || r.partEntity);
    const p = parts.get(pKey) ?? { key: pKey, label: pLabel, count: 0 };
    p.count++; parts.set(pKey, p);
    if (r.classId) {
      const cKey = String(r.classId);
      const c = classes.get(cKey) ?? { key: cKey, label: [r.classRef, r.className].filter(Boolean).join(' '), count: 0 };
      c.count++; classes.set(cKey, c);
    }
  }
  return {
    parts: [...parts.values()].sort((a, b) => (a.key === 'file' ? -1 : b.key === 'file' ? 1 : a.label.localeCompare(b.label))),
    classes: [...classes.values()].sort((a, b) => a.label.localeCompare(b.label)),
  };
}

/**
 * The counts a person reads above the list.
 *
 * `documents` is the WHOLE file and `showing` is what the filters left, because
 * a file that says "6 documents" while a filter is on is a file somebody will
 * quote in a discovery response.
 */
function totals(all: any[], shown: any[], governing: string | null) {
  return {
    documents: all.length,
    showing: shown.length,
    onTheRecord: all.filter((r) => r.depth === 0).length,
    onParts: all.filter((r) => r.depth > 0).length,
    described: all.filter((r) => r.described).length,
    sentenced: all.filter((r) => r.sentenced).length,
    overridden: all.filter((r) => r.overridden).length,
    unclassified: all.filter((r) => !r.classId).length,
    /* HOW MANY ACTUALLY CARRY THE RECORD'S OWN CLASS, and how many are only
     * PROMISED it. Counted here on the same two rules the Records classification
     * & disposal panel counts them on (record-disposal.service.ts), because the
     * two are read one tab apart about the same documents and a council reading
     * different arithmetic on each has no way to know which to believe.
     *
     * `sentenced` and not merely `classId`, because a row can now carry a class
     * it has only been promised; and `!!r.classId` on the promise as well as the
     * equality, because on an unmapped record `governing` is null AND the
     * promised class is null, and a bare comparison would match null against
     * null and report every unsentenced document as about to inherit something. */
    inheriting: all.filter((r) => r.sentenced && r.classId === governing && r.sentenceSource !== 'manual').length,
    willInherit: all.filter((r) => !r.sentenced && !!r.classId && r.classId === governing).length,
    bytes: all.reduce((n, r) => n + Number(r.byteSize || 0), 0),
  };
}

/**
 * WHAT THE DOCUMENTS ON THIS FILE ARE MEANT TO BE ON.
 *
 * Where an outcome has decided, that is the governing class and the lodgement
 * mapping is history: counting against the mapping would report every document
 * on a refused application as NOT inheriting, on a screen whose whole job is to
 * make the numbers add up. Null on a part's file, where there is no record-level
 * answer to count against, and the two counts are then both nil rather than
 * accidentally counting unsentenced documents as about to inherit nothing.
 */
function governingClass(headline: { mapping: { classId: string | null }; outcome: Record<string, unknown> | null } | null): string | null {
  if (!headline) return null;
  const fromOutcome = headline.outcome?.classId;
  return (typeof fromOutcome === 'string' ? fromOutcome : null) ?? headline.mapping.classId ?? null;
}
