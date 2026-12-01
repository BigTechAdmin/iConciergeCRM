-- =============================================================================
-- 0077_sr_intake_attachments.sql  —  Service Requests: per-type intake fields,
-- request answers, and file/photo attachments (on requests and comments).
--
--   * sr_type_field   — the structured questions a request type asks at intake
--                       (e.g. Abandoned Vehicles → number plate, how long there).
--                       Data-capture lives on the request TYPE; process/checklists
--                       stay on the workflow.
--   * service_request.intake_data (jsonb)
--                     — the answers to those questions for a given request.
--   * sr_attachment   — photos/documents stored in the database (self-contained,
--                       backed up with the tenant DB). Linked to a request and,
--                       optionally, to a specific comment. is_public marks whether
--                       the file is visible to the customer in the app.
-- Idempotent.
-- =============================================================================

-- --- Per-type intake fields --------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sr_type_field (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type_id      uuid NOT NULL REFERENCES property.sr_request_type(id) ON DELETE CASCADE,
  seq          int NOT NULL DEFAULT 1,
  field_key    text NOT NULL,                       -- stable key used in intake_data
  label        text NOT NULL,
  field_type   text NOT NULL DEFAULT 'text',        -- text|textarea|number|date|select|phone|checkbox
  options      text,                                -- comma-separated choices for select
  is_required  boolean NOT NULL DEFAULT false,
  help_text    text,
  show_public  boolean NOT NULL DEFAULT true,       -- asked in the resident/mobile app too
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (type_id, field_key)
);
CREATE INDEX IF NOT EXISTS idx_sr_type_field_type ON property.sr_type_field (type_id);

-- --- Answers to the intake questions, per request ----------------------------
ALTER TABLE property.service_request
  ADD COLUMN IF NOT EXISTS intake_data jsonb NOT NULL DEFAULT '{}'::jsonb;

-- --- Attachments (photos / documents) ----------------------------------------
CREATE TABLE IF NOT EXISTS property.sr_attachment (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id    uuid NOT NULL REFERENCES property.service_request(id) ON DELETE CASCADE,
  comment_id    uuid REFERENCES property.sr_comment(id) ON DELETE CASCADE,
  filename      text NOT NULL,
  content_type  text NOT NULL DEFAULT 'application/octet-stream',
  byte_size     int NOT NULL DEFAULT 0,
  data          bytea NOT NULL,
  is_public     boolean NOT NULL DEFAULT false,      -- visible to the customer in the app
  uploaded_by   uuid,
  uploaded_name text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sr_attachment_request ON property.sr_attachment (request_id);
CREATE INDEX IF NOT EXISTS idx_sr_attachment_comment ON property.sr_attachment (comment_id);

-- Timestamp triggers for the new mutable table.
DO $$
BEGIN
  EXECUTE 'DROP TRIGGER IF EXISTS trg_sr_type_field_ts ON property.sr_type_field';
  EXECUTE 'CREATE TRIGGER trg_sr_type_field_ts BEFORE INSERT OR UPDATE ON property.sr_type_field FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()';
END $$;
