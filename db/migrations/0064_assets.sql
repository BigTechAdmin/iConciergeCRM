-- =============================================================================
-- 0064_assets.sql  —  Fixed-asset register with depreciation (AASB 116).
--
-- The council's non-current assets: land, buildings, roads, bridges, plant, and
-- so on. Each asset (or its components) is depreciated straight-line over its
-- useful life; the depreciation expense posts to the general ledger BY FUNCTION
-- (using the cost-centre dimension), and the register always reconciles to the
-- ledger:  GL cost (PP&E) − GL accumulated depreciation  =  Σ carrying amounts.
--
--   * asset_class            — classes (Roads, Buildings, …) → GL accounts + function
--   * asset                  — the asset master (cost, life, condition, carrying)
--   * asset_component        — optional componentisation (own life & depreciation)
--   * asset_transaction      — the asset ledger (acquire / depreciate / revalue / dispose)
--   * asset_depreciation_run — a posted depreciation batch for a period
--   * asset_revaluation      — fair-value revaluation history
-- =============================================================================

-- ---- GL accounts this module needs -----------------------------------------
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code) VALUES
  ('1490', 'Accumulated Depreciation',        'asset',   'credit', false, 29, '1000'),  -- contra-asset
  ('3400', 'Asset Revaluation Reserve',       'equity',  'credit', false, 94, '3000'),
  ('4700', 'Gain on Disposal of Assets',      'income',  'credit', false, 58, '4000'),
  ('5700', 'Loss on Disposal of Assets',      'expense', 'debit',  false, 80, '5000')
ON CONFLICT (code) DO NOTHING;

-- ---- Asset classes ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.asset_class (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                   text UNIQUE NOT NULL,
  name                   text NOT NULL,
  asset_account_id       uuid REFERENCES property.gl_account(id),        -- gross cost (e.g. 1400)
  accum_dep_account_id   uuid REFERENCES property.gl_account(id),        -- 1490
  dep_expense_account_id uuid REFERENCES property.gl_account(id),        -- 5500
  cost_centre_id         uuid REFERENCES property.gl_cost_centre(id),    -- default reporting function
  default_useful_life    int,                                           -- years
  is_depreciable         boolean NOT NULL DEFAULT true,                  -- land is not depreciated
  sort_order             int NOT NULL DEFAULT 100,
  is_active              boolean NOT NULL DEFAULT true,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);

-- ---- Assets -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.asset (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_number             text UNIQUE NOT NULL,
  name                     text NOT NULL,
  description              text,
  class_id                 uuid REFERENCES property.asset_class(id),
  cost_centre_id           uuid REFERENCES property.gl_cost_centre(id),   -- function (overrides class default)
  location                 text,
  status                   text NOT NULL DEFAULT 'active',                -- active | under_construction | disposed
  acquisition_date         date,
  acquisition_cost         numeric NOT NULL DEFAULT 0,                    -- gross carrying value
  residual_value           numeric NOT NULL DEFAULT 0,
  useful_life_years        int,
  depreciation_method      text NOT NULL DEFAULT 'straight_line',
  accumulated_depreciation numeric NOT NULL DEFAULT 0,
  fair_value               numeric,
  last_revaluation_date    date,
  condition                int,                                          -- 1 (excellent) .. 5 (very poor), Special Schedule 7
  replacement_cost         numeric,                                      -- current replacement cost (SS7)
  responsible_officer      text,
  depreciated_to           date,                                         -- last date depreciation was run to
  disposed_date            date,
  disposal_proceeds        numeric,
  notes                    text,
  created_by               uuid,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_asset_class ON property.asset (class_id);
CREATE INDEX IF NOT EXISTS idx_asset_status ON property.asset (status);

-- ---- Components (optional; depreciate per component when present) -----------
CREATE TABLE IF NOT EXISTS property.asset_component (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id                 uuid NOT NULL REFERENCES property.asset(id) ON DELETE CASCADE,
  name                     text NOT NULL,
  cost                     numeric NOT NULL DEFAULT 0,
  residual_value           numeric NOT NULL DEFAULT 0,
  useful_life_years        int,
  accumulated_depreciation numeric NOT NULL DEFAULT 0,
  condition                int,
  depreciated_to           date,
  sort_order               int NOT NULL DEFAULT 1,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_asset_component_asset ON property.asset_component (asset_id);

-- ---- Asset ledger -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.asset_transaction (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id      uuid NOT NULL REFERENCES property.asset(id) ON DELETE CASCADE,
  txn_type      text NOT NULL,                 -- acquisition | depreciation | revaluation | disposal | adjustment
  txn_date      date NOT NULL DEFAULT current_date,
  amount        numeric NOT NULL DEFAULT 0,
  narration     text,
  gl_journal_id uuid REFERENCES property.gl_journal(id),
  run_id        uuid,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_asset_txn_asset ON property.asset_transaction (asset_id);

-- ---- Depreciation runs ------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.asset_depreciation_run (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_date           date NOT NULL DEFAULT current_date,
  period_from        date,
  period_to          date NOT NULL,
  total_depreciation numeric NOT NULL DEFAULT 0,
  asset_count        int NOT NULL DEFAULT 0,
  gl_journal_id      uuid REFERENCES property.gl_journal(id),
  status             text NOT NULL DEFAULT 'posted',
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now()
);

-- ---- Revaluations -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.asset_revaluation (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id         uuid NOT NULL REFERENCES property.asset(id) ON DELETE CASCADE,
  revaluation_date date NOT NULL DEFAULT current_date,
  old_carrying     numeric NOT NULL DEFAULT 0,
  new_fair_value   numeric NOT NULL DEFAULT 0,
  increment        numeric NOT NULL DEFAULT 0,     -- signed (+ increment / − decrement)
  gl_journal_id    uuid REFERENCES property.gl_journal(id),
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_assetclass_ts BEFORE INSERT OR UPDATE ON property.asset_class     FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_asset_ts      BEFORE INSERT OR UPDATE ON property.asset           FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
CREATE TRIGGER trg_assetcomp_ts  BEFORE INSERT OR UPDATE ON property.asset_component FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('ASSET_NUMBER', 'Asset Number', 'AST', 1, 6)
ON CONFLICT (code) DO NOTHING;

-- ---- Permissions ------------------------------------------------------------
UPDATE platform.app_role SET permissions = permissions || ARRAY['assets.view','assets.edit'] WHERE code='finance_officer';
UPDATE platform.app_role SET permissions = permissions || ARRAY['assets.view'] WHERE code IN ('rates_officer','records_officer','read_only');
