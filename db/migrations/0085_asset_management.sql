-- =============================================================================
-- 0085_asset_management.sql  —  Strategic Asset Management (IP&R).
--
-- Lifts the fixed-asset register (0064) from asset ACCOUNTING to strategic asset
-- MANAGEMENT under the NSW Integrated Planning & Reporting framework:
--
--   * asset (extended)          — criticality, target condition, required/actual
--                                 annual maintenance, cost to bring to a
--                                 satisfactory standard (the backlog), and an
--                                 assessed remaining useful life.
--   * asset_condition_assessment — the inspection history behind the current
--                                 condition rating (deterioration over time).
--   * asset_works_program        — the forward capital/works program (renewal /
--                                 maintenance / upgrade / new / disposal).
--   * asset_service_level        — levels of service per asset class (target vs
--                                 actual).
--   * asset_management_plan       — the Asset Management Plan register per class.
-- =============================================================================

-- Flag the classes that are "buildings & infrastructure" for Special Schedule 7
-- and the IP&R ratios (excludes land, plant, office equipment, furniture).
ALTER TABLE property.asset_class ADD COLUMN IF NOT EXISTS is_infrastructure boolean NOT NULL DEFAULT false;
UPDATE property.asset_class SET is_infrastructure = true WHERE code IN ('BUILD','ROADS','FOOTPATH','STORM','WATER','SEWER','OPENSPACE','BRIDGE');

-- --- Extend the asset master with strategic fields ---------------------------
ALTER TABLE property.asset
  ADD COLUMN IF NOT EXISTS criticality              int,        -- 1 (low) .. 5 (critical)
  ADD COLUMN IF NOT EXISTS target_condition         int,        -- agreed/target condition (1..5)
  ADD COLUMN IF NOT EXISTS required_annual_maintenance numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS actual_annual_maintenance   numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cost_to_satisfactory     numeric NOT NULL DEFAULT 0,  -- backlog: cost to bring to satisfactory standard
  ADD COLUMN IF NOT EXISTS assessed_remaining_life  int,        -- remaining useful life from the latest condition assessment
  ADD COLUMN IF NOT EXISTS last_assessed_date       date;

-- --- Condition assessment history --------------------------------------------
CREATE TABLE IF NOT EXISTS property.asset_condition_assessment (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id             uuid NOT NULL REFERENCES property.asset(id) ON DELETE CASCADE,
  assessment_date      date NOT NULL DEFAULT current_date,
  condition            int NOT NULL,                              -- 1 (excellent) .. 5 (very poor)
  method               text,                                      -- visual | detailed | ndt | desktop
  assessor             text,
  remaining_life_years int,                                       -- assessed remaining useful life
  cost_to_satisfactory numeric NOT NULL DEFAULT 0,                -- estimated cost to restore to satisfactory
  notes                text,
  created_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_asset_assessment_asset ON property.asset_condition_assessment (asset_id, assessment_date DESC);

-- --- Forward works / capital program -----------------------------------------
CREATE TABLE IF NOT EXISTS property.asset_works_program (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id       uuid REFERENCES property.asset(id) ON DELETE SET NULL,
  class_id       uuid REFERENCES property.asset_class(id),
  work_type      text NOT NULL DEFAULT 'renewal',    -- renewal | maintenance | upgrade | new | disposal
  title          text NOT NULL,
  planned_year   int,                                -- the financial year the work is programmed for (e.g. 2027)
  estimated_cost numeric NOT NULL DEFAULT 0,
  funding_source text,                               -- general_revenue | grant | loan | reserve | contributions | unfunded
  priority       int NOT NULL DEFAULT 3,             -- 1 (highest) .. 5
  status         text NOT NULL DEFAULT 'proposed',   -- proposed | programmed | funded | in_progress | complete | deferred
  notes          text,
  created_by     uuid,
  updated_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_asset_works_asset ON property.asset_works_program (asset_id);
CREATE INDEX IF NOT EXISTS idx_asset_works_year ON property.asset_works_program (planned_year);

-- --- Levels of service (per class) -------------------------------------------
CREATE TABLE IF NOT EXISTS property.asset_service_level (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id     uuid NOT NULL REFERENCES property.asset_class(id) ON DELETE CASCADE,
  measure      text NOT NULL,                        -- e.g. "Sealed road roughness (IRI)"
  category     text NOT NULL DEFAULT 'technical',    -- community | technical
  target       text,
  actual       text,
  unit         text,
  is_met       boolean,
  notes        text,
  sort_order   int NOT NULL DEFAULT 100,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_asset_sl_class ON property.asset_service_level (class_id);

-- --- Asset Management Plan register (per class) -------------------------------
CREATE TABLE IF NOT EXISTS property.asset_management_plan (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id      uuid REFERENCES property.asset_class(id),
  name          text NOT NULL,
  version       text,
  horizon_years int NOT NULL DEFAULT 10,
  status        text NOT NULL DEFAULT 'draft',       -- draft | adopted | under_review
  adopted_date  date,
  review_date   date,
  objectives    text,
  notes         text,
  created_by    uuid,
  updated_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_asset_amp_class ON property.asset_management_plan (class_id);

-- --- Timestamp triggers ------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['asset_condition_assessment','asset_works_program','asset_service_level','asset_management_plan'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
END $$;
