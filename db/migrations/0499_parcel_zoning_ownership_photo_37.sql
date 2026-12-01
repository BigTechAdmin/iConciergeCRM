-- =============================================================================
-- 0499  CHANGES FOR CLAUDE VERSION 7 (build 37, 23 November 2026).
--
--  1. Each parcel has its own zoning. The property's zoning follows its parcels
--     (the zoning of its largest parcel), so rating and the screens that read the
--     property's zoning keep one answer.
--  2. A property attribute can belong to one parcel of the property.
--  3. Ownership can be held per parcel. An owner link with a parcel owns that
--     parcel; one without owns the whole property, as before. The property's
--     owners are every parcel's owners, each name once. On Norfolk Island, where
--     the council keeps the land titles register, a parcel can be linked to its
--     registered title, and the title's proprietors are the parcel's owners.
--  4. The last photo the AI was asked to read, and what happened, for the AI
--     settings screen.
-- Rates stay levied on the property, from the one valuation of all its parcels.
-- Idempotent. Nothing is deleted.
-- =============================================================================

-- ---- 1. Zoning per parcel --------------------------------------------------------
ALTER TABLE property.parcel ADD COLUMN IF NOT EXISTS zoning_id uuid REFERENCES meta.lookup_value(id);
CREATE INDEX IF NOT EXISTS idx_parcel_zoning ON property.parcel (zoning_id) WHERE zoning_id IS NOT NULL;

/* The property's zoning is its largest parcel's zoning (by land area, then the
   primary parcel, then the oldest). Only set when a parcel has a zoning, so a
   property whose parcels carry none keeps the zoning it was given. */
CREATE OR REPLACE FUNCTION property.sync_property_zoning(p_property_id uuid) RETURNS void LANGUAGE sql AS $$
  UPDATE property.property p SET classification_id = z.zoning_id
    FROM (SELECT pa.zoning_id
            FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id
           WHERE pp.property_id = p_property_id AND pa.status = 'active' AND pa.zoning_id IS NOT NULL
           ORDER BY pa.land_area DESC NULLS LAST, (pp.relationship = 'primary') DESC, pa.created_at
           LIMIT 1) z
   WHERE p.id = p_property_id AND p.classification_id IS DISTINCT FROM z.zoning_id;
$$;

CREATE OR REPLACE FUNCTION property.trg_parcel_zoning() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid uuid;
BEGIN
  FOR pid IN SELECT property_id FROM property.property_parcel WHERE parcel_id = NEW.id LOOP
    PERFORM property.sync_property_zoning(pid);
  END LOOP;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_parcel_zoning ON property.parcel;
CREATE TRIGGER trg_parcel_zoning AFTER INSERT OR UPDATE OF zoning_id, land_area, status ON property.parcel
  FOR EACH ROW EXECUTE FUNCTION property.trg_parcel_zoning();

CREATE OR REPLACE FUNCTION property.trg_link_zoning() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM property.sync_property_zoning(COALESCE(NEW.property_id, OLD.property_id));
  PERFORM property.refresh_owners(COALESCE(NEW.property_id, OLD.property_id));
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_link_zoning ON property.property_parcel;
CREATE TRIGGER trg_link_zoning AFTER INSERT OR DELETE ON property.property_parcel
  FOR EACH ROW EXECUTE FUNCTION property.trg_link_zoning();

/* Changing the zoning on the property itself: a property with one parcel passes
   it to that parcel; a property whose several parcels carry zoning keeps its
   largest parcel's zoning (the parcels are changed on Parcels and Titles). */
CREATE OR REPLACE FUNCTION property.trg_property_zoning() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n int; z uuid;
BEGIN
  IF NEW.classification_id IS NOT DISTINCT FROM OLD.classification_id THEN RETURN NEW; END IF;
  SELECT count(*) INTO n FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id AND pa.status = 'active' WHERE pp.property_id = NEW.id;
  IF n > 1 THEN
    SELECT pa.zoning_id INTO z FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id
     WHERE pp.property_id = NEW.id AND pa.status = 'active' AND pa.zoning_id IS NOT NULL
     ORDER BY pa.land_area DESC NULLS LAST, (pp.relationship = 'primary') DESC, pa.created_at LIMIT 1;
    IF z IS NOT NULL THEN NEW.classification_id := z; END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_property_zoning ON property.property;
CREATE TRIGGER trg_property_zoning BEFORE UPDATE OF classification_id ON property.property
  FOR EACH ROW EXECUTE FUNCTION property.trg_property_zoning();

-- A property of one parcel passes its new zoning to that parcel (after the update, so the two rows do not collide).
CREATE OR REPLACE FUNCTION property.trg_property_zoning_after() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.classification_id IS DISTINCT FROM OLD.classification_id
     AND (SELECT count(*) FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id AND pa.status = 'active' WHERE pp.property_id = NEW.id) = 1 THEN
    UPDATE property.parcel pa SET zoning_id = NEW.classification_id
      FROM property.property_parcel pp WHERE pp.parcel_id = pa.id AND pp.property_id = NEW.id AND pa.status = 'active'
       AND pa.zoning_id IS DISTINCT FROM NEW.classification_id;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_property_zoning_after ON property.property;
CREATE TRIGGER trg_property_zoning_after AFTER UPDATE OF classification_id ON property.property
  FOR EACH ROW EXECUTE FUNCTION property.trg_property_zoning_after();

-- A property with one parcel: the parcel takes the property's zoning, so nothing changes on screen.
UPDATE property.parcel pa SET zoning_id = p.classification_id
  FROM property.property_parcel pp JOIN property.property p ON p.id = pp.property_id
 WHERE pp.parcel_id = pa.id AND pa.zoning_id IS NULL AND p.classification_id IS NOT NULL
   AND (SELECT count(*) FROM property.property_parcel x WHERE x.property_id = pp.property_id) = 1;

-- ---- 2. Attributes per parcel ---------------------------------------------------------
ALTER TABLE property.property_attribute ADD COLUMN IF NOT EXISTS parcel_id uuid REFERENCES property.parcel(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_property_attribute_parcel ON property.property_attribute (parcel_id) WHERE parcel_id IS NOT NULL;

-- ---- 3. Ownership per parcel ---------------------------------------------------------
ALTER TABLE property.property_role ADD COLUMN IF NOT EXISTS parcel_id uuid REFERENCES property.parcel(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_property_role_parcel ON property.property_role (parcel_id) WHERE parcel_id IS NOT NULL;
ALTER TABLE property.parcel ADD COLUMN IF NOT EXISTS land_title_id uuid REFERENCES property.land_title(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_parcel_land_title ON property.parcel (land_title_id) WHERE land_title_id IS NOT NULL;

/* The property's owners: every current owner link (whole property or one
   parcel) and the current proprietors of a registered title linked to one of its
   parcels, each name once, in name order. */
CREATE OR REPLACE FUNCTION property.owner_names(p_property_id uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT string_agg(n, ' & ' ORDER BY lower(n)) FROM (
    SELECT DISTINCT ON (lower(btrim(n))) btrim(n) AS n FROM (
      SELECT c.full_name AS n
        FROM property.property_role r JOIN property.customer c ON c.id = r.customer_id
       WHERE r.property_id = p_property_id AND r.is_current AND r.role = 'owner'
      UNION ALL
      SELECT COALESCE(c.full_name, tp.name)
        FROM property.property_parcel pp
        JOIN property.parcel pa ON pa.id = pp.parcel_id AND pa.status = 'active'
        JOIN property.land_title lt ON lt.id = pa.land_title_id AND lt.status = 'current'
        JOIN property.land_title_proprietor tp ON tp.title_id = lt.id AND tp.ended_dealing_id IS NULL
        LEFT JOIN property.customer c ON c.id = tp.customer_id
       WHERE pp.property_id = p_property_id
    ) all_names WHERE n IS NOT NULL AND btrim(n) <> ''
    ORDER BY lower(btrim(n)), btrim(n)
  ) d;
$$;

CREATE OR REPLACE FUNCTION property.refresh_owners(p_property_id uuid)
RETURNS void LANGUAGE sql AS $$
  UPDATE property.property SET owners_display = property.owner_names(p_property_id)
   WHERE id = p_property_id AND owners_display IS DISTINCT FROM property.owner_names(p_property_id);
$$;

CREATE OR REPLACE FUNCTION property.refresh_owners_bulk(p_ids uuid[])
RETURNS void LANGUAGE sql AS $$
  UPDATE property.property p SET owners_display = d.names
    FROM (SELECT t.id, property.owner_names(t.id) AS names FROM unnest(p_ids) AS t(id)) d
   WHERE p.id = d.id AND p.owners_display IS DISTINCT FROM d.names;
$$;

-- A title's proprietors changing, or a parcel's title changing, refreshes the properties concerned.
CREATE OR REPLACE FUNCTION property.trg_title_owners() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid uuid; tid uuid;
BEGIN
  tid := COALESCE(NEW.title_id, OLD.title_id);
  FOR pid IN SELECT DISTINCT pp.property_id FROM property.parcel pa JOIN property.property_parcel pp ON pp.parcel_id = pa.id WHERE pa.land_title_id = tid LOOP
    PERFORM property.refresh_owners(pid);
  END LOOP;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_title_owners ON property.land_title_proprietor;
CREATE TRIGGER trg_title_owners AFTER INSERT OR UPDATE OR DELETE ON property.land_title_proprietor
  FOR EACH ROW EXECUTE FUNCTION property.trg_title_owners();

CREATE OR REPLACE FUNCTION property.trg_parcel_owners() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid uuid;
BEGIN
  FOR pid IN SELECT property_id FROM property.property_parcel WHERE parcel_id = NEW.id LOOP
    PERFORM property.refresh_owners(pid);
  END LOOP;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_parcel_owners ON property.parcel;
CREATE TRIGGER trg_parcel_owners AFTER UPDATE OF land_title_id, status ON property.parcel
  FOR EACH ROW EXECUTE FUNCTION property.trg_parcel_owners();

-- The owner names are now each written once.
DO $$ BEGIN PERFORM property.refresh_owners_bulk(ARRAY(SELECT id FROM property.property)); END $$;

-- ---- 4. The last photo read --------------------------------------------------------------
/* Its own one-row table rather than columns on the audited settings row: a
   photo read is not a change to the settings, and must not fill the audit trail. */
CREATE TABLE IF NOT EXISTS property.sr_ai_last_photo (
  id        integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  read_at   timestamptz NOT NULL DEFAULT now(),
  ok        boolean NOT NULL,
  detail    text,
  model     text,
  seconds   numeric(6,1),
  bytes     integer
);
