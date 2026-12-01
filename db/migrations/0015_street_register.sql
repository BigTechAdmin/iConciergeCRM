-- =============================================================================
-- 0015_street_register.sql
-- Denormalised display columns on street so the Streets register grid (which
-- reuses the generic single-table grid engine) can show type/suburb/postcode/
-- full name. Maintained by a trigger. (Metadata for the registers is added in
-- seed 0005 so it runs on both fresh and existing installs.)
-- =============================================================================

ALTER TABLE property.street
    ADD COLUMN IF NOT EXISTS street_type_name text,
    ADD COLUMN IF NOT EXISTS suburb_name text,
    ADD COLUMN IF NOT EXISTS postcode text,
    ADD COLUMN IF NOT EXISTS full_name text;

CREATE OR REPLACE FUNCTION property.maintain_street_display() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st_abbr text; su_name text; su_pc text;
BEGIN
  SELECT abbreviation INTO st_abbr FROM property.street_type WHERE id = NEW.street_type_id;
  SELECT name, postcode INTO su_name, su_pc FROM property.suburb WHERE id = NEW.suburb_id;
  NEW.street_type_name := st_abbr;
  NEW.suburb_name := su_name;
  NEW.postcode := su_pc;
  NEW.full_name := btrim(concat_ws(' ', NEW.name, st_abbr)) || CASE WHEN su_name IS NOT NULL THEN ', ' || su_name ELSE '' END;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS trg_street_display ON property.street;
CREATE TRIGGER trg_street_display BEFORE INSERT OR UPDATE ON property.street
    FOR EACH ROW EXECUTE FUNCTION property.maintain_street_display();

-- backfill existing streets (fires the trigger)
UPDATE property.street SET updated_at = now();

CREATE INDEX IF NOT EXISTS idx_street_fullname_trgm ON property.street USING gin (full_name gin_trgm_ops);
