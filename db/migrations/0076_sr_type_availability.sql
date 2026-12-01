-- =============================================================================
-- 0076_sr_type_availability.sql  —  Service Requests: request-type availability.
--
-- Two capabilities on the request catalogue:
--   * is_public       — whether the type is offered to the public / mobile app
--                       (for the customer-facing self-service surface being built).
--   * available_from  — the date a type becomes usable (schedule a type to go
--                       live). Paired with the existing expiry_date this gives a
--                       full validity window; is_active remains the manual switch.
-- (expiry_date and is_active already exist on property.sr_request_type.)
-- Idempotent.
-- =============================================================================

ALTER TABLE property.sr_request_type
  ADD COLUMN IF NOT EXISTS is_public      boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS available_from date;

CREATE INDEX IF NOT EXISTS idx_sr_type_public ON property.sr_request_type (is_public) WHERE is_public;
