/* =============================================================================
 * 0424 THE CONDITION AN ASSET IS LEFT IN, FROM THE WORK ORDER (WP10.25)
 *
 * A work order completed on an asset changed its condition and nobody told the
 * asset register. Completing a work order can now record the condition the
 * asset was left in (and, if assessed, its remaining life and the cost still
 * to bring it to satisfactory); that becomes a condition assessment on the
 * asset, dated the day the work was finished, and rolls onto the asset like
 * any other assessment.
 * ========================================================================== */
ALTER TABLE property.asset_work_order ADD COLUMN IF NOT EXISTS condition_after int CHECK (condition_after IS NULL OR condition_after BETWEEN 1 AND 5);
ALTER TABLE property.asset_work_order ADD COLUMN IF NOT EXISTS assessment_id uuid REFERENCES property.asset_condition_assessment(id) ON DELETE SET NULL;
