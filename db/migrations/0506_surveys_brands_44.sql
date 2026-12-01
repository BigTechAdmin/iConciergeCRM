-- =============================================================================
-- 0506  Customer experience surveys and sub-brands (build 44):
--       SRV-01, SRV-02, SRV-04, SRV-06 and MKT-06.
--
--   Sub-brands  a council's other brands (an aquatic centre, a gallery), each
--               with its own logo, colours, email header and footer, sender
--               and templates. Segments, mail-outs and surveys can belong to a
--               sub-brand, and an administrator can be scoped to one.
--   Surveys     a general survey builder, separate from the five question
--               survey after a request (sr_survey, migration 0447) and from the
--               consultation surveys on an engagement project: pages, sections,
--               a question library, ten question types, display and skip logic,
--               piping, translations, branding.
--   Distribution  public link, QR code, email and SMS invitations, the portal
--               and the app, and triggers from requests, bookings, permits and
--               forms with sampling and a frequency cap. Reminders.
--   Reporting   response rates, scores, NPS, filters, sentiment with the engine
--               named, exports and Power BI views.
--
-- Add-only. Nothing is sent until a council builds a survey and sends it; the
-- triggers arrive off.
-- =============================================================================

-- ---- SUB-BRANDS --------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sub_brand (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9_]{2,20}$'),
  name            text NOT NULL,
  primary_colour  text NOT NULL DEFAULT '#2A878E' CHECK (primary_colour ~ '^#[0-9A-Fa-f]{6}$'),
  accent_colour   text NOT NULL DEFAULT '#F06842' CHECK (accent_colour ~ '^#[0-9A-Fa-f]{6}$'),
  logo            bytea,
  logo_type       text CHECK (logo_type IS NULL OR logo_type IN ('image/png','image/jpeg','image/svg+xml')),
  email_header    text,
  email_footer    text,
  sender_name     text,
  sender_address  text,
  reply_to        text,
  website         text,
  templates       jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_active       boolean NOT NULL DEFAULT true,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- An administrator with any row here sees only the brands named: their own
-- segments, mail-outs and surveys, and none of the council's corporate ones.
CREATE TABLE IF NOT EXISTS property.sub_brand_admin (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES platform.app_user(id) ON DELETE CASCADE,
  sub_brand_id  uuid NOT NULL REFERENCES property.sub_brand(id) ON DELETE CASCADE,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, sub_brand_id)
);

ALTER TABLE property.community_segment  ADD COLUMN IF NOT EXISTS sub_brand_id uuid REFERENCES property.sub_brand(id);
ALTER TABLE property.community_campaign ADD COLUMN IF NOT EXISTS sub_brand_id uuid REFERENCES property.sub_brand(id);
ALTER TABLE property.community_campaign ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'mailout';
ALTER TABLE property.community_campaign ADD COLUMN IF NOT EXISTS delivered_count int NOT NULL DEFAULT 0;
ALTER TABLE property.community_campaign ADD COLUMN IF NOT EXISTS withheld_count int NOT NULL DEFAULT 0;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'community_campaign_kind_chk') THEN
    ALTER TABLE property.community_campaign ADD CONSTRAINT community_campaign_kind_chk CHECK (kind IN ('mailout','newsletter'));
  END IF;
END $$;

-- ---- SURVEYS -------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.svy_settings (
  id                 int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  triggers_enabled   boolean NOT NULL DEFAULT false,
  reminder_days      int NOT NULL DEFAULT 7 CHECK (reminder_days BETWEEN 1 AND 60),
  max_reminders      int NOT NULL DEFAULT 1 CHECK (max_reminders BETWEEN 0 AND 3),
  sentiment_engine   text NOT NULL DEFAULT 'auto' CHECK (sentiment_engine IN ('auto','lexicon')),
  languages          text[] NOT NULL DEFAULT '{en}',
  updated_at         timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.svy_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

-- Which suburb is in which ward, for the ward filter. Nothing else in the
-- product records wards against addresses, so the council says it here.
CREATE TABLE IF NOT EXISTS property.svy_suburb_ward (
  suburb  text PRIMARY KEY,
  ward    text NOT NULL
);

CREATE TABLE IF NOT EXISTS property.svy_survey (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference         text NOT NULL UNIQUE,
  title             text NOT NULL,
  intro             text,
  thanks            text,
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','open','closed')),
  sub_brand_id      uuid REFERENCES property.sub_brand(id),
  layout            text NOT NULL DEFAULT 'paged' CHECK (layout IN ('paged','single')),
  show_progress     boolean NOT NULL DEFAULT true,
  response_mode     text NOT NULL DEFAULT 'anonymous' CHECK (response_mode IN ('anonymous','authenticated')),
  languages         text[] NOT NULL DEFAULT '{en}',
  default_language  text NOT NULL DEFAULT 'en',
  translations      jsonb NOT NULL DEFAULT '{}'::jsonb,
  brand_colour      text CHECK (brand_colour IS NULL OR brand_colour ~ '^#[0-9A-Fa-f]{6}$'),
  public_token      uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  in_portal         boolean NOT NULL DEFAULT false,
  in_app            boolean NOT NULL DEFAULT false,
  opens_on          date,
  closes_on         date,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE SEQUENCE IF NOT EXISTS meta.seq_svy_survey;

CREATE TABLE IF NOT EXISTS property.svy_page (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id     uuid NOT NULL REFERENCES property.svy_survey(id),
  seq           int NOT NULL DEFAULT 10,
  title         text,
  description   text,
  skip_rules    jsonb NOT NULL DEFAULT '[]'::jsonb,
  translations  jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS ix_svy_page_survey ON property.svy_page (survey_id, seq);

CREATE TABLE IF NOT EXISTS property.svy_library_question (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category      text,
  qtype         text NOT NULL,
  prompt        text NOT NULL,
  help          text,
  options       jsonb NOT NULL DEFAULT '[]'::jsonb,
  matrix_rows   jsonb NOT NULL DEFAULT '[]'::jsonb,
  scale_max     int,
  low_label     text,
  high_label    text,
  translations  jsonb NOT NULL DEFAULT '{}'::jsonb,
  sub_brand_id  uuid REFERENCES property.sub_brand(id),
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.svy_question (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id      uuid NOT NULL REFERENCES property.svy_survey(id),
  page_id        uuid NOT NULL REFERENCES property.svy_page(id),
  seq            int NOT NULL DEFAULT 10,
  code           text NOT NULL,
  section        text,
  qtype          text NOT NULL CHECK (qtype IN ('rating','nps','single','multi','matrix','ranking','text','date','file','location')),
  prompt         text NOT NULL,
  help           text,
  required       boolean NOT NULL DEFAULT false,
  options        jsonb NOT NULL DEFAULT '[]'::jsonb,
  matrix_rows    jsonb NOT NULL DEFAULT '[]'::jsonb,
  scale_max      int,
  low_label      text,
  high_label     text,
  show_if        jsonb,
  translations   jsonb NOT NULL DEFAULT '{}'::jsonb,
  library_id     uuid REFERENCES property.svy_library_question(id) ON DELETE SET NULL,
  is_active      boolean NOT NULL DEFAULT true,
  UNIQUE (survey_id, code)
);
CREATE INDEX IF NOT EXISTS ix_svy_question_page ON property.svy_question (page_id, seq);

CREATE TABLE IF NOT EXISTS property.svy_trigger (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id       uuid NOT NULL REFERENCES property.svy_survey(id),
  event           text NOT NULL CHECK (event IN ('request_finalised','booking_completed','permit_issued','form_submitted')),
  filter_ids      text[] NOT NULL DEFAULT '{}',
  channel         text NOT NULL DEFAULT 'email' CHECK (channel IN ('email','sms','app')),
  sample_percent  int NOT NULL DEFAULT 100 CHECK (sample_percent BETWEEN 1 AND 100),
  cap_days        int NOT NULL DEFAULT 90 CHECK (cap_days BETWEEN 0 AND 730),
  is_active       boolean NOT NULL DEFAULT true,
  watermark       timestamptz NOT NULL DEFAULT now(),
  last_run_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.svy_invitation (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id       uuid NOT NULL REFERENCES property.svy_survey(id),
  token           uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  channel         text NOT NULL CHECK (channel IN ('email','sms','app')),
  customer_id     uuid REFERENCES property.customer(id),
  contact_id      uuid REFERENCES property.community_contact(id) ON DELETE SET NULL,
  to_address      text,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','withheld','failed','skipped','responded')),
  error           text,
  trigger_id      uuid REFERENCES property.svy_trigger(id) ON DELETE SET NULL,
  source_kind     text CHECK (source_kind IS NULL OR source_kind IN ('request','booking','permit','form')),
  source_id       uuid,
  sent_at         timestamptz,
  reminded_at     timestamptz,
  reminder_count  int NOT NULL DEFAULT 0,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_svy_invitation_survey ON property.svy_invitation (survey_id, status);
CREATE INDEX IF NOT EXISTS ix_svy_invitation_customer ON property.svy_invitation (customer_id, created_at);

CREATE TABLE IF NOT EXISTS property.svy_response (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id        uuid NOT NULL REFERENCES property.svy_survey(id),
  invitation_id    uuid REFERENCES property.svy_invitation(id) ON DELETE SET NULL,
  customer_id      uuid REFERENCES property.customer(id),
  resume_token     uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  status           text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','complete')),
  language         text NOT NULL DEFAULT 'en',
  channel          text NOT NULL DEFAULT 'link' CHECK (channel IN ('link','qr','email','sms','portal','app','trigger')),
  source_kind      text,
  source_id        uuid,
  service          text,
  request_type     text,
  team             text,
  suburb           text,
  demographics     jsonb NOT NULL DEFAULT '{}'::jsonb,
  current_page     uuid,
  started_at       timestamptz NOT NULL DEFAULT now(),
  submitted_at     timestamptz,
  duration_seconds int
);
CREATE INDEX IF NOT EXISTS ix_svy_response_survey ON property.svy_response (survey_id, status, submitted_at);

CREATE TABLE IF NOT EXISTS property.svy_answer (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  response_id   uuid NOT NULL REFERENCES property.svy_response(id),
  question_id   uuid NOT NULL REFERENCES property.svy_question(id),
  value_text    text,
  value_num     numeric,
  value_json    jsonb,
  file_name     text,
  file_type     text,
  file_data     bytea,
  UNIQUE (response_id, question_id)
);

CREATE TABLE IF NOT EXISTS property.svy_sentiment (
  answer_id    uuid PRIMARY KEY REFERENCES property.svy_answer(id),
  label        text NOT NULL CHECK (label IN ('positive','neutral','negative')),
  score        numeric NOT NULL CHECK (score BETWEEN -1 AND 1),
  themes       text[] NOT NULL DEFAULT '{}',
  engine       text NOT NULL CHECK (engine IN ('ai','lexicon')),
  model        text,
  analysed_at  timestamptz NOT NULL DEFAULT now()
);

-- ---- Timestamps and the audit trail -------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sub_brand','svy_survey','svy_library_question','svy_trigger'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['sub_brand','sub_brand_admin','svy_settings','svy_survey','svy_page','svy_question','svy_library_question','svy_trigger','svy_invitation'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

-- ---- A starting question library ----------------------------------------------
INSERT INTO property.svy_library_question (category, qtype, prompt, help, options, scale_max, low_label, high_label)
SELECT * FROM (VALUES
  ('Satisfaction', 'rating', 'Overall, how satisfied are you with the service you received?', NULL, '[]'::jsonb, 5, 'Very dissatisfied', 'Very satisfied'),
  ('Satisfaction', 'nps', 'How likely are you to recommend this service to a friend or neighbour?', NULL, '[]'::jsonb, 10, 'Not at all likely', 'Extremely likely'),
  ('Satisfaction', 'text', 'What is the main reason for your score?', NULL, '[]'::jsonb, NULL, NULL, NULL),
  ('Contact', 'single', 'How did you contact us?', NULL, '["Phone","Online","In person","Email","The app"]'::jsonb, NULL, NULL, NULL),
  ('Contact', 'rating', 'How easy was it to get what you needed?', NULL, '[]'::jsonb, 5, 'Very hard', 'Very easy'),
  ('About you', 'single', 'Your age group', 'Optional. Used only to see whether every age group is served equally well.', '["Under 18","18 to 34","35 to 49","50 to 64","65 and over","Prefer not to say"]'::jsonb, NULL, NULL, NULL)
) AS v(category, qtype, prompt, help, options, scale_max, low_label, high_label)
WHERE NOT EXISTS (SELECT 1 FROM property.svy_library_question);

-- ---- Reporting (the Power BI feed) -----------------------------------------------
-- No free text and nobody's name: the answers view carries numbers and choices,
-- and free text only as its sentiment.
CREATE OR REPLACE VIEW property.v_svy_answer_report AS
  SELECT a.id, r.survey_id, r.id AS response_id, q.code AS question_code, q.qtype,
         CASE WHEN q.qtype IN ('text','file','location') THEN NULL ELSE a.value_text END AS value_text,
         a.value_num, r.channel, r.service, r.request_type, r.team, r.suburb, w.ward, r.language, r.submitted_at,
         s.label AS sentiment, s.score AS sentiment_score, s.engine AS sentiment_engine
    FROM property.svy_answer a
    JOIN property.svy_response r ON r.id = a.response_id AND r.status = 'complete'
    JOIN property.svy_question q ON q.id = a.question_id
    LEFT JOIN property.svy_suburb_ward w ON lower(w.suburb) = lower(r.suburb)
    LEFT JOIN property.svy_sentiment s ON s.answer_id = a.id;

INSERT INTO reporting.catalogue (view_name, source, description, columns) VALUES
  ('svy_response', 'property.svy_response', 'Survey responses: survey, channel, service, request type, team, suburb, language, when and how long. Nobody''s name.',
     ARRAY['id','survey_id','status','language','channel','service','request_type','team','suburb','started_at','submitted_at','duration_seconds']),
  ('svy_answer', 'property.v_svy_answer_report', 'Survey answers as numbers and choices, with the sentiment of free text and the engine that scored it. No free text itself.',
     ARRAY['id','survey_id','response_id','question_code','qtype','value_text','value_num','channel','service','request_type','team','suburb','ward','language','submitted_at','sentiment','sentiment_score','sentiment_engine']),
  ('svy_invitation', 'property.svy_invitation', 'Survey invitations: channel, status, trigger and reminders. No addresses.',
     ARRAY['id','survey_id','channel','status','trigger_id','source_kind','sent_at','reminded_at','reminder_count','created_at'])
ON CONFLICT (view_name) DO UPDATE SET source = EXCLUDED.source, description = EXCLUDED.description, columns = EXCLUDED.columns;
SELECT * FROM reporting.rebuild_views();
