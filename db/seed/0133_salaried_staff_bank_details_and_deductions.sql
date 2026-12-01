-- =============================================================================
-- 0133_salaried_staff_bank_details_and_deductions.sql
--
-- DEMONSTRATION DATA FOR A PAY RUN THAT ACTUALLY PAYS PEOPLE.
--
-- Migration 0291 made three things possible that could not happen before: a
-- salaried officer appearing in a pay run at all, a bank file, and a deduction
-- that is not PAYG. Without data for them the screens are correct and empty,
-- which in an evaluation reads as "it does not work" rather than "this council
-- has nothing to show".
--
-- WHAT IS SEEDED AND WHY EACH ONE IS THE INTERESTING CASE
--
--   SALARIED STAFF — most of the office, because that is what a council looks
--     like. Including one at less than full time, so the pro-rata is visible
--     rather than asserted.
--
--   BANK DETAILS for everybody, because a bank file that silently leaves people
--     out is the failure the whole feature exists to prevent, and a file with
--     two rows proves nothing about that.
--
--   A SALARY SACRIFICE, which is the deduction that has to come off BEFORE tax.
--     If the order is wrong the person is overwithheld in every pay and finds
--     out at the end of the year, so it needs to be demonstrable.
--
--   UNION FEES — an ordinary after-tax deduction.
--
--   A CHILD SUPPORT deduction, which is the one a council is DIRECTED to make
--     and an employee may not simply stop. It is here because the behaviour
--     around it is different and that difference should be visible.
--
-- Everything is written so a second run changes nothing.
-- =============================================================================
-- @demo-begin

-- ---- 1. Salaried staff ------------------------------------------------------
/* The directors and the office. Salary derived from the position's grade so the
   figures are plausible against the award rather than invented, and so they are
   the same on every build of this demonstration data. */
UPDATE property.employee e
   SET pay_basis = 'salary',
       annual_salary = CASE
         WHEN p.title ILIKE '%General Manager%'  THEN 310000
         WHEN p.title ILIKE '%Director%'         THEN 215000
         WHEN p.title ILIKE '%Manager%'          THEN 148000
         WHEN p.title ILIKE '%Coordinator%'      THEN 118000
         ELSE 96000
       END
  FROM property.position p
 WHERE p.id = e.position_id
   AND e.status <> 'terminated'
   AND e.pay_basis = 'timesheet'
   AND e.annual_salary IS NULL
   AND (p.title ILIKE '%General Manager%' OR p.title ILIKE '%Director%'
        OR p.title ILIKE '%Manager%' OR p.title ILIKE '%Coordinator%'
        OR p.title ILIKE '%Planner%' OR p.title ILIKE '%Officer%');

/* The part-time one, so the pro-rata is visible. A 0.6 FTE officer on $96,000
   is paid $57,600 a year, and a screen where every figure is a round salary
   never shows whether the FTE is being applied. */
UPDATE property.employee e
   SET pay_basis = 'salary', annual_salary = 96000
  FROM property.position p
 WHERE p.id = e.position_id AND p.fte < 1 AND e.status <> 'terminated'
   AND e.annual_salary IS NULL;

-- ---- 2. Where the money goes ------------------------------------------------
/* Every employee, because the bank file refuses to run with anybody missing and
   that refusal is the point. The BSBs are the ABA test range and the account
   numbers are derived from the employee number, so they are well-formed, stable
   across builds, and obviously not anybody's real account. */
UPDATE property.employee
   SET bank_bsb = '012-' || lpad(((abs(hashtext(id::text)) % 899) + 100)::text, 3, '0'),
       bank_account_number = lpad(((abs(hashtext(id::text || 'acct')) % 899999999) + 100000000)::text, 9, '0'),
       bank_account_name = NULLIF(trim(concat(first_name, ' ', last_name)), '')
 WHERE status <> 'terminated' AND bank_bsb IS NULL;

-- ---- 3. Deductions ----------------------------------------------------------
DO $$
DECLARE v_emp uuid; v_type uuid;
BEGIN
  /* A SALARY SACRIFICE into superannuation, as a percentage, on a salaried
     officer — the case where getting the order wrong (taking it after tax)
     overwithholds every pay and nobody notices for a year. */
  SELECT id INTO v_type FROM property.payroll_deduction_type WHERE code = 'SACRIFICE_SUPER';
  SELECT id INTO v_emp FROM property.employee
   WHERE status <> 'terminated' AND pay_basis = 'salary' ORDER BY employee_number LIMIT 1;
  IF v_emp IS NOT NULL AND v_type IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM property.employee_deduction WHERE employee_id = v_emp AND deduction_type_id = v_type) THEN
    INSERT INTO property.employee_deduction (employee_id, deduction_type_id, percent_of_gross, start_date, note)
    VALUES (v_emp, v_type, 5, CURRENT_DATE - 400, 'Salary sacrifice into the employee''s nominated fund');
  END IF;

  /* UNION FEES — a fixed amount, after tax. */
  SELECT id INTO v_type FROM property.payroll_deduction_type WHERE code = 'UNION';
  SELECT id INTO v_emp FROM property.employee WHERE status <> 'terminated' ORDER BY employee_number OFFSET 1 LIMIT 1;
  IF v_emp IS NOT NULL AND v_type IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM property.employee_deduction WHERE employee_id = v_emp AND deduction_type_id = v_type) THEN
    INSERT INTO property.employee_deduction (employee_id, deduction_type_id, amount_per_pay, start_date, reference)
    VALUES (v_emp, v_type, 24.50, CURRENT_DATE - 700, 'Member 884213');
  END IF;

  /* CHILD SUPPORT — the one the council is directed to withhold, which the
     employee may not stop and which the screens treat differently. */
  SELECT id INTO v_type FROM property.payroll_deduction_type WHERE code = 'CHILD_SUPPORT';
  SELECT id INTO v_emp FROM property.employee WHERE status <> 'terminated' ORDER BY employee_number OFFSET 2 LIMIT 1;
  IF v_emp IS NOT NULL AND v_type IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM property.employee_deduction WHERE employee_id = v_emp AND deduction_type_id = v_type) THEN
    INSERT INTO property.employee_deduction (employee_id, deduction_type_id, amount_per_pay, start_date, reference, note)
    VALUES (v_emp, v_type, 180.00, CURRENT_DATE - 200, 'CS-2026-00418',
            'Section 72A notice. The council is directed to withhold this; the employee cannot end it.');
  END IF;
END $$;

-- @demo-end
