-- =============================================================================
-- 0087_planning_fee_payment.sql
--
-- Links a planning (DA) fee to the payment-register transaction that receipted
-- it, so DA fees flow through the one unified Payments register (and reconcile)
-- instead of posting straight to the GL on their own. Idempotent.
-- =============================================================================

ALTER TABLE property.da_fee
  ADD COLUMN IF NOT EXISTS payment_transaction_id uuid
    REFERENCES property.payment_transaction(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_da_fee_payment
  ON property.da_fee (payment_transaction_id);
