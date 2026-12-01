-- =============================================================================
-- 0470: Integrated Planning and Reporting (the Market Leadership Requirements,
-- ML-26; build 13c).
--
-- The Community Strategic Plan (outcomes and the strategies under each), the
-- four year Delivery Program (principal activities, each serving a strategy)
-- and the yearly Operational Plan (actions, each under a principal activity,
-- with an owner, a due date, a budget and its measures). Progress is reported
-- per period: an officer writes each action's status, its per cent complete
-- and a comment, and each measure's actual, for the six-monthly progress
-- report and the annual report. In Victoria the same structure holds the
-- Council Plan's strategic objectives and the LGPRF indicators.
-- Additive: nothing that exists changes.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.ipr_plan (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL,
  title        text NOT NULL,
  starts_year  int NOT NULL,
  ends_year    int NOT NULL,
  status       text NOT NULL DEFAULT 'draft',
  adopted_on   date,
  adopted_resolution text,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ipr_plan_kind_chk CHECK (kind IN ('csp','delivery','operational','council_plan')),
  CONSTRAINT ipr_plan_status_chk CHECK (status IN ('draft','exhibited','adopted','superseded')),
  CONSTRAINT ipr_plan_years_chk CHECK (ends_year >= starts_year)
);

-- Every level of the plan in one tree: outcome > strategy > principal activity > action.
CREATE TABLE IF NOT EXISTS property.ipr_item (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id       uuid NOT NULL REFERENCES property.ipr_plan(id) ON DELETE CASCADE,
  parent_id     uuid REFERENCES property.ipr_item(id) ON DELETE RESTRICT,
  level         text NOT NULL,
  code          text NOT NULL,
  title         text NOT NULL,
  description   text,
  responsible_position text,
  responsible_user_id uuid,
  due_on        date,
  budget        numeric(14,2),
  sort_order    int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ipr_item_level_chk CHECK (level IN ('outcome','strategy','activity','action')),
  CONSTRAINT ipr_item_code_uq UNIQUE (plan_id, code)
);
CREATE INDEX IF NOT EXISTS idx_ipr_item_parent ON property.ipr_item (parent_id);

CREATE TABLE IF NOT EXISTS property.ipr_measure (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id     uuid NOT NULL REFERENCES property.ipr_item(id) ON DELETE CASCADE,
  name        text NOT NULL,
  unit        text,
  target      numeric(14,2),
  direction   text NOT NULL DEFAULT 'at_least',
  lgprf_code  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ipr_measure_dir_chk CHECK (direction IN ('at_least','at_most','exactly'))
);

-- A reporting period: "July to December 2026", "Annual 2026/27".
CREATE TABLE IF NOT EXISTS property.ipr_period (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id     uuid NOT NULL REFERENCES property.ipr_plan(id) ON DELETE CASCADE,
  label       text NOT NULL,
  kind        text NOT NULL DEFAULT 'six_monthly',
  starts_on   date NOT NULL,
  ends_on     date NOT NULL,
  closed_at   timestamptz,
  closed_by   uuid,
  CONSTRAINT ipr_period_kind_chk CHECK (kind IN ('quarterly','six_monthly','annual')),
  CONSTRAINT ipr_period_dates_chk CHECK (ends_on >= starts_on),
  CONSTRAINT ipr_period_uq UNIQUE (plan_id, label)
);

CREATE TABLE IF NOT EXISTS property.ipr_progress (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_id   uuid NOT NULL REFERENCES property.ipr_period(id) ON DELETE CASCADE,
  item_id     uuid NOT NULL REFERENCES property.ipr_item(id) ON DELETE CASCADE,
  status      text NOT NULL,
  percent_complete int,
  comment     text,
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ipr_progress_status_chk CHECK (status IN ('not_started','on_track','at_risk','behind','completed','deferred','discontinued')),
  CONSTRAINT ipr_progress_pct_chk CHECK (percent_complete IS NULL OR (percent_complete BETWEEN 0 AND 100)),
  CONSTRAINT ipr_progress_uq UNIQUE (period_id, item_id)
);

CREATE TABLE IF NOT EXISTS property.ipr_measure_actual (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_id   uuid NOT NULL REFERENCES property.ipr_period(id) ON DELETE CASCADE,
  measure_id  uuid NOT NULL REFERENCES property.ipr_measure(id) ON DELETE CASCADE,
  actual      numeric(14,2) NOT NULL,
  comment     text,
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ipr_measure_actual_uq UNIQUE (period_id, measure_id)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['ipr_plan','ipr_item','ipr_measure','ipr_period','ipr_progress','ipr_measure_actual'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

-- ---- Field inspections, offline (ML-27) ---------------------------------------
-- A visit captured on an inspector's device with no signal, sent when it is
-- back online. (officer_id, client_id) makes a batch sent twice land once.
CREATE TABLE IF NOT EXISTS property.field_capture (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id       text NOT NULL,
  officer_id      uuid NOT NULL,
  module          text NOT NULL,
  record_id       uuid NOT NULL,
  captured_at     timestamptz NOT NULL,
  synced_at       timestamptz NOT NULL DEFAULT now(),
  lat             numeric(9,6),
  lng             numeric(9,6),
  result          text,
  notes           text,
  answers         jsonb,
  status          text NOT NULL DEFAULT 'received',
  error           text,
  filed_record_id uuid,
  filed_at        timestamptz,
  filed_by        uuid,
  CONSTRAINT field_capture_module_chk CHECK (module IN ('building','ranger','health','pool','firesafety')),
  CONSTRAINT field_capture_status_chk CHECK (status IN ('received','filed','rejected')),
  CONSTRAINT field_capture_client_uq UNIQUE (officer_id, client_id)
);
CREATE INDEX IF NOT EXISTS idx_field_capture_status ON property.field_capture (status, synced_at DESC);
CREATE TABLE IF NOT EXISTS property.field_capture_photo (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  capture_id   uuid NOT NULL REFERENCES property.field_capture(id) ON DELETE CASCADE,
  file_name    text NOT NULL,
  content_type text NOT NULL,
  data         bytea NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS trg_audit_field_capture ON property.field_capture;
CREATE TRIGGER trg_audit_field_capture AFTER INSERT OR UPDATE OR DELETE ON property.field_capture FOR EACH ROW EXECUTE FUNCTION audit.log_change();
