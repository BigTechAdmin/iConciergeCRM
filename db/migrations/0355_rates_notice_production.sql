-- =============================================================================
-- 0355  RATES NOTICES THROUGH A NOTICE PRODUCTION SUPPLIER (ZIPFORM)
--
-- Requirements list v0.1, Release 2, M06 WP01.01 and WP01.27.
--
-- WP01.01: the data for annual, instalment, interim and final notices, extracted
-- as a print file for the council's notice production supplier.
-- WP01.27: what the supplier sends back (which notices were printed, emailed or
-- returned, and the finished PDF of each) is matched to the notice it belongs to,
-- so the notice can be shown to the ratepayer in the resident app without
-- anybody reconciling two systems by hand.
--
-- A ratepayer can ask for their notices by email instead of post. The extract
-- carries that choice and the address to the supplier.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.notice_extract_run (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_at            timestamptz NOT NULL DEFAULT now(),
  run_by            uuid,
  financial_year_id uuid REFERENCES property.financial_year(id),
  notice_type       text NOT NULL,
  layout            text NOT NULL,
  notice_count      int NOT NULL DEFAULT 0,
  line_count        int NOT NULL DEFAULT 0,
  total_due         numeric NOT NULL DEFAULT 0,
  file_name         text,
  file_sha256       text,
  CONSTRAINT notice_extract_layout_chk CHECK (layout IN ('zipform_records', 'flat_csv'))
);

CREATE TABLE IF NOT EXISTS property.notice_return_run (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_at      timestamptz NOT NULL DEFAULT now(),
  run_by      uuid,
  kind        text NOT NULL,
  file_name   text,
  rows        int NOT NULL DEFAULT 0,
  matched     int NOT NULL DEFAULT 0,
  unmatched   int NOT NULL DEFAULT 0,
  detail      jsonb NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT notice_return_kind_chk CHECK (kind IN ('status', 'documents'))
);

ALTER TABLE property.rate_notice
  ADD COLUMN IF NOT EXISTS extract_run_id         uuid REFERENCES property.notice_extract_run(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivery_channel       text,
  ADD COLUMN IF NOT EXISTS production_status      text,
  ADD COLUMN IF NOT EXISTS production_note        text,
  ADD COLUMN IF NOT EXISTS produced_at            timestamptz,
  ADD COLUMN IF NOT EXISTS document_attachment_id uuid REFERENCES property.attachment(id) ON DELETE SET NULL;
DO $$ BEGIN
  ALTER TABLE property.rate_notice ADD CONSTRAINT rate_notice_delivery_chk CHECK (delivery_channel IS NULL OR delivery_channel IN ('mail', 'email'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE property.rate_notice ADD CONSTRAINT rate_notice_production_chk CHECK (production_status IS NULL OR production_status IN ('printed', 'emailed', 'returned', 'failed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS idx_rate_notice_extract ON property.rate_notice (extract_run_id);

-- The ratepayer's own choice, made in the resident app or by a rates officer.
ALTER TABLE property.customer
  ADD COLUMN IF NOT EXISTS rates_notice_by_email boolean NOT NULL DEFAULT false;

-- What the supplier needs that the notice settings did not yet hold.
ALTER TABLE property.rates_settings
  ADD COLUMN IF NOT EXISTS notice_supplier text NOT NULL DEFAULT 'Zipform',
  ADD COLUMN IF NOT EXISTS notice_layout   text NOT NULL DEFAULT 'zipform_records';
DO $$ BEGIN
  ALTER TABLE property.rates_settings ADD CONSTRAINT rates_settings_notice_layout_chk CHECK (notice_layout IN ('zipform_records', 'flat_csv'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DROP TRIGGER IF EXISTS trg_audit_notice_extract_run ON property.notice_extract_run;
CREATE TRIGGER trg_audit_notice_extract_run AFTER INSERT OR UPDATE OR DELETE ON property.notice_extract_run FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_notice_return_run ON property.notice_return_run;
CREATE TRIGGER trg_audit_notice_return_run AFTER INSERT OR UPDATE OR DELETE ON property.notice_return_run FOR EACH ROW EXECUTE FUNCTION audit.log_change();
