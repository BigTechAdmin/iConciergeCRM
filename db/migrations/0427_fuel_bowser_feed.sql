/* =============================================================================
 * 0427 THE FUEL BOWSER FEED (WP10.13)
 *
 * A fuel file was loaded by an officer choosing it on a screen. Once the
 * council's fob-based bowser system is operational, it writes its transaction
 * file to a folder on the server (directly, or by the vendor's SFTP drop), and
 * LGERP now reads that folder on its own:
 *   - each file once, recognised by the hash of its bytes, so a file the bowser
 *     writes twice is never loaded twice;
 *   - into the same import batch an officer would have made, so fob and plant
 *     identifiers are resolved the same way and an unmatched row is held for a
 *     person exactly as before;
 *   - and, only where the council has switched it on, posted straight away when
 *     every row resolved. A batch with anything unmatched is never posted by
 *     the feed.
 * Which tank and which stock item the bowser dispenses are council settings,
 * held here rather than typed on each file.
 * ========================================================================== */
ALTER TABLE property.fuel_import ADD COLUMN IF NOT EXISTS file_sha text;
ALTER TABLE property.fuel_import ADD COLUMN IF NOT EXISTS picked_up boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS uq_fuel_import_file_sha
  ON property.fuel_import (file_sha) WHERE file_sha IS NOT NULL AND state <> 'cancelled';

CREATE TABLE IF NOT EXISTS property.fuel_feed_settings (
  id            int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled       boolean NOT NULL DEFAULT false,
  source_system text,
  location_id   uuid REFERENCES property.stock_location(id),
  stock_item_id uuid REFERENCES property.stock_item(id),
  auto_post     boolean NOT NULL DEFAULT false,
  updated_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fuel_feed_enabled_chk CHECK (NOT enabled OR (location_id IS NOT NULL AND stock_item_id IS NOT NULL))
);
INSERT INTO property.fuel_feed_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

DROP TRIGGER IF EXISTS trg_audit_fuel_feed_settings ON property.fuel_feed_settings;
CREATE TRIGGER trg_audit_fuel_feed_settings AFTER INSERT OR UPDATE OR DELETE ON property.fuel_feed_settings FOR EACH ROW EXECUTE FUNCTION audit.log_change();
