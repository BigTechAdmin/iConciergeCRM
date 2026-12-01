-- =============================================================================
-- 0513  Build 52 (Changes v15)
--
--   1. THE FISCAL YEAR. A council's financial year starts on a day it sets
--      (1 July by default, the Australian financial year). Twelve calendar
--      monthly periods are made from a financial year's own start and end, by
--      one function used everywhere, and made automatically when a year is
--      added. A year whose periods do not follow its dates (periods running
--      29th to 28th, say) is corrected, and every journal is put back into the
--      period its date falls in.
--   2. THE NAMES OF THE FOUR PARTS of the account number are the council's:
--      Cost Centre, Natural Account, Project, Sub Project by default, or
--      Cost Centre, Account or Resource, Service, Sub Service, or anything.
--   3. TRACKING CATEGORIES. Line-level tags (Fund, Grant, Asset, Ward, Work
--      type, Fleet) on journal, bill, invoice, order, requisition and payroll
--      lines, with rules per natural account (hidden, optional, required) and
--      a default, without changing the four-part account number.
--   4. PAYROLL COSTING by the four-part account number: an employee's wages
--      go to a cost centre and natural account, and optionally a project and
--      sub project, or are split across several.
--
-- Nothing is dropped or deleted. Corrections are UPDATEs.
-- =============================================================================

/* ---- 1 and 2. finance settings ------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.finance_setting (
  id                   boolean PRIMARY KEY DEFAULT true CHECK (id),
  fy_start_month       integer NOT NULL DEFAULT 7 CHECK (fy_start_month BETWEEN 1 AND 12),
  fy_start_day         integer NOT NULL DEFAULT 1 CHECK (fy_start_day BETWEEN 1 AND 28),
  segment1_name        text NOT NULL DEFAULT 'Cost Centre',
  segment2_name        text NOT NULL DEFAULT 'Natural Account',
  segment3_name        text NOT NULL DEFAULT 'Project',
  segment4_name        text NOT NULL DEFAULT 'Sub Project',
  updated_by           uuid,
  updated_at           timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.finance_setting (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

/* Twelve calendar monthly periods from the year's own start date, the last one
   ending on the year's end date. Existing periods keep their id and status and
   are moved onto the right dates; journals follow their dates. */
CREATE OR REPLACE FUNCTION property.gl_build_periods(p_year uuid) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  fy record; g integer; s date; e date; n integer := 0;
BEGIN
  SELECT id, start_date, end_date, status INTO fy FROM property.financial_year WHERE id = p_year;
  IF fy.id IS NULL OR fy.start_date IS NULL THEN RETURN 0; END IF;
  FOR g IN 0..11 LOOP
    s := (fy.start_date + make_interval(months => g))::date;
    e := CASE WHEN g = 11 THEN COALESCE(fy.end_date, (fy.start_date + interval '1 year' - interval '1 day')::date)
              ELSE ((fy.start_date + make_interval(months => g + 1)) - interval '1 day')::date END;
    INSERT INTO property.gl_period (financial_year_id, period_no, name, start_date, end_date, status)
    VALUES (fy.id, g + 1, to_char(s, 'Mon YYYY'), s, e, CASE WHEN fy.status = 'closed' THEN 'closed' ELSE 'open' END)
    ON CONFLICT (financial_year_id, period_no) DO UPDATE
      SET name = EXCLUDED.name, start_date = EXCLUDED.start_date, end_date = EXCLUDED.end_date
      WHERE property.gl_period.start_date IS DISTINCT FROM EXCLUDED.start_date
         OR property.gl_period.end_date IS DISTINCT FROM EXCLUDED.end_date
         OR property.gl_period.name IS DISTINCT FROM EXCLUDED.name;
    n := n + 1;
  END LOOP;
  /* Every journal of the year sits in the period its date falls in. */
  UPDATE property.gl_journal j SET period_no = p.period_no
    FROM property.gl_period p
   WHERE p.financial_year_id = fy.id AND j.journal_date BETWEEN p.start_date AND p.end_date
     AND (j.financial_year_id = fy.id OR j.financial_year_id IS NULL)
     AND j.period_no IS DISTINCT FROM p.period_no;
  UPDATE property.gl_journal j SET financial_year_id = fy.id
   WHERE j.financial_year_id IS NULL AND j.journal_date BETWEEN fy.start_date AND COALESCE(fy.end_date, j.journal_date);
  RETURN n;
END $$;

/* A new financial year gets its periods at once. */
CREATE OR REPLACE FUNCTION property.trg_financial_year_periods() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.start_date IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.start_date IS DISTINCT FROM OLD.start_date OR NEW.end_date IS DISTINCT FROM OLD.end_date) THEN
    PERFORM property.gl_build_periods(NEW.id);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_financial_year_periods ON property.financial_year;
CREATE TRIGGER trg_financial_year_periods AFTER INSERT OR UPDATE OF start_date, end_date ON property.financial_year
  FOR EACH ROW EXECUTE FUNCTION property.trg_financial_year_periods();

/* The correction. A year that starts within a week of 1 July (29 June, say)
   is put back on 1 July to 30 June; then every year's periods are rebuilt from
   its dates. A year whose periods already follow its dates is not touched. */
UPDATE property.financial_year fy
   SET start_date = make_date(extract(year FROM fy.start_date + 7)::int, 7, 1),
       end_date   = make_date(extract(year FROM fy.start_date + 7)::int + 1, 6, 30)
 WHERE fy.start_date IS NOT NULL AND extract(day FROM fy.start_date) <> 1
   AND (fy.start_date + 7) >= make_date(extract(year FROM fy.start_date + 7)::int, 7, 1)
   AND fy.start_date <= make_date(extract(year FROM fy.start_date + 7)::int, 7, 1);
SELECT property.gl_build_periods(fy.id) FROM property.financial_year fy
 WHERE fy.start_date IS NOT NULL AND (
       NOT EXISTS (SELECT 1 FROM property.gl_period p WHERE p.financial_year_id = fy.id)
    OR EXISTS (SELECT 1 FROM property.gl_period p WHERE p.financial_year_id = fy.id AND (
               p.start_date <> (fy.start_date + make_interval(months => p.period_no - 1))::date
            OR p.name <> to_char((fy.start_date + make_interval(months => p.period_no - 1))::date, 'Mon YYYY'))));

/* ---- 3. tracking categories ---------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.tracking_category (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE CHECK (code ~ '^[A-Z][A-Z0-9_]{0,29}$'),
  name        text NOT NULL,
  description text,
  sort_order  integer NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true,
  /* FUND only: each value of the category must balance within a journal. */
  balance_per_value boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.tracking_value (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL REFERENCES property.tracking_category(id) ON DELETE CASCADE,
  parent_id   uuid REFERENCES property.tracking_value(id) ON DELETE SET NULL,
  code        text NOT NULL,
  description text NOT NULL,
  valid_from  date,
  valid_to    date,
  is_active   boolean NOT NULL DEFAULT true,
  /* Where a value stands for a record kept elsewhere (a fund, a grant, an
     asset, a vehicle), the register and its id, so it is not a second list. */
  source      text,
  source_id   uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (category_id, code),
  CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from)
);
CREATE INDEX IF NOT EXISTS tracking_value_parent_idx ON property.tracking_value (parent_id);
CREATE TABLE IF NOT EXISTS property.account_tracking_rule (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  natural_account_id uuid NOT NULL REFERENCES property.gl_account(id) ON DELETE CASCADE,
  category_id        uuid NOT NULL REFERENCES property.tracking_category(id) ON DELETE CASCADE,
  requirement        text NOT NULL DEFAULT 'OPTIONAL' CHECK (requirement IN ('HIDDEN','OPTIONAL','REQUIRED')),
  default_value_id   uuid REFERENCES property.tracking_value(id) ON DELETE SET NULL,
  UNIQUE (natural_account_id, category_id)
);
CREATE TABLE IF NOT EXISTS property.transaction_line_tracking (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  line_type   text NOT NULL CHECK (line_type IN ('GL','AP','AR','PO','REQ','PAYROLL')),
  line_id     uuid NOT NULL,
  category_id uuid NOT NULL REFERENCES property.tracking_category(id) ON DELETE CASCADE,
  value_id    uuid NOT NULL REFERENCES property.tracking_value(id),
  UNIQUE (line_type, line_id, category_id)
);
CREATE INDEX IF NOT EXISTS transaction_line_tracking_value_idx ON property.transaction_line_tracking (value_id, line_type);
CREATE INDEX IF NOT EXISTS transaction_line_tracking_line_idx ON property.transaction_line_tracking (line_type, line_id);

INSERT INTO property.tracking_category (code, name, description, sort_order, balance_per_value) VALUES
  ('FUND', 'Fund / Reserve', 'General Fund, Water Fund, Sewer Fund, Developer Contributions and the like. Each fund balances on its own in every journal.', 1, true),
  ('GRANT', 'Grant / Funding source', 'The external grant or funding a cost is acquitted against.', 2, false),
  ('ASSET', 'Asset / Infrastructure', 'The asset in the Fixed Asset Register the spend is on.', 3, false),
  ('WARD', 'Location / Ward / Facility', 'The ward, locality or facility.', 4, false),
  ('WORK_TYPE', 'Work type', 'Routine maintenance, emergency or storm, capital upgrade and the like.', 5, false),
  ('FLEET', 'Vehicle / Plant', 'The vehicle or item of heavy plant.', 6, false)
ON CONFLICT (code) DO NOTHING;

/* The funds the ledger already keeps are the FUND values, so a line tagged
   General Fund is in the General Fund for the interfund balancing too. */
INSERT INTO property.tracking_value (category_id, code, description, source)
SELECT c.id, v.code, v.d, 'fund' FROM property.tracking_category c
  CROSS JOIN (VALUES ('GENERAL', 'General Fund'), ('WATER', 'Water Fund'), ('SEWER', 'Sewer Fund'), ('DWM', 'Domestic Waste Management'), ('DEVCON', 'Developer Contributions')) AS v(code, d)
 WHERE c.code = 'FUND'
ON CONFLICT (category_id, code) DO NOTHING;
INSERT INTO property.tracking_value (category_id, code, description) SELECT c.id, v.code, v.d FROM property.tracking_category c
  CROSS JOIN (VALUES ('ROUTINE', 'Routine maintenance'), ('EMERGENCY', 'Emergency / storm'), ('CAPITAL', 'Capital upgrade'), ('RENEWAL', 'Capital renewal'), ('OPERATING', 'Operating')) AS v(code, d)
 WHERE c.code = 'WORK_TYPE'
ON CONFLICT (category_id, code) DO NOTHING;

/* ---- 4. payroll costing by the four parts -------------------------------- */
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS costing_account_id uuid REFERENCES property.gl_account(id) ON DELETE SET NULL;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS costing_project_id uuid REFERENCES property.gl_project(id) ON DELETE SET NULL;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS costing_sub_project_id uuid REFERENCES property.gl_sub_project(id) ON DELETE SET NULL;
CREATE TABLE IF NOT EXISTS property.employee_cost_split (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id    uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  cost_centre_id uuid NOT NULL REFERENCES property.gl_cost_centre(id),
  account_id     uuid REFERENCES property.gl_account(id),
  project_id     uuid REFERENCES property.gl_project(id),
  sub_project_id uuid REFERENCES property.gl_sub_project(id),
  percent        numeric(6,3) NOT NULL CHECK (percent > 0 AND percent <= 100),
  sort_order     integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS employee_cost_split_emp_idx ON property.employee_cost_split (employee_id);
ALTER TABLE property.payslip ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES property.gl_project(id) ON DELETE SET NULL;
ALTER TABLE property.payslip ADD COLUMN IF NOT EXISTS sub_project_id uuid REFERENCES property.gl_sub_project(id) ON DELETE SET NULL;
DO $$ BEGIN
  IF to_regproc('property.trg_gl_sub_project_matches') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_gl_sub_project_matches ON property.employee_cost_split';
    EXECUTE 'CREATE TRIGGER trg_gl_sub_project_matches BEFORE INSERT OR UPDATE OF project_id, sub_project_id ON property.employee_cost_split FOR EACH ROW EXECUTE FUNCTION property.trg_gl_sub_project_matches()';
  END IF;
END $$;
