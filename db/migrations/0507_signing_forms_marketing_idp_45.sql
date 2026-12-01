-- =============================================================================
-- 0507  Signatures, form analytics, marketing and identity (build 45):
--       FRM-05, FRM-07, MKT-02, MKT-04, MKT-05, NF08 and NF09.
--
--   Signatures   a document generated from a record (a letter template, now
--                also on a venue booking) signed by its parties in order:
--                drawn or typed, with name, time, IP, device and a hash chain;
--                a certificate page; filed to the record and so to the EDRMS.
--                DocuSign and Adobe Acrobat Sign as optional connectors, off.
--                A signature field on Form Builder forms.
--   Form analytics  what happens on a Form Builder form before it is sent
--                (views, starts, saves, page and field reached), drafts saved
--                for later, and the stages a submission goes through after.
--   Marketing    approval of mail-outs and newsletters (two-person rule),
--                a newsletter of content blocks, test sends, scheduling;
--                bounces and complaints, suppression, one-click unsubscribe
--                and a preference centre; open and click tracking (off) and
--                engagement by segment.
--   Identity     any number of identity providers of either protocol, each
--                with its own button, groups and domains, and the email first
--                sign-in that sends a person to their provider.
--
-- Add-only. DROP CONSTRAINT only to widen a list of allowed values. Every new
-- connector and tracking switch arrives off.
-- =============================================================================

-- ---- SIGNATURES ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sign_settings (
  id               int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  provider         text NOT NULL DEFAULT 'native' CHECK (provider IN ('native','docusign','adobe')),
  base_url         text,
  account_id       text,
  access_token     text,
  reminder_days    int NOT NULL DEFAULT 3 CHECK (reminder_days BETWEEN 1 AND 30),
  max_reminders    int NOT NULL DEFAULT 3 CHECK (max_reminders BETWEEN 0 AND 10),
  expire_days      int NOT NULL DEFAULT 30 CHECK (expire_days BETWEEN 1 AND 365),
  edrms_doc_type   text NOT NULL DEFAULT 'signed_agreement',
  updated_at       timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.sign_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS property.sign_request (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference        text NOT NULL UNIQUE,
  title            text NOT NULL,
  entity_code      text,
  record_id        uuid,
  customer_id      uuid REFERENCES property.customer(id),
  document_html    text NOT NULL,
  document_pdf     bytea NOT NULL,
  document_hash    text NOT NULL,
  status           text NOT NULL DEFAULT 'out' CHECK (status IN ('out','completed','declined','cancelled','expired')),
  provider         text NOT NULL DEFAULT 'native' CHECK (provider IN ('native','docusign','adobe')),
  provider_ref     text,
  provider_status  text,
  provider_error   text,
  signed_pdf       bytea,
  signed_hash      text,
  attachment_id    uuid,
  letter_sent_id   uuid,
  expires_on       date,
  completed_at     timestamptz,
  cancelled_reason text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE SEQUENCE IF NOT EXISTS meta.seq_sign_request;
CREATE INDEX IF NOT EXISTS ix_sign_request_record ON property.sign_request (entity_code, record_id);

CREATE TABLE IF NOT EXISTS property.sign_party (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id       uuid NOT NULL REFERENCES property.sign_request(id),
  seq              int NOT NULL,
  role             text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('customer','staff','email')),
  customer_id      uuid REFERENCES property.customer(id),
  user_id          uuid REFERENCES platform.app_user(id),
  name             text NOT NULL,
  email            text,
  status           text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','current','signed','declined')),
  token            uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  signed_at        timestamptz,
  method           text CHECK (method IS NULL OR method IN ('drawn','typed','provider')),
  typed_name       text,
  signature_png    bytea,
  ip               text,
  device           text,
  signature_hash   text,
  decline_reason   text,
  reminded_at      timestamptz,
  reminder_count   int NOT NULL DEFAULT 0,
  UNIQUE (request_id, seq)
);

CREATE TABLE IF NOT EXISTS property.sign_event (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  uuid NOT NULL REFERENCES property.sign_request(id),
  party_id    uuid REFERENCES property.sign_party(id),
  event       text NOT NULL,
  detail      text,
  ip          text,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_sign_event_request ON property.sign_event (request_id, at);

-- A letter template on a venue booking (the hall hire agreement), and a letter
-- sent for signature.
ALTER TABLE property.letter_template DROP CONSTRAINT IF EXISTS letter_template_entity_check;
ALTER TABLE property.letter_template ADD CONSTRAINT letter_template_entity_check CHECK (entity IN ('service_request','complaint','customer','venue_booking'));
ALTER TABLE property.letter_sent DROP CONSTRAINT IF EXISTS letter_sent_channel_check;
ALTER TABLE property.letter_sent ADD CONSTRAINT letter_sent_channel_check CHECK (channel IN ('email','pdf','signature'));

INSERT INTO property.letter_template (code, name, entity, purpose, subject, body_html, version, is_locked, is_active)
SELECT 'hall_hire_agreement', 'Hall hire agreement', 'venue_booking', 'Signed by the hirer and countersigned by an officer',
  'Hall hire agreement {{booking.number}}',
  '<h2>Hall hire agreement</h2><p>This agreement is between {{council.name}} and {{customer.fullName}} (the hirer) for the hire of {{booking.venue}}.</p>'
  || '<p><strong>Booking:</strong> {{booking.number}}<br><strong>Event:</strong> {{booking.event}}<br><strong>From:</strong> {{booking.start}}<br><strong>Until:</strong> {{booking.end}}<br><strong>Expected attendance:</strong> {{booking.attendees}}</p>'
  || '<p><strong>Hire fee:</strong> {{booking.hireFee}}<br><strong>Bond:</strong> {{booking.bond}}</p>'
  || '<h3>Conditions of hire</h3><p>{{booking.conditions}}</p>'
  || '<p>The hirer agrees to the council''s conditions of hire for the venue, to leave the venue clean and as found, and to pay for any damage. By signing, each party agrees to this agreement.</p>',
  1, true, true
WHERE NOT EXISTS (SELECT 1 FROM property.letter_template WHERE code = 'hall_hire_agreement');

-- ---- FORM BUILDER: DRAFTS, ANALYTICS AND STAGES ----------------------------------
CREATE TABLE IF NOT EXISTS meta.screen_draft (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  screen_key   text NOT NULL,
  customer_id  uuid REFERENCES property.customer(id),
  user_id      uuid REFERENCES platform.app_user(id),
  session_id   uuid,
  data         jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (customer_id IS NOT NULL OR user_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_screen_draft_customer ON meta.screen_draft (screen_key, customer_id) WHERE customer_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_screen_draft_user ON meta.screen_draft (screen_key, user_id) WHERE user_id IS NOT NULL;

-- What happened on a form, by session. No answers are kept here: which page
-- and which field a person reached, never what they typed.
CREATE TABLE IF NOT EXISTS meta.screen_event (
  id           bigserial PRIMARY KEY,
  screen_key   text NOT NULL,
  version      int,
  session_id   uuid NOT NULL,
  event        text NOT NULL CHECK (event IN ('view','start','page','field','save','submit')),
  page         int,
  page_title   text,
  field        text,
  channel      text NOT NULL DEFAULT 'app' CHECK (channel IN ('app','staff')),
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_screen_event_screen ON meta.screen_event (screen_key, version, at);
CREATE INDEX IF NOT EXISTS ix_screen_event_session ON meta.screen_event (session_id);

ALTER TABLE meta.screen ADD COLUMN IF NOT EXISTS sla_days int CHECK (sla_days IS NULL OR sla_days BETWEEN 1 AND 365);
ALTER TABLE meta.screen ADD COLUMN IF NOT EXISTS stages text[] NOT NULL DEFAULT '{Received,In progress,Completed}';
ALTER TABLE meta.screen_submission ADD COLUMN IF NOT EXISTS session_id uuid;
ALTER TABLE meta.screen_submission ADD COLUMN IF NOT EXISTS stage text NOT NULL DEFAULT 'Received';
ALTER TABLE meta.screen_submission ADD COLUMN IF NOT EXISTS outcome text;
ALTER TABLE meta.screen_submission ADD COLUMN IF NOT EXISTS closed_at timestamptz;

CREATE TABLE IF NOT EXISTS meta.screen_submission_stage (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id  uuid NOT NULL REFERENCES meta.screen_submission(id),
  stage          text NOT NULL,
  note           text,
  entered_at     timestamptz NOT NULL DEFAULT now(),
  entered_by     uuid
);
CREATE INDEX IF NOT EXISTS ix_screen_submission_stage ON meta.screen_submission_stage (submission_id, entered_at);

-- A signature on a Form Builder form: the drawing, kept beside the submission.
CREATE TABLE IF NOT EXISTS meta.screen_signature (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id  uuid NOT NULL REFERENCES meta.screen_submission(id),
  field          text NOT NULL,
  signer_name    text NOT NULL,
  method         text NOT NULL CHECK (method IN ('drawn','typed')),
  signature_png  bytea,
  signed_at      timestamptz NOT NULL,
  ip             text,
  device         text,
  hash           text NOT NULL,
  UNIQUE (submission_id, field)
);

-- ---- MARKETING: APPROVAL, NEWSLETTERS, DELIVERABILITY, ENGAGEMENT ----------------
ALTER TABLE property.community_settings ADD COLUMN IF NOT EXISTS two_person_rule boolean NOT NULL DEFAULT true;
ALTER TABLE property.community_settings ADD COLUMN IF NOT EXISTS approval_required boolean NOT NULL DEFAULT false;
ALTER TABLE property.community_settings ADD COLUMN IF NOT EXISTS seed_list text[] NOT NULL DEFAULT '{}';
ALTER TABLE property.community_settings ADD COLUMN IF NOT EXISTS soft_bounce_limit int NOT NULL DEFAULT 3;
ALTER TABLE property.community_settings ADD COLUMN IF NOT EXISTS tracking_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE property.community_settings ADD COLUMN IF NOT EXISTS tracking_notice text;
ALTER TABLE property.community_settings ADD COLUMN IF NOT EXISTS webhook_token uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE property.community_settings ADD COLUMN IF NOT EXISTS bounce_mailbox text;
ALTER TABLE property.community_settings ADD COLUMN IF NOT EXISTS sending_domain text;
ALTER TABLE property.community_settings ADD COLUMN IF NOT EXISTS dkim_selectors text[] NOT NULL DEFAULT '{selector1,selector2,default,google,k1,s1}';

ALTER TABLE property.community_campaign DROP CONSTRAINT IF EXISTS community_campaign_status_chk;
ALTER TABLE property.community_campaign ADD CONSTRAINT community_campaign_status_chk CHECK (status IN ('draft','submitted','returned','approved','scheduled','sent'));
ALTER TABLE property.community_campaign ADD COLUMN IF NOT EXISTS blocks jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE property.community_campaign ADD COLUMN IF NOT EXISTS html_body text;
ALTER TABLE property.community_campaign ADD COLUMN IF NOT EXISTS links jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE property.community_campaign ADD COLUMN IF NOT EXISTS submitted_by uuid;
ALTER TABLE property.community_campaign ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
ALTER TABLE property.community_campaign ADD COLUMN IF NOT EXISTS approved_by uuid;
ALTER TABLE property.community_campaign ADD COLUMN IF NOT EXISTS approved_at timestamptz;
ALTER TABLE property.community_campaign ADD COLUMN IF NOT EXISTS tracked boolean NOT NULL DEFAULT false;
ALTER TABLE property.community_campaign ADD COLUMN IF NOT EXISTS bounced_count int NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS property.community_campaign_comment (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id  uuid NOT NULL REFERENCES property.community_campaign(id),
  action       text NOT NULL CHECK (action IN ('submitted','approved','returned','comment','scheduled','test_sent')),
  body         text,
  by_user      uuid,
  at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.community_block_image (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id   uuid NOT NULL REFERENCES property.community_campaign(id),
  content_type  text NOT NULL CHECK (content_type IN ('image/png','image/jpeg')),
  data          bytea NOT NULL,
  alt           text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE property.community_campaign_recipient ADD COLUMN IF NOT EXISTS token uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE property.community_campaign_recipient ADD COLUMN IF NOT EXISTS segment_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE property.community_campaign_recipient ADD COLUMN IF NOT EXISTS message_id text;
ALTER TABLE property.community_campaign_recipient ADD COLUMN IF NOT EXISTS first_opened_at timestamptz;
ALTER TABLE property.community_campaign_recipient ADD COLUMN IF NOT EXISTS first_clicked_at timestamptz;
ALTER TABLE property.community_campaign_recipient ADD COLUMN IF NOT EXISTS bounced_at timestamptz;
ALTER TABLE property.community_campaign_recipient ADD COLUMN IF NOT EXISTS unsubscribed_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS uq_campaign_recipient_token ON property.community_campaign_recipient (token);

CREATE TABLE IF NOT EXISTS property.community_campaign_event (
  id            bigserial PRIMARY KEY,
  recipient_id  uuid NOT NULL REFERENCES property.community_campaign_recipient(id),
  campaign_id   uuid NOT NULL REFERENCES property.community_campaign(id),
  kind          text NOT NULL CHECK (kind IN ('delivered','open','click','bounce_hard','bounce_soft','complaint','unsubscribe')),
  link_index    int,
  source        text,
  at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_campaign_event ON property.community_campaign_event (campaign_id, kind);

-- Addresses that are not sent to: a hard bounce, too many soft bounces, a
-- complaint or an unsubscribe. Lower-cased.
CREATE TABLE IF NOT EXISTS property.email_suppression (
  address       text PRIMARY KEY,
  reason        text NOT NULL CHECK (reason IN ('hard_bounce','soft_bounce','complaint','unsubscribe','manual')),
  soft_count    int NOT NULL DEFAULT 0,
  suppressed    boolean NOT NULL DEFAULT false,
  detail        text,
  source        text,
  first_at      timestamptz NOT NULL DEFAULT now(),
  last_at       timestamptz NOT NULL DEFAULT now()
);

-- Who joined and left each list, for growth and churn.
CREATE TABLE IF NOT EXISTS property.community_list_change (
  id          bigserial PRIMARY KEY,
  segment_id  uuid,
  contact_id  uuid,
  change      text NOT NULL CHECK (change IN ('joined','left','unsubscribed')),
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_list_change ON property.community_list_change (segment_id, at);

CREATE OR REPLACE FUNCTION property.trg_list_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO property.community_list_change (segment_id, contact_id, change) VALUES (NEW.segment_id, NEW.contact_id, 'joined');
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO property.community_list_change (segment_id, contact_id, change) VALUES (OLD.segment_id, OLD.contact_id, 'left');
    RETURN OLD;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_community_list_change ON property.community_contact_segment;
CREATE TRIGGER trg_community_list_change AFTER INSERT OR DELETE ON property.community_contact_segment FOR EACH ROW EXECUTE FUNCTION property.trg_list_change();

CREATE OR REPLACE FUNCTION property.trg_contact_unsubscribed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.unsubscribed AND NOT COALESCE(OLD.unsubscribed, false) THEN
    INSERT INTO property.community_list_change (segment_id, contact_id, change)
    SELECT cs.segment_id, NEW.id, 'unsubscribed' FROM property.community_contact_segment cs WHERE cs.contact_id = NEW.id;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_community_contact_unsubscribed ON property.community_contact;
CREATE TRIGGER trg_community_contact_unsubscribed AFTER UPDATE OF unsubscribed ON property.community_contact FOR EACH ROW EXECUTE FUNCTION property.trg_contact_unsubscribed();

-- A contact's own link to their preferences.
ALTER TABLE property.community_contact ADD COLUMN IF NOT EXISTS preference_token uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE property.community_segment ADD COLUMN IF NOT EXISTS is_public boolean NOT NULL DEFAULT false;

-- ---- IDENTITY PROVIDERS --------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.identity_provider (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                    text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9-]{2,30}$'),
  name                    text NOT NULL,
  protocol                text NOT NULL CHECK (protocol IN ('oidc','saml')),
  enabled                 boolean NOT NULL DEFAULT false,
  button_label            text,
  sort_order              int NOT NULL DEFAULT 100,
  hrd_domains             text[] NOT NULL DEFAULT '{}',
  -- OpenID Connect
  issuer                  text,
  discovery_url           text,
  client_id               text,
  client_secret           text,
  scopes                  text NOT NULL DEFAULT 'openid profile email',
  redirect_uri            text,
  -- SAML
  idp_entity_id           text,
  idp_sso_url             text,
  idp_certificate         text,
  idp_certificate_2       text,
  sp_entity_id            text,
  acs_url                 text,
  app_url                 text,
  email_attribute         text NOT NULL DEFAULT 'email',
  name_attribute          text NOT NULL DEFAULT 'displayName',
  groups_attribute        text NOT NULL DEFAULT 'groups',
  allow_sha1              boolean NOT NULL DEFAULT false,
  clock_skew_s            int NOT NULL DEFAULT 120,
  -- Accounts and groups
  allow_email_match       boolean NOT NULL DEFAULT true,
  auto_provision          boolean NOT NULL DEFAULT false,
  auto_provision_role_id  uuid REFERENCES platform.app_role(id),
  allowed_domains         text[] NOT NULL DEFAULT '{}',
  group_sync              boolean NOT NULL DEFAULT false,
  group_claim             text NOT NULL DEFAULT 'groups',
  no_group_action         text NOT NULL DEFAULT 'refuse' CHECK (no_group_action IN ('refuse','keep')),
  end_session             boolean NOT NULL DEFAULT true,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  updated_by              uuid
);
ALTER TABLE platform.sso_config ADD COLUMN IF NOT EXISTS hrd_domains text[] NOT NULL DEFAULT '{}';
ALTER TABLE platform.saml_config ADD COLUMN IF NOT EXISTS hrd_domains text[] NOT NULL DEFAULT '{}';
ALTER TABLE platform.sso_auth_request ADD COLUMN IF NOT EXISTS provider_id uuid;
ALTER TABLE platform.saml_request ADD COLUMN IF NOT EXISTS provider_id uuid;
ALTER TABLE platform.sso_group_role ADD COLUMN IF NOT EXISTS provider_id uuid REFERENCES platform.identity_provider(id);
ALTER TABLE platform.app_user ADD COLUMN IF NOT EXISTS last_provider text;

-- ---- Timestamps and the audit trail -------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sign_request'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['sign_settings','sign_request','sign_party','community_campaign_comment','email_suppression'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
  EXECUTE 'DROP TRIGGER IF EXISTS trg_audit_identity_provider ON platform.identity_provider';
  EXECUTE 'CREATE TRIGGER trg_audit_identity_provider AFTER INSERT OR UPDATE OR DELETE ON platform.identity_provider FOR EACH ROW EXECUTE FUNCTION audit.log_change()';
END $$;

-- ---- Reporting ------------------------------------------------------------------
INSERT INTO reporting.catalogue (view_name, source, description, columns) VALUES
  ('sign_request', 'property.sign_request', 'Documents sent for signature: what, for which record, the provider, status and when completed. No document content.',
     ARRAY['id','reference','title','entity_code','record_id','status','provider','expires_on','completed_at','created_at']),
  ('screen_event', 'meta.screen_event', 'Form Builder analytics: views, starts, pages and fields reached, saves and submissions by session. No answers.',
     ARRAY['id','screen_key','version','session_id','event','page','field','channel','at']),
  ('community_campaign_event', 'property.community_campaign_event', 'Mail-out engagement: delivered, opened, clicked, bounced, complaints and unsubscribes per recipient.',
     ARRAY['id','recipient_id','campaign_id','kind','link_index','at'])
ON CONFLICT (view_name) DO UPDATE SET source = EXCLUDED.source, description = EXCLUDED.description, columns = EXCLUDED.columns;
SELECT * FROM reporting.rebuild_views();
