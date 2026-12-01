/* =============================================================================
 * 0387 BACK PAY, CORRECTING JOURNALS, WAGES ACCRUAL AND COMPLETE RECORDS
 * (M11 WP08.05, WP08.07, WP08.21, WP08.36)
 *
 * BACK PAY. A pay increase backdated to an effective date is worked out from
 * the approved payslips since then and held as an adjustment, which the next
 * pay run that includes the employee pays and marks as paid.
 *
 * WHERE WAGES WERE COSTED. Each payslip now records the cost centre and job its
 * wages were posted to, so a later correction knows what to reverse.
 *
 * CORRECTING JOURNAL. Moving an employee's wages for a span of approved runs
 * to the right cost centre or job, computed from those runs.
 *
 * WAGES ACCRUAL. At month end, the wages earned but not yet paid are accrued
 * to 2530 Accrued Wages and reversed on the first of the next month.
 *
 * COMPLETE RECORDS. A council can choose that a pay run cannot be approved
 * while anybody in it has an incomplete payroll record.
 * ========================================================================== */
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code) VALUES
  ('2530', 'Accrued Wages', 'liability', 'credit', false, 89, '2000')
ON CONFLICT (code) DO NOTHING;

ALTER TABLE property.payslip ADD COLUMN IF NOT EXISTS cost_centre_code text;
ALTER TABLE property.payslip ADD COLUMN IF NOT EXISTS job_id uuid;
ALTER TABLE property.payroll_settings ADD COLUMN IF NOT EXISTS block_incomplete_records boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS property.pay_adjustment (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id     uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  kind            text NOT NULL DEFAULT 'back_pay' CHECK (kind IN ('back_pay')),
  description     text NOT NULL,
  amount          numeric(14,2) NOT NULL,
  effective_from  date,
  increase_pct    numeric(8,4),
  breakdown       jsonb NOT NULL DEFAULT '[]',
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'cancelled')),
  pay_run_id      uuid REFERENCES property.pay_run(id) ON DELETE SET NULL,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pay_adjustment_pending ON property.pay_adjustment (employee_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS property.payroll_journal (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL CHECK (kind IN ('correction', 'accrual', 'accrual_reversal')),
  employee_id     uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  period_from     date,
  period_to       date,
  amount          numeric(14,2) NOT NULL,
  detail          jsonb NOT NULL DEFAULT '{}',
  journal_id      uuid,
  journal_number  text,
  reason          text,
  posted_by       uuid,
  posted_at       timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_audit_pay_adjustment ON property.pay_adjustment;
CREATE TRIGGER trg_audit_pay_adjustment AFTER INSERT OR UPDATE OR DELETE ON property.pay_adjustment FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_payroll_journal ON property.payroll_journal;
CREATE TRIGGER trg_audit_payroll_journal AFTER INSERT OR UPDATE OR DELETE ON property.payroll_journal FOR EACH ROW EXECUTE FUNCTION audit.log_change();
