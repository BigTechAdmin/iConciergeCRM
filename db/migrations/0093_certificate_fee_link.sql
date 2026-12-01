-- =============================================================================
-- 0093_certificate_fee_link.sql
--
-- Links property certificates to the Fees & Charges module so a certificate fee
-- comes from the adopted schedule (single source of truth for the amount + GL
-- revenue account) instead of being typed free-hand, and so issuing a
-- certificate posts the fee through the unified Payments register / General
-- Ledger (Dr Cash at Bank / Cr the fee's revenue account) — reconciling exactly
-- like permit and planning fees do.
--
-- Schema only; the type→fee mapping (which depends on seeded fee rows) lives in
-- the matching seed. Idempotent.
-- =============================================================================

-- Which adopted fee governs each certificate type (keyed by the CERTIFICATE_TYPE
-- lookup code, which is stable and council-editable).
CREATE TABLE IF NOT EXISTS property.certificate_type_fee (
  certificate_type_code citext PRIMARY KEY,
  fee_id                uuid REFERENCES property.fee(id) ON DELETE SET NULL
);

-- Each issued certificate records the fee it charged, the GL revenue account it
-- credited, and the Payments-register receipt + GL journal it posted, so the
-- charge is fully traceable and reversible on cancellation.
ALTER TABLE property.certificate
  ADD COLUMN IF NOT EXISTS fee_id                 uuid REFERENCES property.fee(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS gl_account_code        text,
  ADD COLUMN IF NOT EXISTS payment_transaction_id uuid,
  ADD COLUMN IF NOT EXISTS gl_journal_id          uuid,
  ADD COLUMN IF NOT EXISTS fee_waived             boolean NOT NULL DEFAULT false;
