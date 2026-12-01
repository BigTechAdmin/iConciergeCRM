-- =============================================================================
-- 0115_venue_details_fees.sql — richer, easily-amended venue records: an
-- amenities list (kitchen, parking, disabled access, AV, …) shown on the cards,
-- contact + hire-condition detail, and — importantly — hire fees driven from the
-- central Fees & Charges module. A venue links its hourly / daily / session /
-- bond charges to fee catalogue items; the amount then comes from the adopted
-- fee schedule (GST handled centrally, indexed each year), with the venue's own
-- numeric rate kept only as a manual fallback. Idempotent.
-- =============================================================================

ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS amenities      jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS hire_conditions text;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS access_notes   text;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS contact_name   text;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS contact_phone  text;
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS contact_email  text;

-- Fee-catalogue links (drive pricing from the Fees module).
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS hourly_fee_id  uuid REFERENCES property.fee(id);
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS daily_fee_id   uuid REFERENCES property.fee(id);
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS session_fee_id uuid REFERENCES property.fee(id);
ALTER TABLE property.venue ADD COLUMN IF NOT EXISTS bond_fee_id    uuid REFERENCES property.fee(id);

-- Backfill demo amenities so existing installs get rich cards.
UPDATE property.venue SET amenities = '["kitchen","restroom","tables","chairs","aircon","av","parking","disabled"]'::jsonb
  WHERE code = 'VEN_TOWNHALL' AND amenities = '[]'::jsonb;
UPDATE property.venue SET amenities = '["restroom","tables","chairs","aircon","av","wifi","disabled"]'::jsonb
  WHERE code = 'VEN_MEETING' AND amenities = '[]'::jsonb;
