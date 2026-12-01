-- =============================================================================
-- 0333  PAYMENT SETTLEMENTS: BPAY, AUSTRALIA POST BILLPAY AND PAYBLE
--
-- Requirements list v0.1, Release 1, M02: WP17.04 (dedicated BPAY and Post
-- Billpay settlement files), WP17.03 and WP17.13 (balances to, and payments
-- from, the council's online rates platform, without a manual file step).
--
-- Every payment that arrives by one of these channels becomes ONE ROW here
-- before it touches a rates account, keyed by the channel's own receipt
-- reference. That is what makes a file safe to load twice, a webhook safe to
-- be delivered twice, and an unmatched payment something an officer can find
-- and apply later instead of money in the bank with no account against it.
--
-- The generic payments import (rates/import/payments) stays as it was.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.payment_settlement_file (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel      text NOT NULL,
  file_name    text,
  file_hash    text NOT NULL,
  records      integer NOT NULL DEFAULT 0,
  total        numeric(14,2) NOT NULL DEFAULT 0,
  applied      integer NOT NULL DEFAULT 0,
  unmatched    integer NOT NULL DEFAULT 0,
  duplicates   integer NOT NULL DEFAULT 0,
  imported_by  uuid,
  imported_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_settlement_file_channel_chk CHECK (channel IN ('bpay','auspost','payble')),
  CONSTRAINT payment_settlement_file_uq UNIQUE (channel, file_hash)
);

CREATE TABLE IF NOT EXISTS property.payment_settlement_item (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id        uuid REFERENCES property.payment_settlement_file(id) ON DELETE SET NULL,
  channel        text NOT NULL,
  receipt_ref    text NOT NULL,
  customer_ref   text NOT NULL,
  amount         numeric(14,2) NOT NULL,
  paid_on        date NOT NULL,
  kind           text NOT NULL DEFAULT 'payment',
  status         text NOT NULL,
  assessment_id  uuid REFERENCES property.rate_assessment(id) ON DELETE SET NULL,
  transaction_id uuid REFERENCES property.assessment_transaction(id) ON DELETE SET NULL,
  message        text,
  received_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at    timestamptz,
  resolved_by    uuid,
  CONSTRAINT payment_settlement_item_channel_chk CHECK (channel IN ('bpay','auspost','payble')),
  CONSTRAINT payment_settlement_item_kind_chk CHECK (kind IN ('payment','reversal')),
  CONSTRAINT payment_settlement_item_status_chk CHECK (status IN ('applied','unmatched','resolved','failed')),
  CONSTRAINT payment_settlement_item_uq UNIQUE (channel, receipt_ref)
);
CREATE INDEX IF NOT EXISTS idx_settlement_unmatched ON property.payment_settlement_item (channel, received_at) WHERE status = 'unmatched';

/* The council's Payble connection: the secret Payble signs its webhooks with
   (sealed like every other credential), and whether it is on. */
CREATE TABLE IF NOT EXISTS property.payble_config (
  id              integer PRIMARY KEY DEFAULT 1,
  enabled         boolean NOT NULL DEFAULT false,
  webhook_secret  text,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid,
  CONSTRAINT payble_config_one_row CHECK (id = 1)
);
INSERT INTO property.payble_config (id) VALUES (1) ON CONFLICT DO NOTHING;

DROP TRIGGER IF EXISTS trg_audit_payment_settlement_file ON property.payment_settlement_file;
CREATE TRIGGER trg_audit_payment_settlement_file AFTER INSERT OR UPDATE OR DELETE ON property.payment_settlement_file
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_payment_settlement_item ON property.payment_settlement_item;
CREATE TRIGGER trg_audit_payment_settlement_item AFTER INSERT OR UPDATE OR DELETE ON property.payment_settlement_item
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_payble_config ON property.payble_config;
CREATE TRIGGER trg_audit_payble_config AFTER INSERT OR UPDATE OR DELETE ON property.payble_config
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', 'webhook_secret');
