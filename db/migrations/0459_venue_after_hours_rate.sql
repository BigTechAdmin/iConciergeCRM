-- 0459_venue_after_hours_rate.sql
-- Idempotent. Adds one column; no row is changed or removed.
--
-- =============================================================================
-- AN AFTER-HOURS RATE ON THE VENUE ITSELF (crm-2026-11-06a)
--
-- 0458 let a venue name its business hours and after hours, but the split into
-- "Business Hours" and "After Hours" fee lines only happened when the booking
-- used a hirer category (fee tier) with an after-hours rate. A booking on the
-- venue's own default rate, which is most of them, still came out as one
-- "Venue Hire Fee" line, so a 16:00 to 18:30 booking never showed its hour of
-- business time and its hour and a half of after-hours time.
--
-- A booking on the venue's default rate is now split whenever the venue names
-- its bands, and this column gives the venue an after-hours rate of its own.
-- Left blank, after-hours time is charged at the venue's hourly rate, so no
-- existing booking or quote changes in amount; it only gains its quantities.
-- =============================================================================

ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS after_hours_rate numeric(12,2);

ALTER TABLE property.venue DROP CONSTRAINT IF EXISTS venue_after_hours_rate_chk;
ALTER TABLE property.venue
  ADD CONSTRAINT venue_after_hours_rate_chk CHECK (after_hours_rate IS NULL OR after_hours_rate >= 0);

COMMENT ON COLUMN property.venue.after_hours_rate IS 'Hourly rate for after-hours time on the venue default rate. Blank = the hourly rate.';
