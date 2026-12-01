-- =============================================================================
-- 0503  IT SERVICE MANAGEMENT (build 41; digital services platform gaps,
--       ITSM-01 to ITSM-07)
--
-- A new module that reuses what the product already has rather than copying it:
--   * teams and automatic assignment: property.sr_action_group, with a domain
--     column so IT teams and council request teams are kept apart on screen
--     while sharing round robin, least open, leave and acting rules
--   * service levels: the business-hours calendars and property.sla_due()
--     from 0441, and the council's breach reasons list (sr_breach_reason)
--   * knowledge: property.kb_article, with an article type and links to records
--   * search by meaning: property.search_document, with a new entity
--   * questions on catalogue items: Form Builder screens (meta.screen)
--   * suppliers: Accounts Payable creditors; supplier contracts: procurement
--     contracts; capitalised assets: the fixed asset register
--   * staff notifications: property.staff_notification
-- =============================================================================

-- ---- Teams: one register, two domains ---------------------------------------
ALTER TABLE property.sr_action_group ADD COLUMN IF NOT EXISTS domain text NOT NULL DEFAULT 'requests';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sr_action_group_domain_chk') THEN
    ALTER TABLE property.sr_action_group ADD CONSTRAINT sr_action_group_domain_chk CHECK (domain IN ('requests','itsm'));
  END IF;
END $$;

-- ---- Settings ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.itsm_settings (
  id                 smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  calendar_id        uuid REFERENCES property.sla_calendar(id) ON DELETE SET NULL,
  -- impact (1 high, 2 medium, 3 low) by urgency (1 high, 2 medium, 3 low) gives priority 1 (critical) to 4 (low)
  priority_matrix    jsonb NOT NULL DEFAULT '{"1-1":1,"1-2":2,"1-3":3,"2-1":2,"2-2":3,"2-3":4,"3-1":3,"3-2":4,"3-3":4}'::jsonb,
  auto_close_days    integer NOT NULL DEFAULT 5 CHECK (auto_close_days BETWEEN 0 AND 90),
  cab_rule           text NOT NULL DEFAULT 'all' CHECK (cab_rule IN ('all','any')),
  provisioning_mode  text NOT NULL DEFAULT 'manual' CHECK (provisioning_mode IN ('manual','sccm','intune')),
  sccm_base_url      text,
  sccm_auth          text NOT NULL DEFAULT 'basic' CHECK (sccm_auth IN ('basic','bearer')),
  sccm_username      text,
  sccm_secret        text,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid
);
INSERT INTO property.itsm_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ---- Statuses and the moves allowed between them -----------------------------
CREATE TABLE IF NOT EXISTS property.itsm_status (
  record_type   text NOT NULL CHECK (record_type IN ('incident','service_request','problem','change','release')),
  code          text NOT NULL,
  label         text NOT NULL,
  is_final      boolean NOT NULL DEFAULT false,
  is_resolved   boolean NOT NULL DEFAULT false,
  pauses_clock  boolean NOT NULL DEFAULT false,
  sort_order    integer NOT NULL DEFAULT 100,
  PRIMARY KEY (record_type, code)
);
ALTER TABLE property.itsm_status ADD COLUMN IF NOT EXISTS id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS itsm_status_id_uq ON property.itsm_status (id);
INSERT INTO property.itsm_status (record_type, code, label, is_final, is_resolved, pauses_clock, sort_order) VALUES
  ('incident','new','New',false,false,false,10), ('incident','assigned','Assigned',false,false,false,20),
  ('incident','in_progress','In progress',false,false,false,30), ('incident','awaiting_user','Awaiting user',false,false,true,40),
  ('incident','awaiting_supplier','Awaiting supplier',false,false,true,50), ('incident','resolved','Resolved',false,true,true,60),
  ('incident','closed','Closed',true,true,false,70), ('incident','cancelled','Cancelled',true,false,false,80),
  ('service_request','new','New',false,false,false,10), ('service_request','awaiting_approval','Awaiting approval',false,false,true,15),
  ('service_request','assigned','Assigned',false,false,false,20), ('service_request','in_progress','In progress',false,false,false,30),
  ('service_request','awaiting_user','Awaiting user',false,false,true,40), ('service_request','fulfilled','Fulfilled',false,true,true,60),
  ('service_request','closed','Closed',true,true,false,70), ('service_request','rejected','Rejected',true,false,false,75),
  ('service_request','cancelled','Cancelled',true,false,false,80),
  ('problem','new','New',false,false,false,10), ('problem','investigating','Investigating',false,false,false,20),
  ('problem','known_error','Known error',false,false,false,30), ('problem','resolved','Resolved',false,true,true,40),
  ('problem','closed','Closed',true,true,false,50), ('problem','cancelled','Cancelled',true,false,false,60),
  ('change','draft','Draft',false,false,false,10), ('change','assessment','Assessment',false,false,false,20),
  ('change','cab','Awaiting CAB approval',false,false,false,30), ('change','approved','Approved',false,false,false,40),
  ('change','scheduled','Scheduled',false,false,false,50), ('change','implementing','Implementing',false,false,false,60),
  ('change','review','Post-implementation review',false,true,false,70), ('change','closed','Closed',true,true,false,80),
  ('change','rejected','Rejected',true,false,false,85), ('change','cancelled','Cancelled',true,false,false,90),
  ('release','planned','Planned',false,false,false,10), ('release','in_progress','In progress',false,false,false,20),
  ('release','released','Released',false,true,false,30), ('release','closed','Closed',true,true,false,40),
  ('release','cancelled','Cancelled',true,false,false,50)
ON CONFLICT (record_type, code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.itsm_transition (
  record_type  text NOT NULL,
  from_code    text NOT NULL,
  to_code      text NOT NULL,
  PRIMARY KEY (record_type, from_code, to_code)
);
ALTER TABLE property.itsm_transition ADD COLUMN IF NOT EXISTS id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS itsm_transition_id_uq ON property.itsm_transition (id);
INSERT INTO property.itsm_transition (record_type, from_code, to_code)
SELECT t.rt, t.f, t.tt FROM (VALUES
  ('incident','new','assigned'),('incident','new','in_progress'),('incident','new','cancelled'),('incident','new','resolved'),
  ('incident','assigned','in_progress'),('incident','assigned','awaiting_user'),('incident','assigned','awaiting_supplier'),('incident','assigned','resolved'),('incident','assigned','cancelled'),
  ('incident','in_progress','awaiting_user'),('incident','in_progress','awaiting_supplier'),('incident','in_progress','resolved'),('incident','in_progress','assigned'),
  ('incident','awaiting_user','in_progress'),('incident','awaiting_user','resolved'),('incident','awaiting_user','cancelled'),
  ('incident','awaiting_supplier','in_progress'),('incident','awaiting_supplier','resolved'),
  ('incident','resolved','closed'),('incident','resolved','in_progress'),
  ('service_request','new','awaiting_approval'),('service_request','new','assigned'),('service_request','new','in_progress'),('service_request','new','cancelled'),
  ('service_request','awaiting_approval','assigned'),('service_request','awaiting_approval','rejected'),('service_request','awaiting_approval','cancelled'),
  ('service_request','assigned','in_progress'),('service_request','assigned','awaiting_user'),('service_request','assigned','fulfilled'),('service_request','assigned','cancelled'),
  ('service_request','in_progress','awaiting_user'),('service_request','in_progress','fulfilled'),('service_request','in_progress','assigned'),
  ('service_request','awaiting_user','in_progress'),('service_request','awaiting_user','fulfilled'),('service_request','awaiting_user','cancelled'),
  ('service_request','fulfilled','closed'),('service_request','fulfilled','in_progress'),
  ('problem','new','investigating'),('problem','new','cancelled'),('problem','investigating','known_error'),('problem','investigating','resolved'),
  ('problem','known_error','resolved'),('problem','known_error','investigating'),('problem','resolved','closed'),('problem','resolved','investigating'),
  ('change','draft','assessment'),('change','draft','cancelled'),('change','assessment','cab'),('change','assessment','approved'),('change','assessment','rejected'),
  ('change','cab','approved'),('change','cab','rejected'),('change','approved','scheduled'),('change','approved','implementing'),('change','scheduled','implementing'),
  ('change','scheduled','cancelled'),('change','implementing','review'),('change','review','closed'),('change','assessment','draft'),
  ('release','planned','in_progress'),('release','planned','cancelled'),('release','in_progress','released'),('release','released','closed')
) AS t(rt, f, tt)
ON CONFLICT DO NOTHING;

-- ---- Categories -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.itsm_category (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  name        text NOT NULL,
  record_type text CHECK (record_type IS NULL OR record_type IN ('incident','service_request','problem','change','release')),
  group_id    uuid REFERENCES property.sr_action_group(id) ON DELETE SET NULL,
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  integer NOT NULL DEFAULT 100,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ---- Configuration items (CMDB) ---------------------------------------------------
CREATE TABLE IF NOT EXISTS property.itsm_ci_class (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  name        text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('hardware','software','licence','service','network','cloud')),
  -- metadata-driven fields: [{key,label,type(text|number|date|select|boolean),options[],required}]
  attributes  jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_active   boolean NOT NULL DEFAULT true,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.itsm_ci_class (code, name, kind, attributes) VALUES
  ('LAPTOP','Laptop','hardware','[{"key":"cpu","label":"Processor","type":"text"},{"key":"ram_gb","label":"Memory (GB)","type":"number"},{"key":"os","label":"Operating system","type":"select","options":["Windows 11","Windows 10","macOS"]}]'),
  ('DESKTOP','Desktop computer','hardware','[{"key":"ram_gb","label":"Memory (GB)","type":"number"},{"key":"os","label":"Operating system","type":"text"}]'),
  ('MOBILE','Mobile phone','hardware','[{"key":"imei","label":"IMEI","type":"text"},{"key":"carrier","label":"Carrier","type":"text"}]'),
  ('SERVER','Server','hardware','[{"key":"hostname","label":"Host name","type":"text"},{"key":"ip","label":"IP address","type":"text"},{"key":"environment","label":"Environment","type":"select","options":["Production","Test","Development"]}]'),
  ('PRINTER','Printer','hardware','[{"key":"ip","label":"IP address","type":"text"}]'),
  ('APP','Application','software','[{"key":"version","label":"Version","type":"text"},{"key":"vendor","label":"Vendor","type":"text"}]'),
  ('LICENCE','Software licence','licence','[{"key":"licence_type","label":"Licence type","type":"select","options":["Per user","Per device","Site","Subscription"]}]'),
  ('SERVICE','Business service','service','[{"key":"service_hours","label":"Service hours","type":"text"}]'),
  ('NETWORK','Network device','network','[{"key":"ip","label":"IP address","type":"text"},{"key":"model","label":"Model","type":"text"}]'),
  ('CLOUD','Cloud service','cloud','[{"key":"provider","label":"Provider","type":"text"},{"key":"region","label":"Region","type":"text"}]')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.itsm_ci (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ci_number            text NOT NULL UNIQUE,
  name                 text NOT NULL,
  class_id             uuid NOT NULL REFERENCES property.itsm_ci_class(id),
  status               text NOT NULL DEFAULT 'in_stock' CHECK (status IN ('on_order','in_stock','deployed','in_repair','retired','disposed')),
  owner_user_id        uuid,
  assigned_user_id     uuid,
  location             text,
  serial_number        text,
  asset_tag            text,
  manufacturer         text,
  model                text,
  attributes           jsonb NOT NULL DEFAULT '{}'::jsonb,
  cost                 numeric(14,2),
  purchase_date        date,
  po_id                uuid,
  ap_invoice_id        uuid,
  fixed_asset_id       uuid REFERENCES property.asset(id) ON DELETE SET NULL,
  supplier_id          uuid REFERENCES property.ap_creditor(id) ON DELETE SET NULL,
  contract_id          uuid,
  warranty_expires     date,
  licence_entitlements integer CHECK (licence_entitlements IS NULL OR licence_entitlements >= 0),
  criticality          text CHECK (criticality IS NULL OR criticality IN ('low','medium','high','critical')),
  device_name          text,   -- the name SCCM or Intune knows the device by
  entra_device_id      text,   -- the Entra ID object id of the device (Intune)
  notes                text,
  created_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_itsm_ci_class ON property.itsm_ci (class_id, status);
CREATE INDEX IF NOT EXISTS ix_itsm_ci_assigned ON property.itsm_ci (assigned_user_id);
CREATE INDEX IF NOT EXISTS ix_itsm_ci_warranty ON property.itsm_ci (warranty_expires) WHERE warranty_expires IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_itsm_ci_serial ON property.itsm_ci (lower(serial_number)) WHERE serial_number IS NOT NULL AND serial_number <> '';

CREATE TABLE IF NOT EXISTS property.itsm_ci_relation (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_ci_id  uuid NOT NULL REFERENCES property.itsm_ci(id) ON DELETE CASCADE,
  to_ci_id    uuid NOT NULL REFERENCES property.itsm_ci(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('runs_on','depends_on','connected_to','used_by','installed_on')),
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (from_ci_id <> to_ci_id),
  UNIQUE (from_ci_id, to_ci_id, kind)
);

CREATE TABLE IF NOT EXISTS property.itsm_ci_event (
  id          bigserial PRIMARY KEY,
  ci_id       uuid NOT NULL REFERENCES property.itsm_ci(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  from_status text,
  to_status   text,
  note        text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_itsm_ci_event ON property.itsm_ci_event (ci_id, created_at DESC);

-- ---- Service catalogue and software -------------------------------------------
CREATE TABLE IF NOT EXISTS property.itsm_catalogue_service (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  name        text NOT NULL,
  description text,
  ci_id       uuid REFERENCES property.itsm_ci(id) ON DELETE SET NULL,
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  integer NOT NULL DEFAULT 100
);

CREATE TABLE IF NOT EXISTS property.itsm_software (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code               text NOT NULL UNIQUE,
  name               text NOT NULL,
  publisher          text,
  licence_ci_id      uuid REFERENCES property.itsm_ci(id) ON DELETE SET NULL,
  owner_user_id      uuid,
  sccm_collection_id text,
  sccm_app_name      text,
  intune_app_id      text,
  intune_group_id    text,
  is_active          boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS property.itsm_catalogue_item (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id     uuid REFERENCES property.itsm_catalogue_service(id) ON DELETE SET NULL,
  code           text NOT NULL UNIQUE,
  name           text NOT NULL,
  description    text,
  item_type      text NOT NULL DEFAULT 'standard' CHECK (item_type IN ('standard','software')),
  form_key       text,          -- a Form Builder screen asked when ordering
  category_id    uuid REFERENCES property.itsm_category(id) ON DELETE SET NULL,
  group_id       uuid REFERENCES property.sr_action_group(id) ON DELETE SET NULL,
  -- [{rule: named|role|line_manager|ci_owner|licence_owner, userId?, permission?, mode: any|all}]
  approval_rules jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- [{stage, title, groupId?, dueDays?}] tasks; one stage runs in parallel, the next starts when it is done
  fulfilment     jsonb NOT NULL DEFAULT '[]'::jsonb,
  cost_note      text,
  is_active      boolean NOT NULL DEFAULT true,
  sort_order     integer NOT NULL DEFAULT 100
);

-- ---- The records --------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS meta.seq_itsm_incident;
CREATE SEQUENCE IF NOT EXISTS meta.seq_itsm_request;
CREATE SEQUENCE IF NOT EXISTS meta.seq_itsm_problem;
CREATE SEQUENCE IF NOT EXISTS meta.seq_itsm_change;
CREATE SEQUENCE IF NOT EXISTS meta.seq_itsm_release;
CREATE SEQUENCE IF NOT EXISTS meta.seq_itsm_ci;

CREATE TABLE IF NOT EXISTS property.itsm_record (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference              text NOT NULL UNIQUE,
  record_type            text NOT NULL CHECK (record_type IN ('incident','service_request','problem','change','release')),
  title                  text NOT NULL,
  description            text,
  requester_user_id      uuid,
  affected_user_id       uuid,
  category_id            uuid REFERENCES property.itsm_category(id) ON DELETE SET NULL,
  impact                 smallint NOT NULL DEFAULT 3 CHECK (impact BETWEEN 1 AND 3),
  urgency                smallint NOT NULL DEFAULT 3 CHECK (urgency BETWEEN 1 AND 3),
  priority               smallint NOT NULL DEFAULT 4 CHECK (priority BETWEEN 1 AND 4),
  group_id               uuid REFERENCES property.sr_action_group(id) ON DELETE SET NULL,
  assignee_user_id       uuid,
  assigned_by_method     text,
  status_code            text NOT NULL,
  channel                text NOT NULL DEFAULT 'self_service' CHECK (channel IN ('self_service','phone','email','walk_up','monitoring','staff')),
  location               text,
  resolution_code        text,
  resolution_notes       text,
  resolved_at            timestamptz,
  closed_at              timestamptz,
  cancelled_reason       text,
  reopen_count           integer NOT NULL DEFAULT 0,
  parent_id              uuid REFERENCES property.itsm_record(id) ON DELETE SET NULL,
  is_major               boolean NOT NULL DEFAULT false,
  supplier_id            uuid REFERENCES property.ap_creditor(id) ON DELETE SET NULL,
  supplier_reference     text,
  supplier_assigned_at   timestamptz,
  supplier_responded_at  timestamptz,
  catalogue_item_id      uuid REFERENCES property.itsm_catalogue_item(id) ON DELETE SET NULL,
  form_submission_id     uuid,
  approval_state         text CHECK (approval_state IS NULL OR approval_state IN ('pending','approved','rejected')),
  -- service levels
  response_due           timestamptz,
  resolution_due         timestamptz,
  responded_at           timestamptz,
  paused_at              timestamptz,
  paused_minutes         numeric NOT NULL DEFAULT 0,
  response_breached      boolean NOT NULL DEFAULT false,
  resolution_breached    boolean NOT NULL DEFAULT false,
  breach_reason_code     text,
  breach_reason_text     text,
  first_contact          boolean NOT NULL DEFAULT false,
  -- problems
  known_error            boolean NOT NULL DEFAULT false,
  workaround             text,
  root_cause             text,
  -- changes
  change_type            text CHECK (change_type IS NULL OR change_type IN ('standard','normal','emergency')),
  risk                   text CHECK (risk IS NULL OR risk IN ('low','medium','high')),
  risk_assessment        text,
  implementation_plan    text,
  backout_plan           text,
  test_plan              text,
  window_start           timestamptz,
  window_end             timestamptz,
  pir_outcome            text CHECK (pir_outcome IS NULL OR pir_outcome IN ('successful','partially_successful','failed','backed_out')),
  pir_notes              text,
  release_id             uuid REFERENCES property.itsm_record(id) ON DELETE SET NULL,
  -- releases
  planned_start          date,
  planned_end            date,
  actual_start           date,
  actual_end             date,
  created_by             uuid,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_itsm_record_type_status ON property.itsm_record (record_type, status_code);
CREATE INDEX IF NOT EXISTS ix_itsm_record_requester ON property.itsm_record (requester_user_id);
CREATE INDEX IF NOT EXISTS ix_itsm_record_assignee ON property.itsm_record (assignee_user_id);
CREATE INDEX IF NOT EXISTS ix_itsm_record_group ON property.itsm_record (group_id);
CREATE INDEX IF NOT EXISTS ix_itsm_record_parent ON property.itsm_record (parent_id);
CREATE INDEX IF NOT EXISTS ix_itsm_record_window ON property.itsm_record (window_start, window_end) WHERE record_type = 'change';

CREATE TABLE IF NOT EXISTS property.itsm_record_ci (
  record_id  uuid NOT NULL REFERENCES property.itsm_record(id) ON DELETE CASCADE,
  ci_id      uuid NOT NULL REFERENCES property.itsm_ci(id) ON DELETE CASCADE,
  PRIMARY KEY (record_id, ci_id)
);

CREATE TABLE IF NOT EXISTS property.itsm_link (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id       uuid NOT NULL REFERENCES property.itsm_record(id) ON DELETE CASCADE,
  other_id        uuid NOT NULL REFERENCES property.itsm_record(id) ON DELETE CASCADE,
  relationship    text NOT NULL CHECK (relationship IN ('related','duplicate_of','caused_by','fixed_by','released_in')),
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  removed_at      timestamptz,
  removed_by      uuid,
  removed_reason  text,
  CHECK (record_id <> other_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_itsm_link_live ON property.itsm_link (record_id, other_id, relationship) WHERE removed_at IS NULL;

CREATE TABLE IF NOT EXISTS property.itsm_task (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id     uuid NOT NULL REFERENCES property.itsm_record(id) ON DELETE CASCADE,
  title         text NOT NULL,
  owner_user_id uuid,
  group_id      uuid REFERENCES property.sr_action_group(id) ON DELETE SET NULL,
  due_date      date,
  stage         integer NOT NULL DEFAULT 1,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('waiting','open','done','cancelled')),
  completed_at  timestamptz,
  completed_by  uuid,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_itsm_task_record ON property.itsm_task (record_id, stage);

CREATE TABLE IF NOT EXISTS property.itsm_comment (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id    uuid NOT NULL REFERENCES property.itsm_record(id) ON DELETE CASCADE,
  body         text NOT NULL,
  is_internal  boolean NOT NULL DEFAULT true,
  author_user_id uuid,
  mentions     uuid[] NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_itsm_comment ON property.itsm_comment (record_id, created_at);

CREATE TABLE IF NOT EXISTS property.itsm_watcher (
  record_id  uuid NOT NULL REFERENCES property.itsm_record(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL,
  PRIMARY KEY (record_id, user_id)
);

CREATE TABLE IF NOT EXISTS property.itsm_history (
  id          bigserial PRIMARY KEY,
  record_id   uuid NOT NULL REFERENCES property.itsm_record(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  note        text NOT NULL,
  detail      jsonb,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_itsm_history ON property.itsm_history (record_id, created_at);

CREATE TABLE IF NOT EXISTS property.itsm_time_entry (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id   uuid NOT NULL REFERENCES property.itsm_record(id) ON DELETE CASCADE,
  task_id     uuid REFERENCES property.itsm_task(id) ON DELETE SET NULL,
  user_id     uuid NOT NULL,
  work_date   date NOT NULL DEFAULT current_date,
  minutes     integer NOT NULL CHECK (minutes > 0 AND minutes <= 1440),
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_itsm_time_record ON property.itsm_time_entry (record_id);

CREATE TABLE IF NOT EXISTS property.itsm_approval (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id        uuid NOT NULL REFERENCES property.itsm_record(id) ON DELETE CASCADE,
  step             integer NOT NULL DEFAULT 1,
  rule             text NOT NULL CHECK (rule IN ('named','role','line_manager','ci_owner','licence_owner','cab')),
  mode             text NOT NULL DEFAULT 'any' CHECK (mode IN ('any','all')),
  approver_user_id uuid NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('waiting','pending','approved','rejected','skipped')),
  decided_by       uuid,
  decided_at       timestamptz,
  note             text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_itsm_approval_approver ON property.itsm_approval (approver_user_id, status);
CREATE INDEX IF NOT EXISTS ix_itsm_approval_record ON property.itsm_approval (record_id, step);

-- ---- Service levels -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.itsm_sla_policy (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_type       text NOT NULL CHECK (record_type IN ('incident','service_request','problem','change','release')),
  priority          smallint NOT NULL CHECK (priority BETWEEN 1 AND 4),
  response_amount   numeric CHECK (response_amount IS NULL OR response_amount >= 0),
  response_unit     text CHECK (response_unit IS NULL OR response_unit IN ('business_hours','business_days','calendar_hours','calendar_days')),
  resolution_amount numeric CHECK (resolution_amount IS NULL OR resolution_amount >= 0),
  resolution_unit   text CHECK (resolution_unit IS NULL OR resolution_unit IN ('business_hours','business_days','calendar_hours','calendar_days')),
  warn_pct          integer NOT NULL DEFAULT 75 CHECK (warn_pct BETWEEN 10 AND 99),
  is_active         boolean NOT NULL DEFAULT true,
  UNIQUE (record_type, priority)
);
INSERT INTO property.itsm_sla_policy (record_type, priority, response_amount, response_unit, resolution_amount, resolution_unit) VALUES
  ('incident',1,30,'calendar_hours',4,'calendar_hours'), ('incident',2,1,'business_hours',8,'business_hours'),
  ('incident',3,4,'business_hours',3,'business_days'), ('incident',4,1,'business_days',5,'business_days'),
  ('service_request',1,2,'business_hours',1,'business_days'), ('service_request',2,4,'business_hours',3,'business_days'),
  ('service_request',3,1,'business_days',5,'business_days'), ('service_request',4,2,'business_days',10,'business_days')
ON CONFLICT (record_type, priority) DO NOTHING;
-- The P1 incident response is 30 minutes, held as a fraction of an hour.
UPDATE property.itsm_sla_policy SET response_amount = 0.5 WHERE record_type = 'incident' AND priority = 1 AND response_amount = 30;

CREATE TABLE IF NOT EXISTS property.itsm_sla_event (
  id         bigserial PRIMARY KEY,
  record_id  uuid NOT NULL REFERENCES property.itsm_record(id) ON DELETE CASCADE,
  target     text NOT NULL CHECK (target IN ('response','resolution')),
  kind       text NOT NULL CHECK (kind IN ('warning','breach')),
  due_at     timestamptz NOT NULL,
  fired_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (record_id, target, kind, due_at)
);

-- ---- Supplier service levels (suppliers are Accounts Payable creditors) ----------
CREATE TABLE IF NOT EXISTS property.itsm_supplier_sla (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id       uuid NOT NULL UNIQUE REFERENCES property.ap_creditor(id) ON DELETE CASCADE,
  contract_id       uuid,
  response_hours    numeric CHECK (response_hours IS NULL OR response_hours >= 0),
  resolution_hours  numeric CHECK (resolution_hours IS NULL OR resolution_hours >= 0),
  contact_email     text,
  notes             text,
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- ---- Routing and triggers ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.itsm_routing_rule (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sort_order        integer NOT NULL DEFAULT 100,
  record_type       text,
  category_id       uuid REFERENCES property.itsm_category(id) ON DELETE CASCADE,
  ci_class_id       uuid REFERENCES property.itsm_ci_class(id) ON DELETE CASCADE,
  ci_id             uuid REFERENCES property.itsm_ci(id) ON DELETE CASCADE,
  location_contains text,
  to_group_id       uuid NOT NULL REFERENCES property.sr_action_group(id) ON DELETE CASCADE,
  set_priority      smallint CHECK (set_priority IS NULL OR set_priority BETWEEN 1 AND 4),
  is_active         boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS property.itsm_trigger (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL,
  record_type  text,
  field        text NOT NULL CHECK (field IN ('status_code','priority','group_id','category_id','assignee_user_id','is_major')),
  op           text NOT NULL DEFAULT 'equals' CHECK (op IN ('equals','not_equals','changes')),
  value        text,
  action       text NOT NULL CHECK (action IN ('assign_group','set_priority','notify_lead','notify_watchers','add_task')),
  action_value text,
  is_active    boolean NOT NULL DEFAULT true,
  sort_order   integer NOT NULL DEFAULT 100
);

-- ---- Software provisioning (SCCM or Intune, or by hand) ---------------------------
CREATE TABLE IF NOT EXISTS property.itsm_provision (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id     uuid NOT NULL REFERENCES property.itsm_record(id) ON DELETE CASCADE,
  software_id   uuid NOT NULL REFERENCES property.itsm_software(id),
  device_ci_id  uuid REFERENCES property.itsm_ci(id) ON DELETE SET NULL,
  target        text NOT NULL CHECK (target IN ('manual','sccm','intune')),
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','installing','installed','failed','manual','cancelled')),
  attempts      integer NOT NULL DEFAULT 0,
  next_try_at   timestamptz NOT NULL DEFAULT now(),
  last_error    text,
  external_ref  text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_itsm_provision_due ON property.itsm_provision (status, next_try_at);

-- ---- Knowledge: article types and links to records ---------------------------------
ALTER TABLE property.kb_article ADD COLUMN IF NOT EXISTS article_type text NOT NULL DEFAULT 'general';
ALTER TABLE property.kb_article ADD COLUMN IF NOT EXISTS reuse_count integer NOT NULL DEFAULT 0;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'kb_article_type_chk') THEN
    ALTER TABLE property.kb_article ADD CONSTRAINT kb_article_type_chk CHECK (article_type IN ('general','solution','how_to','known_error'));
  END IF;
END $$;
ALTER TABLE property.kb_category ADD COLUMN IF NOT EXISTS is_it boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS property.itsm_kb_link (
  record_id   uuid NOT NULL REFERENCES property.itsm_record(id) ON DELETE CASCADE,
  article_id  uuid NOT NULL REFERENCES property.kb_article(id) ON DELETE CASCADE,
  used_as_solution boolean NOT NULL DEFAULT false,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, article_id)
);
-- A closed incident used as the solution of another.
CREATE TABLE IF NOT EXISTS property.itsm_solution_reuse (
  record_id    uuid NOT NULL REFERENCES property.itsm_record(id) ON DELETE CASCADE,
  source_id    uuid NOT NULL REFERENCES property.itsm_record(id) ON DELETE CASCADE,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, source_id)
);

-- ---- Search by meaning over IT records ------------------------------------------
ALTER TABLE property.search_document DROP CONSTRAINT IF EXISTS search_document_entity_check;
ALTER TABLE property.search_document ADD CONSTRAINT search_document_entity_check
  CHECK (entity IN ('service_request','complaint','kb_article','attachment','itsm_record'));

/* The search refresh learns IT records without being rewritten: the refresh as
   it stood becomes search_refresh_core, unchanged, and search_refresh answers
   for IT records itself and hands every other kind to the core. A record that is
   gone is handed to the core too, which takes it out of the index as it does for
   every other kind. */
DO $$
BEGIN
  IF to_regprocedure('property.search_refresh_core(text, uuid)') IS NULL THEN
    ALTER FUNCTION property.search_refresh(text, uuid) RENAME TO search_refresh_core;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION property.search_refresh(ent text, rid uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE t text; b text;
BEGIN
  IF ent <> 'itsm_record' THEN PERFORM property.search_refresh_core(ent, rid); RETURN; END IF;
  SELECT concat_ws(' ', r.reference, r.title), concat_ws(' ', r.description, r.resolution_notes, r.workaround, r.root_cause,
           (SELECT string_agg(c.body, ' ') FROM property.itsm_comment c WHERE c.record_id = r.id))
    INTO t, b
    FROM property.itsm_record r WHERE r.id = rid;
  IF NOT FOUND THEN PERFORM property.search_refresh_core(ent, rid); RETURN; END IF;
  INSERT INTO property.search_document (entity, record_id, parent_entity, parent_id, title, body, tsv, updated_at)
  VALUES (ent, rid, NULL, NULL, COALESCE(t, ''), left(COALESCE(b, ''), 200000),
          setweight(to_tsvector('english', COALESCE(t, '')), 'A') || setweight(to_tsvector('english', left(COALESCE(b, ''), 200000)), 'B'), now())
  ON CONFLICT (entity, record_id) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, tsv = EXCLUDED.tsv, updated_at = now();
END $$;

DROP TRIGGER IF EXISTS trg_search_itsm ON property.itsm_record;
CREATE TRIGGER trg_search_itsm AFTER INSERT OR UPDATE OF title, description, resolution_notes, workaround, root_cause OR DELETE ON property.itsm_record
  FOR EACH ROW EXECUTE FUNCTION property.search_enqueue('itsm_record', 'id');
DROP TRIGGER IF EXISTS trg_search_itsm_comment ON property.itsm_comment;
CREATE TRIGGER trg_search_itsm_comment AFTER INSERT OR UPDATE OR DELETE ON property.itsm_comment
  FOR EACH ROW EXECUTE FUNCTION property.search_enqueue('itsm_record', 'record_id');

-- ---- A starting team, categories, a knowledge category and a catalogue -------------
INSERT INTO property.sr_action_group (code, name, is_active, domain, assignment_method)
VALUES ('IT_SERVICE_DESK', 'IT Service Desk', true, 'itsm', 'queue'),
       ('IT_INFRASTRUCTURE', 'IT Infrastructure', true, 'itsm', 'queue'),
       ('IT_APPLICATIONS', 'IT Applications', true, 'itsm', 'queue')
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.itsm_category (code, name, record_type, group_id, sort_order)
SELECT v.code, v.name, v.rt, (SELECT id FROM property.sr_action_group WHERE code = v.grp), v.s FROM (VALUES
  ('HARDWARE','Hardware',NULL,'IT_SERVICE_DESK',10), ('SOFTWARE','Software and applications',NULL,'IT_APPLICATIONS',20),
  ('ACCOUNT','Accounts and access',NULL,'IT_SERVICE_DESK',30), ('NETWORK','Network and connectivity',NULL,'IT_INFRASTRUCTURE',40),
  ('EMAIL','Email and collaboration',NULL,'IT_APPLICATIONS',50), ('PRINTING','Printing',NULL,'IT_SERVICE_DESK',60),
  ('SECURITY','Security',NULL,'IT_INFRASTRUCTURE',70), ('OTHER','Other',NULL,'IT_SERVICE_DESK',90)
) AS v(code, name, rt, grp, s)
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.kb_category (name, is_it)
SELECT 'IT knowledge', true WHERE NOT EXISTS (SELECT 1 FROM property.kb_category WHERE is_it);

INSERT INTO property.itsm_catalogue_service (code, name, description, sort_order) VALUES
  ('DEVICES','Devices','Laptops, phones and other equipment.',10),
  ('ACCESS','Access','Accounts, systems and shared folders.',20),
  ('SOFTWARE','Software','Software from the council''s licensed catalogue.',30)
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.itsm_catalogue_item (service_id, code, name, description, item_type, category_id, group_id, approval_rules, fulfilment, sort_order)
SELECT (SELECT id FROM property.itsm_catalogue_service WHERE code = v.svc), v.code, v.name, v.descr, v.it,
       (SELECT id FROM property.itsm_category WHERE code = v.cat), (SELECT id FROM property.sr_action_group WHERE code = v.grp),
       v.appr::jsonb, v.ful::jsonb, v.s
  FROM (VALUES
  ('DEVICES','NEW_LAPTOP','New laptop','A standard council laptop with docking station.','standard','HARDWARE','IT_SERVICE_DESK',
     '[{"rule":"line_manager","mode":"any"}]', '[{"stage":1,"title":"Order or allocate the laptop","dueDays":3},{"stage":2,"title":"Image and enrol the laptop","dueDays":2},{"stage":2,"title":"Set up the account and mailbox","dueDays":2},{"stage":3,"title":"Hand over to the requester","dueDays":1}]', 10),
  ('ACCESS','SYSTEM_ACCESS','Access to a system','Access to a council system or shared folder.','standard','ACCOUNT','IT_SERVICE_DESK',
     '[{"rule":"line_manager","mode":"any"}]', '[{"stage":1,"title":"Grant the access","dueDays":1}]', 20),
  ('SOFTWARE','SOFTWARE_REQUEST','Software request','Software from the licensed catalogue, installed on your device.','software','SOFTWARE','IT_APPLICATIONS',
     '[{"rule":"line_manager","mode":"any"},{"rule":"licence_owner","mode":"any"}]', '[]', 30)
  ) AS v(svc, code, name, descr, it, cat, grp, appr, ful, s)
ON CONFLICT (code) DO NOTHING;

-- ---- Reporting views for Power BI (no free text, no personal content) ---------------
INSERT INTO reporting.catalogue (view_name, source, description, columns) VALUES
  ('itsm_record', 'property.itsm_record', 'IT service management records: incidents, service requests, problems, changes and releases, with priority, team, status, service level and dates. No descriptions or notes.',
     ARRAY['id','reference','record_type','category_id','impact','urgency','priority','group_id','assignee_user_id','status_code','channel','resolution_code','resolved_at','closed_at','reopen_count','parent_id','is_major','supplier_id','catalogue_item_id','approval_state','response_due','resolution_due','responded_at','paused_minutes','response_breached','resolution_breached','breach_reason_code','first_contact','known_error','change_type','risk','window_start','window_end','pir_outcome','release_id','planned_start','planned_end','actual_start','actual_end','created_at','updated_at']),
  ('itsm_category', 'property.itsm_category', 'IT service management categories.', ARRAY['id','code','name','record_type','group_id','is_active']),
  ('itsm_ci', 'property.itsm_ci', 'IT configuration items and assets: class, lifecycle state, cost, warranty and links to procurement and the fixed asset register.',
     ARRAY['id','ci_number','name','class_id','status','location','manufacturer','model','cost','purchase_date','po_id','ap_invoice_id','fixed_asset_id','supplier_id','contract_id','warranty_expires','licence_entitlements','criticality','created_at','updated_at']),
  ('itsm_ci_class', 'property.itsm_ci_class', 'Configuration item classes.', ARRAY['id','code','name','kind','is_active']),
  ('itsm_ci_relation', 'property.itsm_ci_relation', 'Relationships between configuration items.', ARRAY['id','from_ci_id','to_ci_id','kind','created_at']),
  ('itsm_time_entry', 'property.itsm_time_entry', 'Effort recorded on IT records, in minutes.', ARRAY['id','record_id','task_id','user_id','work_date','minutes','created_at']),
  ('itsm_sla_event', 'property.itsm_sla_event', 'Service level warnings and breaches on IT records.', ARRAY['id','record_id','target','kind','due_at','fired_at'])
ON CONFLICT (view_name) DO UPDATE SET source = EXCLUDED.source, description = EXCLUDED.description, columns = EXCLUDED.columns;
SELECT * FROM reporting.rebuild_views();
