/* ---------------------------------------------------------------------------
 * WHO MAY READ A REPORT IS ONE PREDICATE, AND /api/attachments HAS TO ASK IT.
 *
 * ===================== WHAT WAS REACHABLE, AND BY WHOM ======================
 *
 * Measured against a freshly seeded DEMO council on 2026-09-28, with an account
 * holding governance.view and nothing else in the module:
 *
 *   GET /api/governance/reports/<RPT-00010>                        403
 *   GET /api/attachments?entityCode=gov_report&recordId=<RPT-00010> 200
 *   GET /api/attachments/<id>/download                             200
 *        -> "Item,Rate,Quantity,Amount / Footpath renewal per square
 *            metre,214.00,1449,310086.00"
 *   GET /api/attachments/disclosure?...                             200
 *
 * RPT-00010 is "Tender T26-14, Bellevue Road drainage upgrade", a CONFIDENTIAL
 * report on the closed item of a published committee meeting (db/seed/0123).
 * The report itself was refused with the sentence that names
 * governance.confidential, and the schedule of tendered rates behind it was
 * handed over in the same breath, with the dollar figures in it. An account that
 * also held governance.edit could ATTACH to that report as well: file a document
 * into a closed-session business paper it could not read.
 *
 * The reason was structural rather than a missing check. property.attachment is
 * the product's one generic file table, and apps/api/src/attachments has always
 * authorised a request against the OWNING ENTITY'S PERMISSION MODULE and nothing
 * else: <module>.view to list and download, <module>.edit to attach. For every
 * other entity in that map that is the whole of the rule, and demonstrably so —
 * an account holding only rates.view opens a hardship application on
 * /api/rates/hardship/:id, only customers.view opens a customer, only
 * planning.view opens a development application, and so on for property, permits,
 * requests and assets. The module permission is the record rule there because
 * there IS no record rule there.
 *
 * Governance is the one module where that is false. ReportService.accessFor
 * opens nothing on governance.view alone: a report is readable by its author, an
 * invited contributor, an approver, or an officer holding one of the wide
 * governance permissions — and a CONFIDENTIAL report is readable by the first
 * three plus governance.confidential, and by nobody else. So the module-level
 * gate on /api/attachments was weaker than the record-level rule governing the
 * same bytes on the report screen, and the confidential business paper — the
 * other way to the same bytes — already honoured the stronger one.
 *
 * ======================= WHY THE RULE MOVES HERE ============================
 *
 * The comment left in attachments.controller.ts when the gov_report entry was
 * added named the one option that must not be taken: a third copy of "who may
 * read this report", written inside a controller that serves a dozen modules.
 * The thing it would drift about is whether a personnel matter is handed to
 * somebody who may not see it.
 *
 * So the gate becomes a FUNCTION, for the same reason property.gov_may_read_pack
 * became one in migration 0269 and property.gov_report_attachments_are_public in
 * 0274: a predicate in the database is asked by every call site in the same
 * words, and ReportService.accessFor now asks THIS rather than keeping a parallel
 * copy of it. There are two callers today (accessFor's own gate, and the generic
 * attachment route's per-entity record rule) and the next one is one line.
 *
 * WHAT IS HERE AND WHAT IS STILL IN TYPESCRIPT, stated so nobody looks for the
 * other half in the wrong place. This function does not know the permission
 * NAMES and must not learn them: the wildcard rules ('*', 'governance.*') live
 * in one function, hasPermission(), and re-implementing them in SQL would be a
 * second permission engine. The caller reduces its permission set to the two
 * booleans this predicate needs — "holds a wide governance permission" and
 * "holds governance.confidential" — in apps/api/src/governance/
 * report-read-permissions.ts, which is the single place that names them. This
 * function owns the COMBINATION: the relationship to the report, the
 * confidentiality condition, and the order they are applied in. That is the part
 * that was about to be written a third time.
 *
 * WHAT IT DELIBERATELY DOES NOT ANSWER. Which SECTIONS a contributor may read,
 * and which they may write, stay in accessFor: they are not a gate, they are the
 * shape of what comes back once the gate has opened, and they change with the
 * report's status. accessFor calls this first and returns nothing at all when it
 * answers false, so the section logic can never be reached by somebody this
 * predicate refused.
 *
 * WHAT IT COSTS, MEASURED RATHER THAN ASSUMED: see the note at the bottom of
 * this file.
 * ------------------------------------------------------------------------- */

/* THE EMPLOYEE BEHIND A SIGN-IN, as one statement.
 *
 * StaffAuthorityService.actor() has always resolved it this way — the staff
 * profile whose app_user_id is this login, excluding terminated employees, oldest
 * first where an account is somehow linked to two. The predicate below needs the
 * same answer, and it takes the USER id rather than the employee id precisely so
 * that no CALLER has to resolve it: the generic attachment route holds a session,
 * not a staff profile, and a copy of this walk written in that controller is
 * exactly the kind of small duplicate that ends up disagreeing with this one
 * about a terminated employee. actor() now reads it from here too, so there is
 * one walk and not two.
 *
 * The ORDER BY is what makes it deterministic rather than merely usually right.
 * It is not a uniqueness constraint and is not pretending to be one: an account
 * linked to two live staff profiles is a data fault an administrator has to fix,
 * and until they do, every part of the product answers it the same way. */
CREATE OR REPLACE FUNCTION property.gov_actor_employee_id(p_user_id uuid)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT e.id
    FROM property.employee e
   WHERE p_user_id IS NOT NULL
     AND e.app_user_id = p_user_id
     AND e.status <> 'terminated'
   ORDER BY e.created_at
   LIMIT 1;
$$;

COMMENT ON FUNCTION property.gov_actor_employee_id(uuid) IS
  'The staff profile behind a sign-in: the non-terminated property.employee whose app_user_id is this login, oldest first. The one statement of that walk — StaffAuthorityService.actor() and property.gov_report_may_read() both read it from here. Migration 0275.';

/* MAY THIS OFFICER READ THIS REPORT AT ALL.
 *
 * The four branches, in the order they are applied, which IS the policy:
 *
 *   1. A RELATIONSHIP TO THE REPORT beats everything, including confidentiality.
 *      The author of a confidential personnel report can read it without
 *      governance.confidential, and so can a contributor they invited and an
 *      approver in the chain — otherwise the module would be unusable by the
 *      people whose job the report is. "Contributor" is any row in
 *      property.gov_report_contributor for this employee, including one scoped to
 *      a single section: a contributor invited to one section may read the report
 *      (and, on the report screen, sees the others redacted rather than missing),
 *      and the documents are the report's and not a section's. "Approver" is
 *      somebody who has decided a step, or whose POSITION is named as an
 *      approver on one, which is the same two-way test gov_report_approval has
 *      always been read with.
 *
 *   2. Otherwise a WIDE governance permission opens a report that is not
 *      confidential. That is the governance officer, the minute taker, the
 *      publisher, the reviewer and the authoriser: people whose work is the
 *      meeting cycle rather than any one report.
 *
 *   3. A CONFIDENTIAL report additionally needs governance.confidential. A wide
 *      permission that is not that one — governance.meeting, say — does not open
 *      it. This is the branch the attachment route was missing, and the one the
 *      confidential business paper already had.
 *
 *   4. Everything else is false, including governance.view on its own, and
 *      including a report id that does not exist. governance.view is permission
 *      to ASK; it has never been permission to read a particular report, and the
 *      register deliberately returns a confidential report's ROW to everybody
 *      while withholding its content, so a refusal here admits nothing that the
 *      list did not already show.
 *
 * NULL p_user_id (a request with no session that reached this far, or an account
 * with no staff profile) resolves to a NULL employee, every relationship test
 * answers false, and the actor is left with whatever branch 2 and 3 allow — which
 * is the honest answer: an administrator with '*' and no employee record may
 * still read, and that is already true of every other governance route.
 *
 * STABLE and LANGUAGE sql so the planner can inline it. */
CREATE OR REPLACE FUNCTION property.gov_report_may_read(
  p_report_id uuid,
  p_user_id uuid,
  p_holds_wide boolean,
  p_holds_confidential boolean)
RETURNS boolean LANGUAGE sql STABLE AS $$
  WITH me AS (
    SELECT property.gov_actor_employee_id(p_user_id) AS employee_id
  ), rep AS (
    SELECT r.id, COALESCE(r.is_confidential, false) AS is_confidential, r.author_employee_id
      FROM property.gov_report r
     WHERE r.id = p_report_id
  ), rel AS (
    SELECT
      -- Author.
      EXISTS (SELECT 1 FROM rep, me
               WHERE me.employee_id IS NOT NULL AND rep.author_employee_id = me.employee_id) AS is_author,
      -- Invited contributor, whole-report or section-scoped.
      EXISTS (SELECT 1 FROM property.gov_report_contributor k, me
               WHERE k.report_id = p_report_id AND k.employee_id = me.employee_id) AS is_contributor,
      -- Approver: decided a step, or holds the position named on one.
      EXISTS (SELECT 1
                FROM property.gov_report_approval a
                LEFT JOIN property.employee ae ON ae.position_id = a.approver_position_id,
                     me
               WHERE a.report_id = p_report_id
                 AND (a.decided_by_employee_id = me.employee_id OR ae.id = me.employee_id)) AS is_approver
  )
  SELECT COALESCE((
    SELECT (rel.is_author OR rel.is_contributor OR rel.is_approver)
        OR (COALESCE(p_holds_wide, false)
            AND (NOT rep.is_confidential OR COALESCE(p_holds_confidential, false)))
      FROM rep, rel), false);
$$;

COMMENT ON FUNCTION property.gov_report_may_read(uuid, uuid, boolean, boolean) IS
  'May this sign-in read this report at all: a relationship to it (author, invited contributor, approver) beats confidentiality; otherwise a wide governance permission opens a report that is not confidential, and a confidential one additionally needs governance.confidential. governance.view alone opens nothing, and an unknown report id is false. The single statement of that gate — ReportService.accessFor asks it, and so does the generic /api/attachments route for entity_code = gov_report. Does NOT answer which sections may be read or written; that stays in accessFor. Migration 0275.';

/* WHAT IT COSTS, MEASURED RATHER THAN ASSUMED. EXPLAIN (ANALYZE) over every
 * seeded report crossed with six sign-ins, 72 measurements after a warm-up, on
 * the demonstration data: 0.29 ms minimum, 0.36 ms median, 0.45 ms at the 95th
 * percentile, 1.18 ms worst single observation. Of that, 0.06 ms is
 * property.gov_actor_employee_id resolving the staff profile.
 *
 * That is the same order as the predicate beside it rather than cheaper:
 * property.gov_report_attachments_are_public measured 0.35 to 0.46 ms on the same
 * machine in the same run (migration 0274 recorded 0.48 to 0.60 ms on its own,
 * which is the same number on slower hardware). Do not read the shape of this
 * function and assume it is free: it is four index probes — gov_report by primary
 * key, gov_report_contributor, gov_report_approval, and employee for the sign-in —
 * and four probes cost what four probes cost.
 *
 * It is ONE extra round trip on a download and ONE extra statement inside
 * accessFor's existing transaction, and accessFor now does LESS work on a refusal
 * than it used to: the gate runs before the contributor and approval queries, so
 * a refused read costs one statement rather than two.
 *
 * The indexes it needs already exist: gov_report is probed by primary key,
 * gov_report_contributor carries the two partial unique indexes on
 * (report_id, employee_id) from migration 0204 which between them cover every
 * row, and gov_report_approval carries idx_gov_approval_report leading on
 * report_id. Nothing is added here.
 *
 * What must NOT be done about the cost is caching the answer per session or per
 * token. It sits beside two other confidentiality predicates that are re-decided
 * on every read for the reason 0274 gives: a report is flagged confidential on a
 * Friday afternoon and a cached "you may read this" is the same defect in a
 * different column. */
