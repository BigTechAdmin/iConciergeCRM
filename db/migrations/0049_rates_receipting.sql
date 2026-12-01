-- =============================================================================
-- 0049_rates_receipting.sql  —  Counter receipting.
--
-- Records a payment taken over the counter (or by phone/mail) against an
-- assessment: a numbered receipt with a tender type (cash, cheque, EFTPOS, …),
-- linked to the payment posted to the rates ledger. The receipt can be printed.
-- =============================================================================

-- Numbering: R000001, R000002, …
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
    ('RATE_RECEIPT_NUMBER', 'Rate Receipt Number', 'R', 1, 6)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.rate_receipt (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_number  text NOT NULL,
  assessment_id   uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  amount          numeric NOT NULL,
  tender_type     text NOT NULL DEFAULT 'cash',   -- cash | cheque | eftpos | card | bpay | direct_debit | money_order | eft | other
  reference       text,                           -- cheque no. / card ref / bank ref
  receipt_date    date NOT NULL DEFAULT current_date,
  transaction_id  uuid REFERENCES property.assessment_transaction(id) ON DELETE SET NULL,
  balance_after   numeric,                        -- assessment balance at time of receipt (for the printed receipt)
  notes           text,
  status          text NOT NULL DEFAULT 'issued', -- issued | reversed
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  CONSTRAINT rate_receipt_tender_chk CHECK (tender_type IN ('cash','cheque','eftpos','card','bpay','direct_debit','money_order','eft','other')),
  CONSTRAINT rate_receipt_status_chk CHECK (status IN ('issued','reversed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_rate_receipt_number ON property.rate_receipt (receipt_number);
CREATE INDEX IF NOT EXISTS idx_rate_receipt_asmt ON property.rate_receipt (assessment_id);
CREATE INDEX IF NOT EXISTS idx_rate_receipt_date ON property.rate_receipt (receipt_date);

CREATE TRIGGER trg_rate_receipt_ts BEFORE INSERT OR UPDATE ON property.rate_receipt FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

DROP TRIGGER IF EXISTS trg_audit_rate_receipt ON property.rate_receipt;
CREATE TRIGGER trg_audit_rate_receipt AFTER INSERT OR UPDATE OR DELETE
  ON property.rate_receipt FOR EACH ROW EXECUTE FUNCTION audit.log_change();
