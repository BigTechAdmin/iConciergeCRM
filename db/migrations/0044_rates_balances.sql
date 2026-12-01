-- =============================================================================
-- 0044_rates_balances.sql  —  Rates Tier-1 #6: structured balance fields.
--
-- Splits an assessment's single balance into the balance fields NSW councils
-- report on — current levy, arrears, interest, legal fees (and other) — and
-- makes the payment allocation order configurable (Civica's "posting sequence").
-- The breakdown is computed from the charges + ledger and reconciles exactly to
-- the balance; a credit waterfall applies payments/write-offs across the buckets
-- in the configured order.
--   * assessment_transaction gains a 'legal_fee' type (recovery costs).
--   * rates_settings.payment_allocation — comma-separated bucket order.
-- =============================================================================

ALTER TABLE property.assessment_transaction DROP CONSTRAINT IF EXISTS assessment_txn_type_chk;
ALTER TABLE property.assessment_transaction
  ADD CONSTRAINT assessment_txn_type_chk CHECK (txn_type IN ('payment','writeoff','interest','adjustment','refund','legal_fee'));

ALTER TABLE property.rates_settings
  ADD COLUMN IF NOT EXISTS payment_allocation text NOT NULL DEFAULT 'interest,legal,arrears,current';
