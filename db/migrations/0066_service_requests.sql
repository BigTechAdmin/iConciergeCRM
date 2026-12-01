-- =============================================================================
-- 0066_service_requests.sql  —  Service Requests / CRM module.
--
-- A council's customer request management: log a request (against a customer and
-- a property where relevant), classify it by category + type, route it to a
-- department / action group / officer, and drive it through a per-type workflow
-- with SLA target dates — from Received through to Finalised — capturing status
-- history, comments, communications and a satisfaction rating.
--
-- Linked to the rest of LGERP: customer_id → property.customer, property_id →
-- property.property, officer → platform.app_user, and communications reuse the
-- shared property.communication timeline (entity_code = 'service_request').
--
--   * sr_org_unit         — division / department / section tree
--   * sr_action_group     — routing targets (Rangers, Works, Health, …)
--   * sr_vendor           — third-party vendors
--   * sr_status           — workflow states (+ kanban stage, open/final flags)
--   * sr_workflow/_step   — a named, ordered workflow a request type follows
--   * sr_category         — top-level request categories
--   * sr_request_type     — the request catalogue (SLA, routing, workflow, fee)
--   * service_request     — the request itself, fully linked
--   * sr_status_history   — every status change, audited
--   * sr_comment          — internal / public notes on a request
-- =============================================================================

-- --- Organisation structure --------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sr_org_unit (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text UNIQUE NOT NULL,
  name        text NOT NULL,
  kind        text NOT NULL DEFAULT 'department',   -- division | department | section
  parent_id   uuid REFERENCES property.sr_org_unit(id),
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.sr_action_group (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text UNIQUE NOT NULL,
  name        text NOT NULL,
  email       text,
  org_unit_id uuid REFERENCES property.sr_org_unit(id),
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.sr_vendor (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text UNIQUE NOT NULL,
  name        text NOT NULL,
  email       text, phone text,
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- --- Workflow states ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sr_status (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text UNIQUE NOT NULL,
  name        text NOT NULL,
  stage       text NOT NULL DEFAULT 'open',    -- received | investigation | actioned | finalised (kanban lane)
  is_open     boolean NOT NULL DEFAULT true,
  is_final    boolean NOT NULL DEFAULT false,
  color       text,
  sort_order  int NOT NULL DEFAULT 100,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.sr_workflow (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text UNIQUE NOT NULL,
  name        text NOT NULL,
  is_default  boolean NOT NULL DEFAULT false,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.sr_workflow_step (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id     uuid NOT NULL REFERENCES property.sr_workflow(id) ON DELETE CASCADE,
  seq             int NOT NULL,
  status_id       uuid REFERENCES property.sr_status(id),
  name            text,
  sla_hours       numeric,                     -- target hours to complete this step
  action_group_id uuid REFERENCES property.sr_action_group(id),
  is_terminal     boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workflow_id, seq)
);

-- --- Request catalogue -------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sr_category (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text UNIQUE NOT NULL,
  name        text NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.sr_request_type (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                     text UNIQUE NOT NULL,
  category_id              uuid REFERENCES property.sr_category(id),
  name                     text NOT NULL,                 -- Request Type
  public_description       text,
  synonyms                 text,                          -- comma-separated search synonyms
  fee_amount               numeric,
  response_minutes         int,                           -- Service Request Response Duration
  sla_minutes              int,                           -- Service Request Business Days (target duration)
  expiry_date              date,
  responsible_email        text,                          -- Service Request Responsible Email
  actioning_officer_email  text,
  action_group_id          uuid REFERENCES property.sr_action_group(id),
  org_unit_id              uuid REFERENCES property.sr_org_unit(id),
  vendor_id                uuid REFERENCES property.sr_vendor(id),
  workflow_id              uuid REFERENCES property.sr_workflow(id),
  is_possible_claim        boolean NOT NULL DEFAULT false,
  is_possible_hazard       boolean NOT NULL DEFAULT false,
  is_active                boolean NOT NULL DEFAULT true,
  sort_order               int NOT NULL DEFAULT 100,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sr_type_category ON property.sr_request_type (category_id);

-- --- The service request -----------------------------------------------------
CREATE TABLE IF NOT EXISTS property.service_request (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_number   text UNIQUE NOT NULL,
  category_id        uuid REFERENCES property.sr_category(id),
  type_id            uuid REFERENCES property.sr_request_type(id),
  customer_id        uuid REFERENCES property.customer(id),
  property_id        uuid REFERENCES property.property(id),
  location_text      text,                                 -- free-text location when no property
  description        text,
  status_id          uuid REFERENCES property.sr_status(id),
  workflow_id        uuid REFERENCES property.sr_workflow(id),
  current_step_seq   int,
  org_unit_id        uuid REFERENCES property.sr_org_unit(id),   -- department handling it
  officer_user_id    uuid REFERENCES platform.app_user(id),
  officer_name       text,
  officer_email      text,
  action_group_id    uuid REFERENCES property.sr_action_group(id),
  vendor_id          uuid REFERENCES property.sr_vendor(id),
  priority           text NOT NULL DEFAULT 'normal',        -- low | normal | high | urgent
  lodged_by          text NOT NULL DEFAULT 'staff',         -- customer | staff
  lodged_by_user_id  uuid REFERENCES platform.app_user(id),
  received_date      timestamptz NOT NULL DEFAULT now(),
  due_date           timestamptz,
  finalised_date     timestamptz,
  is_group           boolean NOT NULL DEFAULT false,
  group_parent_id    uuid REFERENCES property.service_request(id),
  is_draft           boolean NOT NULL DEFAULT false,
  is_possible_claim  boolean NOT NULL DEFAULT false,
  is_possible_hazard boolean NOT NULL DEFAULT false,
  rating             int,                                   -- 1..5 satisfaction
  rating_comment     text,
  rating_at          timestamptz,
  notes              text,
  created_by         uuid,
  updated_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sr_status ON property.service_request (status_id);
CREATE INDEX IF NOT EXISTS idx_sr_customer ON property.service_request (customer_id);
CREATE INDEX IF NOT EXISTS idx_sr_property ON property.service_request (property_id);
CREATE INDEX IF NOT EXISTS idx_sr_type ON property.service_request (type_id);
CREATE INDEX IF NOT EXISTS idx_sr_due ON property.service_request (due_date);
CREATE INDEX IF NOT EXISTS idx_sr_received ON property.service_request (received_date);

CREATE TABLE IF NOT EXISTS property.sr_status_history (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id     uuid NOT NULL REFERENCES property.service_request(id) ON DELETE CASCADE,
  from_status_id uuid REFERENCES property.sr_status(id),
  to_status_id   uuid REFERENCES property.sr_status(id),
  note           text,
  changed_by     uuid,
  changed_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sr_history_request ON property.sr_status_history (request_id);

CREATE TABLE IF NOT EXISTS property.sr_comment (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id      uuid NOT NULL REFERENCES property.service_request(id) ON DELETE CASCADE,
  body            text NOT NULL,
  is_internal     boolean NOT NULL DEFAULT true,
  author_user_id  uuid,
  author_name     text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sr_comment_request ON property.sr_comment (request_id);

-- Reference-number sequence (numeric, like the incumbent CRM: 1000, 1001, …).
-- min_digits = 0 → no zero-padding (the reference is the raw number). NOTE:
-- Postgres lpad() TRUNCATES when the value is longer than the pad length, so a
-- small min_digits (e.g. 1) would mangle multi-digit numbers — keep it 0.
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits)
VALUES ('SR_REFERENCE', 'Service Request Reference', '', 1000, 0)
ON CONFLICT (code) DO NOTHING;

-- Timestamp triggers (mirror the rest of the schema).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sr_org_unit','sr_action_group','sr_vendor','sr_status','sr_workflow','sr_workflow_step','sr_category','sr_request_type','service_request'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
END $$;

-- Grant the Service Requests module to the standard roles (idempotent).
UPDATE platform.app_role SET permissions = array_append(permissions, 'requests.*')
  WHERE code IN ('records_officer','rates_officer') AND NOT ('requests.*' = ANY(permissions));
UPDATE platform.app_role SET permissions = array_append(permissions, 'requests.view')
  WHERE code IN ('finance_officer','read_only') AND NOT ('requests.view' = ANY(permissions)) AND NOT ('requests.*' = ANY(permissions));
