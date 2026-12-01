-- =============================================================================
-- 0146_engagement_consultations.sql — Online Community Engagement Hub.
--
-- Extends the Community Engagement module with public CONSULTATIONS (engagement
-- projects). A Consultation Hub lists projects; each Project Hub carries rich
-- content, key dates, a document/image library, external links, and editable
-- feedback tools (surveys + comments). Community members register once and can
-- participate, subscribe to updates and comment (moderated). Everything is
-- per-council (schema `property`), audited, idempotent and council-agnostic —
-- no council is named or hard-coded anywhere.
-- =============================================================================

-- --- Projects (a "Project Hub") ----------------------------------------------
CREATE TABLE IF NOT EXISTS property.engagement_project (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug               citext UNIQUE NOT NULL,
  title              text NOT NULL,
  summary            text,                       -- short teaser shown on the hub
  body               text,                       -- rich description (HTML) for the project hub
  banner_image_url   text,
  category           text,                       -- e.g. Planning, Transport, Parks
  status             text NOT NULL DEFAULT 'draft',   -- draft | published | unpublished | archived
  stage              text,                       -- free label e.g. 'Open for feedback', 'Under review'
  project_manager_email text,                    -- where feedback/submissions are directed (editable per project)
  opens_at           date,
  closes_at          date,                       -- after this the project is "closed" (still visible)
  published_at       timestamptz,
  archive_at         timestamptz,                -- a pre-set (scheduled) archive date/time
  archived_at        timestamptz,
  collect_demographics jsonb NOT NULL DEFAULT '{"suburb":true}'::jsonb,  -- which demographics to gather
  intro_message      text,                       -- shown before participating
  thanks_message     text,                       -- shown after a submission
  preview_token      uuid NOT NULL DEFAULT gen_random_uuid(),  -- share a draft privately before go-live
  page_views         int NOT NULL DEFAULT 0,
  sort_order         int NOT NULL DEFAULT 100,
  created_by         uuid,
  updated_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT engagement_project_status_chk CHECK (status IN ('draft','published','unpublished','archived'))
);
CREATE INDEX IF NOT EXISTS idx_engagement_project_status ON property.engagement_project (status);

-- --- Key dates ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.engagement_key_date (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES property.engagement_project(id) ON DELETE CASCADE,
  label       text NOT NULL,
  date        date,
  description text,
  sort_order  int NOT NULL DEFAULT 100
);
CREATE INDEX IF NOT EXISTS idx_engagement_keydate_project ON property.engagement_key_date (project_id);

-- --- Library items (documents, images, external links, embeds, RSS) ----------
CREATE TABLE IF NOT EXISTS property.engagement_library_item (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES property.engagement_project(id) ON DELETE CASCADE,
  kind        text NOT NULL DEFAULT 'document',  -- document | image | link | embed | rss
  title       text NOT NULL,
  url         text,                              -- link / file location / feed / embed src
  description text,
  sort_order  int NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT engagement_library_kind_chk CHECK (kind IN ('document','image','link','embed','rss'))
);
CREATE INDEX IF NOT EXISTS idx_engagement_library_project ON property.engagement_library_item (project_id);

-- --- Surveys (a feedback tool) + questions -----------------------------------
CREATE TABLE IF NOT EXISTS property.engagement_survey (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES property.engagement_project(id) ON DELETE CASCADE,
  name           text NOT NULL,
  intro_message  text,
  thanks_message text,
  is_active      boolean NOT NULL DEFAULT true,
  sort_order     int NOT NULL DEFAULT 100,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_engagement_survey_project ON property.engagement_survey (project_id);

CREATE TABLE IF NOT EXISTS property.engagement_survey_question (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id   uuid NOT NULL REFERENCES property.engagement_survey(id) ON DELETE CASCADE,
  prompt      text NOT NULL,
  qtype       text NOT NULL DEFAULT 'text',      -- text | textarea | single | multi | rating | number | email | boolean
  options     jsonb,                             -- choices for single/multi
  is_required boolean NOT NULL DEFAULT false,
  help_text   text,
  sort_order  int NOT NULL DEFAULT 100,
  CONSTRAINT engagement_question_type_chk CHECK (qtype IN ('text','textarea','single','multi','rating','number','email','boolean'))
);
CREATE INDEX IF NOT EXISTS idx_engagement_question_survey ON property.engagement_survey_question (survey_id);

-- --- Participants (the public "user database") -------------------------------
-- Registered community members. Identified publicly by username only (anonymity);
-- name/address kept confidential. One person = one entry (unique email).
CREATE TABLE IF NOT EXISTS property.engagement_participant (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username           citext UNIQUE NOT NULL,     -- public handle
  email              citext UNIQUE NOT NULL,     -- confidential
  password_hash      text,
  full_name          text,                       -- confidential
  suburb             text,
  postcode           text,
  gender             text,
  age_band           text,                       -- e.g. '18-24','25-34',...
  areas_of_interest  text,
  subscribed         boolean NOT NULL DEFAULT true,   -- receives update emails
  is_active          boolean NOT NULL DEFAULT true,
  source             text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_engagement_participant_email ON property.engagement_participant (email);

-- --- Survey responses + answers ----------------------------------------------
-- One response per participant per survey (a person is recorded as one entry).
CREATE TABLE IF NOT EXISTS property.engagement_response (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id      uuid NOT NULL REFERENCES property.engagement_survey(id) ON DELETE CASCADE,
  project_id     uuid NOT NULL REFERENCES property.engagement_project(id) ON DELETE CASCADE,
  participant_id uuid REFERENCES property.engagement_participant(id) ON DELETE SET NULL,
  demographics   jsonb NOT NULL DEFAULT '{}'::jsonb,   -- snapshot captured at submission
  submitted_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (survey_id, participant_id)
);
CREATE INDEX IF NOT EXISTS idx_engagement_response_survey ON property.engagement_response (survey_id);
CREATE INDEX IF NOT EXISTS idx_engagement_response_project ON property.engagement_response (project_id);

CREATE TABLE IF NOT EXISTS property.engagement_answer (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  response_id uuid NOT NULL REFERENCES property.engagement_response(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES property.engagement_survey_question(id) ON DELETE CASCADE,
  value       text,          -- free text / number / boolean / single choice
  values      jsonb          -- selected options for multi-choice
);
CREATE INDEX IF NOT EXISTS idx_engagement_answer_response ON property.engagement_answer (response_id);
CREATE INDEX IF NOT EXISTS idx_engagement_answer_question ON property.engagement_answer (question_id);

-- --- Comments / discussion (moderated) ---------------------------------------
CREATE TABLE IF NOT EXISTS property.engagement_comment (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES property.engagement_project(id) ON DELETE CASCADE,
  participant_id uuid REFERENCES property.engagement_participant(id) ON DELETE SET NULL,
  body           text NOT NULL,
  status         text NOT NULL DEFAULT 'pending',  -- pending | approved | rejected
  moderated_by   uuid,
  moderated_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT engagement_comment_status_chk CHECK (status IN ('pending','approved','rejected'))
);
CREATE INDEX IF NOT EXISTS idx_engagement_comment_project ON property.engagement_comment (project_id, status);

-- --- Subscriptions (follow a project for updates) ----------------------------
CREATE TABLE IF NOT EXISTS property.engagement_subscription (
  project_id     uuid NOT NULL REFERENCES property.engagement_project(id) ON DELETE CASCADE,
  participant_id uuid NOT NULL REFERENCES property.engagement_participant(id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, participant_id)
);

-- --- Page views (for visitation / date-range analytics) ----------------------
CREATE TABLE IF NOT EXISTS property.engagement_pageview (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES property.engagement_project(id) ON DELETE CASCADE,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_engagement_pageview_project ON property.engagement_pageview (project_id, occurred_at);

-- --- Timestamps + audit -------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_engagement_project_ts') THEN
    CREATE TRIGGER trg_engagement_project_ts BEFORE INSERT OR UPDATE ON property.engagement_project      FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
    CREATE TRIGGER trg_engagement_survey_ts  BEFORE INSERT OR UPDATE ON property.engagement_survey       FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
    CREATE TRIGGER trg_engagement_part_ts    BEFORE INSERT OR UPDATE ON property.engagement_participant  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_audit_engagement_project') THEN
    CREATE TRIGGER trg_audit_engagement_project AFTER INSERT OR UPDATE OR DELETE ON property.engagement_project     FOR EACH ROW EXECUTE FUNCTION audit.log_change();
    CREATE TRIGGER trg_audit_engagement_part    AFTER INSERT OR UPDATE OR DELETE ON property.engagement_participant FOR EACH ROW EXECUTE FUNCTION audit.log_change();
  END IF;
END $$;
