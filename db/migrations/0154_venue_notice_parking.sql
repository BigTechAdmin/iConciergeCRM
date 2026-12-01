-- =============================================================================
-- 0154_venue_notice_parking.sql
--   • min_notice_days — the minimum lead time (in days) a booking must be made
--     ahead of the event for a given venue. iConcierge captures "No of Days
--     Notice Required" as a number on the venue; LGERP captures it AND enforces
--     it at booking time (staff may waive it with a logged reason; the resident
--     portal cannot). 0 = no minimum.
--   • parking_notes — free-text parking detail (spaces, overflow, permits…),
--     mirroring the recorded "Parking:" text field rather than a yes/no amenity.
-- Idempotent.
-- =============================================================================

ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS min_notice_days int NOT NULL DEFAULT 0;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS parking_notes   text;
