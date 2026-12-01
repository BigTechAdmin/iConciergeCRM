/* =============================================================================
 * 0404 LABOUR COSTED TO THE JOB WHEN THE TIMESHEET IS APPROVED (WP08.19)
 *
 * The labour on-cost percentage was applied when somebody pressed "cost this
 * timesheet to its jobs". It is now applied in the background, the moment a
 * timesheet with job-coded hours is approved, so nobody has to remember to.
 * A council that would rather cost by hand can switch it off.
 * ========================================================================== */
ALTER TABLE property.job_settings ADD COLUMN IF NOT EXISTS cost_labour_on_approval boolean NOT NULL DEFAULT true;
