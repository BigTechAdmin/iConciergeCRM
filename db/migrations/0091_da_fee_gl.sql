-- =============================================================================
-- 0091_da_fee_gl.sql
--
-- Records the GL revenue account a planning (DA) fee posts to, so an ad-hoc DA
-- fee drawn from the Fees & Charges schedule credits that fee's revenue account
-- when receipted (not just the default 4400). Idempotent.
-- =============================================================================

ALTER TABLE property.da_fee
  ADD COLUMN IF NOT EXISTS gl_account_code text;
