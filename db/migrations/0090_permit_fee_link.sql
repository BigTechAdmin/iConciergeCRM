-- =============================================================================
-- 0090_permit_fee_link.sql
--
-- Links permits to the Fees & Charges module. A permit type can reference a fee
-- from the fee schedule (single source of truth for the amount + GL revenue
-- account); each raised permit fee records the GL account it posts to, so a
-- permit receipt credits the correct revenue account (not just the default).
-- Idempotent.
-- =============================================================================

ALTER TABLE property.permit_type
  ADD COLUMN IF NOT EXISTS fee_id uuid REFERENCES property.fee(id) ON DELETE SET NULL;

ALTER TABLE property.permit_fee
  ADD COLUMN IF NOT EXISTS gl_account_code text;
