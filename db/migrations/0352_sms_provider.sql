-- =============================================================================
-- 0352  AN SMS PROVIDER BEHIND THE TEXTS
--
-- Requirements list v0.1, Release 1, M03 BR-E03: the SMS provider, configurable
-- SMS by notification category, and where each sub-processor is hosted.
--
-- Until now every text was a simulator: written to the resident's
-- communications timeline and sent nowhere. A council can now connect a
-- provider:
--   messagemedia   MessageMedia (Sinch) REST messages API, Basic authentication
--                  with the API key and secret;
--   generic_http   any HTTPS endpoint that takes {to, from, text} as JSON with a
--                  bearer key, for a council's own gateway or a provider of its
--                  choosing.
-- The key is sealed like every other credential. The council records where
-- the provider holds data, which the sub-processor register reports. The
-- per-category choice of channels is unchanged (notification categories).
-- Live sending is refused outside production, as every outbound channel is.
-- =============================================================================
ALTER TABLE property.messaging_settings ADD COLUMN IF NOT EXISTS sms_provider text NOT NULL DEFAULT 'none';
ALTER TABLE property.messaging_settings ADD COLUMN IF NOT EXISTS sms_api_url text;
ALTER TABLE property.messaging_settings ADD COLUMN IF NOT EXISTS sms_api_username text;
ALTER TABLE property.messaging_settings ADD COLUMN IF NOT EXISTS sms_api_key text;
ALTER TABLE property.messaging_settings ADD COLUMN IF NOT EXISTS sms_data_location text;
DO $$ BEGIN
  ALTER TABLE property.messaging_settings ADD CONSTRAINT messaging_sms_provider_chk CHECK (sms_provider IN ('none', 'messagemedia', 'generic_http'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
INSERT INTO property.messaging_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
DROP TRIGGER IF EXISTS trg_audit_messaging_settings ON property.messaging_settings;
CREATE TRIGGER trg_audit_messaging_settings AFTER INSERT OR UPDATE OR DELETE ON property.messaging_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', 'sms_api_key');
