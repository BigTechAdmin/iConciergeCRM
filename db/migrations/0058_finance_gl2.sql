-- =============================================================================
-- 0058_finance_gl2.sql  —  Finance GL: standing journals, commitments, close.
--
-- Completes the operational core of the general ledger:
--   * gl_standing_journal — recurring journal templates that repeat each period.
--   * gl_commitment        — purchase-order commitments (budget encumbrances) that
--                            reduce available budget until liquidated by an invoice.
-- (Year-end close reuses the existing gl_journal with source='close'.)
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.gl_standing_journal (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  narration     text,
  frequency     text NOT NULL DEFAULT 'monthly',   -- monthly | quarterly | annual
  lines         jsonb NOT NULL DEFAULT '[]',        -- [{accountCode, debit, credit, narration}]
  is_active     boolean NOT NULL DEFAULT true,
  next_run_date date,
  last_run_date date,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.gl_commitment (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference         text,
  account_id        uuid NOT NULL REFERENCES property.gl_account(id),
  financial_year_id uuid REFERENCES property.financial_year(id),
  description       text,
  amount            numeric NOT NULL DEFAULT 0,
  committed_date    date NOT NULL DEFAULT current_date,
  status            text NOT NULL DEFAULT 'open',    -- open | liquidated | cancelled
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_gl_commitment_year ON property.gl_commitment (financial_year_id);
CREATE INDEX IF NOT EXISTS idx_gl_commitment_account ON property.gl_commitment (account_id);

CREATE TRIGGER trg_glstanding_ts  BEFORE INSERT OR UPDATE ON property.gl_standing_journal FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_glcommit_ts    BEFORE INSERT OR UPDATE ON property.gl_commitment       FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('GL_COMMITMENT_NUMBER', 'Commitment / PO Number', 'PO', 1, 6)
ON CONFLICT (code) DO NOTHING;

-- reserve equity accounts for P&L appropriation
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code) VALUES
  ('3200', 'Externally Restricted Reserves', 'equity', 'credit', false, 92, '3000'),
  ('3300', 'Internally Restricted Reserves', 'equity', 'credit', false, 94, '3000')
ON CONFLICT (code) DO NOTHING;
