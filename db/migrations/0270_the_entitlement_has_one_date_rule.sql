/* ---------------------------------------------------------------------------
 * THE APPOINTMENT TEST IS PART OF THE ENTITLEMENT, SO IT LIVES WHERE THE
 * ENTITLEMENT LIVES.
 *
 * WHAT WAS WRONG. Migration 0269 put the entitlement to a meeting's confidential
 * pack in ONE place, property.gov_may_read_pack, and said in its own header that
 * a predicate written twice is a predicate that can be right in one of them. It
 * was then written twice anyway, in the very next file: CommitteeService.members
 * computes an "isEntitledNow" column for the staff membership register, and the
 * comment above it claims that a staff screen showing "entitled" cannot disagree
 * with what the councillor's pack route does. It disagreed.
 *
 * The register tested the appointment ONLY: is_current, and today inside the
 * date range. It did not test the other half of gov_may_read_pack, the half that
 * decides whether the holder of that appointment still sits on the council at
 * all. So with a current appointment and property.councillor.is_active cleared,
 * the register said entitled and the function said no. A governance officer
 * counting heads before a closed session got a list with somebody on it who
 * could not open the papers, and apps/web/src/GovernanceWorkspace.tsx filters
 * and counts on that same column, so the miscount was on the screen as well as
 * in the response.
 *
 * WHY THE REGISTER CANNOT SIMPLY CALL gov_may_read_pack. That function takes a
 * MEETING and a customer, because the entitlement it answers is an entitlement
 * to a meeting's papers: it needs the meeting to find the committee and to check
 * that the agenda is published. The membership register is not looking at a
 * meeting. It is answering a narrower question, "does this appointment entitle
 * this councillor to this committee's closed session today", which is the
 * committee half of the same rule with the meeting half left off.
 *
 * WHAT THIS MIGRATION DOES. It takes the appointment test out of the body of
 * gov_may_read_pack and gives it a name, so that the register can ask for it by
 * name instead of restating it. After this migration the register's answer is
 * built from exactly two functions, and both of them are the ones
 * gov_may_read_pack itself is built from:
 *
 *     property.gov_appointment_is_current(is_current, start_date, end_date)
 *       AND property.gov_serving_councillor_id(customer_id) IS NOT NULL
 *
 * Nothing about the rule changes. The date arithmetic below is character for
 * character what was inside gov_may_read_pack, which is why the whole section 15b
 * battery of date edges in db/governancetest.js passes across this migration
 * unchanged: an appointment starting tomorrow is refused, one starting today is
 * granted, end_date is inclusive, it lapses the day after, and is_current can
 * only ever withhold.
 * ------------------------------------------------------------------------- */

-- ---- 1. The appointment test, named ----------------------------------------
/**
 * Does this committee appointment stand TODAY?
 *
 * Takes the three columns rather than a committee_member id, for two reasons.
 *
 *   * It can then be asked by any query that already has the row in hand,
 *     without a second lookup of a row it is already reading. The membership
 *     register reads every appointment of a committee including the ended ones,
 *     so a by-id version would double the work of that screen for nothing.
 *   * It stays INLINABLE. A single-expression LANGUAGE sql function is folded
 *     into the calling query by the planner, which matters here more than it
 *     looks: property.committee_member has two partial indexes whose predicate
 *     is WHERE is_current, and gov_may_read_pack's membership probe is the thing
 *     migration 0269 measured at 0.023 ms because it lands on
 *     ux_committee_member_current. Inlining leaves the planner looking at
 *     is_current AND two date comparisons, which it can still prove implies the
 *     index predicate. A plpgsql version would be a black box in the filter and
 *     the probe would fall back to a scan of the committee's whole history.
 *
 * That is also why p_is_current is tested bare rather than through COALESCE.
 * The column is NOT NULL, so there is nothing to coalesce, and COALESCE is the
 * one thing the planner's predicate prover cannot see through.
 *
 * THE DATE RANGE IS THE FACT AND is_current IS A STATEMENT OF INTENT, and this
 * function requires both, so the flag can only ever withhold and never grant.
 * See the note on property.committee_member in migration 0269: an entitlement
 * that depends on a flag somebody has to remember to clear is an entitlement
 * that outlives the appointment, and the safe direction to be wrong in, on a
 * table that grants access to closed session papers, is closed.
 *
 * STABLE and not IMMUTABLE, because it reads CURRENT_DATE. An IMMUTABLE version
 * could be folded into an index and would then answer with the date the index
 * was built, which is the kind of mistake that grants a pack for a year.
 */
CREATE OR REPLACE FUNCTION property.gov_appointment_is_current(
  p_is_current boolean, p_start_date date, p_end_date date)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT p_is_current
     AND p_start_date <= CURRENT_DATE
     AND (p_end_date IS NULL OR p_end_date >= CURRENT_DATE);
$$;

COMMENT ON FUNCTION property.gov_appointment_is_current(boolean, date, date) IS
  'THE test of whether a committee appointment stands today: the staff statement of intent AND both ends of the date range. Called by property.gov_may_read_pack and by the staff membership register, so the two cannot disagree. Migration 0270.';

-- ---- 2. gov_may_read_pack, asking for it by name --------------------------
/**
 * Unchanged in what it decides. The ONLY difference from migration 0269 is that
 * the membership probe now calls the function above instead of spelling the date
 * rule out a second time. Everything else, including the order of the two
 * granting branches and the reasons for it, is as 0269 left it; read that
 * migration's header for the rulings this encodes, the two things it
 * deliberately does not test, and why it is plpgsql rather than one expression.
 */
CREATE OR REPLACE FUNCTION property.gov_may_read_pack(p_meeting_id uuid, p_customer_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_councillor  uuid;
  v_committee   uuid;
  v_published   timestamptz;
  v_ex_officio  boolean;
BEGIN
  -- Are they a serving councillor at all? One definition, one place.
  v_councillor := property.gov_serving_councillor_id(p_customer_id);
  IF v_councillor IS NULL THEN RETURN false; END IF;

  SELECT m.committee_id, m.agenda_published_at, k.mayor_ex_officio
    INTO v_committee, v_published, v_ex_officio
    FROM property.gov_meeting m
    LEFT JOIN property.committee k ON k.id = m.committee_id
   WHERE m.id = p_meeting_id;
  -- No such meeting, or an agenda still in preparation. Papers reach councillors
  -- when the agenda is published, because until then the report is still moving
  -- through the officer chain and is not yet the council's business.
  IF v_published IS NULL THEN RETURN false; END IF;

  -- No committee means the whole council (or a workshop), and every serving
  -- councillor is entitled. This is the case the module only ever had, and it is
  -- answered in two index lookups without touching the membership register.
  IF v_committee IS NULL THEN RETURN true; END IF;

  -- A current appointment, through the one function that says what current
  -- means. Tested BEFORE the ex officio branch only because it is the commoner
  -- answer and it saves a lookup, never because it takes precedence: both
  -- grant, neither refuses.
  IF EXISTS (
    SELECT 1
      FROM property.committee_member cm
     WHERE cm.committee_id  = v_committee
       AND cm.councillor_id = v_councillor
       AND property.gov_appointment_is_current(cm.is_current, cm.start_date, cm.end_date)) THEN
    RETURN true;
  END IF;

  -- RULING 1. The Mayor, ex officio, where the committee says so. There is no
  -- is_deputy_mayor branch here and there must never be one: see the header of
  -- migration 0269.
  IF NOT COALESCE(v_ex_officio, false) THEN RETURN false; END IF;
  RETURN EXISTS (SELECT 1 FROM property.councillor cr WHERE cr.id = v_councillor AND cr.is_mayor);
END $$;

COMMENT ON FUNCTION property.gov_may_read_pack(uuid, uuid) IS
  'THE entitlement to a meeting''s confidential pack: published agenda, and either no committee, or a current appointment (property.gov_appointment_is_current), or the Mayor where the committee has mayor_ex_officio. Used by the councillor pack, the councillor meeting list, the councillor voting history, interests and request outcomes, the staff membership register and the publication notification. Do not write a second copy of this predicate. Migrations 0269 and 0270.';
