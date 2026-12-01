-- =============================================================================
-- 0337  WHICH MOMENT A NON-PRODUCTION COPY WAS TAKEN AT
--
-- Requirements list v0.1, M03: WP18.02. A council refreshes its test and
-- training environments from production at the points in the year it needs
-- to rehearse: after year end, after the rate strike, after a revaluation is
-- loaded, or simply when one is needed. The refresh records which, so the
-- banner on the copy can say what the copy is a copy OF, and so a trainer
-- knows the training room is holding last year's close and not this year's.
--
-- The refresh scripts (Refresh-Test.bat, Refresh-Training.bat) write it.
-- =============================================================================

ALTER TABLE platform.environment_refresh ADD COLUMN IF NOT EXISTS refresh_point text;
ALTER TABLE platform.environment_refresh DROP CONSTRAINT IF EXISTS environment_refresh_point_chk;
ALTER TABLE platform.environment_refresh ADD CONSTRAINT environment_refresh_point_chk
  CHECK (refresh_point IS NULL OR refresh_point IN ('year_end', 'rate_strike', 'revaluation', 'as_needed'));
