-- =============================================================================
-- 0290_the_establishment_and_the_structures.sql
--
-- THREE THINGS A COUNCIL'S PEOPLE MODULE HAS TO HOLD AND DID NOT.
--
-- ============================ 1. THE ESTABLISHMENT ===========================
--
-- "Establishment" is the count of positions a council has FUNDED, against how
-- many are filled. It is the number a general manager reports to council, the
-- number a finance director budgets from, and the first question in any
-- organisational review.
--
-- The product could not answer it. Positions carried an `fte` column and
-- nothing anywhere summed it; the org chart counted ROWS, so a 0.5 FTE seat and
-- a full-time one were both "1"; and there was no funded flag at all, so every
-- active position counted as establishment whether the money for it existed or
-- not. A council with eleven vacant positions, four of them unfunded and held
-- open deliberately, read "11 vacancies" and had no way to see the four.
--
-- Three columns, and they are deliberately separate facts:
--
--   is_funded      whether the money for this seat is in the budget. A seat can
--                  be real, vacant and UNFUNDED — held open against a saving —
--                  and that is not the same as a vacancy to recruit to.
--   funded_fte     how much of it is funded. A 1.0 FTE position funded at 0.6
--                  is an ordinary thing in a council and cannot be said with a
--                  boolean.
--   funded_from/to when the funding starts and stops. A position funded for one
--                  year out of a grant is establishment this year and not next,
--                  and a council that cannot say so budgets for it for ever.
--
-- =================== 2. MORE THAN ONE ORGANISATION STRUCTURE =================
--
-- There was exactly one tree: one `parent_id` per unit, one position per
-- employee, one placement. A council runs several structures over the same
-- people at once, for genuinely different purposes:
--
--   * the OPERATIONAL structure — who reports to whom,
--   * the COST-CENTRE structure — how the money is cut, which rarely matches,
--   * a WHS structure — zones and wardens, which follows buildings not teams,
--   * a REPORTING structure — how the annual report groups things,
--   * a PROJECT or program structure, for the duration of the program.
--
-- The design keeps the existing tree as the one everything already reads and
-- adds others beside it, because every join in the product points at
-- property.org_unit and the cost of changing that is a bug in payroll. So:
--
--   * property.org_structure names each structure. One row, 'OPERATIONAL', is
--     created here and every existing org_unit belongs to it. Nothing that
--     reads org_unit today sees any difference.
--   * org_unit.structure_id says which structure a unit belongs to.
--   * property.org_placement puts an EMPLOYEE in a unit of a SECONDARY
--     structure. The operational placement stays where it is, on the position,
--     because that is what approvals route through and a second source of truth
--     for "who is this person's manager" is how approvals go to the wrong
--     person.
--
-- ============================== 3. LEAVE =====================================
--
-- There was no leave data model of any kind. Leave was a form submission with a
-- from date, a to date and no quantity — so nothing could be totalled, no
-- balance existed, and the leave liability that sits in every council's
-- financial statements could not be produced at all. `ytd_paid_leave` in the
-- STP schema was fed from payslip lines the payroll engine never produces, so
-- it reported zero and reconciled perfectly.
--
-- Four tables, the smallest set that can answer "how much leave does this
-- person have, what did they take, and what does it cost us":
--
--   leave_type     annual, personal/carer's, long service, parental, and the
--                  council's own. Carries whether it accrues, at what rate, and
--                  whether it is a LIABILITY (annual and long service are; sick
--                  leave is not, because it is not paid out on termination).
--   leave_balance  one row per employee per type: accrued, taken, balance.
--   leave_request  the actual absence, in HOURS, with its dates and status.
--   leave_accrual  the movements that produced the balance, so a figure a
--                  payroll officer disputes can be explained rather than
--                  asserted.
--
-- HOURS, NOT DAYS, is the decision that matters. A council pays leave against
-- an award with a 38-hour week and part-timers on every pattern there is;
-- "4 days" is not a quantity until you know whose days. Every award
-- calculation in this product is already in hours, and leave joins it.
-- =============================================================================

-- =============================================================================
-- 1. THE ESTABLISHMENT
-- =============================================================================
ALTER TABLE property.position
  ADD COLUMN IF NOT EXISTS is_funded   boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS funded_fte  numeric,
  ADD COLUMN IF NOT EXISTS funded_from date,
  ADD COLUMN IF NOT EXISTS funded_to   date;

COMMENT ON COLUMN property.position.is_funded IS
  'Whether the money for this seat is in the budget. Defaults true so every existing position keeps counting as establishment. A real, vacant, UNFUNDED seat held open against a saving is not a vacancy to recruit to, and the establishment report separates the two. Migration 0290.';
COMMENT ON COLUMN property.position.funded_fte IS
  'How much of this position is funded, where that differs from its own fte. NULL means funded at its full fte. A 1.0 FTE position funded at 0.6 is ordinary in a council and cannot be said with a boolean. Migration 0290.';
COMMENT ON COLUMN property.position.funded_to IS
  'When the funding ends — a grant-funded position is establishment this year and not next. NULL is ongoing. Migration 0290.';

CREATE INDEX IF NOT EXISTS idx_position_funded ON property.position (is_funded) WHERE is_active;

/* THE ESTABLISHMENT OF ONE POSITION, ON A DATE. One expression, so the report,
 * the org chart and anything added later cannot disagree about what counts.
 * A position that is not active is not establishment at all; one whose funding
 * window has not started or has ended is a position but not a funded one. */
CREATE OR REPLACE FUNCTION property.position_funded_fte(p_position_id uuid, p_on date DEFAULT CURRENT_DATE)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN NOT p.is_active THEN 0
    WHEN NOT p.is_funded THEN 0
    WHEN p.funded_from IS NOT NULL AND p.funded_from > p_on THEN 0
    WHEN p.funded_to   IS NOT NULL AND p.funded_to   < p_on THEN 0
    ELSE COALESCE(p.funded_fte, p.fte, 1.0)
  END
    FROM property.position p WHERE p.id = p_position_id;
$$;

COMMENT ON FUNCTION property.position_funded_fte(uuid, date) IS
  'The funded FTE of one position on a date: zero when it is inactive, unfunded, or outside its funding window; otherwise funded_fte, or its own fte. The single definition of what counts as establishment. Migration 0290.';

/* EVERY UNIT BENEATH A UNIT, INCLUSIVE. The org chart recursed exactly one
 * level below a directorate, so with a three-level structure the per-directorate
 * counts did not reconcile with the total shown beside them — a position in a
 * section under a branch was in the total and in nobody's directorate. Written
 * once, here, so the establishment report and the leave report roll up the same
 * way. */
CREATE OR REPLACE FUNCTION property.org_unit_descendants(p_unit_id uuid)
RETURNS TABLE (id uuid) LANGUAGE sql STABLE AS $$
  WITH RECURSIVE down AS (
    SELECT u.id FROM property.org_unit u WHERE u.id = p_unit_id
    UNION ALL
    SELECT c.id FROM property.org_unit c JOIN down d ON c.parent_id = d.id
  )
  SELECT id FROM down;
$$;

COMMENT ON FUNCTION property.org_unit_descendants(uuid) IS
  'A unit and every unit beneath it, to any depth. The org chart used to recurse one level, so a position in a section under a branch counted in the total and in no directorate. Migration 0290.';

-- =============================================================================
-- 2. MORE THAN ONE ORGANISATION STRUCTURE
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.org_structure (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text UNIQUE NOT NULL,
  name        text NOT NULL,
  purpose     text,
  /* THE OPERATIONAL STRUCTURE IS THE ONE EVERYTHING ELSE READS. Approvals,
     payroll, positions and delegations all route through it, so exactly one
     structure may be it and the product reads that one when it is not told
     otherwise. A partial unique index says "exactly one" rather than a comment
     hoping so. */
  is_operational boolean NOT NULL DEFAULT false,
  is_active   boolean NOT NULL DEFAULT true,
  effective_from date,
  effective_to   date,
  notes       text,
  created_by  uuid REFERENCES platform.app_user(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_org_structure_operational
  ON property.org_structure (is_operational) WHERE is_operational;

COMMENT ON TABLE property.org_structure IS
  'The organisation structures a council runs at once: the operational one (who reports to whom), and others for cost centres, WHS zones, annual reporting or a program. Exactly one is operational and it is the one approvals, payroll and positions read. Migration 0290.';

INSERT INTO property.org_structure (code, name, purpose, is_operational)
VALUES ('OPERATIONAL', 'Operational structure', 'Who reports to whom. Approvals, payroll and positions all route through this one.', true)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE property.org_unit
  ADD COLUMN IF NOT EXISTS structure_id uuid REFERENCES property.org_structure(id) ON DELETE CASCADE;

-- Every unit that exists today is operational. Nothing that reads org_unit
-- changes behaviour; the column simply becomes answerable.
UPDATE property.org_unit SET structure_id = (SELECT id FROM property.org_structure WHERE code='OPERATIONAL')
 WHERE structure_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_org_unit_structure ON property.org_unit (structure_id);

COMMENT ON COLUMN property.org_unit.structure_id IS
  'Which structure this unit belongs to. Backfilled to OPERATIONAL for every unit that existed before migration 0290, so every existing query is unaffected.';

/* AN EMPLOYEE IN A UNIT OF A SECONDARY STRUCTURE.
 *
 * Deliberately NOT on the position. A position belongs to the operational
 * structure and that is what approvals route through; placing a position in two
 * structures would make "who is this person's manager" a question with two
 * answers, which is how an approval reaches the wrong person. A secondary
 * structure places the PERSON, for reporting, and nothing routes through it. */
CREATE TABLE IF NOT EXISTS property.org_placement (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  structure_id  uuid NOT NULL REFERENCES property.org_structure(id) ON DELETE CASCADE,
  org_unit_id   uuid NOT NULL REFERENCES property.org_unit(id) ON DELETE CASCADE,
  employee_id   uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  portion       numeric NOT NULL DEFAULT 1.0,
  start_date    date NOT NULL DEFAULT CURRENT_DATE,
  end_date      date,
  note          text,
  created_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT org_placement_portion_chk CHECK (portion > 0 AND portion <= 1.0001)
);
CREATE INDEX IF NOT EXISTS idx_org_placement_struct ON property.org_placement (structure_id, org_unit_id);
CREATE INDEX IF NOT EXISTS idx_org_placement_emp    ON property.org_placement (employee_id);

COMMENT ON COLUMN property.org_placement.portion IS
  'How much of this person sits in this unit, for a structure that splits somebody across two cost centres. Portions across one structure should sum to 1; the screens report where they do not rather than refusing, because a council mid-restructure genuinely has both.';

-- =============================================================================
-- 3. LEAVE
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.leave_type (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           text UNIQUE NOT NULL,
  name           text NOT NULL,
  /* Does a balance build up, and how fast. 152 hours a year is four weeks on a
     38-hour week, which is the Local Government (State) Award's annual leave. */
  accrues        boolean NOT NULL DEFAULT true,
  annual_hours   numeric NOT NULL DEFAULT 0,
  /* IS IT A LIABILITY. Annual leave and long service leave are paid out on
     termination and sit in the financial statements; personal/carer's leave is
     not and does not. Getting this wrong misstates the employee-benefits
     provision, which is an audited number. */
  is_liability   boolean NOT NULL DEFAULT false,
  /* Can the balance go negative — leave taken in advance, which a council
     commonly allows for annual leave and never for long service. */
  allow_negative boolean NOT NULL DEFAULT false,
  paid           boolean NOT NULL DEFAULT true,
  requires_certificate_after_days integer,
  sort_order     integer NOT NULL DEFAULT 0,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

COMMENT ON COLUMN property.leave_type.is_liability IS
  'Whether an unused balance of this type is owed to the employee and belongs in the employee-benefits provision. Annual and long service leave are; personal/carer''s leave is not, because it is not paid out. Migration 0290.';

INSERT INTO property.leave_type (code, name, accrues, annual_hours, is_liability, allow_negative, paid, requires_certificate_after_days, sort_order) VALUES
  ('ANNUAL',    'Annual leave',            true,  152, true,  true,  true,  NULL, 10),
  ('PERSONAL',  'Personal / carer''s leave', true,  76,  false, false, true,  2,    20),
  ('LSL',       'Long service leave',      true,  0,   true,  false, true,  NULL, 30),
  ('PARENTAL',  'Parental leave',          false, 0,   false, false, true,  NULL, 40),
  ('UNPAID',    'Leave without pay',       false, 0,   false, false, false, NULL, 50),
  ('COMPASSIONATE', 'Compassionate leave', false, 0,   false, false, true,  NULL, 60),
  ('COMMUNITY', 'Community service leave', false, 0,   false, false, true,  NULL, 70)
ON CONFLICT (code) DO NOTHING;

/* LONG SERVICE LEAVE accrues under the Local Government (State) Award rather
 * than at a flat yearly rate, so its annual_hours is 0 and the accrual is
 * calculated. It is here as a type because the BALANCE and the LIABILITY are
 * what a council reports, whichever way the entitlement was earned. */

CREATE TABLE IF NOT EXISTS property.leave_balance (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id    uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  leave_type_id  uuid NOT NULL REFERENCES property.leave_type(id) ON DELETE CASCADE,
  accrued_hours  numeric NOT NULL DEFAULT 0,
  taken_hours    numeric NOT NULL DEFAULT 0,
  /* Balance is STORED rather than derived, and the movements below are what it
     is made of. A payroll officer who disputes a balance needs to be shown the
     movements; a council that loaded opening balances at cutover needs them to
     stand without a movement behind every hour. */
  balance_hours  numeric NOT NULL DEFAULT 0,
  as_at          date NOT NULL DEFAULT CURRENT_DATE,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, leave_type_id)
);
CREATE INDEX IF NOT EXISTS idx_leave_balance_emp ON property.leave_balance (employee_id);

CREATE TABLE IF NOT EXISTS property.leave_request (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference      text UNIQUE,
  employee_id    uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  leave_type_id  uuid NOT NULL REFERENCES property.leave_type(id),
  start_date     date NOT NULL,
  end_date       date NOT NULL,
  /* THE QUANTITY, IN HOURS. The old form-based leave had a from and a to and no
     amount, so nothing could be totalled. A council pays leave against a
     38-hour week with part-timers on every pattern there is, and "4 days" is
     not a quantity until you know whose days. */
  hours          numeric NOT NULL,
  status         text NOT NULL DEFAULT 'submitted',
  reason         text,
  approved_by_employee_id uuid REFERENCES property.employee(id),
  approved_at    timestamptz,
  decline_reason text,
  /* Where it came from, so the form-based leave already in a council's system
     can be carried across without pretending it was entered here. */
  hr_form_submission_id uuid,
  created_by     uuid REFERENCES platform.app_user(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT leave_request_status_chk CHECK (status IN ('draft','submitted','approved','declined','cancelled','taken')),
  CONSTRAINT leave_request_dates_chk  CHECK (end_date >= start_date),
  CONSTRAINT leave_request_hours_chk  CHECK (hours > 0)
);
CREATE INDEX IF NOT EXISTS idx_leave_request_emp  ON property.leave_request (employee_id, start_date);
CREATE INDEX IF NOT EXISTS idx_leave_request_type ON property.leave_request (leave_type_id);
CREATE INDEX IF NOT EXISTS idx_leave_request_open ON property.leave_request (status) WHERE status IN ('submitted','approved');

CREATE TABLE IF NOT EXISTS property.leave_accrual (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id    uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  leave_type_id  uuid NOT NULL REFERENCES property.leave_type(id) ON DELETE CASCADE,
  movement       text NOT NULL,
  hours          numeric NOT NULL,
  effective_date date NOT NULL DEFAULT CURRENT_DATE,
  source         text,
  leave_request_id uuid REFERENCES property.leave_request(id) ON DELETE SET NULL,
  note           text,
  created_by     uuid REFERENCES platform.app_user(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT leave_accrual_movement_chk CHECK (movement IN ('opening','accrual','taken','adjustment','cashed_out','forfeited','paid_on_termination'))
);
CREATE INDEX IF NOT EXISTS idx_leave_accrual_emp ON property.leave_accrual (employee_id, effective_date);

COMMENT ON TABLE property.leave_accrual IS
  'Every movement behind a leave balance — the opening figure loaded at cutover, each accrual, each absence taken, each adjustment. A balance a payroll officer disputes has to be explainable, not asserted. Migration 0290.';

/* THE LEAVE LIABILITY OF ONE EMPLOYEE, IN DOLLARS.
 *
 * Hours times their hourly rate, for the types that are paid out. It is a
 * function rather than a column because the rate moves: a balance carried at
 * last year's rate is wrong the day the award increases, and the number a
 * council puts in its financial statements is the balance at TODAY'S rate.
 *
 * Deliberately does NOT add on-costs (superannuation, leave loading, payroll
 * tax). Those are a council-level percentage applied to the total in the notes
 * to the financial statements, not a per-employee figure, and inventing one
 * here would be a number somebody reconciles against and cannot. */
CREATE OR REPLACE FUNCTION property.leave_liability_hours(p_employee_id uuid)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE(SUM(b.balance_hours), 0)
    FROM property.leave_balance b
    JOIN property.leave_type t ON t.id = b.leave_type_id
   WHERE b.employee_id = p_employee_id AND t.is_liability AND b.balance_hours > 0;
$$;

COMMENT ON FUNCTION property.leave_liability_hours(uuid) IS
  'The hours of leave owed to one employee: the balances of the types that are paid out on termination, ignoring a negative balance because leave taken in advance is not an asset. Dollars are this times the rate at the time of asking — see LeaveService. Migration 0290.';

-- The reference series for a leave request. meta.next_ref refuses a sequence
-- that is not there, so a leave request raised before this existed would have
-- failed on its reference rather than on anything about leave.
CREATE SEQUENCE IF NOT EXISTS meta.seq_leave_request;
