-- =============================================================================
-- 0508  Structures, approvals, payroll, creditors and data (build 46):
--       Changes for Claude version 11 and the iConciergeCRM demo requirements.
--
--   Service requests  the Operational structure is the default for the module;
--                a request type names a Responsible Officer (a person in the
--                structure) whose placement fills its units; the officer is
--                emailed each new request; who sees which request can follow
--                the structure (an officer sees their own, a leader sees their
--                reports' as well).
--   Approvals    an approval kind can follow any structure, let the person
--                raising nominate the approver, and end with a verification
--                step (payroll checks timesheets after the manager). The
--                approver is warned when a requisition is over the cost
--                centre's budget.
--   Payroll      a timesheet can cover the pay group's whole period
--                (fortnightly), be verified by payroll, be printed blank or
--                prefilled with a QR code, and be captured from a scan.
--                A plant item's charging basis keeps a dated history.
--   Creditors    a requisition raises an approval and can become an approved
--                order by itself; an order prints in the council's layout and
--                is emailed to the supplier's orders address with a log; a
--                service can be receipted; the bill shows both signatures;
--                invoices arrive in a capture queue.
--   Numbers      assessment and property numbers have a configurable format.
--   Capital      capital job costs move to the work in progress asset.
--
-- Add-only. DROP CONSTRAINT only to widen a list of allowed values. The email
-- of orders arrives on manual; the capture mailbox arrives off.
-- =============================================================================

-- ---- SERVICE REQUESTS ON A STRUCTURE ------------------------------------------
ALTER TABLE property.sr_structure_setting ADD COLUMN IF NOT EXISTS restrict_visibility boolean NOT NULL DEFAULT false;
ALTER TABLE property.sr_structure_setting ADD COLUMN IF NOT EXISTS notify_officer boolean NOT NULL DEFAULT true;
ALTER TABLE property.sr_request_type ADD COLUMN IF NOT EXISTS responsible_officer_user_id uuid REFERENCES platform.app_user(id) ON DELETE SET NULL;
CREATE TABLE IF NOT EXISTS property.sr_officer_notice (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  uuid NOT NULL REFERENCES property.service_request(id) ON DELETE CASCADE,
  to_email    text NOT NULL,
  subject     text NOT NULL,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed','off')),
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_sr_officer_notice_req ON property.sr_officer_notice(request_id);

-- The people a signed in officer leads, in a structure: everyone whose position
-- reports up to theirs in the operational structure, or everyone placed in the
-- units they manage (and the units under those) in any other structure.
CREATE OR REPLACE FUNCTION property.structure_team_users(p_user uuid, p_structure uuid) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
  WITH RECURSIVE me AS (
    SELECT e.id AS employee_id, e.position_id FROM property.employee e
     WHERE e.app_user_id = p_user AND e.status <> 'terminated'
  ),
  op AS (SELECT COALESCE((SELECT s.is_operational FROM property.org_structure s WHERE s.id = p_structure), true) AS yes),
  down AS (
    SELECT p.id FROM property.position p, op WHERE op.yes AND p.reports_to_id IN (SELECT position_id FROM me)
    UNION
    SELECT p.id FROM property.position p JOIN down d ON p.reports_to_id = d.id
  ),
  managed AS (
    SELECT u.id FROM property.org_unit u, op
     WHERE NOT op.yes AND u.structure_id = p_structure AND u.is_active AND u.manager_position_id IN (SELECT position_id FROM me)
  ),
  units AS (
    SELECT d.id FROM managed m, LATERAL property.org_unit_descendants(m.id) d
  )
  SELECT e.app_user_id FROM property.employee e JOIN down d ON d.id = e.position_id WHERE e.app_user_id IS NOT NULL AND e.status <> 'terminated'
  UNION
  SELECT e.app_user_id FROM property.org_placement pl JOIN property.employee e ON e.id = pl.employee_id
   WHERE pl.org_unit_id IN (SELECT id FROM units) AND e.app_user_id IS NOT NULL AND e.status <> 'terminated'
     AND pl.start_date <= current_date AND (pl.end_date IS NULL OR pl.end_date >= current_date)
$$;

-- ---- APPROVALS ON A STRUCTURE ---------------------------------------------------
ALTER TABLE property.approval_kind ADD COLUMN IF NOT EXISTS structure_id uuid REFERENCES property.org_structure(id) ON DELETE SET NULL;
ALTER TABLE property.approval_kind ADD COLUMN IF NOT EXISTS allow_nominate boolean NOT NULL DEFAULT false;
ALTER TABLE property.approval_kind ADD COLUMN IF NOT EXISTS final_position_id uuid REFERENCES property.position(id) ON DELETE SET NULL;
ALTER TABLE property.approval_kind ADD COLUMN IF NOT EXISTS final_label text;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS final_position_id uuid REFERENCES property.position(id) ON DELETE SET NULL;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS nominated_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL;
ALTER TABLE property.approval_request ADD COLUMN IF NOT EXISTS budget_warning text;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS nominated_approver_id uuid REFERENCES property.employee(id) ON DELETE SET NULL;

-- One step up from a position, in a structure: the position it reports to in
-- the operational structure; in any other, the manager of the nearest unit
-- above the one the position manages (or is placed in) with a different manager.
CREATE OR REPLACE FUNCTION property.structure_up(p_structure uuid, p_position uuid) RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE op boolean; u uuid; m uuid; guard int := 0;
BEGIN
  IF p_position IS NULL THEN RETURN NULL; END IF;
  op := COALESCE((SELECT is_operational FROM property.org_structure WHERE id = p_structure), true);
  IF op THEN RETURN (SELECT reports_to_id FROM property.position WHERE id = p_position); END IF;
  SELECT id INTO u FROM property.org_unit WHERE structure_id = p_structure AND is_active AND manager_position_id = p_position LIMIT 1;
  IF u IS NULL THEN
    SELECT pl.org_unit_id INTO u FROM property.org_placement pl JOIN property.employee e ON e.id = pl.employee_id JOIN property.org_unit ou ON ou.id = pl.org_unit_id
     WHERE e.position_id = p_position AND ou.structure_id = p_structure AND pl.start_date <= current_date AND (pl.end_date IS NULL OR pl.end_date >= current_date)
     ORDER BY pl.portion DESC NULLS LAST LIMIT 1;
    IF u IS NULL THEN RETURN (SELECT reports_to_id FROM property.position WHERE id = p_position); END IF;
    SELECT manager_position_id INTO m FROM property.org_unit WHERE id = u;
    IF m IS NOT NULL AND m <> p_position THEN RETURN m; END IF;
  END IF;
  LOOP
    guard := guard + 1; EXIT WHEN guard > 20;
    SELECT parent_id INTO u FROM property.org_unit WHERE id = u;
    EXIT WHEN u IS NULL;
    SELECT manager_position_id INTO m FROM property.org_unit WHERE id = u;
    IF m IS NOT NULL AND m <> p_position THEN RETURN m; END IF;
  END LOOP;
  RETURN (SELECT reports_to_id FROM property.position WHERE id = p_position);
END $$;

-- ---- PROCUREMENT AND CREDITORS --------------------------------------------------
ALTER TABLE property.procurement_settings ADD COLUMN IF NOT EXISTS requisition_approval boolean NOT NULL DEFAULT false;
ALTER TABLE property.procurement_settings ADD COLUMN IF NOT EXISTS auto_po_on_approval boolean NOT NULL DEFAULT false;
ALTER TABLE property.procurement_settings ADD COLUMN IF NOT EXISTS po_email_mode text NOT NULL DEFAULT 'manual';
ALTER TABLE property.procurement_settings ADD COLUMN IF NOT EXISTS po_layout text NOT NULL DEFAULT 'portrait';
ALTER TABLE property.procurement_settings ADD COLUMN IF NOT EXISTS po_terms text;
ALTER TABLE property.procurement_settings ADD COLUMN IF NOT EXISTS receipt_signatures_required boolean NOT NULL DEFAULT false;
DO $$ BEGIN
  ALTER TABLE property.procurement_settings ADD CONSTRAINT procurement_po_email_mode_chk CHECK (po_email_mode IN ('auto','manual','hold'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE property.procurement_settings ADD CONSTRAINT procurement_po_layout_chk CHECK (po_layout IN ('portrait','landscape'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE property.purchase_requisition ADD COLUMN IF NOT EXISTS approval_id uuid REFERENCES property.approval_request(id) ON DELETE SET NULL;
ALTER TABLE property.purchase_requisition ADD COLUMN IF NOT EXISTS nominated_approver_id uuid REFERENCES property.employee(id) ON DELETE SET NULL;
ALTER TABLE property.purchase_order ADD COLUMN IF NOT EXISTS email_hold boolean NOT NULL DEFAULT false;
ALTER TABLE property.ap_creditor ADD COLUMN IF NOT EXISTS orders_email text;
CREATE TABLE IF NOT EXISTS property.po_send_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  po_id       uuid NOT NULL REFERENCES property.purchase_order(id) ON DELETE CASCADE,
  to_email    text,
  mode        text NOT NULL CHECK (mode IN ('auto','manual','hold')),
  status      text NOT NULL CHECK (status IN ('sent','failed','held','off')),
  error       text,
  layout      text,
  record_id   uuid,
  sent_by     uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_po_send_log_po ON property.po_send_log(po_id, created_at DESC);
ALTER TABLE property.goods_receipt ADD COLUMN IF NOT EXISTS receipt_kind text NOT NULL DEFAULT 'goods';
ALTER TABLE property.goods_receipt ADD COLUMN IF NOT EXISTS signed_name text;
ALTER TABLE property.goods_receipt ADD COLUMN IF NOT EXISTS signed_at timestamptz;
ALTER TABLE property.goods_receipt ADD COLUMN IF NOT EXISTS signed_by uuid;
DO $$ BEGIN
  ALTER TABLE property.goods_receipt ADD CONSTRAINT goods_receipt_kind_chk CHECK (receipt_kind IN ('goods','service'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE property.ap_invoice ADD COLUMN IF NOT EXISTS held_reason text;
ALTER TABLE property.ap_invoice ADD COLUMN IF NOT EXISTS receipt_prompted_at timestamptz;
CREATE TABLE IF NOT EXISTS property.ap_invoice_direct_line (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id      uuid NOT NULL REFERENCES property.ap_invoice(id) ON DELETE CASCADE,
  description     text NOT NULL,
  amount          numeric(14,2) NOT NULL,
  account_code    text,
  cost_centre_id  uuid,
  job_id          uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_ap_direct_line_inv ON property.ap_invoice_direct_line(invoice_id);

-- The invoice capture queue: every file that arrives (dragged in, or from the
-- AP mailbox) waits here with its status and who is working on it.
ALTER TABLE property.ap_settings ADD COLUMN IF NOT EXISTS capture_mailbox text;
ALTER TABLE property.ap_settings ADD COLUMN IF NOT EXISTS capture_mailbox_mode text NOT NULL DEFAULT 'off';
ALTER TABLE property.ap_settings ADD COLUMN IF NOT EXISTS cloud_reader boolean NOT NULL DEFAULT false;
DO $$ BEGIN
  ALTER TABLE property.ap_settings ADD CONSTRAINT ap_capture_mailbox_mode_chk CHECK (capture_mailbox_mode IN ('off','imap','m365','stand_in'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE IF NOT EXISTS property.ap_capture_item (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source        text NOT NULL DEFAULT 'upload' CHECK (source IN ('upload','mailbox')),
  file_name     text NOT NULL,
  mime          text,
  bytes         int,
  content       bytea,
  from_email    text,
  subject       text,
  status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new','read','in_progress','done','rejected','failed')),
  reading       jsonb,
  suggestions   jsonb,
  claimed_by    uuid,
  claimed_name  text,
  claimed_at    timestamptz,
  invoice_id    uuid REFERENCES property.ap_invoice(id) ON DELETE SET NULL,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_ap_capture_status ON property.ap_capture_item(status, created_at DESC);

-- ---- PAYROLL ------------------------------------------------------------------
ALTER TABLE property.payroll_settings ADD COLUMN IF NOT EXISTS timesheet_period text NOT NULL DEFAULT 'week';
ALTER TABLE property.payroll_settings ADD COLUMN IF NOT EXISTS verify_timesheets boolean NOT NULL DEFAULT false;
ALTER TABLE property.payroll_settings ADD COLUMN IF NOT EXISTS timesheet_layout jsonb NOT NULL DEFAULT '{}'::jsonb;
DO $$ BEGIN
  ALTER TABLE property.payroll_settings ADD CONSTRAINT payroll_timesheet_period_chk CHECK (timesheet_period IN ('week','pay_group'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE property.timesheet ADD COLUMN IF NOT EXISTS period_start date;
ALTER TABLE property.timesheet ADD COLUMN IF NOT EXISTS period_days int NOT NULL DEFAULT 7;
ALTER TABLE property.timesheet ADD COLUMN IF NOT EXISTS verified_by uuid;
ALTER TABLE property.timesheet ADD COLUMN IF NOT EXISTS verified_at timestamptz;
ALTER TABLE property.timesheet ADD COLUMN IF NOT EXISTS captured_from text;
ALTER TABLE property.timesheet ADD COLUMN IF NOT EXISTS supervisor_signed boolean;
ALTER TABLE property.timesheet DROP CONSTRAINT IF EXISTS timesheet_status_chk;
ALTER TABLE property.timesheet ADD CONSTRAINT timesheet_status_chk CHECK (status IN ('draft','submitted','verifying','approved','rejected'));
CREATE TABLE IF NOT EXISTS property.timesheet_scan (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch         uuid NOT NULL,
  page_no       int NOT NULL DEFAULT 1,
  file_name     text,
  mime          text,
  content       bytea,
  employee_id   uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  period_start  date,
  matched_by    text,
  timesheet_id  uuid REFERENCES property.timesheet(id) ON DELETE SET NULL,
  ocr_text      text,
  confidence    int,
  cells         jsonb NOT NULL DEFAULT '[]'::jsonb,
  supervisor_signed boolean,
  status        text NOT NULL DEFAULT 'read' CHECK (status IN ('read','unmatched','reviewed','filed','failed')),
  record_id     uuid,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_timesheet_scan_status ON property.timesheet_scan(status, created_at DESC);

CREATE TABLE IF NOT EXISTS property.plant_basis_history (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plant_id        uuid NOT NULL REFERENCES property.plant(id) ON DELETE CASCADE,
  basis           text NOT NULL,
  effective_from  date NOT NULL,
  note            text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plant_id, effective_from)
);

-- ---- NUMBER FORMATS (R1) ------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.number_format (
  code          text PRIMARY KEY CHECK (code IN ('assessment','property')),
  prefix        text NOT NULL DEFAULT '',
  digits        int  NOT NULL DEFAULT 0 CHECK (digits BETWEEN 0 AND 15),
  check_digit   text NOT NULL DEFAULT 'none' CHECK (check_digit IN ('none','mod10','mod11')),
  enforce       boolean NOT NULL DEFAULT false,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid
);
INSERT INTO property.number_format (code) VALUES ('assessment'), ('property') ON CONFLICT (code) DO NOTHING;

-- ---- CAPITAL JOB COSTS TO WORK IN PROGRESS (A1) ---------------------------------
CREATE TABLE IF NOT EXISTS property.job_wip_transfer (
  gl_entry_id   uuid PRIMARY KEY,
  job_id        uuid NOT NULL,
  asset_id      uuid NOT NULL,
  amount        numeric(14,2) NOT NULL,
  cost_type     text,
  gl_journal_id uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_job_wip_transfer_asset ON property.job_wip_transfer(asset_id);
ALTER TABLE property.job_settings ADD COLUMN IF NOT EXISTS capital_to_wip boolean NOT NULL DEFAULT false;

-- An inbound mailbox (CRM-09) can now be the AP invoices mailbox: each email's
-- files go into the capture queue rather than becoming a request.
ALTER TABLE property.inbound_mailbox DROP CONSTRAINT IF EXISTS inbound_mailbox_purpose_check;
ALTER TABLE property.inbound_mailbox ADD CONSTRAINT inbound_mailbox_purpose_check CHECK (purpose IN ('requests','complaints','invoices'));
ALTER TABLE property.inbound_email DROP CONSTRAINT IF EXISTS inbound_email_outcome_check;
ALTER TABLE property.inbound_email ADD CONSTRAINT inbound_email_outcome_check CHECK (outcome IN ('request_created','request_updated','complaint_created','complaint_updated','auto_reply','loop','error','invoice_captured'));

-- The basis a plant item was charged on, on a day: the latest dated override on
-- or before it, else the plant item's own basis (demo P6).
CREATE OR REPLACE FUNCTION property.plant_basis_on(p_plant uuid, p_day date) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT h.basis FROM property.plant_basis_history h WHERE h.plant_id = p_plant AND h.effective_from <= p_day ORDER BY h.effective_from DESC LIMIT 1),
    (SELECT p.charging_basis FROM property.plant p WHERE p.id = p_plant))
$$;

-- R1: a new assessment or property number in the council's format: prefix, the
-- sequence padded to the length, and a check digit (Luhn mod 10, or mod 11 with
-- weights 2 to 7). With the format not switched on the number is as before.
CREATE OR REPLACE FUNCTION property.number_check_digit(p_digits text, p_method text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE s int := 0; i int; d int; w int; n int := length(p_digits); dbl boolean := true;
BEGIN
  IF p_method = 'mod10' THEN
    FOR i IN REVERSE n..1 LOOP
      d := substr(p_digits, i, 1)::int;
      IF dbl THEN d := d * 2; IF d > 9 THEN d := d - 9; END IF; END IF;
      s := s + d; dbl := NOT dbl;
    END LOOP;
    RETURN ((10 - (s % 10)) % 10)::text;
  ELSIF p_method = 'mod11' THEN
    w := 2;
    FOR i IN REVERSE n..1 LOOP
      s := s + substr(p_digits, i, 1)::int * w;
      w := CASE WHEN w = 7 THEN 2 ELSE w + 1 END;
    END LOOP;
    d := 11 - (s % 11);
    RETURN (CASE WHEN d >= 10 THEN 0 ELSE d END)::text;
  END IF;
  RETURN '';
END $$;

CREATE OR REPLACE FUNCTION property.formatted_number(p_code text, p_raw text) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE f record; core text;
BEGIN
  SELECT * INTO f FROM property.number_format WHERE code = p_code;
  IF f IS NULL OR NOT f.enforce OR p_raw IS NULL OR p_raw !~ '^\d+$' THEN RETURN p_raw; END IF;
  core := CASE WHEN f.digits > 0 THEN lpad(p_raw, f.digits, '0') ELSE p_raw END;
  RETURN f.prefix || core || property.number_check_digit(core, f.check_digit);
END $$;

CREATE OR REPLACE FUNCTION property.number_valid(p_code text, p_value text) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE f record; body text; core text; chk text;
BEGIN
  SELECT * INTO f FROM property.number_format WHERE code = p_code;
  IF f IS NULL OR NOT f.enforce THEN RETURN true; END IF;
  IF p_value IS NULL OR left(p_value, length(f.prefix)) <> f.prefix THEN RETURN false; END IF;
  body := substr(p_value, length(f.prefix) + 1);
  IF body !~ '^\d+$' THEN RETURN false; END IF;
  IF f.check_digit = 'none' THEN core := body; chk := ''; ELSE core := left(body, length(body) - 1); chk := right(body, 1); END IF;
  IF f.digits > 0 AND length(core) <> f.digits THEN RETURN false; END IF;
  RETURN property.number_check_digit(core, f.check_digit) = chk;
END $$;

-- D3: the standard week per employee is loaded from a file, so the template
-- row gets an id the migration ledger can record and revert.
ALTER TABLE property.timesheet_template ADD COLUMN IF NOT EXISTS id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS uq_timesheet_template_id ON property.timesheet_template(id);
