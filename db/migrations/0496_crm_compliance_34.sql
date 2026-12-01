-- =============================================================================
-- 0496  CRM COMPLIANCE PACK, PARTS 6 AND 7 (build 34, 22 November 2026).
--
--  20  Field service connector: a channel on the outside connections exchange
--      (agency_channel, migration 0469), with its transport (REST, the
--      council's integration platform, or a file), the mapping of request
--      types, statuses and fields, and the work orders it carried.
--  21  SFTP destinations for scheduled reports and integration files, the key
--      sealed in the secret store, and every delivery logged.
--  22  SIEM forwarding: the destination (syslog over TLS in CEF, or Microsoft
--      Sentinel through the Logs Ingestion API), the event types chosen, and a
--      cursor per source so each event is sent once.
--  24  Malware scanning: what was refused, and when the scanner could not be
--      reached.
--  25  The security classification label and colour, council wide and by module.
--  27  Approval for bulk exports: the setting, the requests, approvals and
--      downloads. Scheduled reports wait for approval when the setting is on.
-- Every new table has the audit trigger. Nothing is deleted.
-- =============================================================================

-- ---- 25, 24, 27: one row of security settings --------------------------------------
CREATE TABLE IF NOT EXISTS platform.security_settings (
  id                     smallint PRIMARY KEY DEFAULT 1,
  classification_label   text,
  classification_colour  text,
  classification_modules jsonb NOT NULL DEFAULT '{}'::jsonb,
  scan_enabled           boolean NOT NULL DEFAULT false,
  scan_host              text,
  scan_port              int NOT NULL DEFAULT 3310,
  export_threshold       int,
  export_full_register   boolean NOT NULL DEFAULT true,
  updated_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT security_settings_one_chk CHECK (id = 1),
  CONSTRAINT security_settings_colour_chk CHECK (classification_colour IS NULL OR classification_colour ~ '^#[0-9A-Fa-f]{6}$'),
  CONSTRAINT security_settings_threshold_chk CHECK (export_threshold IS NULL OR export_threshold >= 1)
);
INSERT INTO platform.security_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ---- 24. Uploads refused or held ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.malware_event (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL,
  file_name   text,
  signature   text,
  source      text,
  user_id     uuid,
  detail      text,
  at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT malware_event_kind_chk CHECK (kind IN ('infected','scanner_unavailable'))
);
CREATE INDEX IF NOT EXISTS idx_malware_event_at ON platform.malware_event (at DESC);

-- ---- 27. Export approval --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.export_request (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title         text NOT NULL,
  format        text NOT NULL,
  row_count     int NOT NULL,
  full_register boolean NOT NULL DEFAULT false,
  reason        text,
  payload       jsonb NOT NULL,
  status        text NOT NULL DEFAULT 'pending',
  requested_by  uuid,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text,
  downloaded_at timestamptz,
  download_count int NOT NULL DEFAULT 0,
  CONSTRAINT export_request_status_chk CHECK (status IN ('pending','approved','refused','expired')),
  CONSTRAINT export_request_format_chk CHECK (format IN ('xlsx','docx','pdf','csv'))
);
CREATE INDEX IF NOT EXISTS idx_export_request_status ON platform.export_request (status, requested_at DESC);
ALTER TABLE audit.audit_access DROP CONSTRAINT IF EXISTS audit_access_kind_chk;
ALTER TABLE audit.audit_access ADD CONSTRAINT audit_access_kind_chk
  CHECK (kind IN ('enquiry_export','report_export','integrity_check','seal','signin_export','list_export','export_requested','export_approved','export_refused','export_download'));
ALTER TABLE property.report_schedule
  ADD COLUMN IF NOT EXISTS approved_by uuid,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS sftp_destination text,
  ADD COLUMN IF NOT EXISTS email_too boolean NOT NULL DEFAULT true;

ALTER TABLE property.report_schedule_run DROP CONSTRAINT IF EXISTS report_schedule_run_status_check;
ALTER TABLE property.report_schedule_run ADD CONSTRAINT report_schedule_run_status_check
  CHECK (status IN ('sent','withheld','not_permitted','no_email','failed','awaiting_approval','sftp_queued'));

-- ---- 21. SFTP destinations -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sftp_destination (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL UNIQUE,
  name          text NOT NULL,
  host          text NOT NULL,
  port          int NOT NULL DEFAULT 22,
  username      text NOT NULL,
  private_key   text,
  host_key      text,
  folder        text NOT NULL DEFAULT '/',
  name_pattern  text NOT NULL DEFAULT '{name} {date}.{ext}',
  is_active     boolean NOT NULL DEFAULT true,
  updated_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sftp_destination_code_chk CHECK (code ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  CONSTRAINT sftp_destination_port_chk CHECK (port BETWEEN 1 AND 65535)
);
CREATE TABLE IF NOT EXISTS property.sftp_delivery (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  destination_id  uuid NOT NULL REFERENCES property.sftp_destination(id) ON DELETE CASCADE,
  source          text NOT NULL,
  source_id       text,
  file_name       text NOT NULL,
  content         bytea,
  status          text NOT NULL DEFAULT 'queued',
  attempts        int NOT NULL DEFAULT 0,
  last_error      text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  delivered_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sftp_delivery_status_chk CHECK (status IN ('queued','failed','delivered','gave_up'))
);
CREATE INDEX IF NOT EXISTS idx_sftp_delivery_due ON property.sftp_delivery (status, next_attempt_at);

-- ---- 22. SIEM forwarding ----------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.siem_destination (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code              text NOT NULL UNIQUE,
  name              text NOT NULL,
  kind              text NOT NULL,
  host              text,
  port              int,
  use_tls           boolean NOT NULL DEFAULT true,
  ca_cert           text,
  tenant_id         text,
  client_id         text,
  client_secret     text,
  endpoint          text,
  dcr_id            text,
  stream            text,
  event_types       text[] NOT NULL DEFAULT ARRAY['signin','access','permission','admin','security'],
  is_active         boolean NOT NULL DEFAULT true,
  last_sent_at      timestamptz,
  last_error        text,
  last_error_at     timestamptz,
  sent_count        bigint NOT NULL DEFAULT 0,
  updated_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT siem_destination_kind_chk CHECK (kind IN ('syslog','sentinel')),
  CONSTRAINT siem_destination_code_chk CHECK (code ~ '^[a-z0-9][a-z0-9_-]{0,39}$')
);
CREATE TABLE IF NOT EXISTS platform.siem_cursor (
  destination_id uuid NOT NULL REFERENCES platform.siem_destination(id) ON DELETE CASCADE,
  source         text NOT NULL,
  last_at        timestamptz NOT NULL DEFAULT now(),
  last_key       text NOT NULL DEFAULT '',
  PRIMARY KEY (destination_id, source)
);

-- ---- 20. Field service connector -----------------------------------------------------------------
ALTER TABLE property.agency_channel
  ADD COLUMN IF NOT EXISTS transport        text NOT NULL DEFAULT 'rest',
  ADD COLUMN IF NOT EXISTS file_folder      text,
  ADD COLUMN IF NOT EXISTS sftp_destination text,
  ADD COLUMN IF NOT EXISTS inbound_secret   text,
  ADD COLUMN IF NOT EXISTS auto_send        boolean NOT NULL DEFAULT false;
ALTER TABLE property.agency_channel DROP CONSTRAINT IF EXISTS agency_channel_transport_chk;
ALTER TABLE property.agency_channel ADD CONSTRAINT agency_channel_transport_chk CHECK (transport IN ('rest','platform','file'));
INSERT INTO property.agency_channel (code, label, agency) VALUES
  ('field_service', 'Field service or works system (work orders out, status and completion back)', 'Field service system')
ON CONFLICT (code) DO NOTHING;
CREATE TABLE IF NOT EXISTS property.field_service_map (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL,
  local_value  text NOT NULL,
  remote_value text NOT NULL,
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT field_service_map_kind_chk CHECK (kind IN ('type','status_in','field','priority')),
  CONSTRAINT uq_field_service_map UNIQUE (kind, local_value)
);
ALTER TABLE property.service_request ADD COLUMN IF NOT EXISTS field_work_order text;

-- ---- Audit ------------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['platform.security_settings','platform.export_request','property.field_service_map'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%2$s ON %1$s', t, split_part(t, '.', 2));
    EXECUTE format('CREATE TRIGGER trg_audit_%2$s AFTER INSERT OR UPDATE OR DELETE ON %1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t, split_part(t, '.', 2));
  END LOOP;
END $$;
-- The credentials are sealed, and are left out of the audit copy as well.
DROP TRIGGER IF EXISTS trg_audit_sftp_destination ON property.sftp_destination;
CREATE TRIGGER trg_audit_sftp_destination AFTER INSERT OR UPDATE OR DELETE ON property.sftp_destination
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('code', 'private_key');
DROP TRIGGER IF EXISTS trg_audit_siem_destination ON platform.siem_destination;
CREATE TRIGGER trg_audit_siem_destination AFTER INSERT OR UPDATE OR DELETE ON platform.siem_destination
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('code', 'client_secret');
DROP TRIGGER IF EXISTS trg_audit_agency_channel ON property.agency_channel;
CREATE TRIGGER trg_audit_agency_channel AFTER INSERT OR UPDATE OR DELETE ON property.agency_channel
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('code', 'api_key,inbound_secret');
