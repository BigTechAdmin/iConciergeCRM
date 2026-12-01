-- =============================================================================
-- 0344  THE COUNCIL'S ARCGIS LAYERS, LIVE, BOTH WAYS
--
-- Requirements list v0.1, Release 1, M04:
--   WP14.03, WP14.06  real-time integration with the council's ArcGIS for
--                     property and asset layers;
--   WP14.10, WP14.11  selecting an area on the map to retrieve the records in
--                     it, and updating the GIS from LGERP and LGERP from the GIS.
--
-- A layer is one ArcGIS REST feature layer (".../FeatureServer/0" or
-- ".../MapServer/3"). It is read live, through the API, when a map is drawn or
-- an area selected, so the map shows what the GIS holds now and the browser
-- never needs the layer's token. A layer is joined to LGERP on one attribute
-- (the property number, the assessment number, the LPI lot or the asset
-- number), which is what makes a feature on the map a record in LGERP.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.gis_layer (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key             text NOT NULL UNIQUE,
  name            text NOT NULL,
  url             text NOT NULL,
  kind            text NOT NULL DEFAULT 'other',
  link_field      text,
  link_to         text,
  token           text,
  show_on_map     boolean NOT NULL DEFAULT true,
  pull_location   boolean NOT NULL DEFAULT false,
  writeback       jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active       boolean NOT NULL DEFAULT true,
  last_sync_at    timestamptz,
  last_sync_note  text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gis_layer_key_chk CHECK (key ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  CONSTRAINT gis_layer_kind_chk CHECK (kind IN ('property', 'asset', 'other')),
  CONSTRAINT gis_layer_link_chk CHECK (link_to IS NULL OR link_to IN ('property_number', 'assessment_number', 'lpi_lot_id', 'asset_number')),
  CONSTRAINT gis_layer_link_kind_chk CHECK (
    link_to IS NULL
    OR (kind = 'property' AND link_to IN ('property_number', 'assessment_number', 'lpi_lot_id'))
    OR (kind = 'asset' AND link_to = 'asset_number')),
  CONSTRAINT gis_layer_linked_chk CHECK ((link_to IS NULL) = (link_field IS NULL)),
  CONSTRAINT gis_layer_writeback_chk CHECK (jsonb_typeof(writeback) = 'object')
);

/* Each pull and push, what it changed and who ran it. */
CREATE TABLE IF NOT EXISTS property.gis_sync_run (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  layer_id     uuid NOT NULL REFERENCES property.gis_layer(id) ON DELETE CASCADE,
  direction    text NOT NULL,
  dry_run      boolean NOT NULL,
  features     int NOT NULL DEFAULT 0,
  matched      int NOT NULL DEFAULT 0,
  changed      int NOT NULL DEFAULT 0,
  failed       int NOT NULL DEFAULT 0,
  detail       jsonb NOT NULL DEFAULT '[]'::jsonb,
  run_by       uuid,
  run_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gis_sync_direction_chk CHECK (direction IN ('pull', 'push'))
);
CREATE INDEX IF NOT EXISTS idx_gis_sync_layer ON property.gis_sync_run (layer_id, run_at DESC);

DROP TRIGGER IF EXISTS trg_audit_gis_layer ON property.gis_layer;
CREATE TRIGGER trg_audit_gis_layer AFTER INSERT OR UPDATE OR DELETE ON property.gis_layer
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', 'token');
DROP TRIGGER IF EXISTS trg_audit_gis_sync_run ON property.gis_sync_run;
CREATE TRIGGER trg_audit_gis_sync_run AFTER INSERT ON property.gis_sync_run
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
