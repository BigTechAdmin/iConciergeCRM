-- =============================================================================
-- 0145_community_crm.sql — Community & Stakeholder Engagement CRM.
--
-- Replaces the council's ad-hoc "community contacts" spreadsheet with a central,
-- secure contact database that maps directly to how the Customer Experience team
-- already works:
--   • organisations (the nature of each group — charity, school, consulate, …)
--     and the people who represent them;
--   • segments — the Y/N tag columns from the spreadsheet (Consulates, Previous
--     Grant Recipients, Resident Groups, Schools, advisory committees, …) — so the
--     list can be filtered/segmented any way the team needs;
--   • grant history against a contact/organisation (past applications & awards);
--   • mail-out + SMS campaigns to a chosen segment, with a per-recipient send log;
--   • reminders for events/deadlines and a periodic "please update your details"
--     prompt that flags contacts whose details are going stale.
--
-- Everything is per-council (schema `property`), audited, and idempotent.
-- =============================================================================

-- --- Organisations -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.community_organisation (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          citext NOT NULL,
  org_type      text,                    -- charity | school | consulate | religious | club | resident_group | government | business | community | other
  industry      text,                    -- free-text nature/industry
  website       text,
  email         text,
  phone         text,
  address_line1 text,
  address_line2 text,
  suburb        text,
  state         text DEFAULT 'NSW',
  postcode      text,
  in_lga        boolean,                 -- inside the council LGA (the "in LGA" column)
  source        text,
  notes         text,
  is_active     boolean NOT NULL DEFAULT true,
  created_by    uuid,
  updated_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_comm_org_name ON property.community_organisation (name);
CREATE INDEX IF NOT EXISTS idx_comm_org_type ON property.community_organisation (org_type);

-- --- Contacts (people) --------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.community_contact (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id   uuid REFERENCES property.community_organisation(id) ON DELETE SET NULL,
  title             text,
  first_name        text,
  surname           text,
  position          text,                -- their role at the organisation
  email             text,
  phone             text,
  mobile            text,
  address_line1     text,
  address_line2     text,
  suburb            text,
  state             text DEFAULT 'NSW',
  postcode          text,
  in_lga            boolean,
  website           text,
  preferred_channel text NOT NULL DEFAULT 'email',  -- email | sms | post
  consent_email     boolean NOT NULL DEFAULT true,  -- may receive mail-outs
  consent_sms       boolean NOT NULL DEFAULT true,  -- may receive SMS
  unsubscribed      boolean NOT NULL DEFAULT false,  -- opted out of all messaging
  source            text,
  notes             text,
  last_verified_at  timestamptz,          -- when the contact last confirmed their details
  verify_token      uuid DEFAULT gen_random_uuid(),  -- token for a self-service "update details" link
  is_active         boolean NOT NULL DEFAULT true,
  date_entered      date NOT NULL DEFAULT current_date,
  created_by        uuid,
  updated_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_contact_channel_chk CHECK (preferred_channel IN ('email','sms','post'))
);
CREATE INDEX IF NOT EXISTS idx_comm_contact_org  ON property.community_contact (organisation_id);
CREATE INDEX IF NOT EXISTS idx_comm_contact_name ON property.community_contact (surname, first_name);
CREATE INDEX IF NOT EXISTS idx_comm_contact_email ON property.community_contact (lower(email));

-- --- Segments (the tag columns) ----------------------------------------------
CREATE TABLE IF NOT EXISTS property.community_segment (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        citext UNIQUE NOT NULL,
  name        text NOT NULL,
  grouping    text,                       -- for tidy display (Committees, Schools, Civic, …)
  description text,
  sort_order  int NOT NULL DEFAULT 100,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.community_contact_segment (
  contact_id  uuid NOT NULL REFERENCES property.community_contact(id) ON DELETE CASCADE,
  segment_id  uuid NOT NULL REFERENCES property.community_segment(id) ON DELETE CASCADE,
  added_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (contact_id, segment_id)
);
CREATE INDEX IF NOT EXISTS idx_comm_cs_segment ON property.community_contact_segment (segment_id);

-- --- Grant history (past applications & awards) ------------------------------
CREATE TABLE IF NOT EXISTS property.community_grant_history (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id      uuid REFERENCES property.community_contact(id) ON DELETE CASCADE,
  organisation_id uuid REFERENCES property.community_organisation(id) ON DELETE CASCADE,
  grant_name      text NOT NULL,
  program         text,
  financial_year  text,
  amount          numeric(14,2),
  status          text NOT NULL DEFAULT 'applied',  -- applied | awarded | declined | acquitted
  decision_date   date,
  notes           text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_grant_status_chk CHECK (status IN ('applied','awarded','declined','acquitted'))
);
CREATE INDEX IF NOT EXISTS idx_comm_grant_contact ON property.community_grant_history (contact_id);
CREATE INDEX IF NOT EXISTS idx_comm_grant_org     ON property.community_grant_history (organisation_id);

-- --- Campaigns (mail-outs & SMS) ---------------------------------------------
CREATE TABLE IF NOT EXISTS property.community_campaign (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  channel         text NOT NULL DEFAULT 'email',   -- email | sms | post
  subject         text,
  body            text,
  audience        jsonb NOT NULL DEFAULT '{}'::jsonb,  -- filter: {segmentIds:[], orgType, inLga, suburb, consentOnly}
  status          text NOT NULL DEFAULT 'draft',   -- draft | scheduled | sent
  scheduled_for   timestamptz,
  sent_at         timestamptz,
  recipient_count int NOT NULL DEFAULT 0,
  sent_count      int NOT NULL DEFAULT 0,
  failed_count    int NOT NULL DEFAULT 0,
  created_by      uuid,
  updated_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_campaign_channel_chk CHECK (channel IN ('email','sms','post')),
  CONSTRAINT community_campaign_status_chk  CHECK (status IN ('draft','scheduled','sent'))
);

CREATE TABLE IF NOT EXISTS property.community_campaign_recipient (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id  uuid NOT NULL REFERENCES property.community_campaign(id) ON DELETE CASCADE,
  contact_id   uuid REFERENCES property.community_contact(id) ON DELETE SET NULL,
  channel      text NOT NULL,
  to_address   text,                       -- snapshot of the email/mobile at send time
  status       text NOT NULL DEFAULT 'queued',  -- queued | sent | failed | skipped
  error        text,
  sent_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_comm_campaign_rcpt ON property.community_campaign_recipient (campaign_id);

-- --- Reminders (events / deadlines / periodic detail-refresh prompt) ----------
CREATE TABLE IF NOT EXISTS property.community_reminder (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title        text NOT NULL,
  kind         text NOT NULL DEFAULT 'event',   -- event | deadline | activity | update_details
  due_date     date,
  lead_days    int NOT NULL DEFAULT 7,           -- how many days ahead it becomes "due to send"
  channel      text NOT NULL DEFAULT 'email',    -- email | sms
  audience     jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes        text,
  is_active    boolean NOT NULL DEFAULT true,
  last_run_at  timestamptz,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_reminder_kind_chk CHECK (kind IN ('event','deadline','activity','update_details')),
  CONSTRAINT community_reminder_channel_chk CHECK (channel IN ('email','sms'))
);

-- --- Settings (single-row per council) ---------------------------------------
CREATE TABLE IF NOT EXISTS property.community_settings (
  id                   int PRIMARY KEY DEFAULT 1,
  email_from_name      text NOT NULL DEFAULT 'Council',
  email_from_address   text NOT NULL DEFAULT 'community@council.example',
  sms_sender_id        text NOT NULL DEFAULT 'Council',
  gateway_mode         text NOT NULL DEFAULT 'simulator',   -- simulator | live
  update_prompt_months int  NOT NULL DEFAULT 12,            -- flag contacts not verified in this many months
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_settings_singleton CHECK (id = 1),
  CONSTRAINT community_settings_mode_chk CHECK (gateway_mode IN ('simulator','live'))
);
INSERT INTO property.community_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- --- Timestamps + audit triggers ---------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_comm_org_ts') THEN
    CREATE TRIGGER trg_comm_org_ts       BEFORE INSERT OR UPDATE ON property.community_organisation      FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
    CREATE TRIGGER trg_comm_contact_ts   BEFORE INSERT OR UPDATE ON property.community_contact           FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
    CREATE TRIGGER trg_comm_segment_ts   BEFORE INSERT OR UPDATE ON property.community_segment           FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
    CREATE TRIGGER trg_comm_grant_ts     BEFORE INSERT OR UPDATE ON property.community_grant_history     FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
    CREATE TRIGGER trg_comm_campaign_ts  BEFORE INSERT OR UPDATE ON property.community_campaign          FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
    CREATE TRIGGER trg_comm_reminder_ts  BEFORE INSERT OR UPDATE ON property.community_reminder          FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_audit_comm_contact') THEN
    CREATE TRIGGER trg_audit_comm_org     AFTER INSERT OR UPDATE OR DELETE ON property.community_organisation  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
    CREATE TRIGGER trg_audit_comm_contact AFTER INSERT OR UPDATE OR DELETE ON property.community_contact       FOR EACH ROW EXECUTE FUNCTION audit.log_change();
    CREATE TRIGGER trg_audit_comm_campaign AFTER INSERT OR UPDATE OR DELETE ON property.community_campaign     FOR EACH ROW EXECUTE FUNCTION audit.log_change();
  END IF;
END $$;

-- --- Permissions --------------------------------------------------------------
-- Full access for records/rates officers; read-only for finance/read_only roles.
UPDATE platform.app_role SET permissions = array_append(permissions, 'community.*')
  WHERE code IN ('records_officer','rates_officer') AND NOT ('community.*' = ANY(permissions)) AND NOT ('*' = ANY(permissions));
UPDATE platform.app_role SET permissions = array_append(permissions, 'community.view')
  WHERE code IN ('finance_officer','read_only')
    AND NOT ('community.view' = ANY(permissions)) AND NOT ('*' = ANY(permissions));
