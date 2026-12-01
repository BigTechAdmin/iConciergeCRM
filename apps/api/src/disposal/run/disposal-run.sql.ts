/* =============================================================================
 * ONE ANSWER TO "IS THIS RECORD HELD, AND IS IT DUE?" — AND ONLY ONE.
 *
 * =============================== WHY THIS FILE ==============================
 *
 * There are exactly two places in this product that have to know whether a
 * record may be destroyed: the DUE LIST a records officer works from, and the
 * EXECUTION that actually destroys the bytes. If those two ever disagree about
 * what is held, the disagreement is not a display bug — the run destroys
 * something the due list said was safe, and there is no recovery path from
 * that. Destroyed is destroyed.
 *
 * So the resolution is written ONCE, here, as SQL both paths embed verbatim.
 * Not "the same logic in two places, kept in step by a comment"; the same
 * string. db/disposalruntest.js drives both from one fixture and compares the
 * two answers row for row, which is only a meaningful test because a difference
 * would have to be a deliberate edit to this file rather than an oversight in
 * one of the two callers.
 *
 * ============================ THE RESOLUTION RULES ==========================
 *
 * A HOLD BEATS A DUE DATE, ALWAYS (0215). A GIPA application, litigation, an
 * investigation or an audit freezes what it covers no matter what the authority
 * says, and the freeze is deliberately INCLUSIVE: five scopes, and any one of
 * them touching a record is enough. Where a comparison could go either way it
 * is made the way that HOLDS MORE:
 *
 *   • a container is matched case- and whitespace-insensitively, because a hold
 *     typed as "p100001" against a container stored as "P100001" that failed to
 *     match would be a hold that silently held nothing;
 *   • a hold with no expiry never expires;
 *   • an expired hold stops holding but is not deleted — `expires_on` is checked
 *     against the date, and the row survives as evidence either way.
 *
 * Everything else here fails the same direction: the candidate set starts from
 * the sentence and every reason NOT to destroy is a left join that can only
 * remove rows from `due`, never add one.
 *
 * ========================== WHY THE CATEGORY IGNORES THE HOLD ===============
 *
 * `base_category` is computed WITHOUT looking at the hold, and `held` is a
 * separate column. That is not an accident of construction: a disposal run must
 * not silently skip a held record, it must REPORT it (`outcome='skipped_hold'`),
 * and to report "this would have been destroyed today but for the hold" the
 * proposal has to know that the record was otherwise due. Collapsing the two
 * into one category would lose exactly the fact the person authorising needs.
 * ===========================================================================*/

/**
 * THE hold resolution. A LEFT JOIN LATERAL rather than a bare EXISTS, because
 * both callers need the same two things — WHETHER it is held and WHICH hold did
 * it — and returning them from one join is what makes it impossible for the
 * predicate and the explanation to drift apart. A run that said "held" without
 * being able to say by what would be an unanswerable question at audit.
 *
 * `cand` must expose: blob_table, blob_column, row_id, register_code, class_id,
 * external_container.
 *
 * ORDER BY placed_at so a record covered by three holds reports the oldest —
 * the one that has been stopping it longest, which is the one somebody has to
 * go and resolve.
 *
 * `extra` narrows the search to ONE hold, for the coverage screen that answers
 * "what is this particular hold stopping?". It is a parameter rather than a
 * second query because the answer has to be the same answer: a coverage screen
 * that disagreed with the run would be a reassurance nobody could rely on.
 * Without it, a hold that is not the oldest one covering a record would report
 * covering nothing — and a records officer would go looking for the mistake in
 * their hold rather than in this file.
 */
export function holdLateralSql(cand = 'cand', alias = 'hld', extra = ''): string {
  return `
  LEFT JOIN LATERAL (
    SELECT h.id, h.kind, h.reference, h.reason, h.scope_kind, h.expires_on, h.placed_at
      FROM disposal.hold h
     WHERE h.released_at IS NULL
       ${extra}
       AND (h.expires_on IS NULL OR h.expires_on >= current_date)
       AND (
            h.scope_kind = 'everything'
         OR (h.scope_kind = 'register'
             AND upper(btrim(h.register_code)) = upper(btrim(COALESCE(${cand}.register_code, ''))))
         OR (h.scope_kind = 'class'
             AND h.class_id = ${cand}.class_id)
         OR (h.scope_kind = 'container'
             AND ${cand}.external_container IS NOT NULL
             AND upper(btrim(h.container)) = upper(btrim(${cand}.external_container)))
         OR (h.scope_kind = 'record'
             AND h.blob_table  = ${cand}.blob_table
             AND h.blob_column = ${cand}.blob_column
             AND h.row_id      = ${cand}.row_id)
       )
     ORDER BY h.placed_at
     LIMIT 1
  ) ${alias} ON true`;
}

/**
 * Every reason a sentenced record is not disposable today, in the order they
 * are reported. First match wins, and the order is the order of seriousness:
 *
 *   edrms                 NOT OURS TO DISPOSE OF. 0214's `custodian` column is
 *                         the one that stops the split-brain — once the EDRMS
 *                         holds the record, it holds the disposal, and anything
 *                         LGERP still has is a cache. Two systems independently
 *                         applying disposal to the same record is the finding
 *                         that ends up in an audit report.
 *   undescribed           A sentence with no record_metadata row. It cannot be
 *                         destroyed because nothing can say what it WAS, and a
 *                         destruction that cannot be evidenced is
 *                         indistinguishable from a data loss.
 *   authority_not_loaded  The shipped state (0215). No classes were loaded from
 *                         the published authority, so every retention period
 *                         here is a guess, and a guess that is one year short is
 *                         an unlawful destruction the system assured somebody
 *                         was fine.
 *   authority_superseded  a superseded authority can no longer authorise a destruction. Records
 *                         sentenced under it must be resentenced first.
 *   class_withdrawn       THE CLASS ITSELF HAS BEEN SWITCHED OFF. Every other
 *                         part of this module already treats an inactive class
 *                         as unusable: SYNC_LOAD_STATE_SQL does not count one
 *                         towards an authority being loaded, the class count on
 *                         the authorities screen excludes it, the bulk
 *                         sentencing pass will not sentence to it, the
 *                         resentence preview will not move a record onto one,
 *                         and SentencingService refuses a new sentence under
 *                         one. This candidate query was the only place that did
 *                         not, and the consequence was specific. Retiring one
 *                         class of an authority that still has others leaves the
 *                         authority 'loaded', so the not_loaded rule cannot
 *                         cover the case — and the records already sentenced
 *                         under the retired class stayed quietly proposable, to
 *                         be destroyed on schedule under a class the council had
 *                         just withdrawn. An officer told "it has been switched
 *                         off rather than deleted, and the records that already
 *                         are can still say what authorised them" has not been
 *                         told "and they will still be destroyed on Tuesday".
 *                         Reversible, like the deactivation itself: switching
 *                         the class back on puts the records back on the list.
 *   not_destroy           'retain_permanently', 'required_as_state_archive',
 *                         'transfer', 'retain_in_agency'. These are disposal
 *                         actions that are not destructions and must never be
 *                         proposed as one.
 *   outcome_review        SAFETY RULE 1 (migration 0232), ASSERTED WHERE IT IS
 *                         READ. An outcome rule moved this file onto a class
 *                         whose period had already run out — a 2009 application
 *                         determined this morning — and 0232's own column
 *                         comment says what must then happen: "it is held out of
 *                         the due list until a person looks".
 *
 *                         OutcomeSentencingService implemented that by taking
 *                         the trigger DATE off the sentence, on the reasoning
 *                         that a record with an undated leg is `awaiting_trigger`
 *                         and therefore never due. That is true only until the
 *                         next `disposal.recompute`, which re-derives trigger
 *                         dates through `disposal.auto_trigger_date` for any
 *                         class whose trigger has an automatic source ("Created",
 *                         "Date Created", "Completed Date" — 502 of the 1,087
 *                         shipped class triggers have one). The date came
 *                         straight back — inside the same transaction, because
 *                         the service recomputes immediately afterwards — and the
 *                         file was `due`, proposable and destroyable while the
 *                         outcome review queue still showed it as held. The due
 *                         list said protected and the run said destroy: the one
 *                         disagreement this file exists to make impossible.
 *
 *                         So the flag is read HERE, in the query both paths
 *                         embed, which is the only place a decision like this
 *                         survives a recompute. It is reversible by a person and
 *                         only by a person: OutcomeSentencingService.release
 *                         records the date and clears the flag, on an explicit
 *                         confirmation that names what becomes destroyable.
 *   review                A class where no date can ever fall due on its own —
 *                         "until administrative or reference use ceases" is a
 *                         decision a person makes. A reviewer records the
 *                         decision by setting a due date; until then this is
 *                         never due, however old the record is.
 *   awaiting_trigger      The normal, long-lived state. A development file
 *                         sentenced today may not be triggered for a decade.
 *   due / coming / later  What is left.
 */
export const CATEGORY_CASE = `
  CASE
    WHEN m.custodian = 'edrms'                       THEN 'edrms'
    WHEN m.blob_table IS NULL                        THEN 'undescribed'
    WHEN a.id IS NULL                                THEN 'no_authority'
    WHEN a.class_load_state <> 'loaded'              THEN 'authority_not_loaded'
    WHEN a.status <> 'in_force'                      THEN 'authority_superseded'
    WHEN c.id IS NOT NULL AND NOT c.is_active        THEN 'class_withdrawn'
    WHEN c.disposal_action <> 'destroy'              THEN 'not_destroy'
    -- Safety rule 1, read where it is decided rather than trusted to a cleared
    -- date that the next recompute puts back. See the note above.
    WHEN s.awaiting_outcome_review                   THEN 'outcome_review'
    WHEN c.requires_review AND s.due_on IS NULL      THEN 'review'
    WHEN s.due_on IS NULL                            THEN 'awaiting_trigger'
    WHEN s.due_on <= current_date                    THEN 'due'
    WHEN s.due_on <= current_date + ($HORIZON::int)  THEN 'coming'
    ELSE 'later'
  END`;

/** The words that go with a category, on a screen and on a certificate. */
export const CATEGORY_REASON: Record<string, string> = {
  edrms: 'The EDRMS is the custodian of this record. It holds the disposal; anything LGERP still has is a cache, not a record.',
  undescribed: 'This record has no records description, so a destruction of it could not be evidenced afterwards.',
  no_authority: 'No disposal authority can be resolved for this sentence.',
  authority_not_loaded: 'The classes for this authority have not been loaded from the published instrument, so no retention period here can be relied on.',
  authority_superseded: 'The authority this record was sentenced under has been superseded and can no longer authorise a destruction. Resentence it first.',
  class_withdrawn: 'The disposal class this record was sentenced under has been switched off, so nothing here authorises destroying it. Switch the class back on, or resentence the record onto the class that replaced it.',
  not_destroy: 'This class is not a destruction — it is retained, transferred or required as a State archive.',
  outcome_review: 'The outcome of this record moved its file onto a class whose retention period had already ended, so it is '
    + 'held back until a records officer has looked at it. Determining an old application must never hand its file straight to '
    + 'the next disposal run. Release it from the outcome review queue to let it fall due.',
  /* A HOLD IS NOT A base_category — it is applied afterwards, and a ROW says
   * which hold and why through `holdExplain`. This is the sentence for the
   * CATEGORY, which is what a summary or a chip needs: a screen counting "14
   * held" and unable to say what that means is a screen that has told somebody
   * a number and nothing else. It never replaces the per-row explanation. */
  held: 'A hold beats a due date, always. A GIPA access application, litigation, an investigation or an audit freezes what it covers no matter what the authority says, and nothing under one can be destroyed until it is released. The due list names the hold on each record.',
  review: 'This class needs a person to decide. No date falls due on its own.',
  awaiting_trigger: 'The event the retention runs from has not happened yet, or has not been recorded.',
  due: 'The retention period has ended.',
  coming: 'The retention period ends soon.',
  later: 'The retention period has not ended.',
};

/**
 * THE SHORT NAME FOR A CATEGORY — the chip, the stat, the column.
 *
 * Beside the reason rather than in the staff app, because there are now three
 * screens that print these words (the due list's chips, the outcome tab, and
 * the disposal position on the authorities screen) and a category whose chip
 * says one thing on one screen and another somewhere else is the same defect as
 * two phrasings of a retention. `held` is a category the CASE above never
 * produces — the hold is applied afterwards, in `candidateSql` — and it is
 * named here because it is the one every caller has to draw.
 *
 * `CATEGORY_REASON` stays the sentence: a chip that has to fit in a column
 * cannot also explain a superseded authority, and a screen that only had the
 * sentence would print a paragraph where a word belongs.
 */
export const CATEGORY_LABEL: Record<string, string> = {
  due: 'Due now',
  coming: 'Coming up',
  later: 'Later',
  awaiting_trigger: 'Waiting on a trigger',
  review: 'Needs review',
  held: 'Held',
  edrms: 'EDRMS custody',
  not_destroy: 'Not a destruction',
  authority_not_loaded: 'Authority not loaded',
  authority_superseded: 'Authority superseded',
  class_withdrawn: 'Class switched off',
  outcome_review: 'Held for outcome review',
  undescribed: 'Not described',
  no_authority: 'No authority',
};

/** The categories that are NOT actionable, in the order a records officer wants
 *  to see them: the ones somebody is deliberately holding first, the ones that
 *  are a configuration problem last. Used to say what is frozen beside the
 *  number that can actually be acted on. */
export const FROZEN_CATEGORIES = [
  'held', 'outcome_review', 'edrms', 'review', 'class_withdrawn',
  'authority_superseded', 'authority_not_loaded', 'no_authority', 'undescribed',
];

/**
 * THE CANDIDATE SET. One sentenced record per row, with everything both callers
 * need to decide and to report. THIS IS THE ONLY QUERY EITHER PATH USES.
 *
 * `where` is a fragment supplied by the caller (the due list filters on
 * register / authority / class / date; the execution path pins one record by
 * its identity) and carries the caller's own bind parameters. `$HORIZON` is
 * substituted with the parameter placeholder for the "coming up" horizon in
 * days, because it appears inside CATEGORY_CASE.
 *
 * The joins are all LEFT joins on purpose. A sentence with a missing class, a
 * missing authority or a missing description is a real state — a half-finished
 * load, a class deleted underneath a sentence — and it must appear in the list
 * as an excluded row with a reason, not vanish from it. A row that silently
 * disappears from a due list is the failure mode where a council believes it
 * has nothing left to sentence.
 *
 * The hold lateral is applied to the CTE rather than to the sentence table
 * because it needs the register and the container, which live on the metadata
 * row rather than on the sentence.
 */
export function candidateSql(where: string, horizonParam: string, holdExtra = ''): string {
  return `
    WITH base AS (
      SELECT s.blob_table, s.blob_column, s.row_id,
             s.class_id, s.authority_id AS sentence_authority_id,
             s.state AS sentence_state, s.trigger_code, s.trigger_date, s.due_on,
             -- The dates PER TRIGGER, carried through so the list can say which
             -- leg a record is waiting on rather than "awaiting a trigger". On a
             -- two-leg class one leg may have fallen due years ago while the
             -- other is blank, and a screen that cannot tell them apart is how
             -- somebody signs off a destruction that is not due. Only the raw
             -- array and the fold rule travel in the candidate set — the per-leg
             -- wording is added to the rows that are actually SHOWN, because the
             -- counts run over every sentence a council holds.
             s.trigger_dates, c.use_earliest, c.is_heading,
             -- Carried so the row can say WHICH outcome is holding it and what
             -- the arithmetic was, rather than repeating the generic sentence.
             -- The category above is computed from the flag directly; this is
             -- only the words that go with it.
             s.awaiting_outcome_review, s.outcome_review_note,
             m.register_code, m.external_container, m.title, m.document_date,
             m.custodian, m.security_marking,
             c.class_no, c.description AS class_description, c.disposal_action,
             c.requires_review, c.retention_years, c.retention_note,
             a.id AS authority_id, a.number AS authority_number, a.title AS authority_title,
             a.class_load_state, a.status AS authority_status,
             ${CATEGORY_CASE.replace('$HORIZON', horizonParam)} AS base_category
        FROM disposal.record_sentence s
        LEFT JOIN platform.record_metadata m
               ON m.blob_table = s.blob_table AND m.blob_column = s.blob_column AND m.row_id = s.row_id
        LEFT JOIN disposal.class c ON c.id = s.class_id
        LEFT JOIN disposal.authority a ON a.id = COALESCE(c.authority_id, s.authority_id)
       WHERE ${where}
    )
    SELECT cand.*,
           (hld.id IS NOT NULL) AS held,
           hld.id AS hold_id, hld.kind AS hold_kind, hld.reference AS hold_reference,
           hld.reason AS hold_reason, hld.scope_kind AS hold_scope, hld.expires_on AS hold_expires_on,
           CASE WHEN hld.id IS NOT NULL THEN 'held' ELSE cand.base_category END AS category
      FROM base cand
      ${holdLateralSql('cand', 'hld', holdExtra)}`;
}

/** One line a person can read, saying why a hold stopped this record. */
export function holdExplain(row: {
  hold_kind?: string | null; hold_reference?: string | null;
  hold_reason?: string | null; hold_scope?: string | null;
}): string {
  const kind = ({
    gipa: 'A GIPA access application', legal: 'Legal proceedings', investigation: 'An investigation',
    audit: 'An audit', complaint: 'A complaint', other: 'A hold',
  } as Record<string, string>)[row.hold_kind || 'other'] || 'A hold';
  const scope = ({
    everything: 'everything', register: 'this whole register', class: 'this whole disposal class',
    container: 'this property or customer file', record: 'this record',
  } as Record<string, string>)[row.hold_scope || 'record'] || 'this record';
  const ref = row.hold_reference ? ` (${row.hold_reference})` : '';
  return `${kind}${ref} holds ${scope}: ${row.hold_reason || 'no reason recorded'}`;
}
