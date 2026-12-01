-- =============================================================================
-- 0169 — Fees & Charges parity with iConciergeCRM.
--   (1) A maintainable "Fee Module" register (was a hard-coded list): a council
--       can add/rename/remove the modules its fees are grouped under.
--   (2) Richer per-financial-year fee lines matching iConcierge's
--       "Fee For Financial Year" dialog: GL code + GL number, an effective
--       start/end date, explicit ex-GST / GST / inc-GST amounts, a pensioner
--       discount (+ its GST), and a bond.
-- Idempotent.
-- =============================================================================

-- (1) Fee Module register --------------------------------------------------
CREATE TABLE IF NOT EXISTS property.fee_module (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        citext UNIQUE NOT NULL,
  name        text NOT NULL,
  sort_order  integer NOT NULL DEFAULT 100,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS trg_fee_module_ts ON property.fee_module;
CREATE TRIGGER trg_fee_module_ts BEFORE INSERT OR UPDATE ON property.fee_module FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- Seed the modules the app already used as a fixed list, so nothing regresses.
INSERT INTO property.fee_module (code, name, sort_order) VALUES
  ('building',       'Building & Construction',            10),
  ('cemeteries',     'Cemeteries & Memorials',             20),
  ('children',       'Children''s & Family Services',      30),
  ('animals',        'Companion Animals',                  40),
  ('planning',       'Development & Planning',             50),
  ('health',         'Environmental Health & Food',        60),
  ('general',        'General',                            70),
  ('governance',     'Governance & Information (GIPA)',    80),
  ('library',        'Library & Cultural',                 90),
  ('certificates',   'Planning Certificates',             100),
  ('property',       'Property',                          110),
  ('rates',          'Property & Rates',                  120),
  ('ranger',         'Ranger, Parking & Impounding',      130),
  ('infrastructure', 'Roads, Footpaths & Infrastructure', 140),
  ('requests',       'Service Requests',                  150),
  ('tourism',        'Tourism, Events & Caravan Parks',   160),
  ('bookings',       'Venue & Facility Hire',             170),
  ('waste',          'Waste & Cleansing',                 180),
  ('water',          'Water, Sewer & Trade Waste',        190)
ON CONFLICT (code) DO NOTHING;

-- Link fees (and fee categories) to the register by id, keeping module_code for
-- back-compat. module_id is derived from the existing code.
ALTER TABLE property.fee          ADD COLUMN IF NOT EXISTS module_id uuid REFERENCES property.fee_module(id) ON DELETE SET NULL;
ALTER TABLE property.fee_category ADD COLUMN IF NOT EXISTS module_id uuid REFERENCES property.fee_module(id) ON DELETE SET NULL;
UPDATE property.fee f          SET module_id = m.id FROM property.fee_module m WHERE f.module_id IS NULL AND m.code = f.module_code;
UPDATE property.fee_category ca SET module_id = m.id FROM property.fee_module m WHERE ca.module_id IS NULL AND m.code = ca.module_code;

-- (2) Richer per-financial-year fee line ----------------------------------
ALTER TABLE property.fee_schedule ADD COLUMN IF NOT EXISTS gl_code            text;
ALTER TABLE property.fee_schedule ADD COLUMN IF NOT EXISTS gl_number          text;
ALTER TABLE property.fee_schedule ADD COLUMN IF NOT EXISTS start_date         date;
ALTER TABLE property.fee_schedule ADD COLUMN IF NOT EXISTS end_date           date;
ALTER TABLE property.fee_schedule ADD COLUMN IF NOT EXISTS amount_ex_gst      numeric;
ALTER TABLE property.fee_schedule ADD COLUMN IF NOT EXISTS gst_amount         numeric;
ALTER TABLE property.fee_schedule ADD COLUMN IF NOT EXISTS amount_inc_gst     numeric;
ALTER TABLE property.fee_schedule ADD COLUMN IF NOT EXISTS pensioner_discount numeric;
ALTER TABLE property.fee_schedule ADD COLUMN IF NOT EXISTS pensioner_gst      numeric;
ALTER TABLE property.fee_schedule ADD COLUMN IF NOT EXISTS bond               numeric;

-- Backfill the ex-GST amount from the legacy single `amount` so existing rows
-- (and their quotes/charges) keep working unchanged.
UPDATE property.fee_schedule SET amount_ex_gst = amount WHERE amount_ex_gst IS NULL;
