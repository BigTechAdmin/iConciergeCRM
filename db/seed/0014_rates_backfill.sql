-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0014_rates_backfill.sql
-- Every rateable property should have a rate assessment. This backfills an
-- assessment for any property that doesn't have one yet, and installs a trigger
-- so every NEW property automatically gets one too. (The sample assessments in
-- 0013 keep their categories/values/history; this only fills the gaps.)
-- =============================================================================

INSERT INTO property.rate_assessment (assessment_number, property_id, ratepayer_customer_id, status, effective_date, balance)
SELECT meta.next_sequence_value('RATE_ASSESSMENT_NUMBER'), p.id,
       (SELECT r.customer_id FROM property.property_role r
         WHERE r.property_id=p.id AND r.role='owner' AND r.is_current ORDER BY r.is_primary DESC LIMIT 1),
       'active', current_date, 0
  FROM property.property p
 WHERE NOT EXISTS (SELECT 1 FROM property.rate_assessment ra WHERE ra.property_id=p.id);

-- Auto-create an assessment whenever a property is added.
CREATE OR REPLACE FUNCTION property.trg_property_assessment() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM property.rate_assessment WHERE property_id = NEW.id) THEN
    INSERT INTO property.rate_assessment (assessment_number, property_id, status, effective_date, balance)
    VALUES (meta.next_sequence_value('RATE_ASSESSMENT_NUMBER'), NEW.id, 'active', current_date, 0);
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_property_assessment ON property.property;
CREATE TRIGGER trg_property_assessment AFTER INSERT ON property.property
  FOR EACH ROW EXECUTE FUNCTION property.trg_property_assessment();
-- @demo-end
