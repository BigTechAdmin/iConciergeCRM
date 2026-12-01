-- Recurring venue bookings.
--
-- A repeating booking is materialised as ordinary venue_booking rows that share a
-- series_id, so every occurrence is a real, independently manageable booking
-- (each can be confirmed, paid, modified or cancelled on its own) while still
-- being grouped as a series. NULL series_id = a one-off booking.
ALTER TABLE property.venue_booking
  ADD COLUMN IF NOT EXISTS series_id uuid;

CREATE INDEX IF NOT EXISTS venue_booking_series_idx ON property.venue_booking (series_id);
