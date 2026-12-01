-- =============================================================================
-- 0462_venue_hours_by_day.sql: BUSINESS HOURS AND AFTER HOURS THAT DIFFER BY DAY.
--
-- 0458 gave a venue one business-hours band (weekdays) and one after-hours band.
-- A council's hall is often open later on a Thursday, has business hours on a
-- Saturday morning, or has no business hours on a Sunday at all, and the hire fee
-- has to follow what that day actually is.
--
-- One jsonb object keyed by day of the week, 0 for Sunday to 6 for Saturday:
--   {"4": {"from": "08:00", "to": "20:00", "afterFrom": "20:00", "afterTo": "23:00"},
--    "0": {"none": true}}
-- A day with an entry uses it ("none" means the whole day is after hours); a day
-- with no entry keeps the venue's default band (or the council's), so nothing a
-- council has set already changes. Additive and idempotent.
-- =============================================================================
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS business_hours_by_day jsonb NOT NULL DEFAULT '{}'::jsonb;
COMMENT ON COLUMN property.venue.business_hours_by_day IS
  'Business and after hours for particular days of the week, keyed 0 (Sunday) to 6 (Saturday). A day not listed uses business_hours_from/to on weekdays; {"none": true} makes the whole day after hours.';
