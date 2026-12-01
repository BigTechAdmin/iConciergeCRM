-- =============================================================================
-- 0086_asset_sam2.sql  —  Strategic Asset Management, phase 2.
--
-- Adds the remaining strategic-asset-management capabilities:
--   * predictive deterioration modelling (per-class deterioration models);
--   * work-order-level maintenance management;
--   * work-in-progress capitalisation (WIP GL account + capitalisation flow);
--   * impairment (impairment-loss expense account + recognition);
--   * spatial / GIS location on assets (latitude/longitude);
--   * CUSTOM FIELDS on assets (metadata-engine registration + custom_data);
--   * a richer Asset Management Plan (lifecycle / demand / risk / financial /
--     improvement narrative, key assumptions and a data-confidence rating).
-- =============================================================================

-- --- GL accounts: Work in Progress + Asset Impairment Losses -----------------
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code) VALUES
  ('1450', 'Work in Progress',        'asset',   'debit', false, 27, '1000'),
  ('5900', 'Asset Impairment Losses', 'expense', 'debit', false, 58, '5000')
ON CONFLICT (code) DO NOTHING;

-- --- Asset: spatial location, impairment tally, custom fields ----------------
ALTER TABLE property.asset
  ADD COLUMN IF NOT EXISTS latitude         numeric,
  ADD COLUMN IF NOT EXISTS longitude        numeric,
  ADD COLUMN IF NOT EXISTS impairment_total numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS custom_data      jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Register the asset entity so "Configure Fields" and the field engine target it.
INSERT INTO meta.entity_definition (code, name, plural_name, schema_name, table_name, custom_data_column, is_custom)
VALUES ('asset', 'Asset', 'Assets', 'property', 'asset', 'custom_data', false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, is_custom, is_system, is_calculated, form_label, query_label, field_group, display_order, hint_text)
SELECT e.id, 'warranty_expiry', 'date', 'jsonb', true, false, false, 'Warranty expiry', 'Warranty expiry', 'Additional Information', 100, 'Example custom field — edit or remove under Configure Fields.'
FROM meta.entity_definition e WHERE e.code='asset'
ON CONFLICT (entity_id, code) DO NOTHING;

INSERT INTO meta.field_definition
    (entity_id, code, data_type_code, storage_kind, is_custom, is_system, is_calculated, form_label, query_label, field_group, display_order, hint_text)
SELECT e.id, 'insured', 'boolean', 'jsonb', true, false, false, 'Insured', 'Insured', 'Additional Information', 110, 'Whether the asset is covered by the council''s insurance policy.'
FROM meta.entity_definition e WHERE e.code='asset'
ON CONFLICT (entity_id, code) DO NOTHING;

-- --- Predictive deterioration model (per class) ------------------------------
CREATE TABLE IF NOT EXISTS property.asset_deterioration_model (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id              uuid NOT NULL REFERENCES property.asset_class(id) ON DELETE CASCADE,
  intervention_condition int NOT NULL DEFAULT 4,        -- condition at which renewal is triggered
  annual_rate           numeric,                         -- condition points per year (null = derive from life/history)
  curve                 text NOT NULL DEFAULT 'linear',  -- linear | (future: exponential)
  notes                 text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (class_id)
);

-- --- Work orders (maintenance management) ------------------------------------
CREATE TABLE IF NOT EXISTS property.asset_work_order (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wo_number      text UNIQUE NOT NULL,
  asset_id       uuid REFERENCES property.asset(id) ON DELETE SET NULL,
  wo_type        text NOT NULL DEFAULT 'reactive',   -- planned | reactive | inspection | breakdown
  description    text NOT NULL,
  priority       int NOT NULL DEFAULT 3,             -- 1 (urgent) .. 5
  status         text NOT NULL DEFAULT 'raised',     -- raised | assigned | in_progress | complete | cancelled
  raised_date    date NOT NULL DEFAULT current_date,
  due_date       date,
  completed_date date,
  assigned_to    text,
  estimated_cost numeric NOT NULL DEFAULT 0,
  actual_cost    numeric NOT NULL DEFAULT 0,
  notes          text,
  created_by     uuid,
  updated_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_asset_wo_asset ON property.asset_work_order (asset_id);
CREATE INDEX IF NOT EXISTS idx_asset_wo_status ON property.asset_work_order (status);

-- --- Extend the Asset Management Plan with the full IP&R narrative ------------
ALTER TABLE property.asset_management_plan
  ADD COLUMN IF NOT EXISTS lifecycle_strategy text,
  ADD COLUMN IF NOT EXISTS demand_forecast    text,
  ADD COLUMN IF NOT EXISTS risk_summary       text,
  ADD COLUMN IF NOT EXISTS financial_summary  text,
  ADD COLUMN IF NOT EXISTS improvement_plan   text,
  ADD COLUMN IF NOT EXISTS key_assumptions    text,
  ADD COLUMN IF NOT EXISTS data_confidence    text;   -- A (high) .. E (very low)

-- --- Sequence ----------------------------------------------------------------
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('WORK_ORDER_NUMBER', 'Work Order Number', 'WO', 1, 5)
ON CONFLICT (code) DO NOTHING;

-- --- Timestamp triggers ------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['asset_deterioration_model','asset_work_order'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
END $$;
