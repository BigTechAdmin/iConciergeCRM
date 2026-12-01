-- 0458_venue_hours_bands_and_durations.sql
-- Idempotent. Adds columns only; no row is changed or removed.
--
-- =============================================================================
-- A VENUE'S OWN BUSINESS HOURS, AFTER HOURS AND BOOKING STEPS (crm-2026-11-05d)
--
-- 1. Business hours and after hours were one council-wide setting (8 to 18),
--    so a hall hired at a business rate until 17:00 and an after-hours rate
--    until 22:00 could not say so. Each venue can now name both bands. A
--    booking that crosses from one into the other is charged a quantity of
--    hours in each, at each band's rate. Left blank, a venue keeps using the
--    council's own business hours, exactly as before.
--
-- 2. The duration a resident or an officer can choose came in 30-minute steps
--    from 30 minutes up, whatever the venue. A venue can now set the step
--    (15, 30 or 60 minutes, say); the minimum is the existing min_hours.
--    Start times are offered on the same step.
--
-- 3. Which kinds of event a venue takes. A resident searching for a venue for
--    Rugby was offered meeting rooms and halls, because the search filtered on
--    a list venues never had. A venue can now list the event types it takes;
--    a venue with none listed is offered for every event, as before.
-- =============================================================================

ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS business_hours_from time;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS business_hours_to   time;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS after_hours_from    time;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS after_hours_to      time;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS duration_step_minutes int;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS event_types jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE property.venue DROP CONSTRAINT IF EXISTS venue_duration_step_chk;
ALTER TABLE property.venue
  ADD CONSTRAINT venue_duration_step_chk CHECK (duration_step_minutes IS NULL OR duration_step_minutes BETWEEN 5 AND 240);

COMMENT ON COLUMN property.venue.business_hours_from IS 'Start of this venue''s business-hours band (weekdays). Blank = the council setting.';
COMMENT ON COLUMN property.venue.after_hours_from IS 'Start of this venue''s after-hours band. Time outside both bands is charged as after hours.';
COMMENT ON COLUMN property.venue.duration_step_minutes IS 'Durations and start times are offered in steps of this many minutes (default 30).';
