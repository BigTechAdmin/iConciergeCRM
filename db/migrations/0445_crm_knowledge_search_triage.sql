/* =============================================================================
 * 0445 CRM TRANCHE TWO: COMMUNITY KNOWLEDGE, SEARCH BY MEANING, TRIAGE,
 *      STATE PACKS (CRM-04, CRM-06, CRM-07, CRM-08)
 *
 * COMMUNITY KNOWLEDGE (CRM-04)
 *   kb_article.community_visible   an article a resident may read. Only a
 *                                  PUBLISHED article that is community visible
 *                                  and has an external body is ever shown;
 *                                  the internal body never leaves the staff side.
 *   kb_article_request_type        which articles to suggest while a resident
 *                                  lodges a request of a type
 *   kb_article_feedback            "was this helpful", reported to staff
 *
 * SEARCH (CRM-06)
 *   search_document                one row per searchable thing: a request with
 *                                  its comments, a complaint with its notes, an
 *                                  article, the text of a document. A tsvector
 *                                  with a GIN index, so a search over a hundred
 *                                  thousand items is an index lookup.
 *   search_queue                   what changed and needs indexing. Triggers
 *                                  write here; the maintenance tick builds the
 *                                  documents in the background, so saving a
 *                                  request never waits on the index.
 *   ai_feature_setting             the council's switches for each AI feature
 *   ai_audit_log                   every prompt sent and response received
 *
 * TRIAGE (CRM-07)
 *   sr_triage                      what was suggested for a new request (type,
 *                                  priority, hazard, team, a summary, a likely
 *                                  duplicate), how confident, where it came from
 *                                  (AI, on-device, or the council's own rules),
 *                                  and what the officer accepted
 *   sr_triage_settings             the duplicate distance and window
 *
 * STATE PACKS (CRM-08)
 *   state_pack_load                when a state's configuration pack was loaded
 * ===========================================================================*/

-- ---- Community knowledge ---------------------------------------------------
ALTER TABLE property.kb_article ADD COLUMN IF NOT EXISTS community_visible boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_kb_article_community ON property.kb_article (category_id) WHERE status = 'published' AND community_visible;

CREATE TABLE IF NOT EXISTS property.kb_article_request_type (
  article_id uuid NOT NULL REFERENCES property.kb_article(id) ON DELETE CASCADE,
  type_id    uuid NOT NULL REFERENCES property.sr_request_type(id) ON DELETE CASCADE,
  PRIMARY KEY (article_id, type_id)
);

CREATE TABLE IF NOT EXISTS property.kb_article_feedback (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id  uuid NOT NULL REFERENCES property.kb_article(id) ON DELETE CASCADE,
  helpful     boolean NOT NULL,
  comment     text,
  customer_id uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  channel     text NOT NULL DEFAULT 'app' CHECK (channel IN ('app','web')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_kb_article_feedback ON property.kb_article_feedback (article_id, created_at);

-- ---- Search ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.search_document (
  entity      text NOT NULL CHECK (entity IN ('service_request','complaint','kb_article','attachment')),
  record_id   uuid NOT NULL,
  parent_entity text,
  parent_id   uuid,
  title       text NOT NULL,
  body        text NOT NULL DEFAULT '',
  tsv         tsvector NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity, record_id)
);
CREATE INDEX IF NOT EXISTS idx_search_document_tsv ON property.search_document USING gin (tsv);

CREATE TABLE IF NOT EXISTS property.search_queue (
  entity    text NOT NULL,
  record_id uuid NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity, record_id)
);

CREATE OR REPLACE FUNCTION property.search_strip(html text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(regexp_replace(COALESCE(html, ''), '<[^>]*>', ' ', 'g'), '&[a-z#0-9]+;', ' ', 'gi');
$$;

/** Build (or remove) the search document for one record. */
CREATE OR REPLACE FUNCTION property.search_refresh(ent text, rid uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE t text; b text; pe text; pid uuid; found boolean := false;
BEGIN
  IF ent = 'service_request' THEN
    SELECT concat_ws(' ', sr.reference_number, ty.name), concat_ws(' ', sr.description, sr.location_text,
             (SELECT string_agg(c.body, ' ') FROM property.sr_comment c WHERE c.request_id = sr.id)), true
      INTO t, b, found
      FROM property.service_request sr LEFT JOIN property.sr_request_type ty ON ty.id = sr.type_id
     WHERE sr.id = rid AND sr.deleted_at IS NULL AND NOT sr.is_draft;
  ELSIF ent = 'complaint' THEN
    SELECT concat_ws(' ', c.reference_number, c.subject), concat_ws(' ', c.description, c.findings, c.remedy,
             (SELECT string_agg(n.body, ' ') FROM property.complaint_note n WHERE n.complaint_id = c.id)), true
      INTO t, b, found
      FROM property.complaint c WHERE c.id = rid AND c.deleted_at IS NULL;
  ELSIF ent = 'kb_article' THEN
    SELECT a.title, concat_ws(' ', a.summary, a.tags::text, property.search_strip(a.external_body), property.search_strip(a.internal_body)), true
      INTO t, b, found
      FROM property.kb_article a WHERE a.id = rid AND a.status = 'published';
  ELSIF ent = 'attachment' THEN
    SELECT a.file_name,
           CASE WHEN a.mime_type IN ('text/plain','text/csv','text/html','text/markdown') AND a.storage = 'database' AND a.content IS NOT NULL
                     AND a.storage_sealed IS NULL AND octet_length(a.content) < 2000000
                THEN property.search_strip(convert_from(a.content, 'UTF8')) ELSE '' END,
           a.entity_code::text, a.record_id, true
      INTO t, b, pe, pid, found
      FROM property.attachment a WHERE a.id = rid AND a.entity_code IN ('service_request','complaint','customer');
  END IF;
  IF NOT COALESCE(found, false) THEN
    DELETE FROM property.search_document WHERE entity = ent AND record_id = rid;
    RETURN;
  END IF;
  INSERT INTO property.search_document (entity, record_id, parent_entity, parent_id, title, body, tsv, updated_at)
  VALUES (ent, rid, pe, pid, COALESCE(t, ''), left(COALESCE(b, ''), 200000),
          setweight(to_tsvector('english', COALESCE(t, '')), 'A') || setweight(to_tsvector('english', left(COALESCE(b, ''), 200000)), 'B'), now())
  ON CONFLICT (entity, record_id) DO UPDATE SET parent_entity = EXCLUDED.parent_entity, parent_id = EXCLUDED.parent_id,
    title = EXCLUDED.title, body = EXCLUDED.body, tsv = EXCLUDED.tsv, updated_at = now();
EXCEPTION WHEN others THEN
  -- A document that cannot be read as text (a mislabelled binary) is indexed by its name only.
  IF ent = 'attachment' THEN
    INSERT INTO property.search_document (entity, record_id, parent_entity, parent_id, title, body, tsv)
    SELECT 'attachment', a.id, a.entity_code::text, a.record_id, a.file_name, '', to_tsvector('english', a.file_name)
      FROM property.attachment a WHERE a.id = rid
    ON CONFLICT (entity, record_id) DO NOTHING;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION property.search_enqueue() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE ent text := TG_ARGV[0]; col text := TG_ARGV[1]; rid uuid;
BEGIN
  rid := CASE WHEN TG_OP = 'DELETE' THEN (to_jsonb(OLD) ->> col)::uuid ELSE (to_jsonb(NEW) ->> col)::uuid END;
  IF rid IS NOT NULL THEN
    INSERT INTO property.search_queue (entity, record_id) VALUES (ent, rid) ON CONFLICT (entity, record_id) DO UPDATE SET queued_at = now();
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_search_sr ON property.service_request;
CREATE TRIGGER trg_search_sr AFTER INSERT OR UPDATE OF description, location_text, type_id, is_draft, deleted_at OR DELETE ON property.service_request
  FOR EACH ROW EXECUTE FUNCTION property.search_enqueue('service_request', 'id');
DROP TRIGGER IF EXISTS trg_search_sr_comment ON property.sr_comment;
CREATE TRIGGER trg_search_sr_comment AFTER INSERT OR UPDATE OR DELETE ON property.sr_comment
  FOR EACH ROW EXECUTE FUNCTION property.search_enqueue('service_request', 'request_id');
DROP TRIGGER IF EXISTS trg_search_complaint ON property.complaint;
CREATE TRIGGER trg_search_complaint AFTER INSERT OR UPDATE OF subject, description, findings, remedy, deleted_at OR DELETE ON property.complaint
  FOR EACH ROW EXECUTE FUNCTION property.search_enqueue('complaint', 'id');
DROP TRIGGER IF EXISTS trg_search_complaint_note ON property.complaint_note;
CREATE TRIGGER trg_search_complaint_note AFTER INSERT OR UPDATE OR DELETE ON property.complaint_note
  FOR EACH ROW EXECUTE FUNCTION property.search_enqueue('complaint', 'complaint_id');
DROP TRIGGER IF EXISTS trg_search_kb ON property.kb_article;
CREATE TRIGGER trg_search_kb AFTER INSERT OR UPDATE OR DELETE ON property.kb_article
  FOR EACH ROW EXECUTE FUNCTION property.search_enqueue('kb_article', 'id');
DROP TRIGGER IF EXISTS trg_search_attachment ON property.attachment;
CREATE TRIGGER trg_search_attachment AFTER INSERT OR DELETE ON property.attachment
  FOR EACH ROW EXECUTE FUNCTION property.search_enqueue('attachment', 'id');

-- Everything that already exists goes in the queue once.
INSERT INTO property.search_queue (entity, record_id)
SELECT 'service_request', id FROM property.service_request WHERE deleted_at IS NULL AND NOT is_draft
UNION ALL SELECT 'complaint', id FROM property.complaint WHERE deleted_at IS NULL
UNION ALL SELECT 'kb_article', id FROM property.kb_article WHERE status = 'published'
UNION ALL SELECT 'attachment', id FROM property.attachment WHERE entity_code IN ('service_request','complaint','customer')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS property.ai_feature_setting (
  id                 smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  search_expansion   boolean NOT NULL DEFAULT true,
  suggested_replies  boolean NOT NULL DEFAULT true,
  triage             boolean NOT NULL DEFAULT true,
  resident_assistant boolean NOT NULL DEFAULT true,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid
);
INSERT INTO property.ai_feature_setting (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.ai_audit_log (
  id          bigserial PRIMARY KEY,
  feature     text NOT NULL,
  entity      text,
  record_id   uuid,
  customer_id uuid,
  user_id     uuid,
  provider    text,
  model       text,
  prompt      text NOT NULL,
  response    text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_audit_log_when ON property.ai_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_audit_log_customer ON property.ai_audit_log (customer_id);

-- ---- Triage ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sr_triage_settings (
  id                    smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  duplicate_distance_m  int NOT NULL DEFAULT 50 CHECK (duplicate_distance_m BETWEEN 1 AND 5000),
  duplicate_days        int NOT NULL DEFAULT 7 CHECK (duplicate_days BETWEEN 1 AND 365),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid
);
INSERT INTO property.sr_triage_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.sr_triage (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id           uuid NOT NULL UNIQUE REFERENCES property.service_request(id) ON DELETE CASCADE,
  source               text NOT NULL CHECK (source IN ('ai','on_device')),
  suggested_type_id    uuid REFERENCES property.sr_request_type(id) ON DELETE SET NULL,
  suggested_priority   text CHECK (suggested_priority IN ('low','normal','high','urgent')),
  suggested_hazard     boolean,
  suggested_team_id    uuid REFERENCES property.sr_action_group(id) ON DELETE SET NULL,
  team_source          text CHECK (team_source IN ('rules','ai','on_device')),
  summary              text,
  confidence           jsonb NOT NULL DEFAULT '{}',
  reasons              jsonb NOT NULL DEFAULT '{}',
  duplicate_of         uuid REFERENCES property.service_request(id) ON DELETE SET NULL,
  duplicate_distance_m numeric,
  decided_at           timestamptz,
  decided_by           uuid,
  accepted             jsonb,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sr_triage_open ON property.sr_triage (created_at) WHERE decided_at IS NULL;

-- ---- State packs -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.state_pack_load (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state     text NOT NULL,
  loaded_at timestamptz NOT NULL DEFAULT now(),
  loaded_by uuid,
  summary   jsonb NOT NULL DEFAULT '{}'
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['kb_article_request_type','kb_article_feedback','ai_feature_setting','sr_triage_settings','sr_triage','state_pack_load'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
