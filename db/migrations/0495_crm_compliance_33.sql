-- =============================================================================
-- 0495  CRM COMPLIANCE PACK, PARTS 3, 4 AND 5 (build 33, 22 November 2026).
--
--  10  Related requests: links between requests (related, duplicate of, caused
--      by), shown on both, removed with a reason. Nothing is deleted.
--  11  Parent and child requests use the columns requests already have
--      (service_request.group_parent_id and is_group, which triage fills), so
--      the Group Requests list shows both. Nothing new is needed for them.
--  12  Knowledge article approval: a council setting, the approval history,
--      and who submitted and approved each article. Off unless switched on.
--  13  @mentions in internal notes, notified through the staff notifications
--      added in build 32.
--  14  A switch on a request that stops automated customer messages.
--  15  Breach reasons: the council's list, the setting (off, optional or
--      required) beside the other service level settings, and the reason on
--      the request.
--  16  Social media and other inbound channels: channels, the messages they
--      carried, and who each sender is in the customer register. A message is
--      also a communication on the request and the customer, so 'social' joins
--      the communication kinds.
--  17  Scheduled reports can be sent as Word.
--  18  Configuration promotion: each package imported, what it changed, and
--      the rows as they were before, so an import can be reversed.
--  19  A request's point can come from a pin the resident placed on a map.
--
-- Every new configuration table has the audit trigger.
-- =============================================================================

-- ---- 10. Related requests ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sr_request_link (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id       uuid NOT NULL REFERENCES property.service_request(id),
  other_request_id uuid NOT NULL REFERENCES property.service_request(id),
  relationship     text NOT NULL,
  note             text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  removed_at       timestamptz,
  removed_by       uuid,
  removed_reason   text,
  CONSTRAINT sr_request_link_rel_chk CHECK (relationship IN ('related','duplicate_of','caused_by')),
  CONSTRAINT sr_request_link_self_chk CHECK (request_id <> other_request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sr_request_link_live ON property.sr_request_link (LEAST(request_id, other_request_id), GREATEST(request_id, other_request_id)) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sr_request_link_a ON property.sr_request_link (request_id);
CREATE INDEX IF NOT EXISTS idx_sr_request_link_b ON property.sr_request_link (other_request_id);
CREATE INDEX IF NOT EXISTS idx_service_request_group_parent ON property.service_request (group_parent_id) WHERE group_parent_id IS NOT NULL;

-- ---- 12. Knowledge article approval ---------------------------------------------------
CREATE TABLE IF NOT EXISTS property.kb_settings (
  id                  smallint PRIMARY KEY DEFAULT 1,
  approval_required   boolean NOT NULL DEFAULT false,
  author_may_approve  boolean NOT NULL DEFAULT false,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid,
  CONSTRAINT kb_settings_one_chk CHECK (id = 1)
);
INSERT INTO property.kb_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
ALTER TABLE property.kb_article
  ADD COLUMN IF NOT EXISTS submitted_at timestamptz,
  ADD COLUMN IF NOT EXISTS submitted_by uuid,
  ADD COLUMN IF NOT EXISTS approved_at  timestamptz,
  ADD COLUMN IF NOT EXISTS approved_by  uuid;
CREATE TABLE IF NOT EXISTS property.kb_article_approval (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id  uuid NOT NULL REFERENCES property.kb_article(id) ON DELETE CASCADE,
  action      text NOT NULL,
  comment     text,
  acted_by    uuid,
  acted_name  text,
  acted_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kb_article_approval_action_chk CHECK (action IN ('submitted','approved','sent_back','published','archived','withdrawn'))
);
CREATE INDEX IF NOT EXISTS idx_kb_article_approval ON property.kb_article_approval (article_id, acted_at);

-- ---- 13. @mentions ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sr_comment_mention (
  comment_id  uuid NOT NULL REFERENCES property.sr_comment(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, user_id)
);

-- ---- 14. Stop automated messages for one request -------------------------------------
ALTER TABLE property.service_request
  ADD COLUMN IF NOT EXISTS auto_messages_off    boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_messages_reason text,
  ADD COLUMN IF NOT EXISTS auto_messages_by     uuid,
  ADD COLUMN IF NOT EXISTS auto_messages_at     timestamptz;

-- ---- 15. Breach reasons ----------------------------------------------------------------
ALTER TABLE property.sr_sla_settings ADD COLUMN IF NOT EXISTS breach_reason_mode text NOT NULL DEFAULT 'optional';
ALTER TABLE property.sr_sla_settings DROP CONSTRAINT IF EXISTS sr_sla_settings_breach_mode_chk;
ALTER TABLE property.sr_sla_settings ADD CONSTRAINT sr_sla_settings_breach_mode_chk CHECK (breach_reason_mode IN ('off','optional','required'));
CREATE TABLE IF NOT EXISTS property.sr_breach_reason (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  label       text NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 0,
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.sr_breach_reason (code, label, sort_order) VALUES
  ('WAITING_CUSTOMER', 'Waiting on the customer', 10),
  ('WAITING_THIRD_PARTY', 'Waiting on a contractor or another authority', 20),
  ('WEATHER', 'Weather or site conditions', 30),
  ('RESOURCES', 'Staff or resources not available', 40),
  ('COMPLEXITY', 'More work than first thought', 50),
  ('OTHER', 'Other (say why)', 90)
ON CONFLICT (code) DO NOTHING;
ALTER TABLE property.service_request
  ADD COLUMN IF NOT EXISTS breach_reason_code text,
  ADD COLUMN IF NOT EXISTS breach_reason_text text,
  ADD COLUMN IF NOT EXISTS breach_reason_by   uuid,
  ADD COLUMN IF NOT EXISTS breach_reason_at   timestamptz;

-- ---- 16. Social media and other inbound channels ------------------------------------------
CREATE TABLE IF NOT EXISTS property.social_channel (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL UNIQUE,
  name             text NOT NULL,
  platform         text NOT NULL,
  page_id          text,
  reply_url        text,
  default_type_id  uuid REFERENCES property.sr_request_type(id) ON DELETE SET NULL,
  -- Sealed in the secret store like every other credential, never sent to a browser.
  access_token     text,
  app_secret       text,
  verify_token     text,
  signing_secret   text,
  is_active        boolean NOT NULL DEFAULT true,
  last_message_at  timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  CONSTRAINT social_channel_platform_chk CHECK (platform IN ('facebook','generic')),
  CONSTRAINT social_channel_code_chk CHECK (code ~ '^[a-z0-9][a-z0-9_-]{0,39}$')
);
CREATE TABLE IF NOT EXISTS property.social_message (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id       uuid NOT NULL REFERENCES property.social_channel(id) ON DELETE CASCADE,
  direction        text NOT NULL,
  conversation_id  text,
  external_id      text,
  sender_id        text,
  sender_name      text,
  body             text,
  request_id       uuid REFERENCES property.service_request(id) ON DELETE SET NULL,
  customer_id      uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  outcome          text,
  detail           text,
  sent_by          uuid,
  occurred_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT social_message_dir_chk CHECK (direction IN ('inbound','outbound'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_social_message_ext ON property.social_message (channel_id, external_id) WHERE external_id IS NOT NULL AND direction = 'inbound';
CREATE INDEX IF NOT EXISTS idx_social_message_conv ON property.social_message (channel_id, conversation_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_social_message_request ON property.social_message (request_id, occurred_at DESC);
CREATE TABLE IF NOT EXISTS property.social_identity (
  channel_id   uuid NOT NULL REFERENCES property.social_channel(id) ON DELETE CASCADE,
  sender_id    text NOT NULL,
  customer_id  uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  linked_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, sender_id)
);
ALTER TABLE property.communication DROP CONSTRAINT IF EXISTS communication_kind_chk;
ALTER TABLE property.communication ADD CONSTRAINT communication_kind_chk CHECK (kind IN ('note','phone','email','sms','letter','meeting','notice','social'));

-- ---- 19. A point the resident placed on a map -------------------------------------------
ALTER TABLE property.service_request DROP CONSTRAINT IF EXISTS service_request_loc_source_chk;
ALTER TABLE property.service_request ADD CONSTRAINT service_request_loc_source_chk
  CHECK (location_source IS NULL OR location_source IN ('photo','device','property','staff','map'));

-- ---- 17. Word for scheduled reports -------------------------------------------------------
ALTER TABLE property.report_schedule DROP CONSTRAINT IF EXISTS report_schedule_format_check;
ALTER TABLE property.report_schedule ADD CONSTRAINT report_schedule_format_check CHECK (format IN ('xlsx','csv','pdf','docx'));

-- ---- 18. Configuration promotion ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.config_transfer (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  package_hash       text NOT NULL,
  source_environment text,
  exported_by_name   text,
  exported_at        timestamptz,
  sections           text[] NOT NULL DEFAULT '{}',
  summary            jsonb NOT NULL DEFAULT '{}'::jsonb,
  before_images      jsonb NOT NULL DEFAULT '[]'::jsonb,
  status             text NOT NULL DEFAULT 'applied',
  imported_by        uuid,
  imported_by_name   text,
  imported_at        timestamptz NOT NULL DEFAULT now(),
  reversed_by        uuid,
  reversed_at        timestamptz,
  reverse_note       text,
  CONSTRAINT config_transfer_status_chk CHECK (status IN ('applied','reversed'))
);

-- ---- Audit -----------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sr_request_link','kb_settings','kb_article_approval','sr_comment_mention','sr_breach_reason',
                           'social_channel','social_message','social_identity'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
DROP TRIGGER IF EXISTS trg_audit_config_transfer ON platform.config_transfer;
CREATE TRIGGER trg_audit_config_transfer AFTER INSERT OR UPDATE OR DELETE ON platform.config_transfer FOR EACH ROW EXECUTE FUNCTION audit.log_change();
