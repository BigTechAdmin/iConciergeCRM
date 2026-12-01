-- =============================================================================
-- 0080_planning.sql  —  Building & Planning / Development Assessment.
--
-- A unified application register where the application TYPE (DA, CDC, CC, OC,
-- Subdivision Certificate, s68, s4.55 modification) drives the workflow, the
-- NSW statutory assessment clock, notification and fees. Lodged against a
-- property + applicant/owner; assessed through referrals, submissions and
-- conditions; determined (approved/refused/deferred/withdrawn) onto a public
-- register. Built to receive applications from the NSW Planning Portal (the PAN
-- reference + lodgement source are held; live sync is config-gated).
--
--   * da_status              — the assessment lifecycle states (+ stops_clock)
--   * da_application_type     — the catalogue (statutory days, notification, fee)
--   * da_referral_body        — internal/external referral bodies
--   * da_condition_library    — reusable standard conditions of consent
--   * da_application          — the application, with the statutory-clock fields
--   * da_application_property — additional properties/parcels on an application
--   * da_referral / da_condition / da_submission / da_fee / da_status_history
--   * planning_portal_config  — NSW Planning Portal integration (off by default)
-- =============================================================================

-- --- Lifecycle statuses ------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.da_status (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text UNIQUE NOT NULL,
  name        text NOT NULL,
  stage       text NOT NULL DEFAULT 'assessment',   -- lodgement|notification|assessment|determination|post_consent|closed
  is_open     boolean NOT NULL DEFAULT true,
  is_final    boolean NOT NULL DEFAULT false,
  stops_clock boolean NOT NULL DEFAULT false,        -- true = the statutory clock is paused in this state
  color       text,
  sort_order  int NOT NULL DEFAULT 100,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- --- Application type catalogue ----------------------------------------------
CREATE TABLE IF NOT EXISTS property.da_application_type (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                  text UNIQUE NOT NULL,
  prefix                text NOT NULL DEFAULT 'DA',     -- the application-number prefix (DA / CDC / CC / OC / SC / S68)
  name                  text NOT NULL,
  category              text NOT NULL DEFAULT 'development',  -- development|complying|construction|occupation|subdivision|approval|modification|other
  statutory_days        int NOT NULL DEFAULT 40,        -- assessment period (NSW clock)
  notification_required boolean NOT NULL DEFAULT false,
  notification_days     int NOT NULL DEFAULT 14,
  requires_owner_consent boolean NOT NULL DEFAULT true,
  default_fee           numeric NOT NULL DEFAULT 0,
  description           text,
  is_active             boolean NOT NULL DEFAULT true,
  sort_order            int NOT NULL DEFAULT 100,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

-- --- Referral bodies ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.da_referral_body (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text UNIQUE NOT NULL,
  name        text NOT NULL,
  kind        text NOT NULL DEFAULT 'internal',   -- internal | external
  email       text,
  is_concurrence boolean NOT NULL DEFAULT false,  -- external concurrence/integrated authority
  default_days int NOT NULL DEFAULT 21,
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- --- Condition-of-consent library --------------------------------------------
CREATE TABLE IF NOT EXISTS property.da_condition_library (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text UNIQUE NOT NULL,
  category    text NOT NULL DEFAULT 'general',    -- general|prior_to_cc|prior_to_oc|during_works|ongoing|prescribed
  title       text NOT NULL,
  text        text NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- --- The application ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.da_application (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_number   text UNIQUE NOT NULL,
  type_id              uuid REFERENCES property.da_application_type(id),
  category             text,
  portal_reference     text,                            -- NSW Planning Portal PAN
  source               text NOT NULL DEFAULT 'counter', -- portal | counter | mail | agent
  property_id          uuid REFERENCES property.property(id),
  applicant_customer_id uuid REFERENCES property.customer(id),
  owner_customer_id    uuid REFERENCES property.customer(id),
  applicant_name       text,
  owner_consent        boolean NOT NULL DEFAULT false,
  description          text,
  estimated_cost       numeric NOT NULL DEFAULT 0,      -- estimated cost of works
  number_of_dwellings  int,
  number_of_lots       int,                             -- for subdivision
  number_of_storeys    int,
  status_id            uuid REFERENCES property.da_status(id),
  assessing_officer_id uuid REFERENCES platform.app_user(id),
  officer_name         text,
  lodged_date          date,
  accepted_date        date,
  statutory_days       int NOT NULL DEFAULT 40,
  clock_stopped_days   int NOT NULL DEFAULT 0,           -- accumulated days the clock has been paused
  clock_stopped_since  date,                             -- if currently paused, when the pause began
  notification_start   date,
  notification_end     date,
  determination        text,                             -- approved | refused | deferred | withdrawn (null until determined)
  determination_date   date,
  determined_by        uuid REFERENCES platform.app_user(id),
  consent_date         date,
  lapse_date           date,
  refusal_reason       text,
  fee_total            numeric NOT NULL DEFAULT 0,
  subdivision_proposal_id uuid,                          -- link to a spawned subdivision proposal (phase 2)
  notes                text,
  created_by           uuid,
  updated_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_da_property ON property.da_application (property_id);
CREATE INDEX IF NOT EXISTS idx_da_applicant ON property.da_application (applicant_customer_id);
CREATE INDEX IF NOT EXISTS idx_da_status ON property.da_application (status_id);
CREATE INDEX IF NOT EXISTS idx_da_lodged ON property.da_application (lodged_date);
CREATE INDEX IF NOT EXISTS idx_da_portal ON property.da_application (portal_reference);

CREATE TABLE IF NOT EXISTS property.da_application_property (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES property.da_application(id) ON DELETE CASCADE,
  property_id    uuid REFERENCES property.property(id),
  parcel_id      uuid REFERENCES property.parcel(id),
  UNIQUE (application_id, property_id)
);

CREATE TABLE IF NOT EXISTS property.da_referral (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES property.da_application(id) ON DELETE CASCADE,
  referral_body_id uuid REFERENCES property.da_referral_body(id),
  body_name      text NOT NULL,
  kind           text NOT NULL DEFAULT 'internal',
  is_concurrence boolean NOT NULL DEFAULT false,
  referred_date  date NOT NULL DEFAULT current_date,
  due_date       date,
  response       text NOT NULL DEFAULT 'pending',  -- pending | no_objection | support | conditions | object | refuse
  responded_date date,
  comments       text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_da_referral_app ON property.da_referral (application_id);

CREATE TABLE IF NOT EXISTS property.da_condition (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES property.da_application(id) ON DELETE CASCADE,
  seq            int NOT NULL DEFAULT 1,
  condition_number text,
  category       text NOT NULL DEFAULT 'general',
  title          text,
  text           text NOT NULL,
  source_condition_id uuid REFERENCES property.da_condition_library(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_da_condition_app ON property.da_condition (application_id);

CREATE TABLE IF NOT EXISTS property.da_submission (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES property.da_application(id) ON DELETE CASCADE,
  submitter_name text,
  submitter_customer_id uuid REFERENCES property.customer(id),
  kind           text NOT NULL DEFAULT 'objection',  -- objection | support | comment
  received_date  date NOT NULL DEFAULT current_date,
  summary        text,
  is_petition    boolean NOT NULL DEFAULT false,
  petition_count int,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_da_submission_app ON property.da_submission (application_id);

CREATE TABLE IF NOT EXISTS property.da_fee (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES property.da_application(id) ON DELETE CASCADE,
  description    text NOT NULL,
  amount         numeric NOT NULL DEFAULT 0,
  is_paid        boolean NOT NULL DEFAULT false,
  paid_date      date,
  fee_charge_id  uuid,                                -- link to a Fees module charge (phase 2)
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_da_fee_app ON property.da_fee (application_id);

CREATE TABLE IF NOT EXISTS property.da_status_history (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES property.da_application(id) ON DELETE CASCADE,
  from_status_id uuid REFERENCES property.da_status(id),
  to_status_id   uuid REFERENCES property.da_status(id),
  note           text,
  clock_day      int,                                  -- net statutory day at the time of the change
  changed_by     uuid,
  changed_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_da_history_app ON property.da_status_history (application_id);

-- --- NSW Planning Portal integration (singleton, off by default) --------------
CREATE TABLE IF NOT EXISTS property.planning_portal_config (
  id            int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled       boolean NOT NULL DEFAULT false,
  api_base      text,
  api_key       text,
  council_ref   text,
  auto_ingest   boolean NOT NULL DEFAULT false,
  last_sync     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.planning_portal_config (id, enabled) VALUES (1, false) ON CONFLICT (id) DO NOTHING;

-- --- Sequence ----------------------------------------------------------------
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('DA_APPLICATION_NUMBER', 'Development Application Number', '', 1, 4)
ON CONFLICT (code) DO NOTHING;

-- --- Timestamp triggers ------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['da_status','da_application_type','da_referral_body','da_condition_library','da_application','da_referral','da_fee','planning_portal_config'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
END $$;

-- --- Permissions -------------------------------------------------------------
-- Administrator ('*') covers planning. Give the records officer day-to-day
-- planning access (lodge/assess); determinations need planning.determine.
UPDATE platform.app_role SET permissions = permissions || ARRAY['planning.view','planning.edit','planning.determine']
  WHERE code = 'records_officer' AND NOT ('planning.view' = ANY(permissions));
UPDATE platform.app_role SET permissions = array_append(permissions, 'planning.view')
  WHERE code IN ('rates_officer','finance_officer','read_only') AND NOT ('planning.view' = ANY(permissions)) AND NOT ('*' = ANY(permissions));
