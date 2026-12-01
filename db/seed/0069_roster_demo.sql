-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0069 — Rostering demo: a published week of shifts (Mon 2026-08-24 → Sun).
-- Covers a few employees incl. gloria's linked employee (Coordinator Payroll)
-- and Daniel Cross (Outdoor Worker), plus one open (unfilled) weekend shift.
-- Idempotent (guarded on the week having no shifts yet).
-- =============================================================================

INSERT INTO property.roster_shift (employee_id, org_unit_id, work_date, start_min, end_min, break_min, role, location, status)
SELECT e.id, pu.org_unit_id, v.d::date, v.s, v.e, 30, v.role, v.loc, 'published'
FROM (VALUES
  ('E0110','2026-08-24',480,990,'Payroll','Corporate office'),
  ('E0110','2026-08-25',480,990,'Payroll','Corporate office'),
  ('E0110','2026-08-26',480,990,'Payroll','Corporate office'),
  ('E0110','2026-08-27',480,990,'Payroll','Corporate office'),
  ('E0110','2026-08-28',480,930,'Payroll','Corporate office'),
  ('E0500','2026-08-24',420,900,'Outdoor crew','Depot'),
  ('E0500','2026-08-25',420,900,'Outdoor crew','Depot'),
  ('E0500','2026-08-26',420,900,'Outdoor crew','Depot'),
  ('E0500','2026-08-27',420,900,'Outdoor crew','Depot'),
  ('E0500','2026-08-28',420,900,'Outdoor crew','Depot'),
  ('E0112','2026-08-24',510,1020,'Accounts payable','Corporate office'),
  ('E0112','2026-08-26',510,1020,'Accounts payable','Corporate office'),
  ('E0112','2026-08-28',510,1020,'Accounts payable','Corporate office')
) AS v(emp, d, s, e, role, loc)
JOIN property.employee e ON e.employee_number = v.emp
LEFT JOIN LATERAL (SELECT org_unit_id FROM property.position p WHERE p.id = e.position_id) pu ON true
WHERE NOT EXISTS (SELECT 1 FROM property.roster_shift r WHERE r.work_date BETWEEN DATE '2026-08-24' AND DATE '2026-08-30');

-- one open (unassigned) weekend shift needing cover
INSERT INTO property.roster_shift (employee_id, org_unit_id, work_date, start_min, end_min, break_min, role, location, status)
SELECT NULL, NULL, DATE '2026-08-30', 420, 780, 0, 'Weekend standby', 'Depot', 'published'
WHERE NOT EXISTS (SELECT 1 FROM property.roster_shift r WHERE r.work_date = DATE '2026-08-30' AND r.employee_id IS NULL);

-- A rolling guarantee shift for gloria's employee (E0110), always a week ahead of
-- whenever this seed actually runs. The demo week above is a fixed calendar week
-- (2026-08-24 → 30) for the rostering screens' fixed-date assertions; on its own it
-- goes stale the moment "today" passes 2026-08-28 (E0110 works Mon–Fri), so a
-- Saturday/Sunday test run — or any run once that week is in the past — finds no
-- upcoming shift for the "my next shift" dashboard tile even though a real payroll
-- coordinator would already have next week's roster published. CURRENT_DATE + 7 is
-- always in the future relative to "today" and — for every seeding from today
-- (2026-08-29) onward — never falls inside the fixed 2026-08-24..30 week, so it
-- can't perturb that week's own shift-count assertions.
INSERT INTO property.roster_shift (employee_id, org_unit_id, work_date, start_min, end_min, break_min, role, location, status)
SELECT e.id, pu.org_unit_id, (CURRENT_DATE + 7), 480, 990, 30, 'Payroll', 'Corporate office', 'published'
FROM property.employee e
LEFT JOIN LATERAL (SELECT org_unit_id FROM property.position p WHERE p.id = e.position_id) pu ON true
WHERE e.employee_number = 'E0110'
  AND NOT EXISTS (SELECT 1 FROM property.roster_shift r WHERE r.employee_id = e.id AND r.work_date = (CURRENT_DATE + 7));
-- @demo-end
