-- =============================================================================
-- 0127_lowcode_screens.sql — Low-code platform: metadata-driven SCREENS.
--
--   The existing metadata engine (meta.entity_definition / field_definition /
--   grid_view / lookup_set / ui_presentation_rule) already makes FIELDS
--   configurable. This adds the missing layer: a configurable SCREEN — a
--   component tree (sections, headings, fields) + structured conditional rules —
--   with a proper DRAFT → PUBLISHED version lifecycle, so an administrator can
--   change a form and publish it, and the React Native runtime renders the new
--   version with no app rebuild.
--
--   Design choice (per the platform spec): relational columns for identity,
--   ownership, versioning and state (searchable, referential-integrity); JSONB
--   for the component tree and rule trees (extensible property bags).
--
--   Multi-tenant: each council is its own database, so every row here is already
--   tenant-scoped by construction. Runtime reads are additionally council-scoped
--   at the API layer.
-- =============================================================================

CREATE TABLE IF NOT EXISTS meta.screen (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key         citext NOT NULL UNIQUE,          -- stable key the runtime asks for
  name        text NOT NULL,
  screen_type text NOT NULL DEFAULT 'form'     -- form | detail | list | dashboard | wizard | ...
              CHECK (screen_type IN ('form','detail','list','dashboard','wizard','search','kanban','calendar')),
  entity_code citext,                           -- optional link to meta.entity_definition.code
  description text,
  is_active   boolean NOT NULL DEFAULT true,
  created_by  uuid,
  updated_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS meta.screen_version (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  screen_id    uuid NOT NULL REFERENCES meta.screen(id) ON DELETE CASCADE,
  version      int  NOT NULL,
  state        text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','published','archived')),
  layout       jsonb NOT NULL DEFAULT '{}'::jsonb,   -- the component tree
  rules        jsonb NOT NULL DEFAULT '[]'::jsonb,   -- structured conditional rules (no code)
  notes        text,
  created_by   uuid,
  published_by uuid,
  published_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (screen_id, version)
);
-- At most one draft and one published version per screen.
CREATE UNIQUE INDEX IF NOT EXISTS idx_screen_one_draft     ON meta.screen_version (screen_id) WHERE state = 'draft';
CREATE UNIQUE INDEX IF NOT EXISTS idx_screen_one_published ON meta.screen_version (screen_id) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS idx_screen_version_state ON meta.screen_version (screen_id, state);

-- Runtime submissions from a metadata-rendered form (generic, tenant-scoped).
CREATE TABLE IF NOT EXISTS meta.screen_submission (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  screen_id             uuid NOT NULL REFERENCES meta.screen(id) ON DELETE CASCADE,
  screen_key            citext NOT NULL,
  version               int NOT NULL,
  data                  jsonb NOT NULL DEFAULT '{}'::jsonb,
  submitted_by_customer uuid REFERENCES property.customer(id),
  submitted_by_user     uuid REFERENCES platform.app_user(id),
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_screen_submission_screen ON meta.screen_submission (screen_id);

-- --- Permissions -------------------------------------------------------------
-- The low-code builder is an administration function (server-enforced).
UPDATE platform.app_role SET permissions = array_append(permissions, 'lowcode.*')
  WHERE code IN ('records_officer') AND NOT ('lowcode.*' = ANY(permissions));

-- --- A published demo screen so the runtime has something to render ----------
DO $$
DECLARE v_screen uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM meta.screen WHERE key = 'resident_complaint') THEN RETURN; END IF;
  INSERT INTO meta.screen (key, name, screen_type, description)
    VALUES ('resident_complaint', 'Report a Complaint', 'form',
            'Resident complaint form — demonstrates metadata-driven rendering with a conditional rule.')
    RETURNING id INTO v_screen;
  INSERT INTO meta.screen_version (screen_id, version, state, published_at, notes, layout, rules)
  VALUES (v_screen, 1, 'published', now(), 'Initial published version',
  $json${
    "type": "screen",
    "children": [
      { "type": "heading", "text": "Report a Complaint" },
      { "type": "static", "text": "Tell us what happened. If you'd like a response, add your contact details." },
      { "type": "section", "title": "About you", "children": [
        { "type": "checkbox", "key": "isAnonymous", "label": "Submit this complaint anonymously" },
        { "type": "text", "key": "contactName", "label": "Contact name", "required": true },
        { "type": "email", "key": "contactEmail", "label": "Contact email", "required": true }
      ]},
      { "type": "section", "title": "Your complaint", "children": [
        { "type": "select", "key": "category", "label": "Category", "required": true,
          "options": ["Noise", "Waste & Cleansing", "Roads & Footpaths", "Parks & Trees", "Other"] },
        { "type": "textarea", "key": "description", "label": "What happened?", "required": true },
        { "type": "text", "key": "location", "label": "Where did it happen?" },
        { "type": "select", "key": "priority", "label": "How urgent is it?", "options": ["Low", "Normal", "High"] },
        { "type": "checkbox", "key": "consent", "label": "I consent to the council using these details to respond", "required": true }
      ]}
    ]
  }$json$::jsonb,
  $json$[
    { "when": { "field": "isAnonymous", "op": "eq", "value": true },
      "effects": [
        { "target": "contactName",  "action": "hide" },
        { "target": "contactName",  "action": "optional" },
        { "target": "contactEmail", "action": "hide" },
        { "target": "contactEmail", "action": "optional" }
      ] }
  ]$json$::jsonb);
END $$;
