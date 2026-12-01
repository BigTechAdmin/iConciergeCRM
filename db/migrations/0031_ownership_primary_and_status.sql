-- =============================================================================
-- 0031_ownership_primary_and_status.sql
-- Small completeness additions ahead of the Rates module:
--   • a "primary owner" flag on the ownership link
--   • a "cancelled" property status (alongside active/inactive/proposed/historical)
-- =============================================================================

ALTER TABLE property.property_role ADD COLUMN IF NOT EXISTS is_primary boolean NOT NULL DEFAULT false;

-- At most one primary owner per property (partial unique index).
CREATE UNIQUE INDEX IF NOT EXISTS uq_property_primary_owner
  ON property.property_role (property_id) WHERE is_primary;

ALTER TABLE property.property DROP CONSTRAINT IF EXISTS property_status_check;
ALTER TABLE property.property ADD CONSTRAINT property_status_check
  CHECK (status IN ('active','inactive','proposed','historical','cancelled'));
