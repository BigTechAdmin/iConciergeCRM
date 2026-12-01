-- =============================================================================
-- 0047_rates_gl.sql  —  General Ledger posting for rates.
--
-- Rates activity is summarised into balanced GL journals so rating reconciles to
-- finance. All balances flow through control accounts (Civica "Balance/Journal
-- Parameters" concept):
--   * gl_account       — chart of accounts (asset/liability/income/expense).
--   * gl_posting_rule  — for each rates event (levy, rebate, payment, write-off,
--                        interest, legal fee, refund) the debit + credit account.
--   * gl_journal       — a posted journal header (per year × source), idempotent.
--   * gl_entry         — the balanced debit/credit lines.
-- A period is re-postable: the prior journal for that year is replaced.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.gl_account (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text UNIQUE NOT NULL,
  name          text NOT NULL,
  account_type  text NOT NULL DEFAULT 'asset',   -- asset | liability | income | expense | equity
  normal_side   text NOT NULL DEFAULT 'debit',   -- debit | credit (the side that increases it)
  is_control    boolean NOT NULL DEFAULT false,   -- e.g. rates debtors control
  is_active     boolean NOT NULL DEFAULT true,
  sort_order    int NOT NULL DEFAULT 100,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gl_account_type_chk CHECK (account_type IN ('asset','liability','income','expense','equity')),
  CONSTRAINT gl_account_side_chk CHECK (normal_side IN ('debit','credit'))
);

CREATE TABLE IF NOT EXISTS property.gl_posting_rule (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_code        text UNIQUE NOT NULL,          -- levy | rebate | payment | writeoff | interest | legal | refund
  description       text NOT NULL,
  debit_account_id  uuid REFERENCES property.gl_account(id),
  credit_account_id uuid REFERENCES property.gl_account(id),
  is_active         boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.gl_journal (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  journal_number    text,
  journal_date      date NOT NULL DEFAULT current_date,
  financial_year_id uuid REFERENCES property.financial_year(id),
  period_code       text,                          -- e.g. the rating year code
  source            text NOT NULL DEFAULT 'rates', -- rates
  narration         text,
  total_debit       numeric NOT NULL DEFAULT 0,
  total_credit      numeric NOT NULL DEFAULT 0,
  posted_by         text,
  posted_at         timestamptz NOT NULL DEFAULT now(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_gl_journal_year ON property.gl_journal (financial_year_id);

CREATE TABLE IF NOT EXISTS property.gl_entry (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  journal_id  uuid NOT NULL REFERENCES property.gl_journal(id) ON DELETE CASCADE,
  account_id  uuid NOT NULL REFERENCES property.gl_account(id),
  debit       numeric NOT NULL DEFAULT 0,
  credit      numeric NOT NULL DEFAULT 0,
  narration   text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_gl_entry_journal ON property.gl_entry (journal_id);
CREATE INDEX IF NOT EXISTS idx_gl_entry_account ON property.gl_entry (account_id);

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('GL_JOURNAL_NUMBER', 'GL Journal Number', 'JNL', 1, 6)
ON CONFLICT (code) DO NOTHING;

CREATE TRIGGER trg_glaccount_ts BEFORE INSERT OR UPDATE ON property.gl_account     FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_glrule_ts    BEFORE INSERT OR UPDATE ON property.gl_posting_rule FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_gljournal_ts BEFORE INSERT OR UPDATE ON property.gl_journal      FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
