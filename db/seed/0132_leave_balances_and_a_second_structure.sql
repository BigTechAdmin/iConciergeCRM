-- =============================================================================
-- 0132_leave_balances_and_a_second_structure.sql
--
-- DEMONSTRATION DATA FOR THE THINGS MIGRATION 0290 MADE POSSIBLE.
--
-- Without this the three new screens are correct and empty, which is the worst
-- state for an evaluation: a leave liability of $0 and an establishment of
-- "everything is funded and everything is filled" both look like the feature
-- does not work rather than like a council with nothing to show.
--
-- WHAT IS SEEDED, AND WHY EACH ONE IS INTERESTING
--
--   LEAVE BALANCES for every employee, varied rather than uniform, so the
--     report has a spread to show. One officer is deliberately over the
--     excessive-leave threshold, because managing excessive annual leave is the
--     single most common reason a council opens a leave report.
--
--   AN UNFUNDED VACANCY and a PART-TIME position, because the whole argument
--     for the establishment screen is that "11 vacancies" and "11 vacancies, of
--     which four are not funded" lead a council to do different things, and a
--     screen where every figure happens to be a whole number proves nothing.
--
--   A SECOND STRUCTURE — cost centres — with people placed in it, including one
--     person SPLIT across two, which is the thing a cost-centre structure
--     exists to express and which the single operational tree could never say.
--
-- Everything here is written so a second run changes nothing.
-- =============================================================================

-- =============================================================================
-- ALL OF THIS IS DEMONSTRATION DATA, and it is fenced as such.
--
-- A clean install (`node db/run.js seed --clean`) must leave every register
-- empty: a council that has just installed the product and is about to load
-- their own people cannot be handed four invented cost centres and a leave
-- balance for somebody who does not work there. db/offlinetest.js asserts that
-- across all 31 registers, and it caught this file.
--
-- Nothing below is needed for the product to work. The leave TYPES — annual,
-- personal, long service and the rest — are reference data and live in
-- migration 0290 with the tables, which is where a council's own install gets
-- them from.
-- =============================================================================
-- @demo-begin

-- ---- 1. The establishment has something to say -----------------------------
/* One position made part-time, so FTE and headcount differ and the screen is
   demonstrably counting the right one. Chosen by position number so the same
   seat is picked every time rather than whichever row the planner reached. */
UPDATE property.position SET fte = 0.6
 WHERE id = (SELECT id FROM property.position WHERE is_active ORDER BY position_number OFFSET 3 LIMIT 1)
   AND fte = 1.0;

/* One vacant seat held open against a saving. A real position, on the
   structure, deliberately not being recruited to — which is a different thing
   from a vacancy, and the reason is_funded exists. */
UPDATE property.position SET is_funded = false,
       funded_to = date_trunc('year', CURRENT_DATE)::date - 1
 WHERE id = (
   SELECT p.id FROM property.position p
    LEFT JOIN property.employee e ON e.position_id = p.id AND e.status <> 'terminated'
    WHERE p.is_active AND e.id IS NULL
    ORDER BY p.position_number LIMIT 1)
   AND is_funded;

/* And one funded at less than its own FTE — a full-time seat the budget only
   carries most of, which a boolean could not have expressed. */
UPDATE property.position SET funded_fte = 0.8
 WHERE id = (SELECT id FROM property.position WHERE is_active AND fte = 1.0 ORDER BY position_number OFFSET 5 LIMIT 1)
   AND funded_fte IS NULL;

-- ---- 2. Leave balances, varied, with one over the threshold ----------------
/* Opening balances, as a council would load at cutover: a figure and the
   movement that explains it, because a balance with nothing behind it is the
   one a payroll officer cannot defend.

   The hours are derived from the employee's own row rather than randomised, so
   the demonstration data is the same every time it is built — a leave
   liability that changes between two installs of the same build is the kind of
   thing somebody spends a morning on. */
INSERT INTO property.leave_balance (employee_id, leave_type_id, accrued_hours, taken_hours, balance_hours, as_at)
SELECT e.id, t.id,
       v.hours, 0, v.hours, CURRENT_DATE
  FROM property.employee e
  JOIN property.leave_type t ON t.code IN ('ANNUAL', 'PERSONAL', 'LSL')
  JOIN LATERAL (
    SELECT CASE t.code
             -- Spread 40 to 330 hours of annual leave across the staff, so the
             -- report has a distribution rather than one number repeated.
             WHEN 'ANNUAL'   THEN 40 + (abs(hashtext(e.id::text)) % 290)
             WHEN 'PERSONAL' THEN 20 + (abs(hashtext(e.id::text || 'p')) % 120)
             WHEN 'LSL'      THEN (abs(hashtext(e.id::text || 'l')) % 500)
           END::numeric AS hours) v ON true
 WHERE e.status <> 'terminated'
   AND NOT EXISTS (SELECT 1 FROM property.leave_balance b WHERE b.employee_id = e.id AND b.leave_type_id = t.id);

INSERT INTO property.leave_accrual (employee_id, leave_type_id, movement, hours, effective_date, source, note)
SELECT b.employee_id, b.leave_type_id, 'opening', b.balance_hours, CURRENT_DATE,
       'Opening balance at cutover', 'Carried across from the previous payroll system'
  FROM property.leave_balance b
 WHERE NOT EXISTS (
   SELECT 1 FROM property.leave_accrual a
    WHERE a.employee_id = b.employee_id AND a.leave_type_id = b.leave_type_id AND a.movement = 'opening');

/* ONE OFFICER DELIBERATELY OVER THE LINE. 304 hours is eight weeks on a
   38-hour week, which is where the Local Government (State) Award and most
   councils' policies call annual leave excessive. A report about excessive
   leave with nobody over the threshold demonstrates nothing. */
DO $$
DECLARE v_emp uuid; v_type uuid; v_now numeric;
BEGIN
  SELECT id INTO v_type FROM property.leave_type WHERE code = 'ANNUAL';
  SELECT e.id INTO v_emp FROM property.employee e WHERE e.status <> 'terminated' ORDER BY e.employee_number LIMIT 1;
  IF v_emp IS NULL OR v_type IS NULL THEN RETURN; END IF;
  SELECT balance_hours INTO v_now FROM property.leave_balance WHERE employee_id = v_emp AND leave_type_id = v_type;
  IF v_now IS NULL OR v_now >= 352 THEN RETURN; END IF;
  INSERT INTO property.leave_accrual (employee_id, leave_type_id, movement, hours, effective_date, source, note)
  VALUES (v_emp, v_type, 'adjustment', 352 - v_now, CURRENT_DATE, 'Demonstration data',
          'Brought to just over nine weeks so the excessive-leave figure on the analysis report has somebody in it');
  UPDATE property.leave_balance SET accrued_hours = accrued_hours + (352 - v_now), balance_hours = 352
   WHERE employee_id = v_emp AND leave_type_id = v_type;
END $$;

/* A few absences actually taken, so "taken in the period" is not zero. Approved
   rather than submitted, because an approved absence is the one that has moved
   a balance. */
DO $$
DECLARE r record; v_type uuid; v_ref text; v_id uuid; i int := 0;
BEGIN
  SELECT id INTO v_type FROM property.leave_type WHERE code = 'ANNUAL';
  IF v_type IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM property.leave_request) THEN RETURN; END IF;
  FOR r IN SELECT e.id FROM property.employee e WHERE e.status <> 'terminated' ORDER BY e.employee_number LIMIT 5 LOOP
    i := i + 1;
    v_ref := meta.next_ref('seq_leave_request', 'LV', 6);
    INSERT INTO property.leave_request (reference, employee_id, leave_type_id, start_date, end_date, hours, status, reason, approved_at)
    VALUES (v_ref, r.id, v_type,
            (CURRENT_DATE - (i * 37))::date, (CURRENT_DATE - (i * 37) + 4)::date,
            38, 'approved', 'Annual leave', now() - (i || ' days')::interval)
    RETURNING id INTO v_id;
    INSERT INTO property.leave_accrual (employee_id, leave_type_id, movement, hours, effective_date, source, leave_request_id)
    VALUES (r.id, v_type, 'taken', -38, (CURRENT_DATE - (i * 37))::date, 'Leave ' || v_ref, v_id);
    UPDATE property.leave_balance SET taken_hours = taken_hours + 38, balance_hours = balance_hours - 38
     WHERE employee_id = r.id AND leave_type_id = v_type;
  END LOOP;
END $$;

-- ---- 3. A second structure: cost centres -----------------------------------
/* The point of more than one structure is that the second one does NOT match
   the first. A depot team charged across three programs is one team in the
   operational structure and three cost centres here, and that is exactly what
   a council cannot say with a single tree. */
INSERT INTO property.org_structure (code, name, purpose, is_operational, notes)
VALUES ('COSTCENTRE', 'Cost centre structure',
        'How the money is cut. Deliberately does not match the operational structure: a team charged across three programs is one team and three cost centres.',
        false,
        'Demonstration structure. Placements here are for reporting only — nothing routes through it.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.org_unit (code, name, kind, structure_id, cost_centre, sort_order)
SELECT v.code, v.name, 'branch', s.id, v.cc, v.ord
  FROM property.org_structure s,
       (VALUES ('CC-OPS',   'Operations and maintenance', '1100', 10),
               ('CC-COMM',  'Community and recreation',   '1200', 20),
               ('CC-CORP',  'Corporate and governance',   '1300', 30),
               ('CC-PLAN',  'Planning and environment',   '1400', 40)) AS v(code, name, cc, ord)
 WHERE s.code = 'COSTCENTRE'
   AND NOT EXISTS (SELECT 1 FROM property.org_unit u WHERE u.code = v.code);

/* Everybody placed, spread across the four, so the structure is complete enough
   to be worth looking at. */
INSERT INTO property.org_placement (structure_id, org_unit_id, employee_id, portion, start_date, note)
SELECT s.id, u.id, e.id, 1.0, CURRENT_DATE - 180, 'Seeded placement'
  FROM property.employee e
  JOIN property.org_structure s ON s.code = 'COSTCENTRE'
  JOIN LATERAL (
    SELECT id FROM property.org_unit
     WHERE structure_id = s.id
     ORDER BY sort_order
     OFFSET (abs(hashtext(e.id::text)) % 4) LIMIT 1) u ON true
 WHERE e.status <> 'terminated'
   AND NOT EXISTS (SELECT 1 FROM property.org_placement pl WHERE pl.employee_id = e.id AND pl.structure_id = s.id);

/* ONE PERSON SPLIT ACROSS TWO COST CENTRES — 60/40. This is the case the
   operational tree cannot express at all, and the reason org_placement carries
   a portion rather than being a second parent_id. */
DO $$
DECLARE v_struct uuid; v_emp uuid; v_other uuid; v_existing uuid;
BEGIN
  SELECT id INTO v_struct FROM property.org_structure WHERE code = 'COSTCENTRE';
  IF v_struct IS NULL THEN RETURN; END IF;
  SELECT pl.id, pl.employee_id, pl.org_unit_id INTO v_existing, v_emp, v_other
    FROM property.org_placement pl
    JOIN property.employee e ON e.id = pl.employee_id
   WHERE pl.structure_id = v_struct AND pl.portion = 1.0
   ORDER BY e.employee_number LIMIT 1;
  IF v_emp IS NULL THEN RETURN; END IF;
  IF (SELECT count(*) FROM property.org_placement WHERE structure_id = v_struct AND employee_id = v_emp) > 1 THEN RETURN; END IF;
  UPDATE property.org_placement SET portion = 0.6, note = 'Split across two cost centres' WHERE id = v_existing;
  INSERT INTO property.org_placement (structure_id, org_unit_id, employee_id, portion, start_date, note)
  SELECT v_struct, u.id, v_emp, 0.4, CURRENT_DATE - 180, 'Split across two cost centres'
    FROM property.org_unit u
   WHERE u.structure_id = v_struct AND u.id <> v_other
   ORDER BY u.sort_order LIMIT 1;
END $$;

-- @demo-end
