-- =============================================================================
-- 0128_lowcode_queries.sql — Low-code platform: metadata-driven QUERIES / LISTS.
--
--   A "query" is a configurable list/table over an ALLOW-LISTED data source. The
--   administrator chooses columns, filters and sorting; the backend turns the
--   structured definition into a PARAMETERISED SQL statement built only from an
--   allow-list of sources, columns and operators — customers never write SQL.
--
--   Same draft → published → archived version lifecycle as screens. Tenant
--   isolation is structural (one DB per council).
-- =============================================================================

CREATE TABLE IF NOT EXISTS meta.query (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key         citext NOT NULL UNIQUE,
  name        text NOT NULL,
  source_code text NOT NULL,               -- an allow-listed data source (see engine)
  description text,
  is_active   boolean NOT NULL DEFAULT true,
  created_by  uuid,
  updated_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS meta.query_version (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  query_id     uuid NOT NULL REFERENCES meta.query(id) ON DELETE CASCADE,
  version      int  NOT NULL,
  state        text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','published','archived')),
  definition   jsonb NOT NULL DEFAULT '{}'::jsonb,   -- { source, columns[], filters[], sort[], limit }
  notes        text,
  created_by   uuid,
  published_by uuid,
  published_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (query_id, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_query_one_draft     ON meta.query_version (query_id) WHERE state = 'draft';
CREATE UNIQUE INDEX IF NOT EXISTS idx_query_one_published ON meta.query_version (query_id) WHERE state = 'published';

-- A published demo list so the runtime has something to show.
DO $$
DECLARE v_q uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM meta.query WHERE key = 'recent_service_requests') THEN RETURN; END IF;
  INSERT INTO meta.query (key, name, source_code, description)
    VALUES ('recent_service_requests', 'Recent Service Requests', 'service_requests',
            'A configurable list of recent service requests — demonstrates the query designer.')
    RETURNING id INTO v_q;
  INSERT INTO meta.query_version (query_id, version, state, published_at, notes, definition)
  VALUES (v_q, 1, 'published', now(), 'Initial published version',
  $json${
    "source": "service_requests",
    "columns": ["reference", "type", "status", "priority", "customer", "received"],
    "filters": [],
    "sort": [{ "field": "received", "dir": "desc" }],
    "limit": 50
  }$json$::jsonb);
END $$;
