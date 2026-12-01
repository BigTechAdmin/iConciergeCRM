-- =============================================================================
-- 0288_a_seat_that_cannot_reach_its_own_papers.sql
--
-- A SEAT ON THE ELECTED MEMBERS REGISTER CAN BE INERT, AND NOTHING SAID SO.
--
-- Four conditions decide whether a councillor reads their own meeting pack in
-- the resident app, and property.gov_serving_councillor_id (migration 0269)
-- tests all four:
--
--   * a property.councillor row LINKED to a property.customer,
--   * that row is_active,
--   * the customer's own is_councillor flag,
--   * and today inside term_start .. term_end.
--
-- Fail any one of them and the app is SILENT, by design: an account that is not
-- flagged as a councillor is never told the governance section exists, because
-- telling an ordinary resident about it would be the hint this product refuses
-- to give. See apps/mobile/src/auth/councillorAccess.ts, which does not even
-- probe the server in that case.
--
-- That silence is right for the resident and wrong for the OFFICER. Adding a
-- seat without linking a customer record is the easiest of the four to miss —
-- the register is a list of names, wards and parties, and the customer link is
-- one field at the bottom of the drawer — and afterwards the grid showed the
-- inert seat looking exactly like a working one. The create screen says it once
-- in a flash message and then it is gone. So the officer's own register could
-- not answer the only question that matters after adding a councillor: can that
-- person actually read their papers?
--
-- AND THE REFUSAL WAS ONE SENTENCE FOR FOUR SITUATIONS. CouncillorService.require
-- threw "ask the governance team to add you to the elected members register" at
-- every one of them, which is untrue for three: a member whose term has not
-- started yet, a member whose term has ended, and a member whose seat was marked
-- not serving are all ON the register already. Telling them to ask to be added
-- to it sends them to the governance team with the wrong question, and
-- apps/mobile/src/auth/councillorAccess.ts shows the server's own sentence where
-- the menu entry used to be — so the wrong sentence is what a former councillor
-- read on the morning after their term ended.
--
-- TWO FUNCTIONS, BECAUSE THERE ARE TWO QUESTIONS, and both are answered here
-- rather than in TypeScript for the reason migration 0269 gives: a predicate the
-- queries plan through cannot be forgotten by a fourth caller.
--
--   gov_councillor_block(customer_id)   what is stopping THIS SIGN-IN, asked by
--                                       the resident-facing refusal.
--   gov_seat_portal_state(councillor_id) whether THIS SEAT can reach its papers,
--                                       asked by the staff register.
--
-- Both return a machine-readable state and no prose. The WORDING stays in
-- TypeScript, which is the split this module already keeps (see
-- CouncillorService.withheldReason): the rule in the database, the sentence in
-- the application, so neither can be mistaken for the other.
-- =============================================================================

/* WHAT IS STOPPING THIS SIGN-IN.
 *
 * 'ok' when gov_serving_councillor_id resolves, so the two can never disagree
 * about who is serving: this function does not re-implement that test, it asks
 * it. Everything below 'ok' is a DIAGNOSIS of why it did not resolve, and the
 * order of the branches is the order the officer would fix them in.
 *
 * A customer may hold more than one seat over time (a member who stood down and
 * was re-elected is two rows, which is the right shape: two terms). The
 * diagnosis therefore names the seat the councillor would most plausibly mean —
 * the one serving now if any, else the one whose term ran most recently — rather
 * than whichever row the planner reached first. */
CREATE OR REPLACE FUNCTION property.gov_councillor_block(p_customer_id uuid)
RETURNS text LANGUAGE sql STABLE AS $$
  WITH best AS (
    SELECT cr.is_active, cr.term_start, cr.term_end, cu.is_councillor
      FROM property.councillor cr
      LEFT JOIN property.customer cu ON cu.id = cr.customer_id
     WHERE cr.customer_id = p_customer_id
     ORDER BY cr.is_active DESC,
              coalesce(cr.term_end, 'infinity'::date) DESC,
              coalesce(cr.term_start, '-infinity'::date) DESC
     LIMIT 1
  )
  SELECT CASE
    WHEN p_customer_id IS NULL                                            THEN 'no_session'
    WHEN property.gov_serving_councillor_id(p_customer_id) IS NOT NULL    THEN 'ok'
    WHEN NOT EXISTS (SELECT 1 FROM best)                                  THEN 'no_seat'
    WHEN NOT (SELECT coalesce(is_active, false) FROM best)                THEN 'not_serving'
    WHEN (SELECT term_start FROM best) > CURRENT_DATE                     THEN 'term_not_started'
    WHEN (SELECT term_end   FROM best) < CURRENT_DATE                     THEN 'term_ended'
    WHEN NOT (SELECT coalesce(is_councillor, false) FROM best)            THEN 'not_flagged'
    ELSE 'no_seat'
  END;
$$;

COMMENT ON FUNCTION property.gov_councillor_block(uuid) IS
  'Why this sign-in is not being served the councillor surface: ok, no_session, no_seat, not_serving, term_not_started, term_ended, not_flagged. ok is delegated to property.gov_serving_councillor_id so the two cannot disagree; the rest is a diagnosis of why that returned nothing. Carries no prose — CouncillorService owns the wording. Migration 0288.';

/* WHETHER THIS SEAT CAN REACH ITS OWN PAPERS, for the staff register.
 *
 * The same four conditions from the other end, so the officer sees the state of
 * the seat in front of them rather than having to reason about a customer
 * record they cannot see from this screen. 'no_customer' is the one the register
 * could not show at all before this, and it is the common one.
 *
 * A seat with no customer link is reported as no_customer even when the term has
 * also ended, because linking is the first thing to fix and a screen that names
 * two faults at once gets one of them fixed. */
CREATE OR REPLACE FUNCTION property.gov_seat_portal_state(p_councillor_id uuid)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN cr.id IS NULL                                  THEN 'no_seat'
    WHEN cr.customer_id IS NULL                          THEN 'no_customer'
    WHEN NOT cr.is_active                                THEN 'not_serving'
    WHEN cr.term_start > CURRENT_DATE                    THEN 'term_not_started'
    WHEN cr.term_end   < CURRENT_DATE                    THEN 'term_ended'
    WHEN NOT coalesce(cu.is_councillor, false)           THEN 'not_flagged'
    ELSE 'ok'
  END
    FROM property.councillor cr
    LEFT JOIN property.customer cu ON cu.id = cr.customer_id
   WHERE cr.id = p_councillor_id;
$$;

COMMENT ON FUNCTION property.gov_seat_portal_state(uuid) IS
  'Whether this elected member can read their own meeting pack in the resident app, and if not which of the four conditions is missing: ok, no_customer, not_serving, term_not_started, term_ended, not_flagged. Shown on the Elected Members register so an inert seat is visible to the officer who created it, since the resident app is deliberately silent about one. Migration 0288.';
