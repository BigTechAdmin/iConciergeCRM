-- =============================================================================
-- 0163 — Single Touch Payroll (STP) Phase 2.
-- Generates an STP Phase 2 pay event from an approved pay run: per-payee
-- year-to-date figures with the Phase 2 disaggregated gross (gross residual,
-- overtime, allowances, paid leave), PAYG withholding and employer super, plus
-- the income type, tax treatment code and employment basis the ATO requires.
-- Keeps a lodgement register per pay run and supports the year-end finalisation
-- declaration. (Transmission to the ATO is via a registered SBR channel — that
-- integration point is documented; everything up to a conformant, signable
-- payload is produced here.) Idempotent.
-- =============================================================================

-- Payee attributes STP needs beyond what payroll already holds.
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS tfn text;               -- stored masked in the demo
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS stp_payroll_id text;     -- stable per-employment payroll id
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS income_type text NOT NULL DEFAULT 'SAW';  -- SAW = salary & wages

-- The payer (employer) STP registration — one row per council database.
CREATE TABLE IF NOT EXISTS property.stp_payer (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payer_name    text NOT NULL,
  abn           text NOT NULL,
  abn_branch    text NOT NULL DEFAULT '001',
  bms_id        text NOT NULL,               -- Business Management Software id (GUID)
  contact_name  text,
  contact_email text,
  contact_phone text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- One STP pay event per lodgement (a pay run, or a year-end finalisation).
CREATE TABLE IF NOT EXISTS property.stp_pay_event (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pay_run_id     uuid REFERENCES property.pay_run(id) ON DELETE SET NULL,
  financial_year text NOT NULL,              -- e.g. '2026-27'
  pay_date       date NOT NULL,
  event_type     text NOT NULL DEFAULT 'submit',   -- 'submit' | 'finalisation'
  payer_abn      text NOT NULL,
  payer_branch   text NOT NULL,
  bms_id         text NOT NULL,
  submission_id  uuid,                        -- assigned when lodged
  record_count   integer NOT NULL DEFAULT 0,
  ytd_gross      numeric(14,2) NOT NULL DEFAULT 0,
  ytd_payg       numeric(14,2) NOT NULL DEFAULT 0,
  ytd_super      numeric(14,2) NOT NULL DEFAULT 0,
  status         text NOT NULL DEFAULT 'prepared',  -- 'prepared' | 'lodged' | 'finalised'
  is_finalisation boolean NOT NULL DEFAULT false,
  lodged_at      timestamptz,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stp_event_status_chk CHECK (status IN ('prepared','lodged','finalised')),
  CONSTRAINT stp_event_type_chk CHECK (event_type IN ('submit','finalisation'))
);
CREATE INDEX IF NOT EXISTS idx_stp_event_run ON property.stp_pay_event(pay_run_id);
CREATE INDEX IF NOT EXISTS idx_stp_event_fy ON property.stp_pay_event(financial_year);

-- Per-payee YTD line within a pay event.
CREATE TABLE IF NOT EXISTS property.stp_payee_line (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pay_event_id         uuid NOT NULL REFERENCES property.stp_pay_event(id) ON DELETE CASCADE,
  employee_id          uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  payroll_id           text,
  tfn_masked           text,
  income_type          text,
  tax_treatment_code   text,
  employment_basis     text,
  period_gross         numeric(14,2) NOT NULL DEFAULT 0,
  period_payg          numeric(14,2) NOT NULL DEFAULT 0,
  period_super         numeric(14,2) NOT NULL DEFAULT 0,
  ytd_gross            numeric(14,2) NOT NULL DEFAULT 0,
  ytd_overtime         numeric(14,2) NOT NULL DEFAULT 0,
  ytd_allowances       numeric(14,2) NOT NULL DEFAULT 0,
  ytd_paid_leave       numeric(14,2) NOT NULL DEFAULT 0,
  ytd_payg             numeric(14,2) NOT NULL DEFAULT 0,
  ytd_super            numeric(14,2) NOT NULL DEFAULT 0,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_stp_line_event ON property.stp_payee_line(pay_event_id);

-- timestamps + audit on the mutable parent tables
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stp_payer','stp_pay_event'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
