-- =============================================================================
-- 0102_outcome_rules_planning.sql
--
-- FA450'S OWN WORDS, AS THE STARTING POINT FOR SENTENCING APPLICATIONS BY THEIR
-- OUTCOME — and marked as a starting point, because a rule here decides how long
-- a council keeps a development file.
--
-- ------------------------------- WHY IT SHIPS --------------------------------
-- FA450 classes development applications by WHAT HAPPENED to them:
--
--   FA450-09.02  Applications - Significant                        State archive
--   FA450-09.03  Applications - other                              destroy 10y
--   FA450-09.04  Approved applications - subdivisions              destroy 20y
--   FA450-09.05  Approved applications - temporary / minor         destroy  7y
--   FA450-09.06  Refused, withdrawn, cancelled or abandoned        destroy  7y
--   FA450-09.07  Lapsed development consents                       destroy  5y
--
-- None of that is knowable when an application is lodged. Shipping nothing would
-- leave every council with every application sentenced by its TYPE — which means
-- a subdivision kept for ten years instead of twenty, and a significant
-- application destroyed at ten years instead of kept for ever. So LGERP ships
-- FA450's own distinctions, marked `is_shipped`, and every screen that draws
-- them says they are a starting point this council's records manager confirms.
--
-- -------------------------- THE ORDER IS THE MEANING -------------------------
-- First match wins, so the sequence is not presentation — it is the rule. Two
-- orderings in here are genuine decisions rather than accidents, and both are
-- written down so a records manager can disagree with them by dragging a row:
--
--   1. THE SIGNIFICANCE RULE ASKS AND NEVER DECIDES. It is first, so it is asked
--      about every determined application, and because it assigns nothing the
--      evaluation carries on to the rules below it — the application still gets
--      the class its outcome earns while the question waits. Significance turns
--      on public interest, precedent and heritage; it is not a cost threshold
--      and it is not an approval flag, and getting it wrong destroys a State
--      archive that cannot be recovered. Safety rule 2.
--
--   2. AN APPROVED SUBDIVISION IS RANKED ABOVE A LAPSED CONSENT. A subdivision
--      consent that then lapsed matches both 09.04 (20 years) and 09.07 (5
--      years). LGERP ships the LONGER one on top, because the one direction a
--      wrong guess is unrecoverable in is the short one — and a records manager
--      who reads it the other way (the consent lapsed, so no lots were ever
--      created, so it is a lapsed consent) reverses the two rules on the rules
--      screen, and the outcome changes with them. That is what "it is data"
--      means, and it is exactly what db/outcomesentencingtest.js asserts.
--
-- ------------------------- WHAT IS DELIBERATELY MISSING ----------------------
-- NO RULE FOR FA450-09.05 (approved temporary structures and minor
-- developments). Nothing in the register says a development is temporary or
-- minor, so there is no fact to test and no honest rule to write. A council that
-- wants 09.05 maps it on the APPLICATION TYPE, where "temporary structure" is
-- knowable the day the application is lodged, which is the right screen for it.
--
-- ----------------------- IF A CLASS IS NOT LOADED, IT SAYS SO ----------------
-- Every class is resolved by NUMBER against the loaded authority, never by a
-- hard-coded id, and a class that is not there produces a WARNING naming it
-- rather than a rule quietly missing from the set. A missing rule is invisible:
-- the applications it would have caught fall to the catch-all and nothing on any
-- screen says a distinction FA450 draws is not being drawn.
--
-- Idempotent — every insert is guarded on the rule's own label, so re-seeding,
-- or seeding a council that has already edited these, changes nothing.
-- =============================================================================

DO $$
DECLARE
  v_entity  constant text := 'planning_application';
  v_missing text[] := ARRAY[]::text[];
  c_02 uuid; c_03 uuid; c_04 uuid; c_06 uuid; c_07 uuid;
BEGIN
  /* ---- Resolve the classes BY NUMBER --------------------------------------
   * `regexp_replace` strips the authority prefix so the lookup works whether the
   * loaded class list numbers these 'FA450-09.06' (as the published export
   * does) or plain '09.06'. Headings are excluded for the reason 0220 gives:
   * a heading carries no period and authorises nothing, and a rule pointed at
   * one would sentence nothing while looking configured. */
  SELECT c.id INTO c_02 FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id
   WHERE upper(a.number) = 'FA450' AND c.is_active AND NOT c.is_heading
     AND regexp_replace(upper(c.class_no), '^FA ?450[-. ]?', '') = '09.02';
  SELECT c.id INTO c_03 FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id
   WHERE upper(a.number) = 'FA450' AND c.is_active AND NOT c.is_heading
     AND regexp_replace(upper(c.class_no), '^FA ?450[-. ]?', '') = '09.03';
  SELECT c.id INTO c_04 FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id
   WHERE upper(a.number) = 'FA450' AND c.is_active AND NOT c.is_heading
     AND regexp_replace(upper(c.class_no), '^FA ?450[-. ]?', '') = '09.04';
  SELECT c.id INTO c_06 FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id
   WHERE upper(a.number) = 'FA450' AND c.is_active AND NOT c.is_heading
     AND regexp_replace(upper(c.class_no), '^FA ?450[-. ]?', '') = '09.06';
  SELECT c.id INTO c_07 FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id
   WHERE upper(a.number) = 'FA450' AND c.is_active AND NOT c.is_heading
     AND regexp_replace(upper(c.class_no), '^FA ?450[-. ]?', '') = '09.07';

  IF c_02 IS NULL THEN v_missing := array_append(v_missing, 'FA450-09.02 (significant applications)'); END IF;
  IF c_03 IS NULL THEN v_missing := array_append(v_missing, 'FA450-09.03 (other applications)'); END IF;
  IF c_04 IS NULL THEN v_missing := array_append(v_missing, 'FA450-09.04 (approved subdivisions)'); END IF;
  IF c_06 IS NULL THEN v_missing := array_append(v_missing, 'FA450-09.06 (refused, withdrawn, cancelled)'); END IF;
  IF c_07 IS NULL THEN v_missing := array_append(v_missing, 'FA450-09.07 (lapsed consents)'); END IF;

  -- ==========================================================================
  -- 1. ASK, NEVER DECIDE — significance. Safety rule 2.
  -- ==========================================================================
  IF c_02 IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM disposal.outcome_rule WHERE entity_code = v_entity AND label = 'Significant application?') THEN
    INSERT INTO disposal.outcome_rule
      (entity_code, seq, label, fact_code, operator, value, action, class_id, question, reason, is_shipped)
    VALUES (v_entity, 1, 'Significant application?', 'is_determined', 'is_true', NULL, 'review', c_02,
      'Is this a significant application — one of precedent, substantial public interest, or affecting a heritage item or conservation area?',
      'FA450-09.02 keeps significant applications FOR EVER as State archives. Significance is a records judgement, not a field on a form, '
      || 'so LGERP asks rather than guessing: nothing in the register can tell precedent or public interest from an ordinary approval, and a '
      || 'wrong guess destroys a State archive. Answering "no" leaves the application on whatever the rules below give it and is never asked again.',
      true);
  END IF;

  -- ==========================================================================
  -- 2. STILL BEING ASSESSED. Not an outcome at all — and the rule that stops
  --    every rule below it having to say "and only once it is determined".
  -- ==========================================================================
  IF c_03 IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM disposal.outcome_rule WHERE entity_code = v_entity AND label = 'Not yet determined') THEN
    INSERT INTO disposal.outcome_rule
      (entity_code, seq, label, fact_code, operator, value, action, class_id, reason, is_shipped)
    VALUES (v_entity, 2, 'Not yet determined', 'is_determined', 'is_false', NULL, 'sentence', c_03,
      'An application still being assessed has no outcome yet, so it is filed as an application in general (FA450-09.03) until it has one. '
      || 'This rule is what lets every rule below it be read as being about a determined application.',
      true);
  END IF;

  -- ==========================================================================
  -- 3. REFUSED, WITHDRAWN, CANCELLED OR ABANDONED — FA450-09.06, 7 years.
  -- ==========================================================================
  IF c_06 IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM disposal.outcome_rule WHERE entity_code = v_entity AND label = 'Refused, withdrawn or cancelled') THEN
    INSERT INTO disposal.outcome_rule
      (entity_code, seq, label, fact_code, operator, value, action, class_id, reason, is_shipped)
    VALUES (v_entity, 3, 'Refused, withdrawn or cancelled', 'determination', 'in', 'refused,withdrawn', 'sentence', c_06,
      'FA450-09.06 — "Refused, withdrawn, cancelled or abandoned applications", destroy 7 years after the Completed Date. '
      || 'The Completed Date is the date of the refusal or the withdrawal, which is why the outcome date is recorded with the class.',
      true);
  END IF;

  -- ==========================================================================
  -- 4. APPROVED SUBDIVISIONS — FA450-09.04, 20 years.
  --    Above the lapsed rule on purpose; see the header.
  -- ==========================================================================
  IF c_04 IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM disposal.outcome_rule WHERE entity_code = v_entity AND label = 'Approved subdivision') THEN
    INSERT INTO disposal.outcome_rule
      (entity_code, seq, label, fact_code, operator, value, action, class_id, reason, is_shipped)
    VALUES (v_entity, 4, 'Approved subdivision', 'is_subdivision', 'is_true', NULL, 'sentence', c_04,
      'FA450-09.04 — "Approved applications - subdivisions", destroy 20 years after the Completed Date, because the lot layout a subdivision '
      || 'creates outlives the file by decades. Reached only for an application that has been determined and was not refused or withdrawn. '
      || 'Ranked above the lapsed-consent rule deliberately: a subdivision consent that later lapsed matches both, and the longer retention is '
      || 'the one a wrong guess can be recovered from. Move this rule below the lapsed one if your council reads it the other way.',
      true);
  END IF;

  -- ==========================================================================
  -- 5. LAPSED CONSENTS — FA450-09.07, 5 years.
  -- ==========================================================================
  IF c_07 IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM disposal.outcome_rule WHERE entity_code = v_entity AND label = 'Lapsed consent') THEN
    INSERT INTO disposal.outcome_rule
      (entity_code, seq, label, fact_code, operator, value, action, class_id, reason, is_shipped)
    VALUES (v_entity, 5, 'Lapsed consent', 'is_lapsed', 'is_true', NULL, 'sentence', c_07,
      'FA450-09.07 — "Lapsed development consents", destroy 5 years after the authorisation ceases. A consent is treated as lapsed only when '
      || 'somebody has recorded it as lapsed: LGERP does not know whether works commenced, and treating a lapse date that has simply passed as '
      || 'a lapse would drop every built development from ten years to five on its fifth birthday.',
      true);
  END IF;

  -- ==========================================================================
  -- 6. EVERYTHING ELSE — FA450-09.03, 10 years. The catch-all, and it must be
  --    last: it matches everything, so anything below it is unreachable.
  -- ==========================================================================
  IF c_03 IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM disposal.outcome_rule WHERE entity_code = v_entity AND fact_code IS NULL) THEN
    INSERT INTO disposal.outcome_rule
      (entity_code, seq, label, fact_code, operator, value, action, class_id, reason, is_shipped)
    VALUES (v_entity, 6, 'Any other determined application', NULL, NULL, NULL, 'sentence', c_03,
      'FA450-09.03 — "Applications - other", destroy 10 years after the Disposal Date. Every determined application that is not a subdivision, '
      || 'not refused or withdrawn, and not a lapsed consent. This is the rule that catches an ordinary approval.',
      true);
  END IF;

  IF array_length(v_missing, 1) IS NOT NULL THEN
    /* NAMED, NOT SKIPPED. A rule that could not be created is invisible — the
     * applications it would have caught fall to the catch-all and every screen
     * looks finished. This is the one chance to say which distinction FA450
     * draws is not being drawn, and why: the class is not in the register,
     * which normally means that authority's class list has not been loaded. */
    RAISE WARNING
      'Outcome sentencing: % FA450 class(es) are not loaded, so the rules that need them were NOT created: %. '
      'Load FA450''s class list (Administration -> Disposal Authorities) and re-run this seed, or add the rules by hand. '
      'Until then those applications fall to whichever rule does match.',
      array_length(v_missing, 1), array_to_string(v_missing, '; ');
  END IF;
END $$;
