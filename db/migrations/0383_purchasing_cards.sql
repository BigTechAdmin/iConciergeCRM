/* =============================================================================
 * 0383 PURCHASING CARDS (M10 WP06.01 to WP06.06)
 *
 * A card is held by one officer, has a single-transaction and a monthly limit
 * and the account its spending defaults to. The bank's card statement is
 * imported (each line once); the cardholder codes each transaction and
 * attaches the receipt; the cardholder's supervisor approves, then Finance
 * approves, which posts it: the expense and GST against the purchasing card
 * liability. Settling the statement pays the liability from the bank.
 * Nothing is reconciled without both approvals.
 *
 * The supervisor is whoever can decide in the position the cardholder's
 * position reports to, today, which includes an acting officer and a planned
 * delegation of kind 'pcard' with its amount ceiling (WP06.02).
 * ========================================================================== */
/* The liability account where the chart is already there (an upgrade); a new
   database gets it from seed/0024_finance_gl.sql. */
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code)
SELECT '2160', 'Purchasing Card Liability', 'liability', 'credit', false, 81, '2000'
 WHERE EXISTS (SELECT 1 FROM property.gl_account WHERE code = '2100')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.pcard_card (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  card_last4      text NOT NULL CHECK (card_last4 ~ '^\d{4}$'),
  holder_user_id  uuid NOT NULL,
  holder_employee_id uuid,
  holder_name     text NOT NULL,
  single_limit    numeric(14,2) NOT NULL DEFAULT 1000 CHECK (single_limit > 0),
  monthly_limit   numeric(14,2) NOT NULL DEFAULT 5000 CHECK (monthly_limit > 0),
  default_account_code text,
  cost_centre_code text,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'cancelled')),
  status_reason   text,
  issued_on       date,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (card_last4, holder_user_id)
);

CREATE TABLE IF NOT EXISTS property.pcard_statement (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  statement_ref   text NOT NULL,
  period_end      date NOT NULL,
  file_name       text,
  file_hash       text NOT NULL UNIQUE,
  file_total      numeric(14,2),
  imported_total  numeric(14,2) NOT NULL DEFAULT 0,
  lines           int NOT NULL DEFAULT 0,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled')),
  settled_on      date,
  settle_journal_id uuid,
  imported_by     uuid,
  imported_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.pcard_txn (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  statement_id    uuid REFERENCES property.pcard_statement(id) ON DELETE CASCADE,
  card_id         uuid NOT NULL REFERENCES property.pcard_card(id),
  bank_ref        text NOT NULL,
  txn_date        date NOT NULL,
  supplier        text NOT NULL,
  description     text,
  amount          numeric(14,2) NOT NULL,
  gst             numeric(14,2) NOT NULL DEFAULT 0,
  account_code    text,
  job_id          uuid,
  cost_centre_code text,
  business_purpose text,
  status          text NOT NULL DEFAULT 'imported'
                  CHECK (status IN ('imported', 'coded', 'supervisor_approved', 'posted', 'returned')),
  returned_reason text,
  coded_by        uuid, coded_at timestamptz,
  supervisor_by   uuid, supervisor_at timestamptz, supervisor_via text,
  finance_by      uuid, finance_at timestamptz,
  journal_id      uuid,
  over_limit      boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (card_id, bank_ref)
);
CREATE INDEX IF NOT EXISTS idx_pcard_txn_status ON property.pcard_txn (status);
CREATE INDEX IF NOT EXISTS idx_pcard_txn_card ON property.pcard_txn (card_id, txn_date);

CREATE TABLE IF NOT EXISTS property.pcard_txn_event (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  txn_id     uuid NOT NULL REFERENCES property.pcard_txn(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  note       text,
  by_user    uuid,
  at         timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_pcard_card_ts ON property.pcard_card;
CREATE TRIGGER trg_pcard_card_ts BEFORE INSERT OR UPDATE ON property.pcard_card FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_pcard_card ON property.pcard_card;
CREATE TRIGGER trg_audit_pcard_card AFTER INSERT OR UPDATE OR DELETE ON property.pcard_card FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_pcard_txn ON property.pcard_txn;
CREATE TRIGGER trg_audit_pcard_txn AFTER INSERT OR UPDATE OR DELETE ON property.pcard_txn FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_pcard_statement ON property.pcard_statement;
CREATE TRIGGER trg_audit_pcard_statement AFTER INSERT OR UPDATE OR DELETE ON property.pcard_statement FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* The records classification for card receipts: a placeholder like every other
   register, with the disposal class left for the records officer to confirm. */
INSERT INTO platform.record_class_map (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
VALUES ('pcard_txn', NULL, 'Purchasing card transaction', NULL, 'council', 'Card transaction {ref}',
  'Placeholder, and the disposal class is deliberately empty like every other register. This register is the receipt or tax invoice behind a purchasing card transaction. THE STARTING POINT IS GA28-07.01.01 "Financial transactions" (classification 028.07.01.01): retain minimum of 7 years after end of the financial year in which the transaction was completed, then destroy.')
ON CONFLICT (register_code) WHERE document_type IS NULL DO NOTHING;
