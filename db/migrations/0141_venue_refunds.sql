-- =============================================================================
-- 0141_venue_refunds.sql — money-out: cancellation fee policy + refund tracking.
--
-- Adds a council-configurable cancellation fee (a % of the hire fee retained
-- when a paid booking is cancelled with a refund), and a place to record the
-- reason on a refund. Refund transactions themselves live in the existing
-- property.payment_transaction register (action='refund'); this migration just
-- adds the venue-side policy setting.
-- =============================================================================

ALTER TABLE property.venue_settings
  ADD COLUMN IF NOT EXISTS cancellation_fee_pct numeric NOT NULL DEFAULT 0;   -- % of hire fee retained on a cancellation refund
