-- =============================================================================
-- 0100_grants.sql
--
-- Grants & contributions register (operating and capital grants). Councils must
-- track each grant — funding body, agreement, operating vs capital, purpose and
-- conditions — recognise the money received in the ledger, record expenditure
-- against it for acquittal, and disclose UNSPENT grants as externally restricted.
-- Receipts post Dr Cash at Bank / Cr the grant income account. Idempotent.
-- =============================================================================

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
    ('GRANT_NUMBER', 'Grant Number', 'GR', 1, 5)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.grant_award (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference           text UNIQUE,
  title               text NOT NULL,
  funder              text,                              -- funding body
  program             text,                              -- grant program
  grant_type          text NOT NULL DEFAULT 'operating', -- operating | capital
  agreement_reference text,
  amount              numeric NOT NULL DEFAULT 0,        -- total awarded
  purpose             text,
  conditions          text,
  start_date          date,
  end_date            date,
  fund                text NOT NULL DEFAULT 'general',   -- general | water | sewer | dwm
  income_account_code text NOT NULL DEFAULT '4500',
  status              text NOT NULL DEFAULT 'active',    -- active | completed | acquitted | cancelled
  notes               text,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT grant_type_chk CHECK (grant_type IN ('operating','capital')),
  CONSTRAINT grant_fund_chk CHECK (fund IN ('general','water','sewer','dwm')),
  CONSTRAINT grant_status_chk CHECK (status IN ('active','completed','acquitted','cancelled'))
);

CREATE TABLE IF NOT EXISTS property.grant_transaction (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_id     uuid NOT NULL REFERENCES property.grant_award(id) ON DELETE CASCADE,
  txn_type     text NOT NULL,                            -- receipt | expenditure
  amount       numeric NOT NULL DEFAULT 0,
  txn_date     date NOT NULL DEFAULT current_date,
  description  text,
  journal_id   uuid REFERENCES property.gl_journal(id),
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT grant_txn_type_chk CHECK (txn_type IN ('receipt','expenditure'))
);
CREATE INDEX IF NOT EXISTS idx_grant_txn ON property.grant_transaction (grant_id, txn_type);

DROP TRIGGER IF EXISTS trg_grant_ts ON property.grant_award;
CREATE TRIGGER trg_grant_ts BEFORE INSERT OR UPDATE ON property.grant_award FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_grant ON property.grant_award;
CREATE TRIGGER trg_audit_grant AFTER INSERT OR UPDATE OR DELETE ON property.grant_award FOR EACH ROW EXECUTE FUNCTION audit.log_change();
