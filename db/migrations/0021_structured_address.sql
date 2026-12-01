-- =============================================================================
-- 0021_structured_address.sql
-- Structured (G-NAF style) property address components, matching the fields a
-- council's GIS supplies: building name, level, a unit range (prefix/number/
-- alpha to end prefix/number/alpha), a house-number range, street and block/lot.
-- A trigger composes formatted_address from the parts, so the grid + search
-- keep working. Plain string addresses (e.g. simple imports) are left untouched.
-- =============================================================================

ALTER TABLE property.property
  ADD COLUMN IF NOT EXISTS building_name     text,
  ADD COLUMN IF NOT EXISTS unit_prefix       text,
  ADD COLUMN IF NOT EXISTS unit_suffix       text,
  ADD COLUMN IF NOT EXISTS unit_end_prefix   text,
  ADD COLUMN IF NOT EXISTS unit_end_number   text,
  ADD COLUMN IF NOT EXISTS unit_end_suffix   text,
  ADD COLUMN IF NOT EXISTS house_prefix      text,
  ADD COLUMN IF NOT EXISTS house_end_prefix  text,
  ADD COLUMN IF NOT EXISTS house_end_suffix  text,
  ADD COLUMN IF NOT EXISTS block_number      text;

-- Fuller set of unit / level types (from the standard AU list).
INSERT INTO property.unit_type (code, name, abbreviation) VALUES
  ('APT','Apartment','Apt'), ('FACT','Factory','Fact'), ('OFFC','Office','Office'),
  ('TNHS','Townhouse','TH'), ('VLLA','Villa','Villa'), ('STDO','Studio','Studio'),
  ('ROOM','Room','Room'), ('KSK','Kiosk','Kiosk'), ('WARD','Ward','Ward'),
  ('WHSE','Warehouse','Whse'), ('SITE','Site','Site'), ('STLL','Stall','Stall'),
  ('SP','Space','Space'), ('BERT','Marine Berth','Berth')
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.level_type (code, name, abbreviation) VALUES
  ('LG','Lower Ground','LG'), ('UG','Upper Ground','UG'), ('M','Mezzanine','M'),
  ('RT','Rooftop','RT'), ('P','Podium','P'), ('SB','Sub-Basement','SB'), ('OD','Observation Deck','OD')
ON CONFLICT (code) DO NOTHING;

CREATE OR REPLACE FUNCTION property.maintain_property_address() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_street text; v_unit_abbr text; v_level_abbr text;
  v_unit text; v_house text; v_numstreet text; v_level text; v_parts text[];
BEGIN
  -- Only compose when structured components are present; otherwise keep the
  -- formatted_address as provided (plain-string imports, etc.).
  IF NEW.building_name IS NULL AND NEW.unit_number IS NULL AND NEW.level_number IS NULL
     AND NEW.house_number_from IS NULL AND NEW.house_number_to IS NULL
     AND NEW.block_number IS NULL AND NEW.street_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT full_name    INTO v_street    FROM property.street     WHERE id = NEW.street_id;
  SELECT abbreviation INTO v_unit_abbr FROM property.unit_type  WHERE id = NEW.unit_type_id;
  SELECT abbreviation INTO v_level_abbr FROM property.level_type WHERE id = NEW.level_type_id;

  IF COALESCE(NEW.unit_number,'') <> '' THEN
    v_unit := COALESCE(NEW.unit_prefix,'') || NEW.unit_number || COALESCE(NEW.unit_suffix,'');
    IF COALESCE(NEW.unit_end_number,'') <> '' THEN
      v_unit := v_unit || '-' || COALESCE(NEW.unit_end_prefix,'') || NEW.unit_end_number || COALESCE(NEW.unit_end_suffix,'');
    END IF;
  END IF;

  IF COALESCE(NEW.house_number_from,'') <> '' THEN
    v_house := COALESCE(NEW.house_prefix,'') || NEW.house_number_from || COALESCE(NEW.house_number_suffix,'');
    IF COALESCE(NEW.house_number_to,'') <> '' THEN
      v_house := v_house || '-' || COALESCE(NEW.house_end_prefix,'') || NEW.house_number_to || COALESCE(NEW.house_end_suffix,'');
    END IF;
  END IF;

  IF v_unit IS NOT NULL AND v_house IS NOT NULL THEN
    v_numstreet := v_unit || '/' || v_house;
  ELSIF v_house IS NOT NULL THEN
    v_numstreet := v_house;
  ELSIF v_unit IS NOT NULL THEN
    v_numstreet := COALESCE(v_unit_abbr || ' ', 'Unit ') || v_unit;
  ELSIF COALESCE(NEW.block_number,'') <> '' THEN
    v_numstreet := 'Lot ' || NEW.block_number;
  END IF;

  IF v_street IS NOT NULL THEN
    v_numstreet := COALESCE(v_numstreet || ' ', '') || v_street;
  END IF;

  IF COALESCE(NEW.level_number,'') <> '' THEN
    v_level := COALESCE(v_level_abbr || ' ', 'Level ') || NEW.level_number;
  END IF;

  v_parts := ARRAY[]::text[];
  IF COALESCE(NEW.building_name,'') <> '' THEN v_parts := array_append(v_parts, NEW.building_name); END IF;
  IF v_level IS NOT NULL THEN v_parts := array_append(v_parts, v_level); END IF;
  IF v_numstreet IS NOT NULL THEN v_parts := array_append(v_parts, v_numstreet); END IF;

  IF array_length(v_parts, 1) IS NULL THEN
    RETURN NEW;
  END IF;
  NEW.formatted_address := array_to_string(v_parts, ', ');
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS trg_property_address ON property.property;
CREATE TRIGGER trg_property_address BEFORE INSERT OR UPDATE ON property.property
  FOR EACH ROW EXECUTE FUNCTION property.maintain_property_address();

-- GIS integration point: where the council's GIS connects to supply addresses.
UPDATE platform.council
   SET settings = jsonb_set(settings, '{gis}',
     '{"enabled": false, "provider": "register", "url": "", "notes": "Addresses are held in the Streets/Suburbs register, populated from the council GIS via import/sync. Set provider/url to connect a live GIS address service."}'::jsonb, true)
 WHERE settings->'gis' IS NULL;
