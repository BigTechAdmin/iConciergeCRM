/* =============================================================================
 * 0429 LIFECYCLE DATA AND FORECASTS FROM ASSET VISION (WP10.15, WP10.16)
 *
 * For infrastructure managed in Asset Vision, LGERP holds the financial record
 * and Asset Vision holds the engineering one. Two files now come across:
 *
 *   LIFECYCLE  one row per asset: its condition, its remaining life, the cost
 *              to replace it and the cost to bring it to a satisfactory
 *              standard, as at the date Asset Vision assessed it. Each row
 *              that matches an asset becomes a condition assessment (method
 *              'asset_vision'), so the asset's history shows where the figure
 *              came from and the latest assessment rolls onto the asset as any
 *              other assessment does.
 *   FORECAST   the ten year cost forecast from the Asset Management Plans, by
 *              asset class, financial year and kind of work. The most recent
 *              forecast file loaded is the current one; earlier ones are kept.
 *
 * Assets are matched by the Asset Vision identifier recorded on the asset
 * (asset.external_ref), or by the LGERP asset number. A row that matches
 * nothing is kept and named, never guessed onto another asset. Classes are
 * matched by name or code.
 *
 * The combined forecast takes, for each class, Asset Vision's forecast where
 * one is current for that class and LGERP's own renewal forecast otherwise,
 * so nothing is counted twice; it can be fed into the long term financial plan.
 * ========================================================================== */
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS external_ref text;
CREATE INDEX IF NOT EXISTS ix_asset_external_ref ON property.asset (lower(external_ref)) WHERE external_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS property.asset_feed_import (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_number  text UNIQUE NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('lifecycle','forecast')),
  source_system  text NOT NULL DEFAULT 'Asset Vision',
  file_name      text,
  as_at          date,
  row_count      int NOT NULL DEFAULT 0,
  applied_count  int NOT NULL DEFAULT 0,
  unmatched_count int NOT NULL DEFAULT 0,
  is_current     boolean NOT NULL DEFAULT false,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_feed_current_forecast ON property.asset_feed_import (kind) WHERE is_current AND kind = 'forecast';

CREATE TABLE IF NOT EXISTS property.asset_feed_row (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id   uuid NOT NULL REFERENCES property.asset_feed_import(id) ON DELETE CASCADE,
  row_no      int NOT NULL,
  raw_line    text,
  asset_id    uuid REFERENCES property.asset(id) ON DELETE SET NULL,
  class_id    uuid REFERENCES property.asset_class(id) ON DELETE SET NULL,
  state       text NOT NULL CHECK (state IN ('applied','unmatched')),
  refusal     text,
  assessment_id uuid REFERENCES property.asset_condition_assessment(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_asset_feed_row_import ON property.asset_feed_row (import_id, row_no);

CREATE TABLE IF NOT EXISTS property.asset_forecast (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id   uuid NOT NULL REFERENCES property.asset_feed_import(id) ON DELETE CASCADE,
  class_id    uuid NOT NULL REFERENCES property.asset_class(id),
  fy_end_year int NOT NULL,
  work_type   text NOT NULL DEFAULT 'renewal' CHECK (work_type IN ('renewal','maintenance','upgrade','new','operations')),
  amount      numeric NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_asset_forecast_import ON property.asset_forecast (import_id, class_id, fy_end_year);

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('ASSET_FEED_NUMBER', 'Asset Vision file number', 'AVF', 1, 5)
ON CONFLICT (code) DO NOTHING;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['asset_feed_import','asset_forecast'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
