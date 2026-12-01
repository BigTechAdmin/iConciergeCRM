-- =============================================================================
-- 0498  CHANGES FOR CLAUDE VERSION 6 (build 36, 23 November 2026).
--
--  1. One collection zone, not two. The property form's "Collection Zone" and
--     "Bin Collection Day" were free-text lookups with nothing behind them,
--     beside the real kerbside model (waste_zone, service types with a day and
--     frequency for each bin, and the per-property assignment). The form now
--     uses the real model, so the two old fields are hidden. Their values are
--     kept, and the resident app still shows them where a council has no zones.
--  2. Scheduled kerbside clean-up dates for each property, with the number of
--     clean-ups a year set in Annual Parameters (up to 12, four by default).
--  3. One resident parking area, not two. The property's Resident Parking Area
--     now offers the parking module's own areas, and an area set on a property
--     is honoured when a permit is applied for (see ParkingService).
-- Idempotent. Nothing is deleted.
-- =============================================================================

-- ---- 1. The old free-text fields are hidden on the property form ---------------------
UPDATE meta.field_definition f SET is_visible = false, updated_at = now()
  FROM meta.entity_definition e
 WHERE f.entity_id = e.id AND e.code = 'property'
   AND f.code IN ('collection_zone', 'bin_collection_day') AND f.is_visible;

-- ---- 2. Scheduled clean-up dates -------------------------------------------------------
ALTER TABLE property.waste_year_config ADD COLUMN IF NOT EXISTS cleanups_per_year integer NOT NULL DEFAULT 4;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'waste_year_config_cleanups_chk') THEN
    ALTER TABLE property.waste_year_config ADD CONSTRAINT waste_year_config_cleanups_chk CHECK (cleanups_per_year BETWEEN 1 AND 12);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS property.waste_cleanup_date (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id   uuid NOT NULL REFERENCES property.property(id) ON DELETE CASCADE,
  cleanup_date  date NOT NULL,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_waste_cleanup_date UNIQUE (property_id, cleanup_date)
);
CREATE INDEX IF NOT EXISTS idx_waste_cleanup_date_date ON property.waste_cleanup_date (cleanup_date);

DROP TRIGGER IF EXISTS trg_audit_waste_cleanup_date ON property.waste_cleanup_date;
CREATE TRIGGER trg_audit_waste_cleanup_date AFTER INSERT OR UPDATE OR DELETE ON property.waste_cleanup_date
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---- 3. Resident parking areas come from the parking module -----------------------------
/* The lookup the property form reads is kept in step with property.parking_area,
   so there is one list of areas. An area added, renamed or switched off in
   Parking is the same on the property form. */
CREATE OR REPLACE FUNCTION property.trg_parking_area_lookup() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sid uuid;
BEGIN
  SELECT id INTO sid FROM meta.lookup_set WHERE code = 'RESIDENT_PARKING_AREA';
  IF sid IS NULL THEN RETURN NEW; END IF;
  INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order, is_active)
  VALUES (sid, NEW.code, NEW.name, COALESCE(NEW.seq, 100), NEW.is_active)
  ON CONFLICT (lookup_set_id, code) DO UPDATE
     SET label = EXCLUDED.label, sort_order = EXCLUDED.sort_order, is_active = EXCLUDED.is_active, updated_at = now();
  -- Once a council has parking areas, they are the list: anything else is no longer offered.
  UPDATE meta.lookup_value v SET is_active = false, updated_at = now()
   WHERE v.lookup_set_id = sid AND v.is_active
     AND NOT EXISTS (SELECT 1 FROM property.parking_area a WHERE a.code = v.code);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_parking_area_lookup ON property.parking_area;
CREATE TRIGGER trg_parking_area_lookup AFTER INSERT OR UPDATE OF code, name, seq, is_active ON property.parking_area
  FOR EACH ROW EXECUTE FUNCTION property.trg_parking_area_lookup();

DO $$
DECLARE sid uuid;
BEGIN
  SELECT id INTO sid FROM meta.lookup_set WHERE code = 'RESIDENT_PARKING_AREA';
  IF sid IS NULL OR NOT EXISTS (SELECT 1 FROM property.parking_area) THEN RETURN; END IF;
  INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order, is_active)
  SELECT sid, a.code, a.name, COALESCE(a.seq, 100), a.is_active FROM property.parking_area a
  ON CONFLICT (lookup_set_id, code) DO UPDATE SET label = EXCLUDED.label, is_active = EXCLUDED.is_active, updated_at = now();
  -- A value that is not a parking area is no longer offered (properties that hold it keep it).
  UPDATE meta.lookup_value v SET is_active = false, updated_at = now()
   WHERE v.lookup_set_id = sid AND v.is_active
     AND NOT EXISTS (SELECT 1 FROM property.parking_area a WHERE a.code = v.code);
END $$;
