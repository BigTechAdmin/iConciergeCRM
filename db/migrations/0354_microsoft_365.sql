-- =============================================================================
-- 0354  MICROSOFT 365: EXCHANGE CALENDARS AND SHAREPOINT DOCUMENTS
--
-- Requirements list v0.1, Release 1, M02 WP17.15 / WP17.17: integration with
-- Microsoft 365, Exchange for email and calendar and SharePoint or OneDrive for
-- documents. Email has gone through Microsoft Graph since it was built; this
-- uses the same app registration for the rest.
--
--   Calendar   an appointment booked with a host whose Exchange mailbox is
--              named is put in that mailbox's calendar, moved when the
--              appointment moves, and removed when it is cancelled.
--   SharePoint a document attached to a record in a register the council names
--              is also filed in a SharePoint document library, in a folder for
--              the register and the record, and the record shows the link.
--
-- Both are off until switched on, both are best-effort beside the work they
-- follow (a booking is never refused because Exchange did not answer), and each
-- row records what happened, so a failure is visible and can be retried.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.m365_settings (
  id                     int PRIMARY KEY DEFAULT 1,
  calendar_enabled       boolean NOT NULL DEFAULT false,
  calendar_time_zone     text NOT NULL DEFAULT 'Australia/Sydney',
  sharepoint_enabled     boolean NOT NULL DEFAULT false,
  sharepoint_drive_id    text,
  sharepoint_root        text NOT NULL DEFAULT 'LGERP',
  sharepoint_registers   text[] NOT NULL DEFAULT '{}',
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT m365_settings_singleton CHECK (id = 1),
  CONSTRAINT m365_drive_chk CHECK (NOT sharepoint_enabled OR btrim(COALESCE(sharepoint_drive_id, '')) <> '')
);
INSERT INTO property.m365_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE property.appointment_host ADD COLUMN IF NOT EXISTS calendar_upn text;
ALTER TABLE property.appointment ADD COLUMN IF NOT EXISTS calendar_event_id text;
ALTER TABLE property.appointment ADD COLUMN IF NOT EXISTS calendar_synced_at timestamptz;
ALTER TABLE property.appointment ADD COLUMN IF NOT EXISTS calendar_error text;

ALTER TABLE property.attachment ADD COLUMN IF NOT EXISTS sharepoint_item_id text;
ALTER TABLE property.attachment ADD COLUMN IF NOT EXISTS sharepoint_url text;
ALTER TABLE property.attachment ADD COLUMN IF NOT EXISTS sharepoint_synced_at timestamptz;
ALTER TABLE property.attachment ADD COLUMN IF NOT EXISTS sharepoint_error text;
CREATE INDEX IF NOT EXISTS idx_attachment_sharepoint_error ON property.attachment (created_at) WHERE sharepoint_error IS NOT NULL;

DROP TRIGGER IF EXISTS trg_audit_m365_settings ON property.m365_settings;
CREATE TRIGGER trg_audit_m365_settings AFTER INSERT OR UPDATE OR DELETE ON property.m365_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', '');
