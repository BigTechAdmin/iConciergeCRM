-- =============================================================================
-- 0143_fee_structures.sql — composable, quantity-driven fee structures.
--
-- Lets a council build a complex charge (e.g. "Special Event Bins": bins × hire
-- + collections × admin + flat delivery + refundable bond) entirely in the fee
-- schedule, with no code. A structure is an ordered list of typed COMPONENTS:
--   • flat        — a fixed charge (qty 1)
--   • per_unit    — rate × a DRIVER quantity (bins, collections, hours, …)
--   • banded      — rate changes by quantity tier (first 10 @ $x, then $y)
--   • percentage  — % of the running subtotal (e.g. a booking/admin loading)
--   • bond        — a refundable deposit (no GST, not revenue)
-- Each priced component draws its rate + GST + financial-year versioning from an
-- adopted Fees & Charges item (property.fee), so amounts stay council-adopted.
-- DRIVERS are the named quantity inputs the booking form collects.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.fee_structure (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         citext UNIQUE NOT NULL,
  name         text NOT NULL,
  description  text,
  module_code  text,                                   -- optional hint: 'waste','venue', …
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- The quantity inputs a structure needs (drive the booking form + the maths).
CREATE TABLE IF NOT EXISTS property.fee_structure_driver (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  structure_id  uuid NOT NULL REFERENCES property.fee_structure(id) ON DELETE CASCADE,
  key           text NOT NULL,                         -- e.g. 'bins','collections'
  label         text NOT NULL,                         -- 'Number of bins'
  input_type    text NOT NULL DEFAULT 'number',        -- number | dates (count of dates) | boolean
  min_value     numeric,
  max_value     numeric,
  default_value numeric,
  sort_order    int NOT NULL DEFAULT 100,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (structure_id, key),
  CONSTRAINT fee_structure_driver_type_chk CHECK (input_type IN ('number','dates','boolean'))
);

CREATE TABLE IF NOT EXISTS property.fee_structure_component (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  structure_id   uuid NOT NULL REFERENCES property.fee_structure(id) ON DELETE CASCADE,
  name           text NOT NULL,                        -- invoice/receipt label, e.g. 'Bin hire'
  charge_type    text NOT NULL,                        -- flat | per_unit | banded | percentage | bond
  driver_key     text,                                 -- per_unit/banded: the driver; percentage: base ('subtotal' or a driver)
  fee_id         uuid REFERENCES property.fee(id) ON DELETE SET NULL,  -- rate/GST/FY source
  percent        numeric,                              -- percentage type
  gst_treatment  text,                                 -- override; else taken from the linked fee
  free_allowance numeric NOT NULL DEFAULT 0,           -- qty free before charging (per_unit/banded)
  min_qty        numeric,
  max_qty        numeric,
  min_amount     numeric,
  max_amount     numeric,
  sort_order     int NOT NULL DEFAULT 100,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fee_structure_component_type_chk CHECK (charge_type IN ('flat','per_unit','banded','percentage','bond')),
  CONSTRAINT fee_structure_component_gst_chk  CHECK (gst_treatment IS NULL OR gst_treatment IN ('gst','gst_free','input_taxed'))
);
CREATE INDEX IF NOT EXISTS idx_fee_structure_component_structure ON property.fee_structure_component (structure_id);

-- Bands for a 'banded' component: the per-unit rate for a slice of the driver qty.
CREATE TABLE IF NOT EXISTS property.fee_structure_band (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  component_id  uuid NOT NULL REFERENCES property.fee_structure_component(id) ON DELETE CASCADE,
  from_qty      numeric NOT NULL DEFAULT 0,            -- inclusive lower bound of the driver qty
  to_qty        numeric,                               -- exclusive upper bound; NULL = ∞
  rate          numeric NOT NULL,                      -- $ per unit within this band
  sort_order    int NOT NULL DEFAULT 100,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fee_structure_band_component ON property.fee_structure_band (component_id);

DROP TRIGGER IF EXISTS trg_fee_structure_ts ON property.fee_structure;
CREATE TRIGGER trg_fee_structure_ts BEFORE INSERT OR UPDATE ON property.fee_structure FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_fee_structure_component_ts ON property.fee_structure_component;
CREATE TRIGGER trg_fee_structure_component_ts BEFORE INSERT OR UPDATE ON property.fee_structure_component FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
