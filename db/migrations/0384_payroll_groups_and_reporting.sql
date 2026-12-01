/* =============================================================================
 * 0384 PAY GROUPS, EMPLOYEE REPORTING FIELDS, ELECTED MEMBERS AND KMP
 * (M11 WP08.01, WP08.02, WP08.06, WP08.07, WP08.17, WP08.21 to WP08.35)
 *
 * PAY GROUPS. A named group of employees paid together on one frequency
 * (inside staff fortnightly, outside staff fortnightly, elected members
 * monthly), and a pay run is for one group.
 *
 * EMPLOYEE FIELDS for the statutory and workforce reports: gender, date of
 * birth, the date they started in local government, employment type, work
 * location, the cost centre and job their wages are costed to, and whether
 * they are key management personnel.
 *
 * ELECTED MEMBERS. Fees and allowances paid to the mayor, deputy and
 * councillors, by payment type, for the annual report.
 *
 * FBT. The reportable fringe benefit and taxable value per employee per FBT
 * year, for the KMP compensation report.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.pay_group (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL UNIQUE,
  name          text NOT NULL,
  frequency     text NOT NULL DEFAULT 'fortnightly' CHECK (frequency IN ('weekly', 'fortnightly', 'monthly')),
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.pay_group (code, name, frequency) VALUES
  ('INSIDE', 'Inside staff', 'fortnightly'), ('OUTSIDE', 'Outside staff', 'fortnightly'), ('ELECTED', 'Elected members', 'monthly')
ON CONFLICT (code) DO NOTHING;

ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS pay_group_id uuid REFERENCES property.pay_group(id) ON DELETE SET NULL;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS gender text;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS date_of_birth date;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS lg_commencement_date date;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS employment_type text;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS work_location text;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS cost_centre_code text;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS job_id uuid;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS is_kmp boolean NOT NULL DEFAULT false;
DO $$ BEGIN
  ALTER TABLE property.employee ADD CONSTRAINT employee_gender_chk CHECK (gender IS NULL OR gender IN ('female', 'male', 'non_binary', 'not_stated'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE property.employee ADD CONSTRAINT employee_employment_type_chk CHECK (employment_type IS NULL OR employment_type IN ('full_time', 'part_time', 'casual', 'fixed_term', 'trainee'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE property.pay_run ADD COLUMN IF NOT EXISTS pay_group_id uuid REFERENCES property.pay_group(id) ON DELETE SET NULL;
ALTER TABLE property.payslip ADD COLUMN IF NOT EXISTS emailed_at timestamptz;

CREATE TABLE IF NOT EXISTS property.elected_member_payment (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_name   text NOT NULL,
  member_role   text NOT NULL CHECK (member_role IN ('mayor', 'deputy_mayor', 'councillor')),
  payment_type  text NOT NULL CHECK (payment_type IN ('meeting_fee', 'annual_allowance', 'ict_allowance', 'travel', 'childcare', 'other_reimbursement', 'superannuation')),
  paid_on       date NOT NULL,
  amount        numeric(14,2) NOT NULL CHECK (amount >= 0),
  note          text,
  recorded_by   uuid,
  recorded_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_elected_member_payment ON property.elected_member_payment (paid_on);

CREATE TABLE IF NOT EXISTS property.employee_fbt (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id    uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  fbt_year       int NOT NULL,
  reportable_amount numeric(14,2) NOT NULL DEFAULT 0,
  taxable_value  numeric(14,2) NOT NULL DEFAULT 0,
  note           text,
  UNIQUE (employee_id, fbt_year)
);

DROP TRIGGER IF EXISTS trg_audit_pay_group ON property.pay_group;
CREATE TRIGGER trg_audit_pay_group AFTER INSERT OR UPDATE OR DELETE ON property.pay_group FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_elected_member_payment ON property.elected_member_payment;
CREATE TRIGGER trg_audit_elected_member_payment AFTER INSERT OR UPDATE OR DELETE ON property.elected_member_payment FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_employee_fbt ON property.employee_fbt;
CREATE TRIGGER trg_audit_employee_fbt AFTER INSERT OR UPDATE OR DELETE ON property.employee_fbt FOR EACH ROW EXECUTE FUNCTION audit.log_change();
