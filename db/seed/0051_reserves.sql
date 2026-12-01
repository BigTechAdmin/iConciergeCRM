-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0051_reserves.sql — a representative set of restricted reserves. Idempotent.
-- =============================================================================

INSERT INTO property.reserve (code, name, reserve_type, purpose, fund, gl_account_code, opening_balance)
SELECT v.code, v.name, v.rtype, v.purpose, v.fund, v.gl, v.opening
FROM (VALUES
  ('EXT_S711',   'Developer contributions (s7.11/7.12)', 'external', 'Contributions held for works in the contributions plans', 'general', '3200', 1850000),
  ('EXT_GRANTS', 'Unspent grants',                       'external', 'Grant funds received but not yet spent',                  'general', '3200', 920000),
  ('EXT_WATER',  'Water fund surplus',                   'external', 'Restricted water fund result',                            'water',   '3200', 2400000),
  ('EXT_SEWER',  'Sewer fund surplus',                   'external', 'Restricted sewer fund result',                            'sewer',   '3200', 1600000),
  ('EXT_DWM',    'Domestic waste management',            'external', 'Restricted DWM result',                                   'dwm',     '3200', 640000),
  ('INT_PLANT',  'Plant & fleet replacement',            'internal', 'Funds set aside to replace plant and fleet',              'general', '3300', 780000),
  ('INT_LEAVE',  'Employee leave entitlements',          'internal', 'Provision backing for accrued leave',                     'general', '3300', 1120000),
  ('INT_ELECT',  'Local government election',            'internal', 'Accrual toward the next ordinary election',               'general', '3300', 210000)
) AS v(code, name, rtype, purpose, fund, gl, opening)
WHERE NOT EXISTS (SELECT 1 FROM property.reserve r WHERE r.code = v.code);
-- @demo-end
