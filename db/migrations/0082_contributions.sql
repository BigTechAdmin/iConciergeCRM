-- =============================================================================
-- 0082_contributions.sql  —  Developer contributions register (s7.11 / s7.12).
--
-- The NSW developer-contributions register: contribution PLANS (a s7.11 or s7.12
-- plan, or a planning agreement) each holding a schedule of RATES (per dwelling /
-- per lot / per m² / % of cost / fixed). A contribution is LEVIED against a
-- determined development application from a rate, receipted (posting the income
-- to the GL), and drawn down by EXPENDITURE on the works the plan funds. The
-- register shows each plan's restricted balance = received − spent.
--
--   * contribution_plan        — the plan (s7.11 / s7.12 / planning agreement)
--   * contribution_rate        — the plan's rate schedule
--   * contribution_levy        — a contribution levied against an application
--   * contribution_expenditure — drawdown of the plan on works
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.contribution_plan (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code               text UNIQUE NOT NULL,
  name               text NOT NULL,
  plan_type          text NOT NULL DEFAULT 's7.11',   -- s7.11 | s7.12 | planning_agreement
  adopted_date       date,
  description        text,
  income_account_code text NOT NULL DEFAULT '4500',    -- GL income account contributions are receipted to
  is_active          boolean NOT NULL DEFAULT true,
  created_by         uuid,
  updated_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.contribution_rate (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id      uuid NOT NULL REFERENCES property.contribution_plan(id) ON DELETE CASCADE,
  code         text NOT NULL,
  description  text NOT NULL,
  basis        text NOT NULL DEFAULT 'per_dwelling',  -- per_dwelling|per_lot|per_m2|percent_cost|fixed
  amount       numeric NOT NULL DEFAULT 0,             -- $ per unit, or a percent when basis=percent_cost
  unit_label   text,
  is_active    boolean NOT NULL DEFAULT true,
  sort_order   int NOT NULL DEFAULT 100,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_contrib_rate_plan ON property.contribution_rate (plan_id);

CREATE TABLE IF NOT EXISTS property.contribution_levy (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid REFERENCES property.da_application(id) ON DELETE SET NULL,
  plan_id        uuid NOT NULL REFERENCES property.contribution_plan(id),
  rate_id        uuid REFERENCES property.contribution_rate(id),
  description    text NOT NULL,
  basis          text NOT NULL DEFAULT 'fixed',
  quantity       numeric NOT NULL DEFAULT 1,
  unit_amount    numeric NOT NULL DEFAULT 0,
  amount         numeric NOT NULL DEFAULT 0,
  status         text NOT NULL DEFAULT 'outstanding',  -- outstanding | paid | waived
  levied_date    date NOT NULL DEFAULT current_date,
  paid_date      date,
  waiver_reason  text,
  journal_id     uuid REFERENCES property.gl_journal(id),
  created_by     uuid,
  updated_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_contrib_levy_app ON property.contribution_levy (application_id);
CREATE INDEX IF NOT EXISTS idx_contrib_levy_plan ON property.contribution_levy (plan_id);

CREATE TABLE IF NOT EXISTS property.contribution_expenditure (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id      uuid NOT NULL REFERENCES property.contribution_plan(id) ON DELETE CASCADE,
  description  text NOT NULL,
  amount       numeric NOT NULL DEFAULT 0,
  spent_date   date NOT NULL DEFAULT current_date,
  reference    text,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_contrib_exp_plan ON property.contribution_expenditure (plan_id);

-- --- Timestamp triggers ------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contribution_plan','contribution_rate','contribution_levy','contribution_expenditure'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
END $$;
