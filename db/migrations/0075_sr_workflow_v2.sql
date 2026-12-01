-- =============================================================================
-- 0075_sr_workflow_v2.sql  —  Service Requests: richer request types, a fully
-- configurable workflow, editable-but-defaulted SLAs, and the AI intake engine.
--
-- Adds, without breaking anything already built:
--   * sr_request_type          — the guidance rich-text fields from the incumbent
--                                CRM (overview, information required, action by
--                                council, immediate action, customer instructions),
--                                an icon, and Division / Section routing.
--   * sr_workflow_step         — per-stage responsible officer email + guidance,
--                                a "start" flag, and the SLA already lives here
--                                (sla_hours) as the DEFAULT a request inherits.
--   * sr_workflow_step_action  — a checklist / required-actions list per stage.
--   * sr_workflow_transition   — the allowed next-stages from each stage, so a
--                                workflow is a real graph, not just a fixed line.
--   * service_request          — SLA-override bookkeeping (a permitted user may
--                                change a request's due date; who/when/why is kept).
--   * sr_ai_config             — a singleton config row for the optional LLM
--                                assist. Disabled by default: the built-in
--                                on-device matcher always works with no setup.
-- Idempotent (IF NOT EXISTS / ADD COLUMN IF NOT EXISTS).
-- =============================================================================

-- --- Request type: guidance + icon + division/section ------------------------
ALTER TABLE property.sr_request_type
  ADD COLUMN IF NOT EXISTS overview             text,   -- Service Request Overview
  ADD COLUMN IF NOT EXISTS information_required text,   -- Service Request Information Required
  ADD COLUMN IF NOT EXISTS action_by_council    text,   -- Service Request Action By Council
  ADD COLUMN IF NOT EXISTS immediate_action     text,   -- Immediate Action Instructions
  ADD COLUMN IF NOT EXISTS customer_instructions text,  -- Instructions for customers after submission
  ADD COLUMN IF NOT EXISTS icon                 text,   -- an emoji / short glyph shown in the UI
  ADD COLUMN IF NOT EXISTS division_id          uuid REFERENCES property.sr_org_unit(id),
  ADD COLUMN IF NOT EXISTS section_id           uuid REFERENCES property.sr_org_unit(id),
  ADD COLUMN IF NOT EXISTS sla_editable         boolean NOT NULL DEFAULT true;

-- --- Workflow step: responsible officer, guidance, start flag ----------------
ALTER TABLE property.sr_workflow_step
  ADD COLUMN IF NOT EXISTS officer_email text,
  ADD COLUMN IF NOT EXISTS instructions  text,
  ADD COLUMN IF NOT EXISTS is_start      boolean NOT NULL DEFAULT false;

-- --- Checklist / required actions per stage ----------------------------------
CREATE TABLE IF NOT EXISTS property.sr_workflow_step_action (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  step_id      uuid NOT NULL REFERENCES property.sr_workflow_step(id) ON DELETE CASCADE,
  seq          int NOT NULL DEFAULT 1,
  label        text NOT NULL,
  is_required  boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sr_step_action_step ON property.sr_workflow_step_action (step_id);

-- --- Allowed transitions between stages --------------------------------------
CREATE TABLE IF NOT EXISTS property.sr_workflow_transition (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id  uuid NOT NULL REFERENCES property.sr_workflow(id) ON DELETE CASCADE,
  from_seq     int NOT NULL,
  to_seq       int NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workflow_id, from_seq, to_seq)
);
CREATE INDEX IF NOT EXISTS idx_sr_transition_wf ON property.sr_workflow_transition (workflow_id);

-- --- Service request: SLA-override bookkeeping -------------------------------
ALTER TABLE property.service_request
  ADD COLUMN IF NOT EXISTS sla_overridden    boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sla_override_reason text,
  ADD COLUMN IF NOT EXISTS sla_override_by   uuid,
  ADD COLUMN IF NOT EXISTS sla_override_at   timestamptz;

-- --- Optional AI assist configuration (singleton, disabled by default) --------
-- The built-in matcher needs no configuration and always runs. A council may
-- optionally point this at an LLM (OpenAI-compatible / Azure / a local model) to
-- lift categorisation accuracy; when disabled or unreachable the engine falls
-- back to the on-device matcher, so an offline install is fully functional.
CREATE TABLE IF NOT EXISTS property.sr_ai_config (
  id            int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled       boolean NOT NULL DEFAULT false,
  provider      text NOT NULL DEFAULT 'builtin',   -- builtin | openai | azure | custom
  endpoint      text,
  api_key       text,
  model         text,
  min_confidence numeric NOT NULL DEFAULT 0.35,     -- below this, ask rather than auto-pick
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.sr_ai_config (id, enabled, provider) VALUES (1, false, 'builtin')
ON CONFLICT (id) DO NOTHING;

-- --- Timestamp triggers for the new tables (mirror the rest of the schema) ----
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sr_workflow_step_action','sr_ai_config'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
END $$;

-- Mark the first step of the existing standard workflow as the start step.
UPDATE property.sr_workflow_step ws
   SET is_start = true
 WHERE ws.seq = (SELECT min(seq) FROM property.sr_workflow_step w2 WHERE w2.workflow_id = ws.workflow_id);
