import { candidateSql } from './disposal-run.sql';

/* =============================================================================
 * WHERE A RESIDENT'S ERASURE MEETS A STATUTORY RETENTION.
 *
 * ============================ THE COLLISION =================================
 *
 * LGERP has had a privacy erasure path since 0193: a resident asks, an officer
 * verifies who they are, named rules decide what may go, and the files the
 * resident supplied are destroyed — from the database AND from the file store.
 * That was complete and correct on the day it was written, because nothing in
 * the product knew what a retention period was.
 *
 * 0215 changed that. A record can now be SENTENCED — it carries a class, an
 * authority and a date before which the council is REQUIRED to keep it. And the
 * two paths now contradict each other on the same row:
 *
 *   • The erasure says: destroy it, the resident has asked and it is theirs.
 *   • The sentence says: keep it until 2031, the State Records Act 1998 s.21
 *     makes destroying it before then an offence, and PPIP s.25 says a public
 *     sector agency does not have to comply with a privacy principle where
 *     another Act requires otherwise.
 *
 * Left alone, the erasure wins by default and nobody is told: the record is
 * destroyed, the certificate says it was destroyed, and the fact that it was
 * destroyed four years early appears nowhere.
 *
 * ========================== THE HONEST BEHAVIOUR ============================
 *
 * There are three things this must not be, and only one thing left:
 *
 *   NOT silent destruction. That is an unlawful destruction the system assured
 *   somebody was fine — the exact failure 0215 exists to prevent.
 *
 *   NOT a silent refusal. "No" with no reason is how a council ends up at the
 *   Privacy Commissioner explaining a decision it cannot articulate.
 *
 *   NOT our decision. Whether a particular record is genuinely under the class
 *   it was sentenced to, and whether this council reads the interaction of the
 *   two Acts the way we do, is a records-management and legal judgement made by
 *   the council with its own disposal authority in front of it.
 *
 * So it becomes a NAMED BLOCK with a written override — the mechanism the
 * privacy module already has for exactly this shape of problem. The erasure
 * stops, the conflict is stated with the class, the authority and the date the
 * retention ends, and an authorised officer may set it aside with a reason that
 * is stored on the request and printed on the certificate. The council sees the
 * conflict and answers it, in writing, and the answer is evidence either way.
 *
 * The hold rule below is NOT overridable, and that difference is deliberate. A
 * retention is a period; a hold is somebody else's live legal process, and no
 * privacy right cures destroying records that are the subject of one.
 *
 * ========================== WHAT IS A COUNCIL SETTING =======================
 *
 * Two things here are policy rather than product, and neither is decided in this
 * file (see DISPOSAL.md):
 *
 *   • whether an erasure request that is blocked by a retention should be
 *     RECORDED AND REVISITED when the retention ends, rather than refused — the
 *     due list flags a record whose destruction would also discharge an
 *     outstanding erasure request, so a council can work that way today, but
 *     nothing forces them to;
 *   • which classes a council considers to hold "personal information the
 *     council chose to keep" versus "a State record it is required to keep".
 *     That is what their records manager decides when they load the authority.
 * ===========================================================================*/

/**
 * The records a resident erasure would DESTROY THE FILE OF.
 *
 * These `WHERE` clauses are copied from the erasure plan's file-destroying
 * entries (erasure.plan.ts: the `delete` entries with `files`, and the venue
 * `clear` with `files`). They have to match: a conflict reported over a record
 * the erasure would not have touched is a refusal for no reason, and the resident
 * pays for it in months.
 *
 * TWO WERE MISSING AND ARE HERE NOW, which is the direction this list fails in
 * when it drifts. A plan entry with no clause here means the erasure destroys a
 * file and nothing ever told the records officer it was under an unexpired
 * retention. The hardship-application clause has been absent since that plan
 * entry was written; the sundry-invoice clause arrives with the register that
 * made finance documents attachable at all. Neither changes any shipped behaviour
 * today, because LGERP ships no disposal mapping and an unsentenced record cannot
 * be in conflict — which is exactly why neither absence was ever going to be
 * noticed by running the product.
 *
 * `uploaded_by IS NULL` on the service-request photos is the plan's own test for
 * "the resident supplied this", not ours — a photo an officer took on site is
 * inspection evidence and the erasure keeps it, so it cannot be in conflict.
 */
export const ERASURE_FILE_SCOPE_SQL = `
  SELECT 'property.sr_attachment'::text AS blob_table, 'data'::text AS blob_column, t.id AS row_id
    FROM property.sr_attachment t
   WHERE t.uploaded_by IS NULL
     AND t.request_id IN (SELECT id FROM property.service_request WHERE customer_id = $1)
  UNION ALL
  SELECT 'property.waste_attachment', 'data', t.id
    FROM property.waste_attachment t
   WHERE t.booking_id IN (SELECT id FROM property.waste_booking WHERE customer_id = $1)
  UNION ALL
  SELECT 'property.venue_booking', 'insurance_doc', t.id
    FROM property.venue_booking t
   WHERE t.customer_id = $1
  UNION ALL
  SELECT 'property.attachment', 'content', t.id
    FROM property.attachment t
   WHERE t.entity_code = 'customer' AND t.record_id = $1
  UNION ALL
  SELECT 'property.attachment', 'content', t.id
    FROM property.attachment t
   WHERE t.entity_code = 'hardship_application'
     AND t.record_id IN (SELECT id FROM property.hardship_application WHERE applicant_customer_id = $1)
  UNION ALL
  SELECT 'property.attachment', 'content', t.id
    FROM property.attachment t
   WHERE t.entity_code = 'ar_invoice'
     AND t.record_id IN (SELECT i.id FROM property.ar_invoice i
                           JOIN property.ar_debtor d ON d.id = i.debtor_id
                          WHERE d.customer_id = $1)`;

/** Those records, run through the SAME candidate query the due list and the
 *  disposal run use. Not a second opinion about what is held or what is due —
 *  the same one. The horizon is 0 because "due soon" and "due in nine years"
 *  are the same answer to this question: not yet. */
const CONFLICT_CANDIDATES = candidateSql(
  `EXISTS (SELECT 1 FROM (${ERASURE_FILE_SCOPE_SQL}) sc
            WHERE sc.blob_table = s.blob_table AND sc.blob_column = s.blob_column AND sc.row_id = s.row_id)
   AND s.state <> 'disposed'`, '0');

/**
 * Rule STATUTORY_RETENTION_UNEXPIRED — how many of this resident's records the
 * erasure would destroy before their authorised retention has ended.
 *
 * Held records are excluded here and counted by the hold rule instead, so the
 * officer is not shown the same record twice under two different reasons.
 */
export const RETENTION_CONFLICT_COUNT_SQL = `
  SELECT count(*)::int AS n
    FROM (${CONFLICT_CANDIDATES}) x
   WHERE NOT x.held AND x.base_category <> 'due'`;

/**
 * Rule DISPOSAL_HOLD_IN_FORCE — a hold that covers this person's records.
 *
 * The existing LEGAL_HOLD rule reads `customer.legal_hold_until`, which is a
 * flag on the customer row and knows nothing about the holds a records officer
 * places from the disposal screen. A GIPA application frozen as a container hold
 * over that person's property file would not have stopped an erasure. It does
 * now — including a hold over EVERYTHING, which means precisely that nothing is
 * to be destroyed, an erasure included.
 */
export const HOLD_CONFLICT_COUNT_SQL = `
  SELECT (
    (SELECT count(*) FROM (${CONFLICT_CANDIDATES}) x WHERE x.held)
  + (SELECT count(*) FROM disposal.hold h
      WHERE h.released_at IS NULL
        AND (h.expires_on IS NULL OR h.expires_on >= current_date)
        AND (h.scope_kind = 'everything'
             OR (h.scope_kind = 'container'
                 AND upper(btrim(h.container)) = (SELECT upper(btrim(c.customer_number))
                                                    FROM property.customer c WHERE c.id = $1))))
  )::int AS n`;

/**
 * Rule EDRMS_CUSTODY_RECORD — this person's documents that LGERP no longer has
 * the disposal of, and the record numbers that hold them over there.
 *
 * The two rules above ask "may this be destroyed today?". This one asks a
 * different question — "is this ours to destroy at all?" — and it is the same
 * question `CATEGORY_CASE` asks first of every record in the disposal run
 * (`WHEN m.custodian = 'edrms'`). 0214's column comment promises both halves:
 * the sweep skips a record in EDRMS custody, and an erasure against one is
 * REPORTED rather than executed. The run has honoured the first half since 0215.
 * Nothing honoured the second, and what that left was a certificate saying the
 * request had been carried out while the authoritative document sat untouched in
 * the council's own records system with nobody told to go and deal with it.
 *
 * It is scoped through ERASURE_FILE_SCOPE_SQL, exactly like the two above, so it
 * reports the documents the erasure would otherwise have destroyed the file of
 * and no others. A wider scope would name records the request was never going to
 * reach, and a records officer asked to action a list with strangers in it stops
 * trusting the list.
 *
 * It returns the record NUMBERS as well as the count, because the count alone is
 * a worry with no next step: the numbers are what a records officer types into
 * the EDRMS to finish the half of the request this system cannot do. They exist
 * for every row it can return — 0214's `record_metadata_custody_chk` refuses
 * custody without one.
 */
export const EDRMS_CUSTODY_COUNT_SQL = `
  SELECT count(*)::int AS n,
         string_agg(DISTINCT m.edrms_record_number, ', ' ORDER BY m.edrms_record_number) AS refs
    FROM platform.record_metadata m
    JOIN (${ERASURE_FILE_SCOPE_SQL}) sc
      ON sc.blob_table = m.blob_table AND sc.blob_column = m.blob_column AND sc.row_id = m.row_id
   WHERE m.custodian = 'edrms'`;

/** The conflicts themselves, for the screen that has to explain them. */
export const CONFLICT_DETAIL_SQL = `
  SELECT x.blob_table, x.blob_column, x.row_id, x.title, x.register_code, x.external_container,
         x.class_no, x.class_description, x.authority_number, x.disposal_action,
         x.due_on, x.trigger_code, x.trigger_date, x.base_category, x.held,
         x.hold_kind, x.hold_reference, x.hold_reason, x.hold_scope
    FROM (${CONFLICT_CANDIDATES}) x
   WHERE x.held OR x.base_category <> 'due'
   ORDER BY x.due_on NULLS LAST`;
