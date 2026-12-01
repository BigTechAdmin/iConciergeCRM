-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0016_rates_instalments.sql — seed the NSW quarterly instalment plan.
-- Four equal instalments due 31 Aug, 30 Nov, 28 Feb and 31 May. Idempotent.
-- =============================================================================

INSERT INTO property.instalment_plan (code, name, jurisdiction, number_of_instalments, grace_days, is_default, notes)
VALUES ('NSW_QUARTERLY', 'NSW Quarterly (4 instalments)', 'NSW', 4, 0, true,
        'Standard NSW quarterly instalments — 31 Aug, 30 Nov, 28 Feb, 31 May, 25% each.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.instalment_plan_line (plan_id, seq, due_month, due_day, percent)
SELECT p.id, v.seq, v.m, v.d, 25
  FROM property.instalment_plan p
  CROSS JOIN (VALUES (1, 8, 31), (2, 11, 30), (3, 2, 28), (4, 5, 31)) AS v(seq, m, d)
 WHERE p.code = 'NSW_QUARTERLY'
ON CONFLICT (plan_id, seq) DO NOTHING;
-- @demo-end
