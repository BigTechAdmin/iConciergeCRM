-- =============================================================================
-- 0364  RATES REFUNDS PAID THROUGH ACCOUNTS PAYABLE, WITH THE BANK DETAILS
--       VERIFIED AND THE REFUND APPROVED ELECTRONICALLY
--
-- Requirements list v0.1, Release 2, M06 WP01.12.
--
-- A refund of a credit on an assessment used to be one ledger posting made by
-- whoever held rates.refund, with the money then paid by hand. It is now a
-- request that moves through four steps, each recorded with who and when:
--
--   requested  an officer raises it against an assessment in credit, for no
--              more than the credit, to the ratepayer, with the bank account
--              the ratepayer gave;
--   verified   somebody confirms the bank details are the ratepayer's (a call
--              back on a number already held, or a document sighted) and says
--              how;
--   approved   somebody else, who also holds the Financials edit permission,
--              approves it. Approval finds or creates the ratepayer as an
--              accounts payable creditor, raises the AP bill, and posts the
--              refund to the rates ledger with the bill number;
--   paid       the bill is paid in an ordinary AP payment run.
--
-- A request can be declined at any step before approval.
--
-- The bill debits the account the council's 'refund' posting rule debits (the
-- rates debtors control as shipped) and credits Creditors Control; the payment
-- run then credits the bank. The rates GL run leaves AP refunds out of its own
-- refund line so the refund is not posted twice.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.rate_refund_request (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number      text NOT NULL UNIQUE,
  assessment_id       uuid NOT NULL REFERENCES property.rate_assessment(id),
  customer_id         uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  amount              numeric(14,2) NOT NULL,
  reason              text,
  bank_bsb            text,
  bank_account        text,
  bank_account_name   text,
  status              text NOT NULL DEFAULT 'requested',
  requested_by        uuid,
  requested_at        timestamptz NOT NULL DEFAULT now(),
  verification_method text,
  verification_note   text,
  verified_by         uuid,
  verified_at         timestamptz,
  approved_by         uuid,
  approved_at         timestamptz,
  declined_by         uuid,
  declined_at         timestamptz,
  decline_reason      text,
  creditor_id         uuid REFERENCES property.ap_creditor(id) ON DELETE SET NULL,
  ap_invoice_id       uuid REFERENCES property.ap_invoice(id) ON DELETE SET NULL,
  bill_number         text,
  transaction_id      uuid,
  CONSTRAINT rate_refund_status_chk CHECK (status IN ('requested', 'verified', 'approved', 'paid', 'declined')),
  CONSTRAINT rate_refund_amount_chk CHECK (amount > 0),
  CONSTRAINT rate_refund_verify_chk CHECK (verification_method IS NULL OR verification_method IN ('call_back', 'document', 'in_person'))
);
CREATE INDEX IF NOT EXISTS idx_rate_refund_status ON property.rate_refund_request (status);
CREATE INDEX IF NOT EXISTS idx_rate_refund_asmt ON property.rate_refund_request (assessment_id);

INSERT INTO meta.sequence_generator (code, name, prefix, min_digits, next_value, reset_scope)
VALUES ('RATE_REFUND_NUMBER', 'Rates refund request', 'RR-', 5, 1, NULL)
ON CONFLICT (code) DO NOTHING;

DROP TRIGGER IF EXISTS trg_audit_rate_refund_request ON property.rate_refund_request;
CREATE TRIGGER trg_audit_rate_refund_request AFTER INSERT OR UPDATE OR DELETE ON property.rate_refund_request FOR EACH ROW EXECUTE FUNCTION audit.log_change();
