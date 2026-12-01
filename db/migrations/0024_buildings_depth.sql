-- =============================================================================
-- 0024_buildings_depth.sql
-- Deeper building/improvement detail: storeys, footprint, building use,
-- NCC/occupancy classification, accessibility and demolition.
-- =============================================================================
ALTER TABLE property.improvement
  ADD COLUMN IF NOT EXISTS storeys            integer,
  ADD COLUMN IF NOT EXISTS footprint          numeric,
  ADD COLUMN IF NOT EXISTS building_use_id    uuid REFERENCES meta.lookup_value(id),
  ADD COLUMN IF NOT EXISTS occupancy_class_id uuid REFERENCES meta.lookup_value(id),
  ADD COLUMN IF NOT EXISTS accessible         boolean,
  ADD COLUMN IF NOT EXISTS demolished         boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS demolition_date    date;
