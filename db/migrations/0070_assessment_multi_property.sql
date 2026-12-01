-- =============================================================================
-- 0070_assessment_multi_property.sql  —  one rate assessment ↔ many properties.
--
-- A NSW rate assessment (a "holding") can consolidate several properties/parcels
-- under one rate account. Until now `rate_assessment.property_id` held a single
-- property. This adds a junction so an assessment can carry many properties,
-- while KEEPING `rate_assessment.property_id` as the PRIMARY property pointer so
-- every existing query, levy path, notice and GL posting keeps working
-- unchanged. A trigger keeps the junction's primary row in lock-step with
-- `property_id`, so assessments created by ANY path (the property trigger, the
-- levy, imports, the migration loader, subdivision) are linked automatically.
--
-- Owners are NOT duplicated here — each property keeps its own `property_role`
-- owners; the service aggregates owners across all linked properties for the
-- assessment view (all owners shown, one nominated ratepayer kept for the notice).
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.rate_assessment_property (
  assessment_id uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  property_id   uuid NOT NULL REFERENCES property.property(id) ON DELETE CASCADE,
  is_primary    boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (assessment_id, property_id)
);
CREATE INDEX IF NOT EXISTS idx_ra_property_assessment ON property.rate_assessment_property (assessment_id);
CREATE INDEX IF NOT EXISTS idx_ra_property_property   ON property.rate_assessment_property (property_id);
-- at most one primary property per assessment
CREATE UNIQUE INDEX IF NOT EXISTS uq_ra_property_primary
  ON property.rate_assessment_property (assessment_id) WHERE is_primary;

-- Backfill: every assessment with a property becomes its primary link.
INSERT INTO property.rate_assessment_property (assessment_id, property_id, is_primary)
SELECT ra.id, ra.property_id, true
  FROM property.rate_assessment ra
 WHERE ra.property_id IS NOT NULL
ON CONFLICT (assessment_id, property_id) DO UPDATE SET is_primary = true;

-- Keep the junction's primary row in sync with rate_assessment.property_id.
CREATE OR REPLACE FUNCTION property.trg_assessment_primary_link() RETURNS trigger AS $$
BEGIN
  IF NEW.property_id IS NOT NULL THEN
    -- demote any other primary, then upsert this property as the primary link
    UPDATE property.rate_assessment_property
       SET is_primary = false
     WHERE assessment_id = NEW.id AND property_id <> NEW.property_id AND is_primary;
    INSERT INTO property.rate_assessment_property (assessment_id, property_id, is_primary)
    VALUES (NEW.id, NEW.property_id, true)
    ON CONFLICT (assessment_id, property_id) DO UPDATE SET is_primary = true;
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_assessment_primary_link ON property.rate_assessment;
CREATE TRIGGER trg_assessment_primary_link
  AFTER INSERT OR UPDATE OF property_id ON property.rate_assessment
  FOR EACH ROW EXECUTE FUNCTION property.trg_assessment_primary_link();
