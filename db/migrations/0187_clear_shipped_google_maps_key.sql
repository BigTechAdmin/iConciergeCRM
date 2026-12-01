-- =============================================================================
-- 0187_clear_shipped_google_maps_key.sql
--
-- Removes the third-party Google Maps API key that migration 0012 used to write
-- into every council's settings, and undoes the provider switch that came with
-- it.
--
-- WHY
-- 0012 set settings.maps.googleApiKey to a literal key and settings.maps.provider
-- to 'google' unconditionally. /api/config serves that key to the browser of any
-- staff member with property / rates / customers / GIS access, so every install
-- was publishing somebody else's billable credential to every one of its users,
-- and every install was, by default, sending property addresses to a third party
-- — in a product whose whole delivery model is "runs offline on a council
-- machine". 0012 is now a no-op, which fixes new installs; this migration fixes
-- the ones already out there.
--
-- WHAT IT IS CAREFUL ABOUT
-- A council that has since entered its OWN key in Administration → GIS
-- Integration must not lose it, and must not be dropped back to OpenStreetMap.
-- So both statements match on the literal shipped key and nothing else: if the
-- stored key is anything other than that exact string, this migration leaves the
-- row completely alone.
--
-- The provider is only reverted where the key being cleared was the reason
-- Google was selected in the first place. A council that chose Google and has no
-- key would already be falling back to the keyless basemap in the API, and there
-- is no configuration to rescue.
--
-- Idempotent: after it has run once, no row matches the key any more, so
-- re-running changes nothing. Additive: no schema change, one transaction.
-- =============================================================================

-- The key that used to be shipped. Written out here rather than referenced,
-- because after this migration it should not appear anywhere else in the tree.
DO $$
DECLARE
  shipped_key text := 'AIzaSyBUlYGcSyC9sJ8Izqs5aWOLGIe0dcaa25s';
BEGIN
  -- Put the provider back FIRST, while the key is still there to identify the
  -- rows this applies to.
  UPDATE platform.council
     SET settings = jsonb_set(settings, '{maps,provider}', '"osm"')
   WHERE settings #>> '{maps,googleApiKey}' = shipped_key
     AND settings #>> '{maps,provider}' = 'google';

  -- Then clear the credential itself.
  UPDATE platform.council
     SET settings = jsonb_set(settings, '{maps,googleApiKey}', '""')
   WHERE settings #>> '{maps,googleApiKey}' = shipped_key;
END $$;
