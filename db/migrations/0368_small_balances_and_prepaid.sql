-- =============================================================================
-- 0368  SMALL BALANCE WRITE-OFFS WITH APPROVAL, AND PREPAID RATES AS A LIABILITY
--
-- Requirements list v0.1, Release 2, M06 WP01.29.
--
-- A SMALL BALANCE BATCH collects every active assessment owing no more than a
-- threshold the officer sets (the cents left after a payment, say). It is
-- proposed, then approved by somebody else who holds the write-off
-- permission; approval writes off each balance that is still what it was
-- when proposed, and leaves out, with a reason, any that has moved.
--
-- PREPAID RATES. Assessments in credit are money the council holds for
-- ratepayers, not a reduction in what it is owed. Posting the prepaid rates
-- moves the total of credit balances, as at the day, out of the rates debtors
-- control into a liability account (Rates Received in Advance, as shipped),
-- and reverses the previous posting in the same step, so exactly one is live.
-- The rates debtors reconciliation counts the liability with the control.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.rate_small_balance_batch (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_number  text NOT NULL UNIQUE,
  threshold     numeric(10,2) NOT NULL,
  reason        text,
  status        text NOT NULL DEFAULT 'proposed',
  assessments   int NOT NULL DEFAULT 0,
  total         numeric(14,2) NOT NULL DEFAULT 0,
  proposed_by   uuid,
  proposed_at   timestamptz NOT NULL DEFAULT now(),
  approved_by   uuid,
  approved_at   timestamptz,
  written_off   int,
  written_total numeric(14,2),
  declined_by   uuid,
  declined_at   timestamptz,
  decline_reason text,
  CONSTRAINT small_balance_status_chk CHECK (status IN ('proposed', 'approved', 'declined')),
  CONSTRAINT small_balance_threshold_chk CHECK (threshold > 0 AND threshold <= 100)
);

CREATE TABLE IF NOT EXISTS property.rate_small_balance_line (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id       uuid NOT NULL REFERENCES property.rate_small_balance_batch(id) ON DELETE CASCADE,
  assessment_id  uuid NOT NULL REFERENCES property.rate_assessment(id),
  balance        numeric(14,2) NOT NULL,
  transaction_id uuid REFERENCES property.assessment_transaction(id) ON DELETE SET NULL,
  skipped_reason text,
  CONSTRAINT uq_small_balance_line UNIQUE (batch_id, assessment_id)
);

CREATE TABLE IF NOT EXISTS property.rate_prepaid_posting (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  as_at               date NOT NULL,
  amount              numeric(14,2) NOT NULL,
  assessments         int NOT NULL DEFAULT 0,
  journal_id          uuid REFERENCES property.gl_journal(id),
  reversal_journal_id uuid REFERENCES property.gl_journal(id),
  reversed_at         timestamptz,
  posted_by           uuid,
  posted_at           timestamptz NOT NULL DEFAULT now()
);

INSERT INTO meta.sequence_generator (code, name, prefix, min_digits, next_value, reset_scope)
VALUES ('RATE_SMALL_WRITEOFF', 'Small balance write-off batch', 'SBW-', 5, 1, NULL)
ON CONFLICT (code) DO NOTHING;

/* The liability account and its posting rule, where the rates chart is already
   there (an upgrade); a new database gets them from seed/0022_rates_gl.sql. */
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order)
SELECT '2150', 'Rates Received in Advance', 'liability', 'credit', false, 80
 WHERE EXISTS (SELECT 1 FROM property.gl_account WHERE code = '1200')
ON CONFLICT (code) DO NOTHING;
INSERT INTO property.gl_posting_rule (event_code, description, debit_account_id, credit_account_id)
SELECT 'prepaid', 'Credit balances held as rates received in advance', dr.id, cr.id
  FROM property.gl_account dr, property.gl_account cr WHERE dr.code = '1200' AND cr.code = '2150'
ON CONFLICT (event_code) DO NOTHING;

DROP TRIGGER IF EXISTS trg_audit_rate_small_balance_batch ON property.rate_small_balance_batch;
CREATE TRIGGER trg_audit_rate_small_balance_batch AFTER INSERT OR UPDATE OR DELETE ON property.rate_small_balance_batch FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_rate_prepaid_posting ON property.rate_prepaid_posting;
CREATE TRIGGER trg_audit_rate_prepaid_posting AFTER INSERT OR UPDATE OR DELETE ON property.rate_prepaid_posting FOR EACH ROW EXECUTE FUNCTION audit.log_change();
