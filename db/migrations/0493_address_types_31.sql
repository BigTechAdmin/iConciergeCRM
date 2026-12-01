-- =============================================================================
-- 0493  STREET, LEVEL AND UNIT TYPES THE COUNCIL DEFINES (build 31,
-- 21 November 2026).
--
-- The three lists were six street types, three level types and three unit
-- types, seeded once, with no screen to change them. A council could not add
-- "Esplanade" or a type of its own, and address matching (property.address_key)
-- spelt out a fixed set of abbreviations in its own code, so a type the council
-- added would never be matched when a resident typed its abbreviation.
--
-- WHAT THIS DOES
--   1. Each list gains `aliases` (other spellings residents type, such as "av"
--      for Avenue), who changed it and when, and an audit trigger, so every
--      change is logged against the officer who made it.
--   2. Each council (each tenant database) gets the defaults: the six street
--      types it had, plus 24 more, and the common level and unit types. A type
--      the council already has, by code, is left exactly as it is. A new
--      council is migrated the same way, so it starts from these defaults and
--      adds its own on the screen, with no migration for each one.
--   3. property.address_key reads the abbreviations, codes and aliases from the
--      street type list instead of a fixed set. Every abbreviation the old
--      function spelt out is a default here (ln, av, cr and bvd as aliases), so
--      every address that matched before still matches.
--
-- Types are never deleted: a type in use by a street or a property is
-- deactivated instead, so existing records keep their type.
-- =============================================================================

-- ---- 1. The columns, the logging --------------------------------------------
ALTER TABLE property.street_type
  ADD COLUMN IF NOT EXISTS aliases    text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS created_by uuid,
  ADD COLUMN IF NOT EXISTS updated_by uuid;
ALTER TABLE property.level_type
  ADD COLUMN IF NOT EXISTS aliases    text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS created_by uuid,
  ADD COLUMN IF NOT EXISTS updated_by uuid;
ALTER TABLE property.unit_type
  ADD COLUMN IF NOT EXISTS aliases    text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS created_by uuid,
  ADD COLUMN IF NOT EXISTS updated_by uuid;

DROP TRIGGER IF EXISTS trg_audit_street_type ON property.street_type;
CREATE TRIGGER trg_audit_street_type AFTER INSERT OR UPDATE OR DELETE ON property.street_type FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_level_type ON property.level_type;
CREATE TRIGGER trg_audit_level_type AFTER INSERT OR UPDATE OR DELETE ON property.level_type FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_unit_type ON property.unit_type;
CREATE TRIGGER trg_audit_unit_type AFTER INSERT OR UPDATE OR DELETE ON property.unit_type FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---- 2. The defaults ----------------------------------------------------------
-- (Migration 0021 already added the fuller standard set of unit and level
-- types to every council; the lines below hold the same codes, so they add
-- nothing twice.)
INSERT INTO property.street_type (code, name, abbreviation) VALUES
  ('ST','Street','St'), ('RD','Road','Rd'), ('AVE','Avenue','Ave'), ('LANE','Lane','Lane'), ('PL','Place','Pl'), ('CRES','Crescent','Cres'),
  ('DR','Drive','Dr'), ('CCT','Circuit','Cct'), ('BLVD','Boulevard','Blvd'), ('CT','Court','Ct'), ('CL','Close','Cl'), ('PDE','Parade','Pde'),
  ('HWY','Highway','Hwy'), ('TCE','Terrace','Tce'), ('WAY','Way','Way'), ('TRK','Track','Trk'), ('WALK','Walk','Walk'), ('ESP','Esplanade','Esp'),
  ('GR','Grove','Gr'), ('RISE','Rise','Rise'), ('ROW','Row','Row'), ('SQ','Square','Sq'), ('LOOP','Loop','Loop'), ('PKT','Pocket','Pkt'),
  ('PROM','Promenade','Prom'), ('PWY','Parkway','Pwy'), ('GDNS','Gardens','Gdns'), ('HTS','Heights','Hts'), ('VW','View','Vw'), ('RDG','Ridge','Rdg')
ON CONFLICT (code) DO NOTHING;
-- The other spellings the old address_key knew, kept so nothing stops matching.
UPDATE property.street_type SET aliases = ARRAY['av']  WHERE code = 'AVE'  AND aliases = '{}';
UPDATE property.street_type SET aliases = ARRAY['cr']  WHERE code = 'CRES' AND aliases = '{}';
UPDATE property.street_type SET aliases = ARRAY['bvd'] WHERE code = 'BLVD' AND aliases = '{}';
UPDATE property.street_type SET aliases = ARRAY['ln']  WHERE code = 'LANE' AND aliases = '{}';

INSERT INTO property.level_type (code, name, abbreviation) VALUES
  ('L','Level','L'), ('G','Ground','G'), ('B','Basement','B'),
  ('LG','Lower Ground','LG'), ('UG','Upper Ground','UG'), ('M','Mezzanine','M'), ('FL','Floor','Fl')
ON CONFLICT (code) DO NOTHING;
INSERT INTO property.unit_type (code, name, abbreviation) VALUES
  ('U','Unit','Unit'), ('SHOP','Shop','Shop'), ('SE','Suite','Suite'),
  ('APT','Apartment','Apt'), ('FLAT','Flat','Flat'), ('VLLA','Villa','Villa'), ('TNHS','Townhouse','TH'), ('OFFC','Office','Office'), ('FACT','Factory','Fact')
ON CONFLICT (code) DO NOTHING;

-- ---- 3. Address matching reads the street type list --------------------------
-- Lower-case, drop punctuation, the state and the postcode, then spell out each
-- word that is a street type's abbreviation, code or alias (active or not, so a
-- type the council has retired still matches the addresses that carry it).
--
-- It is declared IMMUTABLE so the expression index on property.property can use
-- it. It reads the street type list, so the index is rebuilt whenever the list
-- changes (the Address Types screen does that on every save).
CREATE OR REPLACE FUNCTION property.address_key(p text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  WITH base AS (
    SELECT regexp_replace(regexp_replace(
             ' ' || regexp_replace(lower(COALESCE(p, '')), '[^a-z0-9/]+', ' ', 'g') || ' ',
             ' (nsw|vic|qld|wa|sa|tas|act|nt) ', ' ', 'g'),
             ' [0-9]{4} ', ' ', 'g') AS s
  ), words AS (
    SELECT t.w, t.ord FROM base, regexp_split_to_table(btrim(base.s), '\s+') WITH ORDINALITY AS t(w, ord) WHERE t.w <> ''
  ), spelt AS (
    SELECT DISTINCT ON (k) k, full_name FROM (
      SELECT lower(st.abbreviation) AS k, lower(st.name) AS full_name, 1 AS pri FROM property.street_type st
      UNION ALL SELECT lower(st.code::text), lower(st.name), 2 FROM property.street_type st
      UNION ALL SELECT lower(a), lower(st.name), 3 FROM property.street_type st, unnest(st.aliases) AS a
    ) x WHERE k ~ '^[a-z0-9]+$' ORDER BY k, pri
  )
  SELECT COALESCE(string_agg(COALESCE(sp.full_name, w.w), ' ' ORDER BY w.ord), '')
    FROM words w LEFT JOIN spelt sp ON sp.k = w.w
$$;
REINDEX INDEX property.idx_property_address_key;
