-- =============================================================================
-- 0083_fee_scale.sql  —  statutory DA fee scales + saved fee quotes.
--
-- NSW development-application fees are set by a regulated SCALE on the estimated
-- cost of works: a series of cost BANDS, each a base fee plus a marginal rate per
-- $1,000 (or part) over the band floor. This models that scale so the lodgement
-- fee is calculated, and lets a fee QUOTE be prepared and saved for a large DA and
-- recalled later (then applied to the application as a fee).
--
--   * da_fee_scale       — a named scale (optionally per development category)
--   * da_fee_scale_band  — the cost bands (floor, ceiling, base fee, rate/$1000)
--   * da_fee_quote       — a saved fee quote for an estimated cost
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.da_fee_scale (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         text UNIQUE NOT NULL,
  name         text NOT NULL,
  category     text,                                 -- null = applies to any development category
  description  text,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.da_fee_scale_band (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scale_id      uuid NOT NULL REFERENCES property.da_fee_scale(id) ON DELETE CASCADE,
  min_cost      numeric NOT NULL DEFAULT 0,           -- band floor (inclusive)
  max_cost      numeric,                              -- band ceiling (inclusive); null = no upper bound
  base_fee      numeric NOT NULL DEFAULT 0,
  rate_per_1000 numeric NOT NULL DEFAULT 0,           -- $ per $1,000 (or part) of cost over the floor
  sort_order    int NOT NULL DEFAULT 100,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fee_band_scale ON property.da_fee_scale_band (scale_id);

CREATE TABLE IF NOT EXISTS property.da_fee_quote (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_number   text UNIQUE NOT NULL,
  application_id uuid REFERENCES property.da_application(id) ON DELETE SET NULL,
  scale_id       uuid REFERENCES property.da_fee_scale(id),
  estimated_cost numeric NOT NULL DEFAULT 0,
  computed_fee   numeric NOT NULL DEFAULT 0,
  description    text,
  status         text NOT NULL DEFAULT 'draft',       -- draft | applied
  applied_fee_id uuid,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fee_quote_app ON property.da_fee_quote (application_id);

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('FEE_QUOTE_NUMBER', 'Fee Quote Number', 'FQ', 1, 5)
ON CONFLICT (code) DO NOTHING;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['da_fee_scale','da_fee_scale_band','da_fee_quote'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
END $$;
