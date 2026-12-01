-- =============================================================================
-- 0173_award_engine_rules.sql: the award engine's newer rules (migration 0390)
-- in every set of rules a fresh install seeds, and each seeded set recorded as
-- approved. Values are proposals to confirm against the award.
-- =============================================================================
INSERT INTO property.award_rule (award, effective_from, code, label, kind, value, clause, note, sort_order)
SELECT s.award, s.effective_from, v.code, v.label, v.kind, v.value, v.clause, 'Proposal to confirm against the award.', v.ord
  FROM (SELECT DISTINCT award, effective_from FROM property.award_rule) s
  CROSS JOIN (VALUES
    ('daily_ot_hours',         'Overtime after this many hours in a day (0 is off)', 'threshold', 0.0, 'Hours of work', 200),
    ('afternoon_penalty',      'Afternoon shift penalty (finish after 6.30pm)', 'multiplier', 0.125, 'Shift work', 210),
    ('night_penalty',          'Night shift penalty (start before 6am)',        'multiplier', 0.15, 'Shift work', 211),
    ('broken_shift_allowance', 'Broken shift allowance, per broken shift',      'allowance',  17.50, 'Broken shifts', 212),
    ('callout_min_hours',      'Minimum payment for a call-out, in hours',      'threshold',  3.0, 'Call-out', 220),
    ('callout_rate',           'Call-out rate',                                 'multiplier', 2.0, 'Call-out', 221),
    ('standby_allowance',      'Standby allowance, per day',                    'allowance',  45.00, 'On call', 222),
    ('rest_break_hours',       'Rest break after a call-out, in hours',         'threshold',  10.0, 'Call-out', 223),
    ('rdo_daily_accrual',      'RDO accrual per day worked, in hours',          'threshold',  0.4, '19 day month', 230)
  ) v(code, label, kind, value, clause, ord)
ON CONFLICT (award, effective_from, code) DO NOTHING;

INSERT INTO property.award_rule_set (effective_from, status, title, note, approved_at)
SELECT DISTINCT effective_from, 'approved', 'Rules in force at installation', 'Seeded as approved.', now()
  FROM property.award_rule ON CONFLICT DO NOTHING;
