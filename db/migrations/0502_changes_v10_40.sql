-- Build 40 (Changes for Claude version 10).
-- Clickatell as an SMS provider, alongside MessageMedia and a generic HTTPS gateway.
-- The check is replaced by a wider one: nothing stored is changed.
ALTER TABLE property.messaging_settings DROP CONSTRAINT IF EXISTS messaging_sms_provider_chk;
ALTER TABLE property.messaging_settings DROP CONSTRAINT IF EXISTS messaging_settings_sms_provider_check;
ALTER TABLE property.messaging_settings ADD CONSTRAINT messaging_sms_provider_chk
  CHECK (sms_provider = ANY (ARRAY['none'::text, 'messagemedia'::text, 'clickatell'::text, 'generic_http'::text]));
