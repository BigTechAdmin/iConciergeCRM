-- =============================================================================
-- 0094_investments.sql
--
-- Cash & Investment register (Local Government Act s625 + the Ministerial
-- Investment Order). Every NSW council must keep a register of its investments
-- and report the portfolio to council each month: institution, credit rating,
-- instrument type, principal, rate, maturity, fund, and MIO compliance.
-- Interest received is recorded against the investment and can be receipted to
-- the general ledger (Dr Cash at Bank / Cr Interest & Investment Income).
-- =============================================================================

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
    ('INVESTMENT_NUMBER', 'Investment Number', 'INV', 1, 5)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.investment (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference           text UNIQUE,
  institution         text NOT NULL,                       -- ADI / fund manager
  instrument_type     text NOT NULL DEFAULT 'term_deposit',-- term_deposit|at_call|frn|bond|tcorp|cash_fund|other
  sp_rating           text,                                -- e.g. A-1+, A-1, A-2 (short) / AAA..BBB (long)
  fund                text NOT NULL DEFAULT 'general',     -- general|water|sewer|dwm
  principal           numeric NOT NULL DEFAULT 0,
  interest_rate       numeric NOT NULL DEFAULT 0,          -- % per annum
  purchase_date       date NOT NULL,
  maturity_date       date,                                -- null for at-call
  is_mio_compliant    boolean NOT NULL DEFAULT true,       -- Ministerial Investment Order compliant
  status              text NOT NULL DEFAULT 'active',      -- active|matured|redeemed
  matured_date        date,
  interest_received   numeric NOT NULL DEFAULT 0,
  interest_account_code text,                              -- revenue account (default 4600)
  gl_account_code     text,                                -- asset account (default 1150)
  notes               text,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT investment_type_chk CHECK (instrument_type IN ('term_deposit','at_call','frn','bond','tcorp','cash_fund','other')),
  CONSTRAINT investment_fund_chk CHECK (fund IN ('general','water','sewer','dwm')),
  CONSTRAINT investment_status_chk CHECK (status IN ('active','matured','redeemed'))
);
CREATE INDEX IF NOT EXISTS idx_investment_status ON property.investment (status, maturity_date);

DROP TRIGGER IF EXISTS trg_investment_ts ON property.investment;
CREATE TRIGGER trg_investment_ts BEFORE INSERT OR UPDATE ON property.investment FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_investment ON property.investment;
CREATE TRIGGER trg_audit_investment AFTER INSERT OR UPDATE OR DELETE ON property.investment FOR EACH ROW EXECUTE FUNCTION audit.log_change();
