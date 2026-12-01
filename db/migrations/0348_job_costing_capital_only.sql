-- =============================================================================
-- 0348  JOB COSTING FOR CAPITAL WORKS ONLY, AS A SETTING
--
-- Requirements list v0.1, Release 1, M05 WP03.01 (b): a council that keeps job
-- costing for capital projects, and books its day-to-day operating activity
-- straight to the general ledger, can say so, and LGERP then holds it to it.
--
-- A job type says whether its jobs are capital works. With the setting on, a
-- new job must be of a capital type, and no ledger line can carry an
-- operating job. Option (a), separate project codes distinct from operating
-- task codes, is the job types and their code lists (migration 0301).
-- =============================================================================
ALTER TABLE property.job_type ADD COLUMN IF NOT EXISTS is_capital boolean NOT NULL DEFAULT false;
ALTER TABLE property.job_settings ADD COLUMN IF NOT EXISTS capital_only boolean NOT NULL DEFAULT false;
