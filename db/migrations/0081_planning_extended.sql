-- =============================================================================
-- 0081_planning_extended.sql  —  Building & Planning, depth pass.
--
-- Extends the assessment register (0080) with the capabilities a NSW council DA
-- workflow needs beyond the core lifecycle, matching the Authority 6.10
-- application-administration / lodgement model but built modern and linked:
--
--   * da_party              — the people on an application (applicant, owner,
--                             builder, PCA / accredited certifier, surveyor,
--                             engineer, architect, objector…), each optionally
--                             linked to a customer, with a licence number and a
--                             notification preference. Replaces the single
--                             applicant/owner pair with an open-ended party model.
--   * da_application_property.role  — subject vs neighbour parcels (the backbone
--                             for adjoining-owner notification).
--   * da_inspection         — inspections booked/recorded against an application.
--   * da_appeal             — reviews / Land & Environment Court appeals.
--   * da_breach             — breaches of consent conditions (enforcement).
--   * da_checklist_template / da_checklist_item — configurable required-item
--                             checklists that GATE determination until complete.
--   * da_application.parent_application_id — related applications & post-consent
--                             child certificates (CC / OC / Subdivision) off a DA.
-- =============================================================================

-- --- Parties -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.da_party (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES property.da_application(id) ON DELETE CASCADE,
  role           text NOT NULL DEFAULT 'applicant',   -- applicant|owner|builder|certifier|surveyor|engineer|architect|objector|other
  customer_id    uuid REFERENCES property.customer(id),
  name           text,
  licence_number text,                                 -- builder / certifier licence or accreditation no.
  email          text,
  phone          text,
  notify_preference text NOT NULL DEFAULT 'none',      -- none|email|sms|post
  is_primary     boolean NOT NULL DEFAULT false,       -- the primary contact for its role
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_da_party_app ON property.da_party (application_id);
CREATE INDEX IF NOT EXISTS idx_da_party_customer ON property.da_party (customer_id);

-- --- Property role (subject vs neighbour) ------------------------------------
ALTER TABLE property.da_application_property ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'subject';  -- subject|neighbour

-- --- Related applications / child certificates -------------------------------
ALTER TABLE property.da_application ADD COLUMN IF NOT EXISTS parent_application_id uuid REFERENCES property.da_application(id);
ALTER TABLE property.da_application ADD COLUMN IF NOT EXISTS external_reference text;   -- applicant's / certifier's own reference
ALTER TABLE property.da_application ADD COLUMN IF NOT EXISTS date_written date;          -- date the applicant signed the form
CREATE INDEX IF NOT EXISTS idx_da_parent ON property.da_application (parent_application_id);

-- --- Inspections -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.da_inspection (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES property.da_application(id) ON DELETE CASCADE,
  inspection_type text NOT NULL DEFAULT 'site',        -- site|footing|frame|final|fire_safety|compliance|other
  officer_id     uuid REFERENCES platform.app_user(id),
  officer_name   text,
  scheduled_date date,
  completed_date date,
  outcome        text,                                 -- pass|fail|na (null until done)
  notes          text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_da_inspection_app ON property.da_inspection (application_id);

-- --- Appeals / reviews -------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.da_appeal (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES property.da_application(id) ON DELETE CASCADE,
  appeal_type    text NOT NULL DEFAULT 'review',       -- review (s8.2/8.3) | court (LEC) | other
  lodged_date    date NOT NULL DEFAULT current_date,
  court_reference text,
  hearing_date   date,
  grounds        text,
  outcome        text,                                 -- upheld|dismissed|varied|withdrawn (null until decided)
  outcome_date   date,
  notes          text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_da_appeal_app ON property.da_appeal (application_id);

-- --- Breaches (enforcement) --------------------------------------------------
CREATE TABLE IF NOT EXISTS property.da_breach (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES property.da_application(id) ON DELETE CASCADE,
  condition_id   uuid REFERENCES property.da_condition(id),
  breach_type    text NOT NULL DEFAULT 'condition',    -- condition|unauthorised_work|use|other
  description    text NOT NULL,
  officer_name   text,
  notified_date  date,
  notice_served_date date,
  rectified_date date,
  outcome        text,
  is_resolved    boolean NOT NULL DEFAULT false,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_da_breach_app ON property.da_breach (application_id);

-- --- Checklists (gate determination) -----------------------------------------
CREATE TABLE IF NOT EXISTS property.da_checklist_template (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type_id        uuid REFERENCES property.da_application_type(id),   -- null = applies to all types
  label          text NOT NULL,
  is_required    boolean NOT NULL DEFAULT true,        -- required items block determination
  sort_order     int NOT NULL DEFAULT 100,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_da_checklist_tmpl_type ON property.da_checklist_template (type_id);

CREATE TABLE IF NOT EXISTS property.da_checklist_item (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES property.da_application(id) ON DELETE CASCADE,
  template_id    uuid REFERENCES property.da_checklist_template(id),
  label          text NOT NULL,
  is_required    boolean NOT NULL DEFAULT true,
  is_satisfied   boolean NOT NULL DEFAULT false,
  satisfied_by   uuid REFERENCES platform.app_user(id),
  satisfied_at   timestamptz,
  note           text,
  sort_order     int NOT NULL DEFAULT 100,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_da_checklist_item_app ON property.da_checklist_item (application_id);

-- --- Timestamp triggers ------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['da_party','da_inspection','da_appeal','da_breach','da_checklist_template','da_checklist_item'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
END $$;
