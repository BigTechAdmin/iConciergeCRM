import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { SentencingService } from './sentencing.service';
import { ResentenceService } from './resentence.service';
import { CLASS_COLUMNS, classRef } from './disposal.sql';
import { withClassPhrase } from './disposal.vocabulary';
import { registerLabel, normaliseRegister } from '../records/record-registers';
import { fileDocumentsCte } from '../records/file-documents.sql';
import { FileRegistryService } from '../records/file-registry.service';
import { RECORDS_REGISTERS, routesForRegister } from './type-registry';
/* THE RECORD-LEVEL ANSWER, WHICH THIS SERVICE NO LONGER OWNS ALONE.
 *
 * The mapping, its provenance, the record's type and what its outcome filed it
 * as used to be composed here, which is why they could only be read on the two
 * screens that call this endpoint. The Documents list is drawn on twelve
 * registers and could not print any of it. It now can, because both endpoints
 * call the same function: see disposal/record-headline.ts, and the records
 * specialist's rule quoted at the top of it. */
import { recordHeadline } from './record-headline';

/* =============================================================================
 * WHAT THIS RECORD IS FILED AS, ON THE RECORD ITSELF.
 *
 * ========================= WHY THIS EXISTS =================================
 *
 * The mapping was already right and already worked: migration 0222 resolves a
 * document's class through its record's type, and the bulk pass applies it. It
 * was also completely invisible. A records specialist opened a Development
 * Application — DA-2026/0001 — and there was NOTHING on the record saying what
 * it is filed as or how long it is kept. The only screen that showed it was the
 * type-configuration screen, which is the right place to SET the decision and
 * the wrong place for it to be the only place you can SEE it: nobody opens
 * Administration to answer "what happens to this file".
 *
 * So this answers, for one business record:
 *
 *   • what it is classified as and sentenced under, in plain English —
 *     "450.28.03 Abandoned vehicles · destroy 7 years after the Completed Date";
 *   • that its documents inherit it, and how many currently do;
 *   • WHERE that came from — this type's mapping, the register's mapping, the
 *     classification map, or nothing — and where to go and fix it;
 *   • which documents have been filed somewhere else BY HAND, because that is a
 *     decision somebody made and a panel that hid it would be a panel that lies.
 *
 * ======================= THE WORDS ARE NOT WRITTEN HERE =====================
 *
 * Every retention sentence on this screen comes out of disposal.vocabulary.ts —
 * `retentionPhrase` folded over the whole trigger set, `triggerLines` for the
 * legs. A class with two triggers ("25 years after Date of Birth, or 7 years
 * after Termination Date — whichever is later") must never be rendered as one of
 * them: that is a screen showing a date eighteen years earlier than the one the
 * authority gives. Composing a second phrase here would be a second chance to
 * get that wrong, on the screen an officer actually reads.
 *
 * ==================== THE OVERRIDE, AND WHY IT IS GUARDED ===================
 *
 * A single document on a request genuinely can belong to a different class — one
 * piece of legal advice on an otherwise ordinary request. Overriding it is
 * recorded as `sentence_source='manual'` (0215) so it reads as a decision with a
 * name and a date on it, and migration 0225 stops a later mapping change
 * silently undoing it.
 *
 * It still cannot SHORTEN a retention on one click. The comparison is
 * ResentenceService.compareToClass — the same rule that governs replacing a
 * superseded authority and changing a type's mapping, not a third opinion — and
 * anything it cannot prove is treated as a shortening.
 * ===========================================================================*/

/* -----------------------------------------------------------------------------
 * WHERE THE DOCUMENT LIST WENT, AND WHY.
 *
 * This service used to build its own union of the blob columns keyed on
 * (register, record id). That was right while a record's documents were exactly
 * the ones attached to the record ROW — and wrong the moment a document could be
 * raised on a PART of the record. A DA's referral response is attached to
 * `da_referral`; the old union did not match it, so this panel would have said
 * "4 documents on this record" beside a Documents tab listing eleven.
 *
 * Two screens disagreeing about how many documents a file holds is worse than
 * either being wrong alone: an officer has no way to know which number to
 * believe, and the smaller one is the one that gets quoted in a discovery
 * response. So the FROM clause is now built in exactly one place —
 * records/file-documents.sql.ts — and both screens import it. The class columns
 * moved to disposal.sql.ts for the same reason.
 * -------------------------------------------------------------------------- */

@Injectable()
export class RecordDisposalService {
  private readonly log = new Logger('RecordDisposal');

  constructor(
    private readonly tenant: TenantService,
    private readonly sentencing: SentencingService,
    private readonly resentencing: ResentenceService,
    /** The containment registry has to be in the database before the walk can
     *  find a record's parts — see FileRegistryService. Without it this panel
     *  would count the record's own documents and quietly omit everything raised
     *  on it, which is the count that used to be wrong. */
    private readonly fileRegistry: FileRegistryService,
  ) {}

  // =========================================================================
  //  The panel on a business record
  // =========================================================================
  /**
   * What this record is filed as, what its documents inherit, and where that
   * came from.
   *
   * `register` is folded through the same alias map everything else uses, so a
   * caller passing 'da' and one passing 'planning_application' get the same
   * answer rather than one of them getting an empty panel.
   */
  async forRecord(council: string, registerRaw: string, recordId: string) {
    const register = normaliseRegister(registerRaw, '');
    if (!register) throw new BadRequestException('Which register is this record in?');
    if (!RECORDS_REGISTERS.includes(register)) {
      throw new BadRequestException(
        `"${registerRaw}" is not a records register LGERP knows about. The list is derived from `
        + `storage/attachment-columns.ts and records/record-registers.ts.`);
    }
    if (!/^[0-9a-f-]{36}$/i.test(String(recordId ?? ''))) {
      throw new BadRequestException('A record is identified by its id.');
    }

    /* The counts below are the FILE's counts, so the walk has to be able to see
     * this council's parts. Ensuring the registry here rather than trusting a
     * boot hook is what keeps this panel and the Documents tab arithmetically
     * identical whichever of the two a person opens first. */
    await this.fileRegistry.ensure(council);

    /* The mapping, its provenance, the record's own type and its outcome, from
     * the ONE composer both this panel and the Documents list read. */
    const { route, recordType, mapping, outcome } = await recordHeadline(this.tenant, council, register, recordId);
    const documents = await this.documents(council, register, recordId);

    /* The counts a person actually reads. "Inheriting" is the number that makes
     * the sentence above it true: a panel that says "destroy after 7 years" over
     * four documents, two of which are sentenced to something else, is a panel
     * that has told a half-truth. */
    /* WHAT THE DOCUMENTS ARE MEANT TO BE ON. Where an outcome has decided, that
     * is the governing class and the lodgement mapping is history — counting
     * against the mapping would report every document on a refused application
     * as NOT inheriting, on a panel whose whole job is to make the numbers add
     * up. */
    const governing = outcome?.classId ?? mapping.classId;
    /* `d.sentenced` and not `d.classId`, now that a row can carry a class it has
     * merely been PROMISED. "Inherits it" is a claim about what the disposal
     * register holds today, so it counts only documents that actually carry the
     * class; a promise counted here would report a record as fully sentenced
     * before a single sentence had been written. */
    const inheriting = documents.filter((d) => d.sentenced && d.classId === governing && d.sentenceSource !== 'manual').length;
    const overridden = documents.filter((d) => d.sentenceSource === 'manual').length;
    /* THE ANSWER TO "I JUST MAPPED THIS TYPE, WHY DOES THE RECORD SAY NOTHING".
     * A document filed before the mapping existed is sentenced by the catch-up
     * pass (sentence-backfill.service.ts) on the ordinary maintenance tick, not
     * at the moment the mapping is saved. Counted separately so the panel can
     * say the mapping HAS reached the document and is waiting to be applied,
     * rather than lumping it in with documents nothing will ever sentence. */
    /* `!!d.classId` and not only the equality: on a record whose type is not
     * mapped, `governing` is null AND the document's promised class is null, so
     * a bare comparison matches null against null and reports every unsentenced
     * document on an unmapped record as about to inherit something. */
    const willInherit = documents.filter((d) => !d.sentenced && !!d.classId && d.classId === governing).length;
    /* Unchanged in meaning: documents with no sentence row at all. `willInherit`
     * is a subset of it, so a screen printing both must subtract. */
    const unsentenced = documents.filter((d) => !d.sentenced).length;
    /* HOW MANY OF THESE ARE NO LONGER OURS. Counted here as well as shown per
     * document, because it changes what the sentence above the table MEANS: a
     * retention printed over four documents, two of which the EDRMS now holds,
     * is a rule LGERP will apply to two of them. Zero on every council that has
     * not switched the drop folder on, and the panel then says nothing at all. */
    const inEdrms = documents.filter((d) => d.custodian === 'edrms').length;

    return {
      register, registerLabel: registerLabel(register), recordId,
      /** Where a person goes to change this, named so the panel is not a dead end. */
      route,
      recordType,
      mapping,
      /** What HAPPENED to this record and what that filed it as, with the rule
       *  that decided it — so "why is this file kept for twenty years" is
       *  answered on the record rather than in an audit log. */
      outcome,
      documents,
      totals: {
        documents: documents.length,
        described: documents.filter((d) => d.described).length,
        inheriting, willInherit, overridden, unsentenced, inEdrms,
      },
    };
  }

  /**
   * THIS RECORD'S DOCUMENTS, AND WHAT EACH ONE IS ACTUALLY SENTENCED UNDER.
   *
   * "Actually" is the point. The panel above says what the record's mapping is;
   * these rows say what each file CARRIES, which is not always the same thing —
   * a file uploaded before the mapping was set has not been through a sentencing
   * pass, and one somebody overrode by hand belongs somewhere else on purpose.
   * A panel that only showed the mapping would be right about the rule and wrong
   * about the documents.
   *
   * ---- AND WHICH SYSTEM IS ANSWERABLE FOR IT ---------------------------------
   *
   * Custody comes back on these rows too, and it is answered HERE rather than by
   * the browser asking the EDRMS controller for it. Two reasons, and the first is
   * the one that matters:
   *
   *   • `GET /api/edrms/drop/document` opens on `disposal.view` or
   *     `admin.config`. This panel deliberately opens on `disposal.view` OR the
   *     register's own module view, so that the planning officer looking at the
   *     application can read it (record-disposal.controller.ts says why at
   *     length). A control fetched from the EDRMS route would therefore 403 for
   *     most of the people this panel was built for — and the question it answers
   *     is exactly the one the drop folder creates: did this document go to the
   *     records system, is it still waiting, or did it fail.
   *   • One query. A council that has never switched the adapter on gets NULL in
   *     every capture column and the panel renders nothing about it, rather than
   *     one request per document for an answer that is always "no".
   *
   * The capture half is the MOST RECENT row for this document. There is at most
   * one open capture (`uq_edrms_capture_open`) and any number of captured ones,
   * so newest-first is the only ordering that answers "where is it now".
   */
  private async documents(council: string, register: string, recordId: string) {
    const { sql, used } = fileDocumentsCte(register);
    if (!used) return [];
    return this.tenant.query<any>(council,
      `${sql}
       SELECT d.blob_table AS "blobTable", d.blob_column AS "blobColumn", d.row_id AS "rowId",
              d.file_name  AS "fileName",
              -- WHAT RAISED IT. The same words the Documents tab prints, from the
              -- same walk, so "3 of these are referral responses" is a fact both
              -- screens can be checked against rather than an assertion one of
              -- them makes alone.
              d.part_entity AS "partEntity", d.part_label AS "partLabel",
              d.part_name AS "partName", d.depth,
              (m.row_id IS NOT NULL)  AS described,
              m.title, m.document_type AS "documentType", m.document_date AS "documentDate",
              s.state, s.sentence_source AS "sentenceSource", s.due_on AS "dueOn",
              s.sentenced_at AS "sentencedAt", u.display_name AS "sentencedBy", s.note,
              (s.sentence_source = 'manual') AS overridden,
              -- WHETHER THE DOCUMENT CARRIES A SENTENCE AT ALL, kept as its own
              -- fact now that the class below may be a promise rather than one.
              -- Every count that means "nothing has sentenced this" reads THIS,
              -- not the absence of a class.
              (s.row_id IS NOT NULL) AS sentenced,
              -- WHICH SYSTEM IS ANSWERABLE FOR THIS DOCUMENT. Straight off the
              -- records description: once custodian reads 'edrms' the council's
              -- records system owns the disposal and what LGERP holds is a cache.
              m.custodian, m.edrms_record_number AS "edrmsRecordNumber",
              m.edrms_uri AS "edrmsUri", m.edrms_captured_at AS "edrmsCapturedAt",
              -- …and where it is on the way there. NULL for every document in a
              -- council that has not switched the drop folder on.
              cap.status AS "captureStatus", cap.status_detail AS "captureStatusDetail",
              cap.last_error AS "captureLastError", cap.written_at AS "captureWrittenAt",
              ${CLASS_COLUMNS}
         FROM doc d
         LEFT JOIN platform.record_metadata m
                ON m.blob_table = d.blob_table AND m.blob_column = d.blob_column AND m.row_id = d.row_id
         -- The newest capture for this document, on the same (table, column, row)
         -- identity everything else uses. idx_edrms_capture_identity exists for
         -- this question.
         LEFT JOIN LATERAL (
           SELECT ec.status, ec.status_detail, ec.last_error, ec.written_at
             FROM platform.edrms_capture ec
            WHERE ec.blob_table = d.blob_table AND ec.blob_column = d.blob_column AND ec.row_id = d.row_id
            ORDER BY ec.queued_at DESC, ec.id DESC
            LIMIT 1) cap ON true
         LEFT JOIN disposal.record_sentence s
                ON s.blob_table = d.blob_table AND s.blob_column = d.blob_column AND s.row_id = d.row_id
         /* THE CLASS THE DOCUMENT CARRIES, OR, for one nothing has sentenced
          * yet, THE ONE THE PASS WOULD ACTUALLY APPLY.
          *
          * Character for character the lateral RecordFileService uses, and it is
          * here for the reason that file's own header gives about counts: the
          * Documents section and this panel are drawn ONE ABOVE THE OTHER on a
          * service request, over the same documents. Until this was shared, they
          * disagreed. A records officer who mapped a request type and opened a
          * request of it read "FA450-17.02 · Will be destroy 7 years after
          * Completed Date" in the Documents list and "Not sentenced yet" in the
          * panel titled Records classification & disposal, four centimetres
          * apart, and the panel is the one that reads as the answer. The honest
          * report of a mapping that has not yet been applied is "will be", not a
          * blank that reads as a mapping that did not work.
          *
          * The guard on the promise is the point of the lateral, and it is not
          * optional: class_for_record will happily answer with a HEADING or a
          * class the council has switched off, and the sentencing pass then
          * refuses exactly that class afterwards. Promising a class that will
          * never be applied is worse than promising nothing. The carried class
          * (s.class_id) is never guarded: that is what the record SAYS, and a
          * sentence somebody has to answer for does not disappear from the
          * screen because its class was later retired. */
         LEFT JOIN LATERAL (
           SELECT COALESCE(
                    s.class_id,
                    (SELECT pc.id FROM disposal.class pc
                      WHERE pc.id = disposal.class_for_record(d.blob_table, d.row_id,
                                                              m.register_code, m.document_type)
                        AND pc.is_active AND NOT pc.is_heading)) AS class_id) eff ON true
         LEFT JOIN disposal.class     c ON c.id = eff.class_id
         LEFT JOIN disposal.authority a ON a.id = c.authority_id
         LEFT JOIN platform.app_user  u ON u.id = s.sentenced_by
        ORDER BY d.file_name`,
      [register, recordId])
      .then((rows) => rows.map((r) => ({
        ...withClassPhrase(r),
        classRef: r.classId ? classRef(r.authority, r.classNo) : null,
        /** True where the document has NOT been sentenced and the class shown is
         *  what the mapping WOULD give it. The screen says "will be", because a
         *  promise and a fact are not the same evidence, and the same word is
         *  used here as on the Documents list, so the two cannot be read as two
         *  different states of the same document. */
        prospective: !r.sentenced && !!r.classId,
      })));
  }

  // =========================================================================
  //  Overriding ONE document
  // =========================================================================
  /**
   * File one document somewhere else, on purpose.
   *
   * Refused without `confirmShorter` where the new class keeps the document for
   * LESS time than the one it is on — or where the two cannot be compared at
   * all, which is treated the same way. The verdict is
   * ResentenceService.compareToClass, the same rule as every other path that
   * moves a record between classes; a third opinion about what "shorter" means
   * is how one of the three ends up wrong.
   *
   * Written as `sentence_source='manual'` by SentencingService, which is also
   * what refuses a heading, an inactive class and an authority whose classes
   * were never loaded. Nothing about those checks is repeated here.
   */
  async override(council: string, userId: string | null,
                 key: { blobTable: string; blobColumn: string; rowId: string },
                 dto: any) {
    const classId = await this.classFromDto(council, dto);

    const current = (await this.tenant.query<any>(council,
      `SELECT s.class_id AS "classId", s.sentence_source AS "sentenceSource"
         FROM disposal.record_sentence s
        WHERE s.blob_table=$1 AND s.blob_column=$2 AND s.row_id=$3`,
      [key.blobTable, key.blobColumn, key.rowId]))[0] ?? null;

    /* NOTHING TO COMPARE IS NOT THE SAME AS A SHORTENING. A document that has
     * never been sentenced is not being moved off anything, so there is no
     * retention to shorten and no question to ask. compareToClass would report
     * it as not-comparable, which would put a confirmation in front of somebody
     * for a decision that cannot lose anything. */
    const verdict = current?.classId
      ? (await this.resentencing.compareToClass(council, classId, [current.classId]))[0] ?? {
          retentionChange: null, requiresConfirmation: true,
          reason: 'This document is not sentenced under any class LGERP can compare, so this is treated as a possible shortening.',
        }
      : null;

    if (verdict?.requiresConfirmation && dto?.confirmShorter !== true) {
      return {
        applied: false, requiresConfirmation: true, verdict,
        // The reason is printed AS THE COMPARISON WROTE IT. Lower-casing it to
        // graft it onto a sentence turned 'FA450-01.02' into 'fa450-01.02' —
        // a class reference a records officer would not recognise, in the one
        // message whose whole job is to be recognised and checked.
        message: `${verdict.reason || 'This change cannot be proved not to shorten the retention.'} `
          + `Confirm to go ahead.`,
      };
    }

    const sentence = await this.sentencing.sentenceRecord(council, userId, key, {
      classId, note: dto?.note ?? null, triggerDate: dto?.triggerDate ?? null, source: 'manual',
    });
    return {
      applied: true, requiresConfirmation: false, verdict, sentence,
      message: `This document is now filed under ${classRef(sentence.authorityNumber, sentence.classNo)} by hand. `
        + `It keeps that class when this record type's mapping changes — an override is a decision, and a mapping change is not a reason to undo it.`,
    };
  }

  /**
   * Put a document back to whatever its record's mapping says.
   *
   * The other half of an override, and it has to exist: without it a records
   * officer who overrode the wrong document has no way back to the answer the
   * council decided — migration 0225 deliberately stops a re-sentence moving a
   * manual sentence, so "map it again" would not do it.
   */
  async clearOverride(council: string, userId: string | null,
                      key: { blobTable: string; blobColumn: string; rowId: string }) {
    const row = (await this.tenant.query<any>(council,
      `SELECT m.register_code AS "registerCode", m.document_type AS "documentType",
              disposal.class_for_record(m.blob_table, m.row_id, m.register_code, m.document_type) AS "classId"
         FROM platform.record_metadata m
        WHERE m.blob_table=$1 AND m.blob_column=$2 AND m.row_id=$3`,
      [key.blobTable, key.blobColumn, key.rowId]))[0];
    if (!row) throw new BadRequestException('That file has no records description, so there is nothing to put back.');
    if (!row.classId) {
      throw new BadRequestException(
        'Nothing would sentence this document if the override were removed — its register and record type are not mapped to a class. '
        + 'Map them first, or the document would be left unsentenced.');
    }
    const sentence = await this.sentencing.sentenceRecord(council, userId, key, {
      classId: row.classId, source: 'mapped',
    });
    return { applied: true, sentence, message: 'The override is removed and the document follows its record’s mapping again.' };
  }

  /** A class from either half of the decision: the classification a person picks,
   *  or a schedule class directly for a council with no classification scheme.
   *  The refusals are worded as the mapping screen's are, because a records
   *  officer meeting them here is meeting the same rule. */
  private async classFromDto(council: string, dto: any): Promise<string> {
    const classificationId = String(dto?.classificationId ?? '').trim() || null;
    const classIdDirect = String(dto?.classId ?? '').trim() || null;
    if (!classificationId && !classIdDirect) {
      throw new BadRequestException('Choose the records classification, or the retention schedule class, this document belongs under.');
    }
    if (classIdDirect) return classIdDirect;
    const cl = (await this.tenant.query<any>(council,
      `SELECT cl.id, cl.number, cl.name, cl.class_id AS "classId", cl.schedule_class_no AS "scheduleClassNo"
         FROM disposal.classification cl WHERE cl.id = $1`, [classificationId]))[0];
    if (!cl) throw new BadRequestException('That classification is not in this council’s scheme any more.');
    if (!cl.classId) {
      throw new BadRequestException(
        `${cl.number} ${cl.name} has no retention schedule behind it`
        + `${cl.scheduleClassNo ? ` — it names ${cl.scheduleClassNo}, which is not in the register` : ''}. `
        + `Nothing filed there would be sentenced, so it cannot be used.`);
    }
    return String(cl.classId);
  }

  // =========================================================================
  //  Coverage — every register, and whether anything can sentence its documents
  // =========================================================================
  /**
   * EVERY RECORDS REGISTER, ITS ROUTE TO A MAPPING, AND WHAT ITS DOCUMENTS ARE
   * ACTUALLY DOING.
   *
   * The list is derived (type-registry.ts), so a register cannot be missing from
   * this screen because somebody forgot to add it — that is the defect this whole
   * package exists to close. What CAN still be true is that a register has a
   * route and nobody has used it, and that is what the counts are for:
   *
   *   `mapped: false` with documents in it is a register whose files are
   *   sentenced by nobody. Counted, named, and given the screen to fix it on —
   *   never left silent, because a council that cannot see it believes it has
   *   finished.
   */
  async registerCoverage(council: string) {
    const mappings = await this.tenant.query<any>(council,
      `SELECT ts.entity_code AS "entityCode", ts.type_key AS "typeKey", ts.type_label AS "typeLabel",
              cl.number AS "classificationNumber", cl.name AS "classificationName",
              ${CLASS_COLUMNS}
         FROM disposal.type_sentence ts
         LEFT JOIN disposal.classification cl ON cl.id = ts.classification_id
         LEFT JOIN disposal.class          c  ON c.id  = COALESCE(ts.class_id, cl.class_id)
         LEFT JOIN disposal.authority      a  ON a.id  = c.authority_id`);

    const counts = await this.tenant.query<any>(council,
      `SELECT m.register_code AS register,
              count(*)::int AS documents,
              count(*) FILTER (WHERE map.class_id IS NULL OR c.is_heading OR NOT c.is_active)::int AS "unmappedDocuments",
              count(*) FILTER (WHERE s.row_id IS NULL)::int AS "unsentencedDocuments",
              count(*) FILTER (WHERE s.sentence_source = 'manual')::int AS "overriddenDocuments"
         FROM platform.record_metadata m
         LEFT JOIN LATERAL (SELECT disposal.class_for_record(m.blob_table, m.row_id,
                                                             m.register_code, m.document_type) AS class_id) map ON true
         LEFT JOIN disposal.class c ON c.id = map.class_id
         LEFT JOIN disposal.record_sentence s
                ON s.blob_table = m.blob_table AND s.blob_column = m.blob_column AND s.row_id = m.row_id
        GROUP BY 1`);
    const byRegister = new Map(counts.map((r) => [String(r.register), r]));

    const registers = RECORDS_REGISTERS.map((code) => {
      const routes = routesForRegister(code);
      const typed = routes.filter((r) => r.kind === 'type');
      const typeMappings = mappings.filter((m) => typed.some((t) => t.entityCode === m.entityCode) && m.typeKey);
      const registerMapping = mappings.find((m) => !m.typeKey
        && (m.entityCode === code || typed.some((t) => t.entityCode === m.entityCode))) ?? null;
      const c = byRegister.get(code) ?? {};
      return {
        register: code, label: registerLabel(code),
        /** Always true, and asserted by db/registercoveragetest.js. A register
         *  with no route is the failure this list exists to make impossible. */
        mappable: routes.length > 0,
        routes: routes.map((r) => ({
          entityCode: r.entityCode, kind: r.kind, label: r.label,
          pluralLabel: r.pluralLabel, configuredAt: r.configuredAt,
        })),
        typeMappings: typeMappings.length,
        registerMapping: registerMapping ? this.withPhrase(registerMapping) : null,
        mapped: !!registerMapping || typeMappings.length > 0,
        documents: Number(c.documents ?? 0),
        unmappedDocuments: Number(c.unmappedDocuments ?? 0),
        unsentencedDocuments: Number(c.unsentencedDocuments ?? 0),
        overriddenDocuments: Number(c.overriddenDocuments ?? 0),
      };
    });

    return {
      registers,
      totals: {
        registers: registers.length,
        mappable: registers.filter((r) => r.mappable).length,
        /** Registers with a route nobody has used. The work list. */
        unmapped: registers.filter((r) => !r.mapped).length,
        /** …and the ones that already hold documents, which is the urgent half. */
        unmappedWithDocuments: registers.filter((r) => !r.mapped && r.documents > 0).length,
        documents: registers.reduce((n, r) => n + r.documents, 0),
        unmappedDocuments: registers.reduce((n, r) => n + r.unmappedDocuments, 0),
        overriddenDocuments: registers.reduce((n, r) => n + r.overriddenDocuments, 0),
      },
    };
  }

  /**
   * NEVER SHOW A RAW CODE WHERE A SENTENCE WILL DO — and never compose that
   * sentence twice.
   *
   * It is `withClassPhrase` from disposal.vocabulary.ts rather than a private
   * method, because the file view prints the SAME sentence about the SAME
   * documents. Two composers is two chances to render a two-leg class as one of
   * its legs — "25 years after Date of Birth, or 7 years after Termination Date,
   * whichever is later" printed as the seven-year leg is a destruction date
   * eighteen years early — and the two screens would show it differently, which
   * is how nobody notices.
   */
  private withPhrase(r: any) { return withClassPhrase(r); }
}
