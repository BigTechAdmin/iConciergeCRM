-- Full iConcierge venue-booking flow: per-venue fee/insurance config + the extra
-- booking attributes captured across the Date/Duration, Time, Additional Details
-- and Payment Selection steps.

-- Per-venue configuration used by the Additional Details step.
ALTER TABLE property.venue
  ADD COLUMN IF NOT EXISTS min_public_liability numeric(14,2),   -- minimum public-liability cover to hire (NULL = none required)
  ADD COLUMN IF NOT EXISTS insurance_fee        numeric(12,2) NOT NULL DEFAULT 0,  -- added when the hirer's cover doesn't meet the minimum
  ADD COLUMN IF NOT EXISTS application_fee      numeric(12,2) NOT NULL DEFAULT 0;  -- one-off application fee, unless already paid

-- Extra attributes captured on the booking.
ALTER TABLE property.venue_booking
  ADD COLUMN IF NOT EXISTS duration_minutes     int,
  ADD COLUMN IF NOT EXISTS setup_time_allowed   boolean,
  ADD COLUMN IF NOT EXISTS special_event        boolean,
  ADD COLUMN IF NOT EXISTS application_fee_paid boolean,
  ADD COLUMN IF NOT EXISTS insurance_meets      boolean,
  ADD COLUMN IF NOT EXISTS insurance_doc        bytea,
  ADD COLUMN IF NOT EXISTS insurance_doc_name   text,
  ADD COLUMN IF NOT EXISTS insurance_doc_type   text,
  ADD COLUMN IF NOT EXISTS application_fee_amount numeric(12,2),
  ADD COLUMN IF NOT EXISTS insurance_fee_amount   numeric(12,2),
  ADD COLUMN IF NOT EXISTS payment_option       text,             -- 'now' | 'within_2h'
  ADD COLUMN IF NOT EXISTS pay_by               timestamptz;      -- for 'within_2h': confirm-by deadline

-- Sensible demo config so the flow shows fees end-to-end (admins can change these).
UPDATE property.venue
   SET application_fee = 30, insurance_fee = 55, min_public_liability = 20000000
 WHERE application_fee = 0 AND insurance_fee = 0 AND min_public_liability IS NULL
   AND is_bookable IS NOT FALSE;
