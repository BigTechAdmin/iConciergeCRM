-- Recurring bookings the iConcierge way: a series shares ONE reference number
-- (the first occurrence's), each occurrence is numbered, and the one-off fees
-- (bond, application, public-liability insurance) are charged only on the first
-- occurrence — the rest are hire + supervision only.
ALTER TABLE property.venue_booking
  ADD COLUMN IF NOT EXISTS series_seq      int,          -- occurrence number within the series (1..N)
  ADD COLUMN IF NOT EXISTS series_number   text,         -- shared reference number shown for the whole series
  ADD COLUMN IF NOT EXISTS exclude_one_off boolean NOT NULL DEFAULT false;  -- true = no bond/application/insurance (a later occurrence)
