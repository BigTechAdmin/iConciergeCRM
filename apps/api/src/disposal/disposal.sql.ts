/* =============================================================================
 * disposal.sql.ts — the three statements that must be identical wherever they
 * run.
 *
 * Each of these is executed from more than one place: from a service on the
 * tenant pool, and from inside a migration loader's `finalize` on that batch's
 * transaction. Writing them twice is how the loader's answer and the screen's
 * answer come to disagree, and on this module a disagreement about whether an
 * authority is loaded is a disagreement about whether a council may destroy
 * records.
 * ===========================================================================*/

/**
 * PUT AN AUTHORITY BACK TO 'not_loaded' WHEN IT HAS NO CLASSES LEFT.
 *
 * `class_load_state` is stored (0215), and stored state goes stale. The way it
 * goes stale here is specific and it has a real path: an operator loads FA450's
 * classes, sees the file was the wrong export, and REVERTS the batch. Revert
 * deletes the rows the batch inserted — that is its whole job — but it knows
 * nothing about a column on another table, so the authority is left saying
 * 'loaded' with nothing behind it. Disposal is then unblocked against an empty
 * class list.
 *
 * Rather than teaching revert about this module, the invariant is asserted where
 * it is read: an authority with no active classes is not loaded, whatever the
 * column says. It only ever moves in the SAFE direction — towards blocked.
 */
export const SYNC_LOAD_STATE_SQL = `
  UPDATE disposal.authority a
     SET class_load_state = 'not_loaded',
         classes_loaded_at = NULL,
         class_source = NULL,
         updated_at = now()
   WHERE a.class_load_state <> 'not_loaded'
     AND NOT EXISTS (SELECT 1 FROM disposal.class c WHERE c.authority_id = a.id AND c.is_active)`;

/**
 * COMPARE EVERY MAPPED PAIR OF CLASSES AND WRITE DOWN WHICH WAY THE RETENTION
 * MOVED.
 *
 * This is the arithmetic behind the rule that a resentence must never shorten a
 * retention silently, and it is deliberately conservative: anything it cannot
 * prove is `not_comparable`, and `not_comparable` needs the same explicit
 * confirmation a shortening does.
 *
 * IT COMPARES TRIGGER SETS, NOT NUMBERS OF YEARS
 * -----------------------------------------------------------------------------
 * A class's due date is the LATEST of its legs, and each leg runs from a
 * different, independent date. "7 years" against "25 years" says nothing at all
 * when the first runs from a termination date and the second from a date of
 * birth — for one person the 25-year leg is later, for another it is earlier.
 * `disposal.trigger_set_change` (0220) is where that comparison lives; it proves
 * an ordering only leg by leg on matching trigger identity and answers
 * `not_comparable` for every mixture. Its header states the rule in full.
 *
 * WHAT COUNTS AS "NEVER DESTROYED". `retain_permanently`, `retain_in_agency` and
 * `required_as_state_archive` all mean the council does not destroy the record —
 * it is kept, or it goes to State Archives and is kept there. For the purpose of
 * "will this be destroyed sooner than it used to be", they are the longest
 * possible retention, and `destroy` and `transfer` are the finite ones whose
 * trigger sets are compared.
 *
 * A REVIEW CLASS IS NOT A NUMBER OF YEARS. "Until administrative use ceases"
 * against "7 years after action completed" is not a comparison anybody can make
 * arithmetically — one is a decision and the other is a date — so it comes out
 * `not_comparable` rather than being forced into an ordering. That is the case
 * where a wrong guess quietly shortens a retention.
 *
 * NULL means "cannot be compared yet": one of the two classes is not loaded, so
 * there is nothing to compare. It is left NULL rather than filled in with a
 * guess, and the preview counts those separately.
 */
/**
 * THE COMPARISON ITSELF, AS AN EXPRESSION, SO IT IS WRITTEN EXACTLY ONCE.
 *
 * Two things now move a corpus from one class to another: replacing a superseded
 * authority (ResentenceService), and changing what a RECORD TYPE is mapped to
 * (TypeMappingService — a council deciding an Illegal Dumping request files
 * somewhere else). Both must refuse to shorten a retention silently, and both
 * must refuse it for the SAME reasons — so the ordering of two classes is this
 * expression, used by both, rather than a second copy that would drift the first
 * time somebody adds a disposal action.
 *
 * `fromP` / `toP` are column-name prefixes on a row already in scope: pass
 * ('p.from', 'p.to') for a row selecting `from_id`, `from_disposal_action`,
 * `from_requires_review` and the matching `to_` columns. Prefixes rather than
 * table aliases because the from- and to- classes are usually two joins onto the
 * same table, and `disposal.class` cannot be aliased twice under one name.
 */
export const retentionChangeExpr = (fromP: string, toP: string) => `
  CASE
    WHEN ${fromP}_id IS NULL OR ${toP}_id IS NULL        THEN NULL
    WHEN     ${fromP}_disposal_action IN ('retain_permanently','retain_in_agency','required_as_state_archive')
         AND ${toP}_disposal_action   IN ('retain_permanently','retain_in_agency','required_as_state_archive')
                                                          THEN 'same'
    WHEN     ${toP}_disposal_action   IN ('retain_permanently','retain_in_agency','required_as_state_archive')
                                                          THEN 'longer'
    WHEN     ${fromP}_disposal_action IN ('retain_permanently','retain_in_agency','required_as_state_archive')
                                                          THEN 'shorter'
    WHEN COALESCE(${fromP}_requires_review,false) <> COALESCE(${toP}_requires_review,false)
                                                          THEN 'not_comparable'
    -- Leg by leg. The one place two trigger sets are ordered.
    ELSE disposal.trigger_set_change(${fromP}_id, ${toP}_id)
  END`;

export const CLASS_MAP_CHANGE_SQL = `
  WITH pair AS (
    SELECT cm.id,
           (cm.to_class_no IS NULL OR btrim(cm.to_class_no) = '') AS no_successor,
           fc.id AS from_id, tc.id AS to_id,
           fc.requires_review AS from_requires_review, fc.disposal_action AS from_disposal_action,
           tc.requires_review AS to_requires_review,   tc.disposal_action AS to_disposal_action
      FROM disposal.class_map cm
      LEFT JOIN disposal.authority fa ON upper(fa.number) = upper(cm.from_authority)
      LEFT JOIN disposal.class     fc ON fc.authority_id = fa.id
                                     AND upper(fc.class_no) = upper(cm.from_class_no) AND fc.is_active
      LEFT JOIN disposal.authority ta ON upper(ta.number) = upper(cm.to_authority)
      LEFT JOIN disposal.class     tc ON tc.authority_id = ta.id
                                     AND upper(tc.class_no) = upper(cm.to_class_no) AND tc.is_active
  ), verdict AS (
    SELECT p.id,
           -- "The published mapping names no successor" is a fact about the
           -- MAPPING TABLE, not about two classes, so it stays here rather than
           -- inside the shared expression.
           CASE WHEN p.no_successor THEN 'no_successor'
                ELSE ${retentionChangeExpr('p.from', 'p.to')} END AS change
      FROM pair p
  )
  UPDATE disposal.class_map m
     SET retention_change = v.change
    FROM verdict v
   WHERE m.id = v.id
     AND m.retention_change IS DISTINCT FROM v.change`;

/** The verdicts that may be applied without anybody being asked. Everything else
 *  — shorter, not_comparable, no successor, successor not loaded — is reported
 *  and left alone until a person says otherwise. */
export const SAFE_CHANGES = ['same', 'longer'];

/** The verdicts that CAN be applied, but only on an explicit confirmation. */
export const CONFIRM_CHANGES = ['shorter', 'not_comparable'];

/**
 * WHAT HAPPENS TO A SENTENCE WHEN ITS RECORD MOVES TO ANOTHER CLASS.
 *
 * Two callers move records between classes — replacing a superseded authority,
 * and changing what a record TYPE is mapped to — and the dangerous part is
 * identical in both and is not the class id:
 *
 *   A DATE THAT MEANT "the file was closed" IS NOT A DATE THAT MEANS "the
 *   property was sold". Where the successor class runs from different dates — or
 *   the same dates in a different order, which would swap them — everything
 *   recorded is cleared and the record goes back to awaiting_trigger. That is
 *   the safe direction: a record with an undated leg can never fall due, and
 *   keeping a date across a changed trigger computes a WRONG due date out of a
 *   right-looking number.
 *
 *   Where the DATES are the same and only the PERIODS moved, they are kept: a
 *   date of birth is still a date of birth when the period beside it goes from
 *   25 years to 20. Clearing it there would throw away a fact somebody recorded
 *   and would quietly stop the corrected retention taking effect at all until
 *   somebody typed it in again.
 *
 * `disposal.same_trigger_identities` (0220) is the test. This is the SET clause
 * both callers use, so the second one cannot be written with the CASE the wrong
 * way round — which computes a due date from a date that means something else.
 *
 * The parameters are named by the caller so each can number its own placeholders.
 */
export const resentenceSetSql = (newClass: string, newAuthority: string, newTrigger: string) => `
      previous_class_id = s.class_id,
      class_id          = ${newClass}::uuid,
      authority_id      = ${newAuthority}::uuid,
      sentence_source   = 'resentenced',
      resentenced_at    = now(),
      trigger_code      = ${newTrigger},
      trigger_dates     = CASE WHEN disposal.same_trigger_identities(s.class_id, ${newClass}::uuid)
                               THEN s.trigger_dates ELSE NULL END,
      trigger_date      = CASE WHEN disposal.same_trigger_identities(s.class_id, ${newClass}::uuid)
                               THEN s.trigger_date ELSE NULL END,
      -- …and the note of WHO put those dates there travels with them (migration
      -- 0253). Kept where the dates are kept, and dropped where they are
      -- dropped: "a person entered leg 1" is a statement about a leg that has
      -- just stopped meaning what it meant, and leaving it behind describes a
      -- date that is no longer there.
      trigger_recorded_seqs = CASE WHEN disposal.same_trigger_identities(s.class_id, ${newClass}::uuid)
                                  THEN s.trigger_recorded_seqs ELSE '{}'::int[] END,
      updated_at        = now()`;

/** A record already destroyed or transferred is never resentenced: it is not
 *  here any more, and what authorised its disposal is in the register and must
 *  not be rewritten by a later mapping. */
export const RESENTENCE_EXCLUDED_STATES = `('disposed','transferred')`;

/**
 * THE CLASS'S FULL REFERENCE, WITHOUT SAYING THE AUTHORITY TWICE.
 *
 * Every one of the 1,491 published classes carries its authority in its own
 * number — 'FA450-12.01', 'GA28-21.00.04' — so pasting the authority in front of
 * it produces "FA450 FA450-12.01", which is what a records officer reads on a
 * destruction certificate and immediately distrusts. A class a COUNCIL created
 * by hand may not be prefixed, and then the authority genuinely is missing and
 * has to be added. Both cases, one expression, used wherever this reference is
 * built — the mapping row, the message and the screen.
 */
export const classRefSql = (cls = 'c', auth = 'a') =>
  `CASE WHEN ${cls}.class_no ILIKE ${auth}.number || '%' THEN ${cls}.class_no
        ELSE ${auth}.number || ' ' || ${cls}.class_no END`;

/** The same rule in TypeScript, for a reference composed from a row already
 *  fetched. Two spellings of one rule is how "FA450 FA450-12.01" gets onto half
 *  the screens and not the other half. */
export function classRef(authority: string | null | undefined, classNo: string | null | undefined): string {
  const a = String(authority ?? '').trim();
  const n = String(classNo ?? '').trim();
  if (!n) return a;
  return !a || n.toUpperCase().startsWith(a.toUpperCase()) ? n : `${a} ${n}`;
}

/* ---------------------------------------------------------------------------
 * SENTENCING A DESCRIBED DOCUMENT FROM THE COUNCIL'S OWN MAPPINGS.
 *
 * ONE statement, run from TWO places, which is the whole reason it is here:
 *
 *   • RecordMetadataService.captureBatch, in the same operation that describes
 *     the document — because a document was previously sentenced only when an
 *     administrator pressed a button, and everything captured since go-live
 *     accumulated with no retention on it at all; and
 *   • SentenceBackfillService.runPass, the catch-up over everything the council
 *     already holds — a capture whose sentencing failed, a type mapped after the
 *     document was filed, a document brought in by the cutover loader.
 *
 * If those two were written twice, the document a resident uploaded and the
 * document the catch-up found would be sentenced by two different arithmetics
 * behind the same class, and only one of them would be checked.
 *
 * WHAT IT REFUSES TO DO. The candidate must resolve to a real, usable class
 * through `disposal.class_for_record` and nothing else. Where nothing in that
 * chain names one, the document is LEFT ALONE — not sentenced under the
 * register's catch-all, not sentenced under a default nobody chose — and it is
 * COUNTED as unmapped (SentenceBackfillService.unmapped). A document silently
 * sentenced under something nobody picked is a council that believes it has
 * finished.
 *
 * `candidates` is the WHERE fragment that says WHICH described documents this
 * run is about (the rows a capture just wrote, or "everything unsentenced"), and
 * `tail` carries any ORDER BY / LIMIT. Both are written by the caller because
 * the two callers number their parameters differently; neither may relax the
 * `s.row_id IS NULL` anti-join, which is what makes every run of this idempotent
 * and what stops it touching a sentence a records officer made by hand.
 * ------------------------------------------------------------------------- */
export const sentenceFromMappingSql = (candidates: string, tail = '') => `
  INSERT INTO disposal.record_sentence
    (blob_table, blob_column, row_id, authority_id, class_id, sentenced_at, sentenced_by,
     sentence_source, trigger_code, trigger_dates, trigger_date, due_on, state)
  SELECT m.blob_table, m.blob_column, m.row_id, dc.authority_id, dc.id, now(), NULL,
         'mapped', dc.trigger_code, trig.d,
         -- The legacy summary: the one trigger's date where there is one
         -- trigger, and NULL where there are several. See migration 0220 — one
         -- of two dates presented as "the" trigger date is a confident wrong
         -- answer, and this column is read by screens written before a class
         -- could have two.
         CASE WHEN disposal.trigger_count(dc.id) = 1 THEN trig.d[1] END,
         disposal.sentence_due_on(dc.id, trig.d),
         -- The state machine is handed the LEGS THAT ARE STILL UNDATED, as
         -- disposal.undated_triggers reports them: a record with any undated leg
         -- is awaiting_trigger however old the others are. The same function the
         -- register and every screen read.
         disposal.sentence_state('unsentenced', dc.id,
                                 disposal.undated_triggers(dc.id, trig.d),
                                 disposal.sentence_due_on(dc.id, trig.d),
                                 dc.disposal_action, dc.requires_review, a.class_load_state)
    FROM platform.record_metadata m
    LEFT JOIN disposal.record_sentence s
           ON s.blob_table = m.blob_table AND s.blob_column = m.blob_column AND s.row_id = m.row_id
    -- WHAT THIS DOCUMENT IS SENTENCED UNDER, IN ONE FUNCTION.
    --
    -- The precedence lives in disposal.class_for_record (0222, 0225, 0233) and
    -- nowhere else: what HAPPENED to the record this file is on, then the
    -- mapping on the record's own TYPE, then the mapping on its REGISTER, then
    -- the register's classification map, then nothing.
    JOIN LATERAL (SELECT disposal.class_for_record(m.blob_table, m.row_id,
                                                   m.register_code, m.document_type) AS class_id) map ON true
    -- A HEADING AUTHORISES NOTHING. It is a function or an activity in the
    -- authority's tree, and 443 of the 1,491 exported rows are one. A mapping
    -- pointed at one sentences nothing rather than sentencing everything to a
    -- line that carries no period. (class_for_record already refuses one on the
    -- outcome, type and register arms so a bad mapping falls back instead of
    -- leaving the document unsentenced; this is the same guard on the
    -- classification-map arm, where there is nothing left to fall back to.)
    JOIN disposal.class      dc ON dc.id = map.class_id AND dc.is_active AND NOT dc.is_heading
    JOIN disposal.authority  a  ON a.id = dc.authority_id
    -- The class's trigger dates, assembled in the one place that assembles them,
    -- so a record sentenced at capture, one sentenced by the catch-up and one
    -- sentenced by hand cannot end up with different arithmetic behind the same
    -- class.
    CROSS JOIN LATERAL (SELECT disposal.trigger_dates_for(
                          dc.id, NULL, NULL, m.blob_table, m.row_id, m.document_date, m.registered_at) AS d) trig
   WHERE s.row_id IS NULL
     AND (${candidates})
   ${tail}
  ON CONFLICT (blob_table, blob_column, row_id) DO NOTHING
  RETURNING 1 AS n`;


/* ---------------------------------------------------------------------------
 * EVERYTHING A SCREEN NEEDS TO DRAW ONE CLASS AS A SENTENCE RATHER THAN A CODE.
 *
 * Aliased `c` (the class) and `a` (its authority). It is here rather than beside
 * the query that first needed it because three screens now print the same
 * sentence — the Records panel on a record, the file view's "Filed under" column
 * and the override dialog behind both — and a column list copied is a column list
 * that goes short: `triggers` missing from one copy renders a two-leg class as
 * one of its legs, which is a due date years early on a screen whose whole job is
 * to be checked against a legal instrument.
 * ------------------------------------------------------------------------- */
export const CLASS_COLUMNS = `
        c.id              AS "classId",
        c.class_no        AS "classNo",
        c.title           AS "className",
        c.disposal_action AS "disposalAction",
        c.requires_review AS "requiresReview",
        c.retention_years AS "retentionYears",
        c.use_earliest    AS "useEarliest",
        c.is_heading      AS "isHeading",
        c.is_active       AS "classActive",
        disposal.class_trigger_json(c.id) AS "triggers",
        a.number          AS "authority",
        a.status          AS "authorityStatus",
        a.class_load_state AS "authorityLoadState"`;
