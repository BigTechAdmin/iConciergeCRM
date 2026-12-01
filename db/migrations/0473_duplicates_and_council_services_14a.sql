-- =============================================================================
-- 0473: possible duplicate customers, and the council services catalogue
-- (Changes for Claude v4 and the 13 November testing; build 14a).
--
-- 1. customer_not_duplicate: a pair of customer records an officer has said
--    are NOT one customer, so the duplicate report never joins them again.
--    The two ids are kept in order (first < second) so a pair is one row
--    whichever way round it was recorded. Deliberately no foreign key to
--    property.customer: the merge moves every row that refers to a customer
--    onto the survivor, and a "these two are different people" row moved onto
--    one of the two people would say a person is not themselves.
-- 2. The council services catalogue (see the section further down).
-- Additive: nothing that exists changes.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.customer_not_duplicate (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  first_id    uuid NOT NULL,
  second_id   uuid NOT NULL,
  reason      text,
  decided_by  uuid,
  decided_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_not_duplicate_order_chk CHECK (first_id < second_id),
  CONSTRAINT customer_not_duplicate_pair_uq UNIQUE (first_id, second_id)
);
DROP TRIGGER IF EXISTS trg_audit_customer_not_duplicate ON property.customer_not_duplicate;
CREATE TRIGGER trg_audit_customer_not_duplicate AFTER INSERT OR UPDATE OR DELETE ON property.customer_not_duplicate FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- =============================================================================
-- 2. THE COUNCIL SERVICES CATALOGUE (Changes for Claude v4: "investigate all
--    services offered by Lockhart Shire Council" and "by Norfolk Island
--    Regional Council" and build what LGERP does not yet manage).
--
-- One engine for the services a council runs that are not already modules of
-- their own, in four shapes:
--   licence     applied for, decided, issued for a term, renewed (a liquor
--               licence, a drivers licence, a motor vehicle registration, a road
--               opening permit, a stock and pasturage permit, a photo ID card)
--   account     an ongoing service billed each period, with optional readings
--               (an electricity supply, a telecommunications service, an
--               independent living unit, a youth flat, a caravan park site)
--   booking     a dated service with a daily capacity (a seat on the community
--               bus, cargo on the lighterage, a hearing test, an aircraft
--               landing)
--   membership  a card or pass for a term (library membership, a pool season
--               pass, a seniors discount card, an early learning enrolment)
--
-- A TYPE IS CONFIRMED BY THE COUNCIL BEFORE IT IS USED. The product does not
-- assert what the law requires or what the council charges: a type loaded from
-- a council pack arrives unconfirmed, with its fees empty and a note of what
-- the council must check, and it cannot be issued, billed or offered in the
-- resident app until an officer has confirmed it.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.csvc_type (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL,
  name             text NOT NULL,
  category         text NOT NULL DEFAULT 'Other services',
  kind             text NOT NULL,
  description      text,
  pack             text,
  resident_online  boolean NOT NULL DEFAULT false,
  requires_approval boolean NOT NULL DEFAULT true,
  term_months      integer,
  billing_cycle    text,
  number_prefix    text NOT NULL DEFAULT 'CS',
  fee_amount       numeric(12,2),
  fee_label        text,
  fee_taxable      boolean NOT NULL DEFAULT true,
  unit_label       text,
  unit_rate        numeric(12,4),
  daily_capacity   integer,
  fields           jsonb NOT NULL DEFAULT '[]'::jsonb,
  documents_note   text,
  check_note       text,
  revenue_account  text,
  confirmed_at     timestamptz,
  confirmed_by     uuid,
  is_active        boolean NOT NULL DEFAULT true,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT csvc_type_kind_chk CHECK (kind IN ('licence','account','booking','membership')),
  CONSTRAINT csvc_type_cycle_chk CHECK (billing_cycle IS NULL OR billing_cycle IN ('monthly','quarterly','half_yearly','annual')),
  CONSTRAINT csvc_type_term_chk CHECK (term_months IS NULL OR term_months BETWEEN 1 AND 240),
  CONSTRAINT csvc_type_capacity_chk CHECK (daily_capacity IS NULL OR daily_capacity > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_csvc_type_code ON property.csvc_type (lower(code));
DROP TRIGGER IF EXISTS trg_audit_csvc_type ON property.csvc_type;
CREATE TRIGGER trg_audit_csvc_type AFTER INSERT OR UPDATE OR DELETE ON property.csvc_type FOR EACH ROW EXECUTE FUNCTION audit.log_change();

CREATE TABLE IF NOT EXISTS property.csvc_record (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference        text NOT NULL UNIQUE,
  type_id          uuid NOT NULL REFERENCES property.csvc_type(id),
  customer_id      uuid NOT NULL REFERENCES property.customer(id),
  property_id      uuid REFERENCES property.property(id),
  status           text NOT NULL DEFAULT 'applied',
  starts_on        date,
  expires_on       date,
  booked_for       date,
  quantity         numeric(12,2),
  details          jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes            text,
  lodged_by        text NOT NULL DEFAULT 'staff',
  fee_invoice_id   uuid REFERENCES property.ar_invoice(id),
  decided_by       uuid,
  decided_at       timestamptz,
  decision_note    text,
  renewed_from_id  uuid REFERENCES property.csvc_record(id),
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT csvc_record_status_chk CHECK (status IN ('applied','active','suspended','expired','cancelled','declined','completed')),
  CONSTRAINT csvc_record_lodged_chk CHECK (lodged_by IN ('staff','resident')),
  CONSTRAINT csvc_record_dates_chk CHECK (expires_on IS NULL OR starts_on IS NULL OR expires_on >= starts_on)
);
CREATE INDEX IF NOT EXISTS idx_csvc_record_type ON property.csvc_record (type_id, status);
CREATE INDEX IF NOT EXISTS idx_csvc_record_customer ON property.csvc_record (customer_id);
CREATE INDEX IF NOT EXISTS idx_csvc_record_expiry ON property.csvc_record (expires_on) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_csvc_record_booked ON property.csvc_record (type_id, booked_for) WHERE booked_for IS NOT NULL;
DROP TRIGGER IF EXISTS trg_audit_csvc_record ON property.csvc_record;
CREATE TRIGGER trg_audit_csvc_record AFTER INSERT OR UPDATE OR DELETE ON property.csvc_record FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- Readings on a metered account (an electricity meter), billed once each.
CREATE TABLE IF NOT EXISTS property.csvc_reading (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id    uuid NOT NULL REFERENCES property.csvc_record(id) ON DELETE CASCADE,
  read_on      date NOT NULL,
  reading      numeric(14,3) NOT NULL,
  usage        numeric(14,3) NOT NULL DEFAULT 0,
  charge_id    uuid,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT csvc_reading_usage_chk CHECK (usage >= 0)
);
CREATE INDEX IF NOT EXISTS idx_csvc_reading_record ON property.csvc_reading (record_id, read_on);
DROP TRIGGER IF EXISTS trg_audit_csvc_reading ON property.csvc_reading;
CREATE TRIGGER trg_audit_csvc_reading AFTER INSERT OR UPDATE OR DELETE ON property.csvc_reading FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- A billing run for one account type over one period, and what it charged.
CREATE TABLE IF NOT EXISTS property.csvc_charge_run (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type_id      uuid NOT NULL REFERENCES property.csvc_type(id),
  period_from  date NOT NULL,
  period_to    date NOT NULL,
  records      integer NOT NULL DEFAULT 0,
  total        numeric(14,2) NOT NULL DEFAULT 0,
  run_by       uuid,
  run_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT csvc_charge_run_period_chk CHECK (period_to >= period_from),
  CONSTRAINT csvc_charge_run_once UNIQUE (type_id, period_from, period_to)
);
DROP TRIGGER IF EXISTS trg_audit_csvc_charge_run ON property.csvc_charge_run;
CREATE TRIGGER trg_audit_csvc_charge_run AFTER INSERT OR UPDATE OR DELETE ON property.csvc_charge_run FOR EACH ROW EXECUTE FUNCTION audit.log_change();

CREATE TABLE IF NOT EXISTS property.csvc_charge (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id       uuid NOT NULL REFERENCES property.csvc_charge_run(id),
  record_id    uuid NOT NULL REFERENCES property.csvc_record(id),
  invoice_id   uuid REFERENCES property.ar_invoice(id),
  amount       numeric(14,2) NOT NULL,
  description  text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT csvc_charge_once UNIQUE (run_id, record_id)
);
DROP TRIGGER IF EXISTS trg_audit_csvc_charge ON property.csvc_charge;
CREATE TRIGGER trg_audit_csvc_charge AFTER INSERT OR UPDATE OR DELETE ON property.csvc_charge FOR EACH ROW EXECUTE FUNCTION audit.log_change();

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits)
VALUES ('CSVC_NUMBER', 'Council service record number', 'CS', 1, 6) ON CONFLICT (code) DO NOTHING;

-- Permissions for the new module: the operational roles keep it, the
-- read-only roles can look. Administrators already hold '*'.
UPDATE platform.app_role SET permissions = array_append(permissions, 'councilsvc.*')
  WHERE code IN ('records_officer','rates_officer') AND NOT ('councilsvc.*' = ANY(permissions)) AND NOT ('*' = ANY(permissions));
UPDATE platform.app_role SET permissions = array_append(permissions, 'councilsvc.view')
  WHERE code IN ('finance_officer','read_only') AND NOT ('councilsvc.view' = ANY(permissions)) AND NOT ('*' = ANY(permissions));
