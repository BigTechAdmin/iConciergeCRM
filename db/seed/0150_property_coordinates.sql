-- =============================================================================
-- 0150_property_coordinates.sql — put the demo properties on the map.
--
-- =============================================================================
-- WHAT WAS WRONG, AND HOW LONG IT HAD BEEN WRONG
-- =============================================================================
-- Not one of the ten demo properties had coordinates. `property.geometry` was
-- empty for every row, which meant that on a fresh install:
--
--   • the duplicate check's RADIUS predicate had never run. `checkDuplicates`
--     offers three ways for two reports to be "near each other": the same
--     parcel, the same street within a house-number spread, and within a
--     haversine radius of genuinely distinct coordinates. The third needs
--     coordinates, so on a demo install it silently matched nothing. The code
--     was right and had nothing to be right about.
--   • reverse geocoding, which turns a resident's photograph or phone position
--     into a real property, had nothing to match against and answered "the
--     council's records do not cover this spot" everywhere in the council.
--   • migration 0309's backfill, which puts ten years of existing requests on
--     the map by taking the coordinates of the property they were lodged
--     against, had nothing to copy.
--   • any map of requests would have been empty.
--
-- A feature that cannot be demonstrated is a feature nobody believes, and worse,
-- a code path nothing exercises is a code path that is wrong without anybody
-- finding out. This is a seed rather than a migration because it is demo DATA: a
-- real council's register arrives geocoded from its own GIS, and the migration
-- wizard loads it.
--
-- =============================================================================
-- THE COORDINATES ARE REAL ONES, AND SPREAD ON PURPOSE
-- =============================================================================
-- Positions are the actual approximate locations of these streets, so the demo
-- behaves like a council rather than like a test fixture. Two properties in
-- Armidale are deliberately CLOSE TOGETHER (158 Beardy and 135 Rusden, about
-- 400 m apart) and two are deliberately far: that is what makes the duplicate
-- radius demonstrable in both directions, which a cluster of ten points at one
-- civic centre would not be.
--
-- Nothing here invents precision it does not have. Six decimal places is about
-- a tenth of a metre, and these are street-level positions good to a few tens of
-- metres, which is exactly what a parcel centroid is worth and is why
-- `location_source` records 'property' as its own origin rather than pretending
-- a centroid is a fix.
--
-- GeoJSON, longitude FIRST, which is the order the specification uses and the
-- opposite of the order people say them in. Every reader in this product
-- (`checkDuplicates`, `reverseGeocode`, migration 0309) takes coordinates->>0 as
-- longitude and ->>1 as latitude, so a row written the other way round would
-- place Armidale in the Indian Ocean and nothing would say so.
--
-- Idempotent: only rows with no geometry are touched, so a council that has
-- loaded its own is never overwritten.
-- =============================================================================

UPDATE property.property p SET geometry = g.geom
  FROM (VALUES
    -- Armidale. The first two are the close pair.
    ('158 Beardy St, Armidale',       '{"type":"Point","coordinates":[151.666900,-30.512200]}'::jsonb),
    ('135 Rusden St, Armidale',       '{"type":"Point","coordinates":[151.670400,-30.514100]}'::jsonb),
    ('47 Kentucky St, Armidale',      '{"type":"Point","coordinates":[151.658300,-30.521600]}'::jsonb),
    -- Norfolk Island.
    ('5 New Farm Rd, Burnt Pine',     '{"type":"Point","coordinates":[167.957800,-29.040300]}'::jsonb),
    ('39 Taylors Rd, Burnt Pine',     '{"type":"Point","coordinates":[167.961400,-29.036900]}'::jsonb),
    -- Sydney and the south-west.
    ('40 John St, Camden',            '{"type":"Point","coordinates":[150.697500,-34.055600]}'::jsonb),
    ('Liverpool Rd, Chullora',        '{"type":"Point","coordinates":[151.057300,-33.896100]}'::jsonb),
    ('2 Worth St, Chullora',          '{"type":"Point","coordinates":[151.061900,-33.893400]}'::jsonb),
    ('9 Poplar Ave, Elizabeth Hills', '{"type":"Point","coordinates":[150.861200,-33.916800]}'::jsonb),
    ('1 Amarina Ave, Greenacre',      '{"type":"Point","coordinates":[151.055800,-33.907700]}'::jsonb)
  ) AS g(addr, geom)
 WHERE p.formatted_address = g.addr
   -- Never overwrite a council's own GIS. A demo seed that clobbered real
   -- geometry would be the worst kind of helpful.
   AND (p.geometry IS NULL OR p.geometry->>'type' IS DISTINCT FROM 'Point');

-- The service requests already in the demo, placed from the property they were
-- lodged against — the same thing migration 0309 does on an upgrade, run again
-- here because on a FRESH install the migration ran before this seed existed.
-- Marked 'property' rather than 'photo' or 'device', because the centre of a
-- parcel is what it is and a crew should be told so.
UPDATE property.service_request sr
   SET latitude = round((p.geometry->'coordinates'->>1)::numeric, 6),
       longitude = round((p.geometry->'coordinates'->>0)::numeric, 6),
       location_source = 'property'
  FROM property.property p
 WHERE p.id = sr.property_id
   AND sr.latitude IS NULL
   AND p.geometry->>'type' = 'Point';
