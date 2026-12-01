-- =============================================================================
-- 0291_a_pay_run_that_pays_people.sql
--
-- THE CALCULATION WAS GOOD AND THE PAY RUN STOPPED SHORT OF PAYING ANYBODY.
--
-- What already worked, and worked well: real award interpretation against the
-- Local Government (State) Award with the clause number on every line, the ATO's
-- own Schedule 1 coefficients, employer superannuation, payslips, an approval
-- gated on its own permission, and STP Phase 2 prepared honestly.
--
-- What was missing was everything AFTER the arithmetic:
--
--   1. SALARIED STAFF COULD NOT BE PAID AT ALL. computeRun selects FROM
--      property.timesheet, so an employee with no timesheet in the period
--      produced no payslip. There was no annual salary field anywhere in the
--      schema. A council runs on salaried officers — every director, every
--      planner, most of the office — and not one of them could appear in a pay
--      run.
--
--   2. NO PAY RUN EVER REACHED THE GENERAL LEDGER. Nothing in the payroll module
--      writes a journal. Employee costs are the largest line in a council's
--      operating statement and the ledger had none of it.
--
--   3. NO BANK FILE, AND NOWHERE TO HOLD AN ACCOUNT. There are no bank fields on
--      property.employee at all, so there was nothing to pay anybody with.
--
--   4. ONE DEDUCTION, PAYG. No salary sacrifice, no union fees, no child
--      support, no additional tax, no novated lease — each of which is ordinary
--      in a council payroll and some of which (child support) a council is
--      legally directed to withhold.
--
--   5. `paid` WAS A STATUS NOTHING EVER SET. The check constraint allowed it and
--      no code path wrote it, so every run in the system was approved for ever.
--
-- ===================== WHY SALARY AND TIMESHEET ARE A BASIS ==================
--
-- Not a separate kind of employee. A salaried officer still works a public
-- holiday and still does overtime, and when they do, the award applies to them
-- exactly as it does to anybody else. So `pay_basis` says where the ORDINARY
-- pay comes from — a salary pro-rata'd over the period, or hours from a
-- timesheet — and everything the award adds on top is unchanged. A salaried
-- officer with a timesheet gets their salary and their overtime.
--
-- ===================== WHY THE ACCOUNT NUMBER IS KEPT IN FULL ================
--
-- A payroll system cannot pay anybody with a masked account number: the ABA
-- file the bank reads needs the real one. So it is stored, and the API returns
-- only the last three digits — the file is built on the server from the stored
-- value and the full number never travels to a browser. That is the honest
-- trade, and it is written down here because the alternative (masking in the
-- column) looks safer and quietly makes the product unable to do its job.
-- =============================================================================

-- =============================================================================
-- 1. SALARIED STAFF
-- =============================================================================
ALTER TABLE property.employee
  ADD COLUMN IF NOT EXISTS pay_basis     text NOT NULL DEFAULT 'timesheet',
  ADD COLUMN IF NOT EXISTS annual_salary numeric;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employee_pay_basis_chk') THEN
    ALTER TABLE property.employee
      ADD CONSTRAINT employee_pay_basis_chk CHECK (pay_basis IN ('timesheet','salary'));
  END IF;
END $$;

COMMENT ON COLUMN property.employee.pay_basis IS
  'Where this person''s ORDINARY pay comes from: hours on a timesheet, or an annual salary spread over the period. Not a kind of employee — a salaried officer who works a public holiday still gets the award penalty, from the same engine. Defaults to timesheet so every existing employee is paid exactly as before. Migration 0291.';
COMMENT ON COLUMN property.employee.annual_salary IS
  'Full-time annual salary. Pro-rata''d by the position''s FTE and by the length of the pay period. Migration 0291.';

-- =============================================================================
-- 2. WHERE THE MONEY GOES
-- =============================================================================
ALTER TABLE property.employee
  ADD COLUMN IF NOT EXISTS bank_bsb            text,
  ADD COLUMN IF NOT EXISTS bank_account_number text,
  ADD COLUMN IF NOT EXISTS bank_account_name   text;

COMMENT ON COLUMN property.employee.bank_account_number IS
  'Kept in full, because an ABA file the bank will accept needs the real number and a payroll system that cannot produce one cannot pay anybody. The API returns only the last three digits; the file is built on the server. See PayrollService.abaFile. Migration 0291.';

-- =============================================================================
-- 3. DEDUCTIONS BEYOND PAYG
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.payroll_deduction_type (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text UNIQUE NOT NULL,
  name            text NOT NULL,
  /* WHEN IT COMES OFF, WHICH IS THE WHOLE POINT OF THE COLUMN.
       pre_tax   — salary sacrifice. Reduces the earnings PAYG is calculated on,
                   which is why somebody sacrifices into super at all. Getting
                   this wrong overwithholds tax from every affected person in
                   every pay, and they find out at the end of the year.
       post_tax  — union fees, social club, a novated lease's post-tax share.
                   Comes off the net, changes no tax.
       extra_tax — additional withholding the employee has ASKED for, which is
                   added to the PAYG rather than deducted beside it, because it
                   is tax and it goes to the ATO with the rest. */
  kind            text NOT NULL,
  gl_account_code text,
  /* A deduction a council is DIRECTED to make — child support under a s.72A
     notice — is not one an employee may simply stop. The screens say so and
     will not let the employee end it; a payroll officer can, on the authority
     that ended the notice. */
  is_statutory    boolean NOT NULL DEFAULT false,
  sort_order      integer NOT NULL DEFAULT 0,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payroll_deduction_kind_chk CHECK (kind IN ('pre_tax','post_tax','extra_tax'))
);

INSERT INTO property.payroll_deduction_type (code, name, kind, gl_account_code, is_statutory, sort_order) VALUES
  ('SACRIFICE_SUPER', 'Salary sacrifice — superannuation', 'pre_tax',   '2400', false, 10),
  ('SACRIFICE_NOVATED', 'Salary sacrifice — novated lease', 'pre_tax',  '2400', false, 20),
  ('UNION',           'Union fees',                        'post_tax',  '2100', false, 30),
  ('SOCIAL_CLUB',     'Social club',                       'post_tax',  '2100', false, 40),
  ('CHILD_SUPPORT',   'Child support (s.72A notice)',      'post_tax',  '2100', true,  50),
  ('EXTRA_TAX',       'Additional tax requested',          'extra_tax', '2500', false, 60)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.employee_deduction (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id        uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  deduction_type_id  uuid NOT NULL REFERENCES property.payroll_deduction_type(id),
  /* ONE OF THESE, NOT BOTH. A fixed amount per pay, or a percentage of gross.
     Councils use both: union fees are a fixed figure, super sacrifice is often
     a percentage. */
  amount_per_pay     numeric,
  percent_of_gross   numeric,
  start_date         date NOT NULL DEFAULT CURRENT_DATE,
  end_date           date,
  reference          text,
  note               text,
  created_by         uuid REFERENCES platform.app_user(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT employee_deduction_one_basis_chk
    CHECK ((amount_per_pay IS NOT NULL) <> (percent_of_gross IS NOT NULL)),
  CONSTRAINT employee_deduction_positive_chk
    CHECK (COALESCE(amount_per_pay, 1) > 0 AND COALESCE(percent_of_gross, 1) > 0 AND COALESCE(percent_of_gross, 0) <= 100)
);
CREATE INDEX IF NOT EXISTS idx_employee_deduction_emp ON property.employee_deduction (employee_id);

COMMENT ON TABLE property.employee_deduction IS
  'What comes off one person''s pay besides PAYG. One basis per row — a fixed amount or a percentage, never both — because a deduction that is somehow both is a figure nobody can reproduce. Migration 0291.';

-- =============================================================================
-- 4. A PAY RUN THAT REACHES THE LEDGER AND THE BANK
-- =============================================================================
ALTER TABLE property.pay_run
  ADD COLUMN IF NOT EXISTS approved_at      timestamptz,
  ADD COLUMN IF NOT EXISTS approved_by      uuid REFERENCES platform.app_user(id),
  ADD COLUMN IF NOT EXISTS paid_at          timestamptz,
  ADD COLUMN IF NOT EXISTS paid_by          uuid REFERENCES platform.app_user(id),
  ADD COLUMN IF NOT EXISTS payment_date     date,
  ADD COLUMN IF NOT EXISTS journal_id       uuid,
  ADD COLUMN IF NOT EXISTS payment_journal_id uuid,
  ADD COLUMN IF NOT EXISTS aba_generated_at timestamptz;

COMMENT ON COLUMN property.pay_run.journal_id IS
  'The journal raised when the run was approved: employee costs to expense, PAYG, superannuation, deductions and net pay to their liabilities. Before migration 0291 no pay run ever reached the ledger, and employee costs are the largest line in a council''s operating statement.';
COMMENT ON COLUMN property.pay_run.payment_journal_id IS
  'The second journal, raised when the run is marked PAID: net wages payable is cleared to cash at bank. Two journals rather than one, because approving a pay run and paying it are two acts on two days and a council''s bank reconciliation depends on the difference.';

-- =============================================================================
-- 5. THE ACCOUNTS A PAY RUN POSTS TO
-- =============================================================================
/* 5300 Employee Costs already exists. The liabilities do not: a pay run that
 * credited "Provisions & Accruals" for everything would be a journal no payroll
 * officer could reconcile and no auditor would accept. Each of these is a
 * balance somebody checks against an external statement — the ATO portal, the
 * super fund, the bank. */
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code) VALUES
  ('2500', 'PAYG Withholding Payable',     'liability', 'credit', false, 87, '2000'),
  ('2510', 'Superannuation Payable',       'liability', 'credit', false, 88, '2000'),
  ('2520', 'Net Wages Payable',            'liability', 'credit', false, 89, '2000'),
  ('5310', 'Superannuation',               'expense',   'debit',  false, 73, '5000')
ON CONFLICT (code) DO NOTHING;

/* And the employee-benefits provision, which is where the leave liability
   belongs once a council starts reporting it (migration 0290 made it
   computable). Created here so the account exists before anybody asks. */
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code) VALUES
  ('2410', 'Employee Benefits Provision',  'liability', 'credit', false, 86, '2000')
ON CONFLICT (code) DO NOTHING;
