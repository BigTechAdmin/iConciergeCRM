-- =============================================================================
-- 0158 — People & Payroll: Organisation structure & approvals
-- -----------------------------------------------------------------------------
-- The foundation for the HR / Payroll / WHS suite. Everything else (leave,
-- timesheets, performance, recruitment, payroll) hangs off the organisation
-- hierarchy and the approval routing modelled here:
--
--   org_unit          the hierarchy — executive → directorate → branch → section
--   position          a seat on the org chart (award/grade/step, cost centre,
--                     reports-to, and the delegation limits that drive approvals)
--   employee          a person, optionally holding a position (the incumbent);
--                     a position with no active incumbent is a vacancy
--   approval_request  an item routed to a position for approval (leave, timesheet,
--                     purchase, recruitment offer, higher duties …)
--   hr_document       a document attached to any of the above (position
--                     description, delegation instrument, medical certificate …)
--
-- Idempotent so it is safe to re-run against existing council databases.
-- =============================================================================

-- ---- org_unit ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.org_unit (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                 text UNIQUE,
  name                 text NOT NULL,
  kind                 text NOT NULL DEFAULT 'branch',
  parent_id            uuid REFERENCES property.org_unit(id) ON DELETE SET NULL,
  manager_position_id  uuid,                     -- FK added after property.position exists
  cost_centre          text,
  sort_order           integer NOT NULL DEFAULT 0,
  is_active            boolean NOT NULL DEFAULT true,
  created_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT org_unit_kind_chk CHECK (kind IN ('executive','directorate','branch','section','team'))
);
CREATE INDEX IF NOT EXISTS idx_org_unit_parent ON property.org_unit(parent_id);

-- ---- position ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.position (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  position_number             text UNIQUE,
  title                       text NOT NULL,
  org_unit_id                 uuid REFERENCES property.org_unit(id) ON DELETE SET NULL,
  reports_to_id               uuid REFERENCES property.position(id) ON DELETE SET NULL,
  award                       text NOT NULL DEFAULT 'Local Government (State) Award',
  grade                       text,
  step                        integer,
  cost_centre                 text,
  fte                         numeric NOT NULL DEFAULT 1.0,
  employment_type             text NOT NULL DEFAULT 'permanent',
  is_manager                  boolean NOT NULL DEFAULT false,
  -- delegations that drive approval routing
  purchase_limit              numeric NOT NULL DEFAULT 0,
  approves_leave              boolean NOT NULL DEFAULT false,
  approves_timesheets         boolean NOT NULL DEFAULT false,
  acting_delegate_position_id uuid REFERENCES property.position(id) ON DELETE SET NULL,
  is_active                   boolean NOT NULL DEFAULT true,
  custom_data                 jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by                  uuid,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT position_emptype_chk CHECK (employment_type IN ('permanent','temporary','casual','contract'))
);
CREATE INDEX IF NOT EXISTS idx_position_org      ON property.position(org_unit_id);
CREATE INDEX IF NOT EXISTS idx_position_reports  ON property.position(reports_to_id);

-- org_unit.manager_position_id FK (added now that property.position exists)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'org_unit_manager_fk') THEN
    ALTER TABLE property.org_unit
      ADD CONSTRAINT org_unit_manager_fk
      FOREIGN KEY (manager_position_id) REFERENCES property.position(id) ON DELETE SET NULL;
  END IF;
END $$;

-- ---- employee ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.employee (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_number  text UNIQUE,
  first_name       text NOT NULL,
  last_name        text NOT NULL,
  preferred_name   text,
  email            text,
  phone            text,
  position_id      uuid REFERENCES property.position(id) ON DELETE SET NULL,
  app_user_id      uuid,                          -- optional link to platform.app_user (for "my approvals")
  status           text NOT NULL DEFAULT 'active',
  start_date       date,
  end_date         date,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT employee_status_chk CHECK (status IN ('active','on_leave','terminated'))
);
CREATE INDEX IF NOT EXISTS idx_employee_position ON property.employee(position_id);
CREATE INDEX IF NOT EXISTS idx_employee_user     ON property.employee(app_user_id);

-- ---- approval_request -------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.approval_request (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference              text UNIQUE,
  kind                   text NOT NULL,
  title                  text NOT NULL,
  detail                 text,
  amount                 numeric,
  requester_employee_id  uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  approver_position_id   uuid REFERENCES property.position(id) ON DELETE SET NULL,
  status                 text NOT NULL DEFAULT 'pending',
  decision_note          text,
  decided_by             uuid,
  decided_at             timestamptz,
  due_at                 timestamptz,
  created_by             uuid,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT approval_kind_chk   CHECK (kind IN ('leave','timesheet','purchase','recruitment','higher_duties','other')),
  CONSTRAINT approval_status_chk CHECK (status IN ('pending','approved','declined','withdrawn'))
);
CREATE INDEX IF NOT EXISTS idx_approval_status   ON property.approval_request(status);
CREATE INDEX IF NOT EXISTS idx_approval_approver ON property.approval_request(approver_position_id);

-- ---- hr_document (binary attachments; mirrors sr_attachment) -----------------
CREATE TABLE IF NOT EXISTS property.hr_document (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_code    text NOT NULL,                   -- 'position' | 'employee' | 'approval'
  record_id      uuid NOT NULL,
  doc_type       text,
  filename       text NOT NULL,
  content_type   text,
  byte_size      integer,
  data           bytea,
  is_verified    boolean NOT NULL DEFAULT false,
  uploaded_by    uuid,
  uploaded_name  text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_hr_document_rec ON property.hr_document(entity_code, record_id);

-- ---- timestamps + audit triggers on the mutable tables ----------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['org_unit','position','employee','approval_request']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
