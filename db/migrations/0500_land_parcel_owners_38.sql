-- Build 38 (Changes for Claude version 8): ownership belongs to land parcels.
--
-- A land parcel can be created on its own, its owners recorded against it, and
-- a property made later from one parcel or several. An owner of a parcel that
-- is not yet part of a property is an owner link with a parcel and no property;
-- the moment the parcel joins a property the link takes that property, so every
-- screen and notice that already reads owners by property keeps working.

ALTER TABLE property.property_role ALTER COLUMN property_id DROP NOT NULL;
ALTER TABLE property.property_role DROP CONSTRAINT IF EXISTS ck_property_role_parcel_owner;
ALTER TABLE property.property_role ADD CONSTRAINT ck_property_role_parcel_owner
  CHECK (property_id IS NOT NULL OR (role = 'owner' AND (parcel_id IS NOT NULL OR NOT is_current)));
-- (An ended owner of a parcel that is later deleted keeps its history with no parcel; a parcel with a
-- current owner and no property cannot be deleted: the parcel delete says so and offers retiring it.)

-- A parcel joining a property brings its owners with it.
CREATE OR REPLACE FUNCTION property.trg_link_adopt_owners() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE property.property_role SET property_id = NEW.property_id
   WHERE parcel_id = NEW.parcel_id AND property_id IS NULL;
  -- A property that has just been given its one parcel: its owners own that parcel.
  IF (SELECT count(*) FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id AND pa.status = 'active'
       WHERE pp.property_id = NEW.property_id) = 1 THEN
    UPDATE property.property_role SET parcel_id = NEW.parcel_id
     WHERE property_id = NEW.property_id AND role = 'owner' AND parcel_id IS NULL;
  END IF;
  RETURN NULL;
END $$;

-- An owner recorded on a property of one parcel, by any route (the property screens, a load, a
-- data fix), is that parcel's owner.
CREATE OR REPLACE FUNCTION property.trg_role_one_parcel() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE only_parcel uuid;
BEGIN
  IF NEW.role = 'owner' AND NEW.parcel_id IS NULL AND NEW.property_id IS NOT NULL THEN
    SELECT CASE WHEN count(*) = 1 THEN min(pp.parcel_id::text)::uuid END INTO only_parcel
      FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id AND pa.status = 'active'
     WHERE pp.property_id = NEW.property_id;
    IF only_parcel IS NOT NULL THEN NEW.parcel_id := only_parcel; END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_role_one_parcel ON property.property_role;
CREATE TRIGGER trg_role_one_parcel BEFORE INSERT ON property.property_role
  FOR EACH ROW EXECUTE FUNCTION property.trg_role_one_parcel();
DROP TRIGGER IF EXISTS trg_link_adopt_owners ON property.property_parcel;
CREATE TRIGGER trg_link_adopt_owners AFTER INSERT ON property.property_parcel
  FOR EACH ROW EXECUTE FUNCTION property.trg_link_adopt_owners();

-- The owners of one parcel: its own owner links, owners of the whole property it
-- is part of, and the registered proprietors of its land title, each name once.
CREATE OR REPLACE FUNCTION property.parcel_owner_names(p_parcel_id uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT string_agg(n, ' & ' ORDER BY lower(n)) FROM (
    SELECT DISTINCT ON (lower(btrim(n))) btrim(n) AS n FROM (
      SELECT c.full_name AS n
        FROM property.property_role r JOIN property.customer c ON c.id = r.customer_id
       WHERE r.is_current AND r.role = 'owner'
         AND (r.parcel_id = p_parcel_id
              OR (r.parcel_id IS NULL AND r.property_id IN (SELECT pp.property_id FROM property.property_parcel pp WHERE pp.parcel_id = p_parcel_id)))
      UNION ALL
      SELECT COALESCE(c.full_name, tp.name)
        FROM property.parcel pa
        JOIN property.land_title lt ON lt.id = pa.land_title_id AND lt.status = 'current'
        JOIN property.land_title_proprietor tp ON tp.title_id = lt.id AND tp.ended_dealing_id IS NULL
        LEFT JOIN property.customer c ON c.id = tp.customer_id
       WHERE pa.id = p_parcel_id
    ) all_names WHERE n IS NOT NULL AND btrim(n) <> ''
    ORDER BY lower(btrim(n)), btrim(n)
  ) d;
$$;

-- A property of one parcel: its owners are that parcel's owners.
UPDATE property.property_role r SET parcel_id = one.parcel_id
  FROM (SELECT pp.property_id, min(pp.parcel_id::text)::uuid AS parcel_id
          FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id AND pa.status = 'active'
         GROUP BY pp.property_id HAVING count(*) = 1) one
 WHERE r.property_id = one.property_id AND r.role = 'owner' AND r.parcel_id IS NULL;

-- The Properties register calls the column what it is: the owners' names.
UPDATE meta.field_definition f SET form_label = 'Owners Name', query_label = 'Owners Name'
  FROM meta.entity_definition e
 WHERE e.id = f.entity_id AND e.code = 'property' AND f.code = 'owners_display' AND f.form_label = 'Owners';
