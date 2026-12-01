-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0041_contributions.sql  —  demo developer-contributions plan.
--
-- One adopted s7.11 plan with a small rate schedule, a levy raised against the
-- demo DA, and an item of expenditure, so the register + plan balances show real
-- figures out of the box. Idempotent (seeds once, keyed by "no plan exists").
-- =============================================================================

DO $$
DECLARE plan uuid; r1 uuid; r2 uuid; app1 uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM property.contribution_plan) THEN RETURN; END IF;

  INSERT INTO property.contribution_plan (code, name, plan_type, adopted_date, description, income_account_code)
    VALUES ('CP2019', 'Armidale Regional s7.11 Contributions Plan 2019', 's7.11', DATE '2019-07-01',
            'Local infrastructure contributions for open space, community facilities and local roads.', '4500')
    RETURNING id INTO plan;

  INSERT INTO property.contribution_rate (plan_id, code, description, basis, amount, unit_label, sort_order)
    VALUES (plan, 'OS', 'Open space & recreation', 'per_dwelling', 6800, 'per dwelling', 10) RETURNING id INTO r1;
  INSERT INTO property.contribution_rate (plan_id, code, description, basis, amount, unit_label, sort_order)
    VALUES (plan, 'RD', 'Local roads & traffic', 'per_lot', 4200, 'per lot', 20) RETURNING id INTO r2;
  INSERT INTO property.contribution_rate (plan_id, code, description, basis, amount, unit_label, sort_order)
    VALUES (plan, 'COM', 'Community facilities', 'per_dwelling', 2500, 'per dwelling', 30);

  -- levy the open-space contribution against the demo DA (1 dwelling), outstanding
  SELECT id INTO app1 FROM property.da_application WHERE application_number='DA-2026/0001';
  IF app1 IS NOT NULL THEN
    INSERT INTO property.contribution_levy (application_id, plan_id, rate_id, description, basis, quantity, unit_amount, amount, status, levied_date)
      VALUES (app1, plan, r1, 'Open space & recreation (1 dwelling)', 'per_dwelling', 1, 6800, 6800, 'outstanding', current_date - 5);
  END IF;

  -- a drawdown of the plan on delivered works
  INSERT INTO property.contribution_expenditure (plan_id, description, amount, spent_date, reference)
    VALUES (plan, 'Beardy Street reserve — playground upgrade', 45000, current_date - 30, 'WORKS-2026-014');
END $$;
-- @demo-end
