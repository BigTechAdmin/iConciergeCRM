-- =============================================================================
-- 0048_rates_arrangements.sql  —  Direct debit & payment arrangements.
--
-- Ratepayers can enter into a payment arrangement (an agreement to pay off rates
-- / arrears by regular instalments) or a direct debit (automatic deductions).
-- This tracks the schedule, what's been paid, and defaults (a missed due date):
--   * payment_arrangement — per assessment: kind, amount, frequency, next due,
--     target, paid-to-date, missed count, status, and (for direct debit) the
--     bank account name/BSB and a masked account reference.
-- Recording a payment posts to the rates ledger and advances the schedule.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.payment_arrangement (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id      uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  kind               text NOT NULL DEFAULT 'arrangement',   -- arrangement | direct_debit
  status             text NOT NULL DEFAULT 'active',         -- active | completed | defaulted | cancelled
  amount             numeric NOT NULL DEFAULT 0,             -- per-payment amount
  frequency          text NOT NULL DEFAULT 'fortnightly',    -- weekly | fortnightly | monthly | quarterly
  start_date         date NOT NULL DEFAULT current_date,
  next_due_date      date,
  target_amount      numeric,                                -- total to clear (optional)
  paid_to_date       numeric NOT NULL DEFAULT 0,
  missed_count       int NOT NULL DEFAULT 0,
  bank_account_name  text,                                   -- direct debit only
  bank_bsb           text,
  bank_account_masked text,                                  -- store masked (e.g. ***123)
  reference          text,
  notes              text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT arrangement_kind_chk CHECK (kind IN ('arrangement','direct_debit')),
  CONSTRAINT arrangement_status_chk CHECK (status IN ('active','completed','defaulted','cancelled')),
  CONSTRAINT arrangement_freq_chk CHECK (frequency IN ('weekly','fortnightly','monthly','quarterly'))
);
CREATE INDEX IF NOT EXISTS idx_arrangement_asmt ON property.payment_arrangement (assessment_id);
CREATE INDEX IF NOT EXISTS idx_arrangement_status ON property.payment_arrangement (status);
CREATE INDEX IF NOT EXISTS idx_arrangement_due ON property.payment_arrangement (next_due_date);

CREATE TRIGGER trg_arrangement_ts BEFORE INSERT OR UPDATE ON property.payment_arrangement FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

DROP TRIGGER IF EXISTS trg_audit_payment_arrangement ON property.payment_arrangement;
CREATE TRIGGER trg_audit_payment_arrangement AFTER INSERT OR UPDATE OR DELETE
  ON property.payment_arrangement FOR EACH ROW EXECUTE FUNCTION audit.log_change();
