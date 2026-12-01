-- =============================================================================
-- 0057_finance_gl.sql  —  Finance module: General Ledger.
--
-- Generalises the ledger the rates module already posts into so it becomes the
-- council's central general ledger: manual journals, fiscal periods, budgets and
-- financial statements. Rates (and later AR/AP) are subledgers that post here.
--
--   * gl_account   — extended into a full chart of accounts (adds account groups).
--   * gl_journal   — gains status/type/period/reversal so manual journals and
--                    reversals live alongside the system-generated rates journals.
--   * gl_period    — fiscal periods (monthly) per financial year, open/closed.
--   * gl_budget    — a budget figure per account (annual or per period).
-- =============================================================================

-- ---- generalise the journal ------------------------------------------------
ALTER TABLE property.gl_journal
  ADD COLUMN IF NOT EXISTS status        text NOT NULL DEFAULT 'posted',   -- draft | posted | reversed
  ADD COLUMN IF NOT EXISTS journal_type  text NOT NULL DEFAULT 'system',   -- manual | system | standing
  ADD COLUMN IF NOT EXISTS period_no     int,
  ADD COLUMN IF NOT EXISTS reverses_journal_id uuid REFERENCES property.gl_journal(id),
  ADD COLUMN IF NOT EXISTS reversed      boolean NOT NULL DEFAULT false;

-- ---- account groups (for statement roll-ups) -------------------------------
ALTER TABLE property.gl_account
  ADD COLUMN IF NOT EXISTS parent_code text;   -- optional grouping/heading code

-- ---- fiscal periods --------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.gl_period (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  financial_year_id uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE CASCADE,
  period_no         int NOT NULL,               -- 1..12 (LG year: 1 = July)
  name              text NOT NULL,              -- e.g. "Jul 2025"
  start_date        date NOT NULL,
  end_date          date NOT NULL,
  status            text NOT NULL DEFAULT 'open',  -- open | closed
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_gl_period UNIQUE (financial_year_id, period_no)
);
CREATE INDEX IF NOT EXISTS idx_gl_period_year ON property.gl_period (financial_year_id);

-- ---- budgets ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.gl_budget (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        uuid NOT NULL REFERENCES property.gl_account(id) ON DELETE CASCADE,
  financial_year_id uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE CASCADE,
  period_no         int,                          -- NULL = annual budget
  amount            numeric NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_gl_budget UNIQUE (account_id, financial_year_id, period_no)
);
CREATE INDEX IF NOT EXISTS idx_gl_budget_account ON property.gl_budget (account_id);

CREATE TRIGGER trg_glperiod_ts BEFORE INSERT OR UPDATE ON property.gl_period FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_glbudget_ts BEFORE INSERT OR UPDATE ON property.gl_budget FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('GL_MANUAL_JOURNAL', 'Manual Journal Number', 'MJ', 1, 6)
ON CONFLICT (code) DO NOTHING;

-- ---- grant finance permissions to the seeded roles -------------------------
UPDATE platform.app_role SET permissions = permissions || ARRAY['finance.view','finance.edit']
  WHERE code = 'finance_officer' AND NOT ('finance.edit' = ANY(permissions));
UPDATE platform.app_role SET permissions = permissions || ARRAY['finance.view']
  WHERE code IN ('rates_officer','records_officer','read_only') AND NOT ('finance.view' = ANY(permissions));
