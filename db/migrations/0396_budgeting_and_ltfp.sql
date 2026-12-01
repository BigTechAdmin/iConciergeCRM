/* =============================================================================
 * 0396 BUDGET PREPARATION, FORECASTING AND THE LONG TERM FINANCIAL PLAN
 * (M18 WP15.01 to WP15.21; and the cost centre hierarchy WP16.08)
 *
 * A BUDGET IS A VERSION. The draft, the adopted budget, the mid-year review
 * and each forecast round are versions of one financial year, each with its
 * own lines. A version is open (being prepared) or locked (by Finance), and
 * the adopted or revised version is what is pushed into the ledger budget
 * (gl_budget) and job budgets, phased by month.
 *
 * A LINE KEEPS ITS WORKINGS. Each line is an account, optionally a cost
 * centre and a job, an annual amount and a phasing profile. A zero-based line
 * is the sum of its supporting detail (quantity times rate), which is kept.
 *
 * RESPONSIBLE OFFICERS PREPARE THEIR OWN. A cost centre sits under a service
 * area under a directorate and has a responsible officer. An officer prepares
 * the lines for their cost centres and submits them; Finance approves or
 * returns them.
 *
 * THE LTFP. A model of four to ten years built from a budget version, with up
 * to ten scenarios, each with global, account type and account inflators (CPI,
 * rate increase, wages, growth) by year. Year one reconciles to the budget,
 * and the council's acceptance is recorded.
 * ========================================================================== */

-- WP16.08: the cost centre hierarchy and its responsible officers.
ALTER TABLE property.gl_cost_centre ADD COLUMN IF NOT EXISTS parent_id uuid REFERENCES property.gl_cost_centre(id) ON DELETE SET NULL;
ALTER TABLE property.gl_cost_centre ADD COLUMN IF NOT EXISTS level text NOT NULL DEFAULT 'cost_centre';
ALTER TABLE property.gl_cost_centre ADD COLUMN IF NOT EXISTS responsible_user_id uuid REFERENCES platform.app_user(id) ON DELETE SET NULL;
ALTER TABLE property.gl_cost_centre DROP CONSTRAINT IF EXISTS gl_cost_centre_level_chk;
ALTER TABLE property.gl_cost_centre ADD CONSTRAINT gl_cost_centre_level_chk CHECK (level IN ('directorate','service_area','cost_centre'));

CREATE TABLE IF NOT EXISTS property.budget_phasing_profile (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text UNIQUE NOT NULL,
  name        text NOT NULL,
  weights     numeric[] NOT NULL,          -- twelve relative weights, July first; normalised when used
  is_active   boolean NOT NULL DEFAULT true,
  CHECK (array_length(weights, 1) = 12)
);
INSERT INTO property.budget_phasing_profile (code, name, weights) VALUES
  ('even', 'Even across the year', ARRAY[1,1,1,1,1,1,1,1,1,1,1,1]::numeric[]),
  ('summer', 'Heavier in summer (December to March)', ARRAY[0.06,0.06,0.07,0.08,0.09,0.11,0.12,0.12,0.10,0.07,0.06,0.06]::numeric[]),
  ('winter', 'Heavier in winter (June to August)', ARRAY[0.12,0.12,0.09,0.07,0.06,0.06,0.06,0.06,0.07,0.08,0.09,0.12]::numeric[]),
  ('quarterly_rates', 'Rates instalments (August, November, February, May)', ARRAY[0,1,0,0,1,0,0,1,0,0,1,0]::numeric[]),
  ('first_month', 'All in July (levied once a year)', ARRAY[1,0,0,0,0,0,0,0,0,0,0,0]::numeric[])
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.budget_version (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  financial_year_id uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE CASCADE,
  code              text NOT NULL,
  name              text NOT NULL,
  kind              text NOT NULL DEFAULT 'draft',
  round             text NOT NULL DEFAULT 'budget',
  status            text NOT NULL DEFAULT 'open',
  base_version_id   uuid REFERENCES property.budget_version(id) ON DELETE SET NULL,
  pushed_at         timestamptz,
  pushed_by         uuid,
  locked_at         timestamptz,
  locked_by         uuid,
  notes             text,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (financial_year_id, code),
  CHECK (kind IN ('draft','adopted','mid_year','revised','forecast')),
  CHECK (round IN ('budget','forecast')),
  CHECK (status IN ('open','locked'))
);

CREATE TABLE IF NOT EXISTS property.budget_line (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id         uuid NOT NULL REFERENCES property.budget_version(id) ON DELETE CASCADE,
  account_id         uuid NOT NULL REFERENCES property.gl_account(id),
  cost_centre_id     uuid REFERENCES property.gl_cost_centre(id) ON DELETE SET NULL,
  job_id             uuid REFERENCES property.job(id) ON DELETE SET NULL,
  description        text,
  basis              text NOT NULL DEFAULT 'incremental',
  amount             numeric(14,2) NOT NULL DEFAULT 0,
  phasing_profile_id uuid REFERENCES property.budget_phasing_profile(id) ON DELETE SET NULL,
  source             text NOT NULL DEFAULT 'manual',
  created_by         uuid,
  updated_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (basis IN ('zero_based','incremental')),
  CHECK (source IN ('manual','salary_model','allocation','assets','loans','leases','grants','copied'))
);
CREATE INDEX IF NOT EXISTS idx_budget_line_version ON property.budget_line (version_id, account_id);
CREATE INDEX IF NOT EXISTS idx_budget_line_cc ON property.budget_line (version_id, cost_centre_id);

CREATE TABLE IF NOT EXISTS property.budget_line_detail (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  line_id     uuid NOT NULL REFERENCES property.budget_line(id) ON DELETE CASCADE,
  description text NOT NULL,
  quantity    numeric NOT NULL DEFAULT 1,
  unit_rate   numeric(14,2) NOT NULL DEFAULT 0,
  amount      numeric(14,2) GENERATED ALWAYS AS (round(quantity * unit_rate, 2)) STORED,
  note        text,
  sort_order  int NOT NULL DEFAULT 100
);
CREATE INDEX IF NOT EXISTS idx_budget_line_detail ON property.budget_line_detail (line_id);

-- WP15.08: a cost centre's lines in a version, submitted and decided.
CREATE TABLE IF NOT EXISTS property.budget_submission (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id     uuid NOT NULL REFERENCES property.budget_version(id) ON DELETE CASCADE,
  cost_centre_id uuid NOT NULL REFERENCES property.gl_cost_centre(id) ON DELETE CASCADE,
  status         text NOT NULL DEFAULT 'draft',
  submitted_by   uuid,
  submitted_at   timestamptz,
  decided_by     uuid,
  decided_at     timestamptz,
  comment        text,
  UNIQUE (version_id, cost_centre_id),
  CHECK (status IN ('draft','submitted','approved','returned'))
);

-- WP15.06 and WP15.12: the salary model.
CREATE TABLE IF NOT EXISTS property.budget_salary_settings (
  id                     int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  hours_per_week         numeric NOT NULL DEFAULT 35,
  super_percent          numeric NOT NULL DEFAULT 12,
  leave_loading_percent  numeric NOT NULL DEFAULT 1.35,
  workers_comp_percent   numeric NOT NULL DEFAULT 2.5,
  payroll_tax_percent    numeric NOT NULL DEFAULT 0,
  wage_increase_percent  numeric NOT NULL DEFAULT 3.5,
  increase_month         int NOT NULL DEFAULT 1 CHECK (increase_month BETWEEN 1 AND 12),
  salary_account_id      uuid REFERENCES property.gl_account(id),
  oncost_account_id      uuid REFERENCES property.gl_account(id),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.budget_salary_settings (id, salary_account_id, oncost_account_id)
SELECT 1, (SELECT id FROM property.gl_account WHERE code='5300'), (SELECT id FROM property.gl_account WHERE code='5300')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS property.budget_salary_change (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id      uuid NOT NULL REFERENCES property.budget_version(id) ON DELETE CASCADE,
  kind            text NOT NULL,
  position_id     uuid REFERENCES property.position(id) ON DELETE CASCADE,
  title           text,
  cost_centre_id  uuid REFERENCES property.gl_cost_centre(id) ON DELETE SET NULL,
  grade           text,
  step            int,
  annual_salary   numeric(14,2),
  fte             numeric NOT NULL DEFAULT 1,
  allowances      numeric(14,2) NOT NULL DEFAULT 0,
  from_month      int NOT NULL DEFAULT 1 CHECK (from_month BETWEEN 1 AND 12),
  note            text,
  CHECK (kind IN ('add','remove','change'))
);

-- WP15.10 and WP15.04: the long term financial plan.
CREATE TABLE IF NOT EXISTS property.ltfp_model (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL,
  base_version_id  uuid NOT NULL REFERENCES property.budget_version(id),
  years            int NOT NULL DEFAULT 10 CHECK (years BETWEEN 4 AND 10),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','accepted')),
  accepted_at      date,
  accepted_by      uuid,
  resolution       text,
  acceptance_note  text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.ltfp_scenario (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id    uuid NOT NULL REFERENCES property.ltfp_model(id) ON DELETE CASCADE,
  code        text NOT NULL,
  name        text NOT NULL,
  is_base     boolean NOT NULL DEFAULT false,
  description text,
  UNIQUE (model_id, code)
);
CREATE TABLE IF NOT EXISTS property.ltfp_assumption (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario_id   uuid NOT NULL REFERENCES property.ltfp_scenario(id) ON DELETE CASCADE,
  scope         text NOT NULL DEFAULT 'global',
  driver        text NOT NULL DEFAULT 'cpi',
  account_type  text,
  account_id    uuid REFERENCES property.gl_account(id) ON DELETE CASCADE,
  year_no       int,
  percent       numeric NOT NULL,
  note          text,
  CHECK (scope IN ('global','account_type','account')),
  CHECK (driver IN ('cpi','rate_increase','wages','growth','other')),
  CHECK (year_no IS NULL OR year_no BETWEEN 1 AND 10)
);
CREATE INDEX IF NOT EXISTS idx_ltfp_assumption ON property.ltfp_assumption (scenario_id);
-- Which driver an account follows in the LTFP when no account assumption names
-- it: rates income follows the rate increase, employee costs follow wages.
ALTER TABLE property.gl_account ADD COLUMN IF NOT EXISTS ltfp_driver text;
UPDATE property.gl_account SET ltfp_driver='wages' WHERE code='5300' AND ltfp_driver IS NULL;
UPDATE property.gl_account SET ltfp_driver='rate_increase' WHERE ltfp_driver IS NULL AND account_type='income' AND (name ILIKE 'rates%' OR name ILIKE '%rates income%');

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['budget_version','budget_line','budget_line_detail','budget_submission','budget_salary_settings','budget_salary_change','ltfp_model','ltfp_scenario','ltfp_assumption','budget_phasing_profile'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
