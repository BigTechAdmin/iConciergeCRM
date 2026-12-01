-- =============================================================================
-- 0155_venue_type_details.sql
--   iConcierge's Facility Types and Event Types carry more than a name:
--     • Facility Type → a Description.
--     • Event Type    → a Description and a Sports Season (Summer/Winter/…),
--       which councils use to organise seasonal sportsground hire.
--   Add those fields (description on all three lookups for consistency; season
--   on event types). Idempotent.
-- =============================================================================

ALTER TABLE property.venue_facility_type ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE property.venue_event_type    ADD COLUMN IF NOT EXISTS description   text;
ALTER TABLE property.venue_event_type    ADD COLUMN IF NOT EXISTS sports_season text;
ALTER TABLE property.venue_type           ADD COLUMN IF NOT EXISTS description  text;
