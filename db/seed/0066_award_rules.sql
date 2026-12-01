-- =============================================================================
-- 0066 — Award interpretation rules for the NSW Local Government (State) Award
--        2023 (serial C9651), rates operative from the first full pay period on
--        or after 1 July 2026.
--
-- VERIFIED against the award and NSW Government's published summary:
--   • ordinary week 38h (35h for specified functions — Administration,
--     Engineering, Finance, Library, Town Planning, Technical Services) — cl. 20A
--   • Saturday ordinary-hours penalty +25%, Sunday +50% — cl. 20B(i)/(ii)
--     (specified functions: Saturday +50%, Sunday +100%)
--   • overtime time-and-a-half for the first two hours then double time; Saturday
--     overtime double after 12 noon; Sunday overtime all double time — cl. 21
--   • public holidays two-and-a-half times, inclusive of ordinary pay — cl. 22
--   • annual leave loading 17.5% — cl. 23D
--   • superannuation guarantee 12% (from 1 July 2025)
--   Clause references: first aid cl. 17(xiii), meal cl. 17(xiv), casual cl. 27.
--
-- Three MONETARY figures live in the award's Part B / Table 2 and are re-indexed
-- each State Wage Case; they are marked 'TABLE 2 — verify' below and should be
-- set from the current award variation. Everything else is the exact award rule.
-- Idempotent (keyed on award, effective_from, code).
-- =============================================================================

INSERT INTO property.award_rule (award, effective_from, code, label, kind, value, clause, note, sort_order) VALUES
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'ordinary_weekly_hours',    'Ordinary hours per week (standard)',   'threshold', 38.0000,  'cl. 20A',       'Standard ordinary-hours week',                                        1),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'ordinary_weekly_hours_35', 'Ordinary hours per week (specified)',  'threshold', 35.0000,  'cl. 20A',       'Admin, Engineering, Finance, Library, Town Planning, Technical Svcs',  2),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'ot_tier1_hours',           'Overtime first-tier hours',            'threshold',  2.0000,  'cl. 21',        'First 2 OT hours at time-and-a-half',                                  3),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'weekday_ot_1',             'Weekday overtime — first 2h',          'multiplier', 1.5000,  'cl. 21',        'Time and a half',                                                      4),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'weekday_ot_2',             'Weekday overtime — thereafter',        'multiplier', 2.0000,  'cl. 21',        'Double time',                                                          5),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'sat_ot_1',                 'Saturday overtime — first 2h',         'multiplier', 1.5000,  'cl. 21',        'Time and a half (double after 12 noon)',                               6),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'sat_ot_2',                 'Saturday overtime — thereafter',       'multiplier', 2.0000,  'cl. 21',        'Double time',                                                          7),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'sun_ot',                   'Sunday overtime',                      'multiplier', 2.0000,  'cl. 21',        'All hours at double time',                                             8),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'sat_penalty',              'Saturday ordinary-hours penalty',      'multiplier', 1.2500,  'cl. 20B(i)',    '+25% for rostered Saturday ordinary hours',                            9),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'sun_penalty',              'Sunday ordinary-hours penalty',        'multiplier', 1.5000,  'cl. 20B(ii)',   '+50% for rostered Sunday ordinary hours',                             10),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'sat_penalty_special',      'Saturday penalty (specified functions)','multiplier', 1.5000, 'cl. 20B',       '+50% for the specified 35-hour functions',                            11),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'sun_penalty_special',      'Sunday penalty (specified functions)', 'multiplier', 2.0000,  'cl. 20B',       '+100% for the specified 35-hour functions',                           12),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'public_holiday',           'Public holiday work',                  'multiplier', 2.5000,  'cl. 22',        'Two and a half times, inclusive of ordinary pay',                     13),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'meal_ot_threshold',        'Meal allowance overtime threshold',    'threshold',  1.5000,  'cl. 17(xiv)',   'Weekday overtime hours before a meal is payable',                     14),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'leave_loading',            'Annual leave loading',                 'rate',       0.1750,  'cl. 23D',       '17.5%',                                                               15),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'super_guarantee',          'Superannuation guarantee',             'rate',       0.1200,  'SG',            'Employer super, 12% from 1 July 2025',                                16),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'first_aid_allowance',      'First-aid allowance (weekly)',         'allowance', 28.4000,  'cl. 17(xiii)',  'TABLE 2 — verify against the current award variation',                17),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'meal_allowance',           'Meal allowance (per occasion)',        'allowance', 18.3000,  'cl. 17(xiv)',   'TABLE 2 — verify against the current award variation',                18),
  ('Local Government (State) Award 2023', DATE '2026-07-01', 'casual_loading',           'Casual loading',                       'rate',       0.2500,  'cl. 27',        'TABLE 2 — verify against the current award variation',                19)
ON CONFLICT (award, effective_from, code) DO NOTHING;
