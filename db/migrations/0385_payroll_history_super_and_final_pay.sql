/* =============================================================================
 * 0385 EMPLOYMENT HISTORY, LEAVE TYPES, SUPERANNUATION AND FINAL PAY
 * (M11 WP08.08, WP08.10, WP08.13, WP08.14, WP08.15)
 *
 * EMPLOYMENT HISTORY. Every change to an employee's position, salary, pay
 * basis, employment type or status is kept with the date it took effect and
 * who made it, so a payroll officer can answer "what were they on in March".
 *
 * LEAVE TYPES the award and the Fair Work Act add: jury duty, paid family and
 * domestic violence leave (10 days a year), time off in lieu and rostered days
 * off, which accrue from hours rather than by the year.
 *
 * SUPERANNUATION. The employee's fund (USI, ABN, member number) for the
 * SuperStream contribution file; an employer contribution above the guarantee;
 * and the quarterly maximum super contribution base, above which the
 * guarantee is not payable (a council setting, to be updated each July).
 *
 * FINAL PAY. A calculated termination statement: the final period's pay,
 * annual leave and loading, long service leave, pay in lieu of notice and
 * redundancy, with the ETP components separated for tax.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.employment_history (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id    uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  effective_on   date NOT NULL DEFAULT current_date,
  field          text NOT NULL,
  from_value     text,
  to_value       text,
  changed_by     uuid,
  changed_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_employment_history ON property.employment_history (employee_id, effective_on);

CREATE OR REPLACE FUNCTION property.employment_history_capture() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE who uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
BEGIN
  IF NEW.position_id IS DISTINCT FROM OLD.position_id THEN
    INSERT INTO property.employment_history (employee_id, field, from_value, to_value, changed_by)
    VALUES (NEW.id, 'position', (SELECT title FROM property.position WHERE id = OLD.position_id), (SELECT title FROM property.position WHERE id = NEW.position_id), who);
  END IF;
  IF NEW.annual_salary IS DISTINCT FROM OLD.annual_salary THEN
    INSERT INTO property.employment_history (employee_id, field, from_value, to_value, changed_by) VALUES (NEW.id, 'annual_salary', OLD.annual_salary::text, NEW.annual_salary::text, who);
  END IF;
  IF NEW.pay_basis IS DISTINCT FROM OLD.pay_basis THEN
    INSERT INTO property.employment_history (employee_id, field, from_value, to_value, changed_by) VALUES (NEW.id, 'pay_basis', OLD.pay_basis, NEW.pay_basis, who);
  END IF;
  IF NEW.employment_type IS DISTINCT FROM OLD.employment_type THEN
    INSERT INTO property.employment_history (employee_id, field, from_value, to_value, changed_by) VALUES (NEW.id, 'employment_type', OLD.employment_type, NEW.employment_type, who);
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO property.employment_history (employee_id, field, from_value, to_value, changed_by) VALUES (NEW.id, 'status', OLD.status, NEW.status, who);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_employment_history ON property.employee;
CREATE TRIGGER trg_employment_history AFTER UPDATE ON property.employee FOR EACH ROW EXECUTE FUNCTION property.employment_history_capture();

INSERT INTO property.leave_type (code, name, accrues, annual_hours, is_liability, allow_negative, paid, requires_certificate_after_days, sort_order) VALUES
  ('JURY',  'Jury duty',                                false, 0,  false, false, true, NULL, 80),
  ('FDV',   'Paid family and domestic violence leave', false, 76, false, false, true, NULL, 85),
  ('TOIL',  'Time off in lieu',                         false, 0,  true,  false, true, NULL, 90),
  ('RDO',   'Rostered day off',                         false, 0,  false, false, true, NULL, 95)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS super_fund_name text;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS super_fund_abn text;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS super_fund_usi text;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS super_member_number text;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS employer_super_extra_pct numeric(6,3) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS property.payroll_settings (
  id                    int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  super_max_base_quarter numeric(14,2) NOT NULL DEFAULT 65070,
  super_max_base_year   text NOT NULL DEFAULT '2025-26',
  elected_member_super  boolean NOT NULL DEFAULT false,
  external_payroll      boolean NOT NULL DEFAULT false,
  updated_at            timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.payroll_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS property.final_pay (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id      uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  termination_date date NOT NULL,
  reason           text NOT NULL CHECK (reason IN ('resignation', 'retirement', 'dismissal', 'redundancy', 'end_of_contract', 'death', 'invalidity')),
  calculation      jsonb NOT NULL,
  gross            numeric(14,2) NOT NULL,
  status           text NOT NULL DEFAULT 'calculated' CHECK (status IN ('calculated', 'approved')),
  calculated_by    uuid,
  calculated_at    timestamptz NOT NULL DEFAULT now(),
  approved_by      uuid,
  approved_at      timestamptz
);

DROP TRIGGER IF EXISTS trg_audit_payroll_settings ON property.payroll_settings;
CREATE TRIGGER trg_audit_payroll_settings AFTER INSERT OR UPDATE OR DELETE ON property.payroll_settings FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_final_pay ON property.final_pay;
CREATE TRIGGER trg_audit_final_pay AFTER INSERT OR UPDATE OR DELETE ON property.final_pay FOR EACH ROW EXECUTE FUNCTION audit.log_change();
