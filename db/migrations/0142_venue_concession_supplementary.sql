-- =============================================================================
-- 0142_venue_concession_supplementary.sql
--
-- Two staff-side money features:
--  1. Concessions / manual price override on a booking's discretionary charges
--     (hire + supervision). A percentage concession (e.g. pensioner/community) or
--     a manual override total, with a reason. The computed dollar discount is
--     stored so registers and totals are correct.
--  2. Supplementary invoice — when a *paid* booking is amended to a higher price,
--     the extra is raised as its own AR invoice (linked here) so it can be
--     collected, instead of blocking the edit.
-- =============================================================================

ALTER TABLE property.venue_booking
  ADD COLUMN IF NOT EXISTS concession_pct   numeric,                    -- % off hire + supervision
  ADD COLUMN IF NOT EXISTS fee_override      numeric,                   -- manual hire+supervision total (overrides the computed one)
  ADD COLUMN IF NOT EXISTS discount_amount   numeric NOT NULL DEFAULT 0,-- computed $ concession/override applied
  ADD COLUMN IF NOT EXISTS discount_reason   text,
  ADD COLUMN IF NOT EXISTS extra_invoice_id  uuid REFERENCES property.ar_invoice(id) ON DELETE SET NULL;  -- supplementary (amendment) invoice
