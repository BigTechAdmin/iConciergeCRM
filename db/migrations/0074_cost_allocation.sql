-- =============================================================================
-- 0074_cost_allocation.sql  —  Full Cost Attribution (modern "Cost Allocation").
--
-- Distribute overhead / support-service costs (corporate overhead, IT, HR,
-- plant & labour on-costs) that pool in indirect accounts out to the operating
-- accounts that consume them. Each ALLOCATION GROUP names a source pool and how
-- it is split across destination accounts — either by fixed PERCENTAGES or by a
-- COST DRIVER (a measured quantity per account, e.g. headcount, number of PCs,
-- floor area). Running an allocation posts a balanced GL journal draining the
-- pool to the destinations, so the pool nets to nil and every function bears its
-- fair share (for Special Schedule 2 / full-cost reporting).
-- =============================================================================

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('ALLOCATION_RUN_NUMBER', 'Cost Allocation Run Number', 'ALLOC', 1, 5)
ON CONFLICT (code) DO NOTHING;

-- --- Cost drivers (a named allocation basis measured in some unit) -----------
CREATE TABLE IF NOT EXISTS property.cost_driver (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        citext UNIQUE NOT NULL,
  name        text NOT NULL,                 -- 'Headcount', 'Number of PCs', 'Floor area'
  unit_label  text NOT NULL DEFAULT 'each',  -- 'staff', 'PCs', 'm²'
  description text,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Driver quantity per destination account (the share basis). Annual by default.
CREATE TABLE IF NOT EXISTS property.cost_driver_value (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cost_driver_id     uuid NOT NULL REFERENCES property.cost_driver(id) ON DELETE CASCADE,
  account_id         uuid NOT NULL REFERENCES property.gl_account(id) ON DELETE CASCADE,
  financial_year_id  uuid REFERENCES property.financial_year(id) ON DELETE CASCADE,
  quantity           numeric NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (cost_driver_id, account_id, financial_year_id)
);

-- --- Allocation groups (a source pool + how it splits) ----------------------
CREATE TABLE IF NOT EXISTS property.allocation_group (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                citext UNIQUE NOT NULL,
  name                text NOT NULL,
  description         text,
  basis               text NOT NULL DEFAULT 'percentage',  -- percentage | driver
  cost_driver_id      uuid REFERENCES property.cost_driver(id) ON DELETE SET NULL,   -- when basis=driver
  recovery_account_id uuid REFERENCES property.gl_account(id) ON DELETE SET NULL,    -- optional contra; else credit the source(s)
  allocation_percent  numeric NOT NULL DEFAULT 100,        -- portion of the pool to allocate (<=100)
  sequence            integer NOT NULL DEFAULT 100,        -- order in a run
  is_active           boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT allocation_basis_chk CHECK (basis IN ('percentage','driver'))
);

-- Source accounts whose balances form the pool.
CREATE TABLE IF NOT EXISTS property.allocation_group_source (
  group_id   uuid NOT NULL REFERENCES property.allocation_group(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES property.gl_account(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, account_id)
);

-- Destination accounts + weight (percent) — used for the percentage basis.
CREATE TABLE IF NOT EXISTS property.allocation_group_target (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id   uuid NOT NULL REFERENCES property.allocation_group(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES property.gl_account(id) ON DELETE CASCADE,
  percent    numeric NOT NULL DEFAULT 0,
  UNIQUE (group_id, account_id)
);

-- --- Allocation runs (audit of what was posted) -----------------------------
CREATE TABLE IF NOT EXISTS property.allocation_run (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_number         text UNIQUE NOT NULL,
  financial_year_id  uuid REFERENCES property.financial_year(id),
  period_label       text,
  run_date           date NOT NULL DEFAULT current_date,
  status             text NOT NULL DEFAULT 'posted',   -- posted (preview isn't stored)
  gl_journal_id      uuid REFERENCES property.gl_journal(id) ON DELETE SET NULL,
  total_allocated    numeric NOT NULL DEFAULT 0,
  description        text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid REFERENCES platform.app_user(id)
);
CREATE TABLE IF NOT EXISTS property.allocation_run_line (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id         uuid NOT NULL REFERENCES property.allocation_run(id) ON DELETE CASCADE,
  group_id       uuid REFERENCES property.allocation_group(id) ON DELETE SET NULL,
  group_code     text,
  pool_amount    numeric NOT NULL DEFAULT 0,
  account_id     uuid REFERENCES property.gl_account(id),
  weight         numeric,
  amount         numeric NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_alloc_run_line_run ON property.allocation_run_line (run_id);

-- timestamp triggers
DROP TRIGGER IF EXISTS trg_cost_driver_ts ON property.cost_driver;
CREATE TRIGGER trg_cost_driver_ts BEFORE INSERT OR UPDATE ON property.cost_driver FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_cost_driver_value_ts ON property.cost_driver_value;
CREATE TRIGGER trg_cost_driver_value_ts BEFORE INSERT OR UPDATE ON property.cost_driver_value FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_allocation_group_ts ON property.allocation_group;
CREATE TRIGGER trg_allocation_group_ts BEFORE INSERT OR UPDATE ON property.allocation_group FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
