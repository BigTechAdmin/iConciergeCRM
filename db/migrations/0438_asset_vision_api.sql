/* =============================================================================
 * 0438 ASSET VISION BY API, BOTH WAYS (WP10.24, WP10.25)
 *
 * For a council that keeps Asset Vision for its infrastructure inspections.
 * LGERP's own asset register, condition assessments and renewal forecast are
 * the recommended way, and this connection is OFF by default.
 *
 * Pulled from Asset Vision on a schedule: condition and lifecycle figures per
 * asset, and the ten year forecast, through the same loaders as the files
 * (migration 0429), so a pull and a file land the same way. Pushed to Asset
 * Vision: LGERP's register changes (new, changed and disposed assets, and the
 * condition left by a closed work order), so the two registers agree.
 *
 * Asset Vision's API is documented to customers by Scalable Software, so the
 * paths and the field names are settings, entered from the council's own API
 * documentation, not code.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.asset_vision_api (
  id              int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled         boolean NOT NULL DEFAULT false,
  base_url        text,
  auth_type       text NOT NULL DEFAULT 'bearer' CHECK (auth_type IN ('bearer','api_key','basic')),
  auth_header     text NOT NULL DEFAULT 'Authorization',
  secret          text,                   -- sealed
  lifecycle_path  text,
  forecast_path   text,
  push_path       text,
  field_map       jsonb NOT NULL DEFAULT '{"assetId":"assetId","condition":"condition","remainingLife":"remainingLife","replacementCost":"replacementCost","costToSatisfactory":"costToSatisfactory","assessedOn":"assessedOn","assetClass":"assetClass","financialYear":"financialYear","workType":"workType","amount":"amount","items":"items"}'::jsonb,
  pull_hours      int NOT NULL DEFAULT 24 CHECK (pull_hours BETWEEN 1 AND 168),
  last_pull_at    timestamptz,
  last_push_at    timestamptz,
  last_result     jsonb,
  updated_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.asset_vision_api (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
