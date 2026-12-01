-- =============================================================================
-- 0010_maps_and_location.sql
-- Map + address-typeahead configuration (DB-driven, per council) and location
-- support. Maps default to free OpenStreetMap and switch to Google Maps when a
-- Google API key is set — no code change, just config.
-- =============================================================================

-- Store map/geocoding config on the council instance settings (jsonb).
UPDATE platform.council
   SET settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object(
       'maps', jsonb_build_object(
           'provider', 'osm',                       -- 'osm' (free, no key) | 'google'
           'googleApiKey', '',                       -- paste a Google Maps JS API key to switch to Google
           'defaultCenter', jsonb_build_object('lat', -30.512, 'lng', 151.665),  -- Armidale-ish
           'defaultZoom', 13,
           'addressTypeahead', jsonb_build_object(
               'useRegister', true,                  -- suggest from the council's own streets/suburbs
               'useGooglePlaces', false              -- auto-enabled when a Google key is present
           )
       )
   )
 WHERE code IS NOT NULL;

-- Fast lookup of properties that already have a location (for map layers later).
CREATE INDEX IF NOT EXISTS idx_property_has_geom ON property.property ((geometry IS NOT NULL)) WHERE geometry IS NOT NULL;

-- Give a few seeded properties an approximate location so the map shows pins.
UPDATE property.property SET geometry = jsonb_build_object('type','Point','coordinates', jsonb_build_array(151.6660, -30.5120))
 WHERE formatted_address ILIKE '%Armidale%' AND geometry IS NULL;
