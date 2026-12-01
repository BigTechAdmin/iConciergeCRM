-- =============================================================================
-- 0509  Customer app testing, 26 November 2026 (build 47).
--
--   Venue search  the "no filter" option in the venue, event and facility type
--                 lists reads "Select all" rather than "Show all".
--   Duplicates    a request linked to an existing one by its reporter records
--                 when, so staff see how many people reported it and everyone
--                 linked is told when it is closed.
--   Invoices      a resident pays one invoice on its own.
--
-- Add-only. UPDATE only to rename a lookup value.
-- =============================================================================
UPDATE property.venue_type SET name = 'Select all' WHERE name = 'Show all';
UPDATE property.venue_event_type SET name = 'Select all' WHERE name = 'Show all';
UPDATE property.venue_facility_type SET name = 'Select all' WHERE name = 'Show all';
