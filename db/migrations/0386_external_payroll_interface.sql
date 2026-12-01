/* =============================================================================
 * 0386 THE EXTERNAL PAYROLL INTERFACE (M11 WF-A1 to WF-A8)
 *
 * A council that keeps its pay in another system (Civica Authority, say) uses
 * LGERP for timesheets and leave and sends the interpreted hours across.
 *
 * THE SWITCH. payroll_settings.external_payroll (0385) turns off pay runs, and
 * with them PAYG, deductions, super, the bank file, journals and payslips.
 *
 * PAY CODE MAP. Each interpreted bucket (ordinary hours, overtime at time and a
 * half, a leave type) maps to the external system's pay code, from a date.
 * Changing a mapping closes the old row and opens a new one, so an export can
 * always be explained by the mapping in force for its period.
 *
 * EXPORTS. One export per pay group per period, logged with who, when, line
 * count, hours and a hash of the file. A second export of the same period
 * needs a reason and supersedes the first. The external system's rejections
 * are loaded against the export and can be corrected and sent again.
 *
 * SYNC FROM PAYROLL. Pay group, ordinary weekly hours and base rate per
 * employee, loaded from the payroll system, with the lines it could not apply.
 *
 * LEAVE BALANCES. Balances for the leave types the external payroll is master
 * of, loaded each period and shown to staff and approvers.
 * ========================================================================== */
ALTER TABLE property.payroll_settings ADD COLUMN IF NOT EXISTS external_system text NOT NULL DEFAULT 'Civica Authority';
ALTER TABLE property.payroll_settings ADD COLUMN IF NOT EXISTS external_payslip_url text;

ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS ordinary_weekly_hours numeric(6,2);
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS external_base_rate numeric(12,4);

ALTER TABLE property.leave_type ADD COLUMN IF NOT EXISTS balance_master text NOT NULL DEFAULT 'lgerp';
DO $$ BEGIN
  ALTER TABLE property.leave_type ADD CONSTRAINT leave_type_balance_master_chk CHECK (balance_master IN ('lgerp', 'external'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS property.external_pay_code (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket          text NOT NULL,
  pay_code        text NOT NULL,
  effective_from  date NOT NULL,
  effective_to    date,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  closed_by       uuid,
  closed_at       timestamptz
);
CREATE INDEX IF NOT EXISTS idx_external_pay_code ON property.external_pay_code (bucket, effective_from);
INSERT INTO property.external_pay_code (bucket, pay_code, effective_from)
SELECT b, c, DATE '2020-01-01' FROM (VALUES ('ORD', '100'), ('OT15', '210'), ('OT20', '220'), ('SAT', '230'), ('SUN', '240'), ('PH', '250'),
  ('LV_ANNUAL', '300'), ('LV_PERSONAL', '310'), ('LV_LSL', '320'), ('LV_UNPAID', '330'), ('LV_COMPASSIONATE', '340'), ('LV_COMMUNITY', '350'), ('LV_PARENTAL', '360'),
  ('LV_JURY', '370'), ('LV_FDV', '380'), ('LV_TOIL', '390'), ('LV_RDO', '395')) v(b, c)
WHERE NOT EXISTS (SELECT 1 FROM property.external_pay_code);

CREATE TABLE IF NOT EXISTS property.external_pay_export (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference       text NOT NULL UNIQUE,
  pay_group_id    uuid REFERENCES property.pay_group(id) ON DELETE SET NULL,
  period_start    date NOT NULL,
  period_end      date NOT NULL,
  kind            text NOT NULL DEFAULT 'period' CHECK (kind IN ('period', 'rerun', 'resend')),
  rerun_reason    text,
  supersedes_id   uuid REFERENCES property.external_pay_export(id) ON DELETE SET NULL,
  status          text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'accepted', 'partly_rejected', 'superseded')),
  line_count      int NOT NULL,
  employee_count  int NOT NULL,
  total_hours     numeric(12,2) NOT NULL,
  file_sha256     text NOT NULL,
  content         text NOT NULL,
  accepted_lines  int,
  rejected_lines  int,
  exported_by     uuid,
  exported_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_external_pay_export ON property.external_pay_export (pay_group_id, period_start);

CREATE TABLE IF NOT EXISTS property.external_pay_export_line (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  export_id       uuid NOT NULL REFERENCES property.external_pay_export(id) ON DELETE CASCADE,
  line_no         int NOT NULL,
  line_key        text NOT NULL,
  employee_id     uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  employee_number text NOT NULL,
  bucket          text NOT NULL,
  pay_code        text NOT NULL,
  work_date       date NOT NULL,
  hours           numeric(8,2) NOT NULL,
  cost_centre     text,
  status          text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'accepted', 'rejected', 'resent')),
  reject_reason   text,
  UNIQUE (export_id, line_no)
);
CREATE INDEX IF NOT EXISTS idx_external_pay_export_line_key ON property.external_pay_export_line (line_key);

CREATE TABLE IF NOT EXISTS property.external_payroll_import (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL CHECK (kind IN ('employees', 'leave_balances')),
  as_at           date,
  rows_read       int NOT NULL,
  rows_applied    int NOT NULL,
  exceptions      jsonb NOT NULL DEFAULT '[]',
  imported_by     uuid,
  imported_at     timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_audit_external_pay_code ON property.external_pay_code;
CREATE TRIGGER trg_audit_external_pay_code AFTER INSERT OR UPDATE OR DELETE ON property.external_pay_code FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_external_pay_export ON property.external_pay_export;
CREATE TRIGGER trg_audit_external_pay_export AFTER INSERT OR UPDATE OR DELETE ON property.external_pay_export FOR EACH ROW EXECUTE FUNCTION audit.log_change();
