-- =============================================================================
-- 0494  CRM COMPLIANCE PACK, PARTS 1 AND 2: WORKFLOW AND ASSIGNMENT (build 32,
-- 22 November 2026).
--
--   1  Automatic branching: a transition carries conditions on the request's
--      fields; the first one met is taken when a stage finishes.
--   2  Allowed transitions are enforced on every path (the service does this;
--      the history gains a kind and a detail so an override is recorded).
--   3  Reopening a finalised request: counted on the request.
--   4  Parallel stages: a stage can split into branches, each with its own
--      team, officer, service level and checklist, joined on all or any.
--   5  Workflow versions: draft, published and archived, in one family.
--   6  Task dependencies: a checklist action can wait for others; actions are
--      completed per request; a work order can wait for an action.
--   7  Round robin and least open assignment, and team members.
--   8  Rejecting an assignment, with the council's list of reasons.
--   9  Location routing: zones from a GIS layer or GeoJSON, routing rules per
--      request type.
--   Staff notifications: an in-app inbox for staff (team leaders hear about a
--   rejected assignment here and by email and push).
--
-- Every configuration table here has the audit trigger. Nothing is deleted.
-- =============================================================================

-- ---- 5. Workflow versions ----------------------------------------------------
ALTER TABLE property.sr_workflow
  ADD COLUMN IF NOT EXISTS family_code  text,
  ADD COLUMN IF NOT EXISTS version      int  NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS state        text NOT NULL DEFAULT 'published',
  ADD COLUMN IF NOT EXISTS published_at timestamptz,
  ADD COLUMN IF NOT EXISTS published_by uuid,
  ADD COLUMN IF NOT EXISTS based_on_id  uuid,
  ADD COLUMN IF NOT EXISTS updated_by   uuid;
UPDATE property.sr_workflow SET family_code = code WHERE family_code IS NULL;
-- A workflow made any other way than the builder (a data load, the sample
-- data) is its own family, version 1, so it has versions like any other.
CREATE OR REPLACE FUNCTION property.sr_workflow_family_default() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.family_code IS NULL THEN NEW.family_code := NEW.code; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_sr_workflow_family_default ON property.sr_workflow;
CREATE TRIGGER trg_sr_workflow_family_default BEFORE INSERT ON property.sr_workflow FOR EACH ROW EXECUTE FUNCTION property.sr_workflow_family_default();
UPDATE property.sr_workflow SET published_at = COALESCE(published_at, created_at) WHERE state = 'published';
ALTER TABLE property.sr_workflow DROP CONSTRAINT IF EXISTS sr_workflow_state_chk;
ALTER TABLE property.sr_workflow ADD CONSTRAINT sr_workflow_state_chk CHECK (state IN ('draft','published','archived'));

-- Item 2. Enforcement is a setting on each workflow. Workflows that exist
-- before this build (and the sample ones) keep letting any move through, so a
-- council's boards do not change overnight, until an administrator ticks
-- "Only allow the moves ticked above". Workflows made in the builder from now
-- on start with it ticked.
ALTER TABLE property.sr_workflow ADD COLUMN IF NOT EXISTS enforce_transitions boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS uq_sr_workflow_published ON property.sr_workflow (family_code) WHERE state = 'published';
CREATE UNIQUE INDEX IF NOT EXISTS uq_sr_workflow_draft     ON property.sr_workflow (family_code) WHERE state = 'draft';

-- ---- 1. Conditions on transitions --------------------------------------------
ALTER TABLE property.sr_workflow_transition
  ADD COLUMN IF NOT EXISTS conditions jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS match_mode text  NOT NULL DEFAULT 'all',
  ADD COLUMN IF NOT EXISTS is_default boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS rule_order int   NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS name       text;
ALTER TABLE property.sr_workflow_transition DROP CONSTRAINT IF EXISTS sr_workflow_transition_match_chk;
ALTER TABLE property.sr_workflow_transition ADD CONSTRAINT sr_workflow_transition_match_chk CHECK (match_mode IN ('all','any'));

-- ---- 4. Parallel branches ------------------------------------------------------
ALTER TABLE property.sr_workflow_step ADD COLUMN IF NOT EXISTS join_rule text NOT NULL DEFAULT 'all';
ALTER TABLE property.sr_workflow_step DROP CONSTRAINT IF EXISTS sr_workflow_step_join_chk;
ALTER TABLE property.sr_workflow_step ADD CONSTRAINT sr_workflow_step_join_chk CHECK (join_rule IN ('all','any'));
CREATE TABLE IF NOT EXISTS property.sr_workflow_step_branch (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  step_id         uuid NOT NULL REFERENCES property.sr_workflow_step(id) ON DELETE CASCADE,
  seq             int  NOT NULL,
  name            text NOT NULL,
  action_group_id uuid REFERENCES property.sr_action_group(id),
  officer_user_id uuid,
  sla_hours       numeric,
  checklist       jsonb NOT NULL DEFAULT '[]',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sr_step_branch_step ON property.sr_workflow_step_branch (step_id);

-- ---- 6. Dependencies, and actions done per request ---------------------------
ALTER TABLE property.sr_workflow_step_action ADD COLUMN IF NOT EXISTS depends_on jsonb NOT NULL DEFAULT '[]';
CREATE TABLE IF NOT EXISTS property.sr_request_action (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  uuid NOT NULL REFERENCES property.service_request(id) ON DELETE CASCADE,
  workflow_id uuid NOT NULL,
  step_seq    int  NOT NULL,
  action_seq  int  NOT NULL,
  done        boolean NOT NULL DEFAULT false,
  done_by     uuid,
  done_at     timestamptz,
  note        text,
  CONSTRAINT uq_sr_request_action UNIQUE (request_id, workflow_id, step_seq, action_seq)
);
CREATE TABLE IF NOT EXISTS property.sr_request_branch (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id      uuid NOT NULL REFERENCES property.service_request(id) ON DELETE CASCADE,
  workflow_id     uuid NOT NULL,
  step_seq        int  NOT NULL,
  branch_seq      int  NOT NULL,
  name            text NOT NULL,
  action_group_id uuid,
  officer_user_id uuid,
  officer_name    text,
  sla_due_at      timestamptz,
  checklist       jsonb NOT NULL DEFAULT '[]',
  status          text NOT NULL DEFAULT 'open',
  completed_by    uuid,
  completed_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sr_request_branch_status_chk CHECK (status IN ('open','done')),
  CONSTRAINT uq_sr_request_branch UNIQUE (request_id, workflow_id, step_seq, branch_seq)
);
CREATE INDEX IF NOT EXISTS idx_sr_request_branch_req ON property.sr_request_branch (request_id);

-- A work order (and so its scheduled visits) raised from a request can wait for one of the request's actions ("2.1": stage 2, action 1).
ALTER TABLE property.job ADD COLUMN IF NOT EXISTS waits_for_action text;

-- ---- 2 and 3. History detail, reopen count ------------------------------------
ALTER TABLE property.sr_status_history
  ADD COLUMN IF NOT EXISTS kind   text,
  ADD COLUMN IF NOT EXISTS detail jsonb;
ALTER TABLE property.service_request
  ADD COLUMN IF NOT EXISTS reopen_count     int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_reopened_at timestamptz,
  ADD COLUMN IF NOT EXISTS routing_reason   text,
  ADD COLUMN IF NOT EXISTS assigned_by_method text;

-- ---- 7. Assignment methods, members, unavailability -------------------------
ALTER TABLE property.sr_action_group
  ADD COLUMN IF NOT EXISTS assignment_method     text NOT NULL DEFAULT 'queue',
  ADD COLUMN IF NOT EXISTS weight_by_priority    boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_assigned_user_id uuid,
  ADD COLUMN IF NOT EXISTS rejection_return      text NOT NULL DEFAULT 'queue';
ALTER TABLE property.sr_action_group DROP CONSTRAINT IF EXISTS sr_action_group_method_chk;
ALTER TABLE property.sr_action_group ADD CONSTRAINT sr_action_group_method_chk CHECK (assignment_method IN ('queue','round_robin','least_open'));
ALTER TABLE property.sr_action_group DROP CONSTRAINT IF EXISTS sr_action_group_return_chk;
ALTER TABLE property.sr_action_group ADD CONSTRAINT sr_action_group_return_chk CHECK (rejection_return IN ('queue','leader'));
CREATE TABLE IF NOT EXISTS property.sr_action_group_member (
  group_id   uuid NOT NULL REFERENCES property.sr_action_group(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL,
  is_active  boolean NOT NULL DEFAULT true,
  added_at   timestamptz NOT NULL DEFAULT now(),
  added_by   uuid,
  PRIMARY KEY (group_id, user_id)
);
-- Who is away comes from the Acting details staff already keep in My
-- Workspace (property.employee.acting_*) and approved leave: no second list.

-- ---- 8. Rejecting an assignment -------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sr_rejection_reason (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code       text UNIQUE NOT NULL,
  label      text NOT NULL,
  is_active  boolean NOT NULL DEFAULT true,
  sort_order int NOT NULL DEFAULT 100,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.sr_rejection_reason (code, label, sort_order) VALUES
  ('NOT_MY_AREA', 'Not my area', 10), ('WRONG_TEAM', 'Belongs to another team', 20), ('SKILLS', 'Needs skills or equipment I do not have', 30),
  ('CONFLICT', 'Conflict of interest', 40), ('WORKLOAD', 'Workload', 50), ('OTHER', 'Other', 90)
ON CONFLICT (code) DO NOTHING;
CREATE TABLE IF NOT EXISTS property.sr_assignment_rejection (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id      uuid NOT NULL REFERENCES property.service_request(id) ON DELETE CASCADE,
  user_id         uuid,
  action_group_id uuid,
  reason_code     text NOT NULL,
  reason_text     text,
  returned_to     text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sr_rejection_req ON property.sr_assignment_rejection (request_id);

-- ---- 9. Location routing -------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sr_zone_layer (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text UNIQUE NOT NULL,
  name          text NOT NULL,
  kind          text NOT NULL DEFAULT 'zone',
  source        text NOT NULL DEFAULT 'geojson',
  source_url    text,
  name_field    text,
  loaded_at     timestamptz,
  feature_count int NOT NULL DEFAULT 0,
  updated_by    uuid,
  CONSTRAINT sr_zone_layer_kind_chk CHECK (kind IN ('ward','zone')),
  CONSTRAINT sr_zone_layer_source_chk CHECK (source IN ('geojson','gis'))
);
CREATE TABLE IF NOT EXISTS property.sr_zone (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  layer_id  uuid NOT NULL REFERENCES property.sr_zone_layer(id) ON DELETE CASCADE,
  name      text NOT NULL,
  geometry  jsonb NOT NULL,
  min_x numeric, min_y numeric, max_x numeric, max_y numeric
);
CREATE INDEX IF NOT EXISTS idx_sr_zone_layer ON property.sr_zone (layer_id);
CREATE TABLE IF NOT EXISTS property.sr_routing_rule (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type_id         uuid NOT NULL REFERENCES property.sr_request_type(id) ON DELETE CASCADE,
  match_kind      text NOT NULL,
  layer_id        uuid REFERENCES property.sr_zone_layer(id) ON DELETE CASCADE,
  match_value     text NOT NULL,
  action_group_id uuid REFERENCES property.sr_action_group(id),
  officer_user_id uuid,
  rule_order      int NOT NULL DEFAULT 100,
  is_active       boolean NOT NULL DEFAULT true,
  updated_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sr_routing_rule_kind_chk CHECK (match_kind IN ('suburb','ward','zone')),
  CONSTRAINT sr_routing_rule_target_chk CHECK (action_group_id IS NOT NULL OR officer_user_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_sr_routing_type ON property.sr_routing_rule (type_id);

-- ---- Staff notifications ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.staff_notification (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL,
  kind       text NOT NULL,
  title      text NOT NULL,
  body       text,
  link_kind  text,
  link_id    uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at    timestamptz
);
CREATE INDEX IF NOT EXISTS idx_staff_notification_user ON property.staff_notification (user_id, read_at, created_at DESC);

-- ---- Audit on the configuration ----------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sr_workflow','sr_workflow_step','sr_workflow_transition','sr_workflow_step_branch','sr_action_group',
                           'sr_action_group_member','sr_rejection_reason','sr_zone_layer','sr_routing_rule',
                           'sr_request_action','sr_request_branch','sr_assignment_rejection'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
