-- =============================================================================
-- 0122_waste_change_cutoff.sql
--   How late a waste booking can still be changed or cancelled. Expressed as
--   hours before the START of the collection day:
--     0  = up until the night before (the default — changes close when the
--          collection day begins)
--     24 = must change by the day before, and so on.
--   Councils run this differently, so it's configurable.
-- =============================================================================
ALTER TABLE property.waste_settings
  ADD COLUMN IF NOT EXISTS change_cutoff_hours int NOT NULL DEFAULT 0;
