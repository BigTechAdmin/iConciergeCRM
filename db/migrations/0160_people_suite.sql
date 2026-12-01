-- =============================================================================
-- 0160 — People & Payroll suite: recruitment, onboarding, HR forms, performance,
--        salary reviews, WHS, time & attendance, and payroll (with award rates).
-- Builds on 0158 (org_unit, position, employee, approval_request, hr_document).
-- Idempotent.
-- =============================================================================

-- Extra employee attributes used by payroll (allowances) and pay setup.
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS is_first_aider boolean NOT NULL DEFAULT false;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS super_fund text;

-- ============================ RECRUITMENT ====================================
CREATE TABLE IF NOT EXISTS property.job_requisition (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text UNIQUE,
  title text NOT NULL,
  position_id uuid REFERENCES property.position(id) ON DELETE SET NULL,
  org_unit_id uuid REFERENCES property.org_unit(id) ON DELETE SET NULL,
  grade text,
  employment_type text NOT NULL DEFAULT 'permanent',
  salary_min numeric, salary_max numeric,
  summary text, about text,
  status text NOT NULL DEFAULT 'open',
  closes_on date,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT jobreq_status_chk CHECK (status IN ('draft','open','closed','filled'))
);
CREATE TABLE IF NOT EXISTS property.applicant (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  first_name text NOT NULL, last_name text NOT NULL,
  email text, phone text, right_to_work text,
  resume_doc_id uuid, source text DEFAULT 'website',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.application (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text UNIQUE,
  requisition_id uuid REFERENCES property.job_requisition(id) ON DELETE CASCADE,
  applicant_id uuid REFERENCES property.applicant(id) ON DELETE CASCADE,
  stage text NOT NULL DEFAULT 'applied',
  cover_note text, rating integer,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT application_stage_chk CHECK (stage IN ('applied','screening','interview','offer','hired','rejected'))
);
CREATE INDEX IF NOT EXISTS idx_application_req ON property.application(requisition_id);

-- ============================ ONBOARDING =====================================
CREATE TABLE IF NOT EXISTS property.onboarding_task_template (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phase text NOT NULL, title text NOT NULL, detail text, sort_order integer NOT NULL DEFAULT 0,
  CONSTRAINT onbtpl_phase_chk CHECK (phase IN ('before','day_one','first_week'))
);
CREATE TABLE IF NOT EXISTS property.onboarding_case (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid REFERENCES property.employee(id) ON DELETE CASCADE,
  starts_on date, status text NOT NULL DEFAULT 'active',
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT onbcase_status_chk CHECK (status IN ('active','complete','cancelled'))
);
CREATE TABLE IF NOT EXISTS property.onboarding_task (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES property.onboarding_case(id) ON DELETE CASCADE,
  phase text NOT NULL, title text NOT NULL, detail text,
  status text NOT NULL DEFAULT 'todo', assigned_to text, sort_order integer NOT NULL DEFAULT 0,
  completed_at timestamptz,
  CONSTRAINT onbtask_status_chk CHECK (status IN ('todo','doing','done'))
);
CREATE INDEX IF NOT EXISTS idx_onbtask_case ON property.onboarding_task(case_id);

-- ============================ HR FORMS =======================================
CREATE TABLE IF NOT EXISTS property.hr_form_type (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text UNIQUE, name text NOT NULL, description text, category text,
  routes_to text NOT NULL DEFAULT 'manager', sort_order integer NOT NULL DEFAULT 0, is_active boolean NOT NULL DEFAULT true,
  CONSTRAINT hrform_routes_chk CHECK (routes_to IN ('manager','payroll','hr','fleet','ld'))
);
CREATE TABLE IF NOT EXISTS property.hr_form_submission (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text UNIQUE,
  form_type_id uuid REFERENCES property.hr_form_type(id) ON DELETE SET NULL,
  employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'submitted',
  approval_id uuid REFERENCES property.approval_request(id) ON DELETE SET NULL,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hrsub_status_chk CHECK (status IN ('submitted','approved','declined','withdrawn'))
);

-- ============================ PERFORMANCE ====================================
CREATE TABLE IF NOT EXISTS property.perf_cycle (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL, kind text NOT NULL DEFAULT 'mid_year',
  status text NOT NULL DEFAULT 'open', opens_on date, closes_on date,
  CONSTRAINT perfcycle_kind_chk CHECK (kind IN ('mid_year','annual','probation'))
);
CREATE TABLE IF NOT EXISTS property.perf_review (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cycle_id uuid REFERENCES property.perf_cycle(id) ON DELETE CASCADE,
  employee_id uuid REFERENCES property.employee(id) ON DELETE CASCADE,
  reviewer_position_id uuid REFERENCES property.position(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'draft',
  overall_rating numeric, manager_comment text, self_comment text,
  employee_signed_at timestamptz, manager_signed_at timestamptz,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT perfrev_status_chk CHECK (status IN ('draft','self','manager','signed'))
);
CREATE TABLE IF NOT EXISTS property.perf_goal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL REFERENCES property.perf_review(id) ON DELETE CASCADE,
  title text NOT NULL, detail text, progress integer NOT NULL DEFAULT 0, rating integer, sort_order integer NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS property.perf_capability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL REFERENCES property.perf_review(id) ON DELETE CASCADE,
  name text NOT NULL, rating integer, sort_order integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_perf_review_emp ON property.perf_review(employee_id);

-- ============================ SALARY REVIEWS =================================
CREATE TABLE IF NOT EXISTS property.salary_round (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL, effective_on date, budget_pool numeric NOT NULL DEFAULT 0,
  org_unit_id uuid REFERENCES property.org_unit(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'draft',
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT salround_status_chk CHECK (status IN ('draft','submitted','approved'))
);
CREATE TABLE IF NOT EXISTS property.salary_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id uuid NOT NULL REFERENCES property.salary_round(id) ON DELETE CASCADE,
  employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  current_salary numeric, current_step integer, proposed_step integer, proposed_salary numeric,
  increase numeric, reason text DEFAULT 'award_step', note text, business_case_doc_id uuid,
  CONSTRAINT salline_reason_chk CHECK (reason IN ('award_step','merit','none'))
);

-- ============================ WHS ============================================
CREATE TABLE IF NOT EXISTS property.whs_incident (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text UNIQUE,
  kind text NOT NULL DEFAULT 'injury',
  occurred_at timestamptz, location text, description text,
  reporter_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  injured_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  body_part text, treatment text, severity text NOT NULL DEFAULT 'minor',
  notifiable boolean NOT NULL DEFAULT false, classification text,
  status text NOT NULL DEFAULT 'reported',
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whs_kind_chk CHECK (kind IN ('injury','near_miss','hazard','property')),
  CONSTRAINT whs_sev_chk CHECK (severity IN ('minor','medical','serious')),
  CONSTRAINT whs_status_chk CHECK (status IN ('reported','investigating','closed'))
);
CREATE TABLE IF NOT EXISTS property.whs_action (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES property.whs_incident(id) ON DELETE CASCADE,
  title text NOT NULL, assigned_to text, due_on date, status text NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whsaction_status_chk CHECK (status IN ('open','done'))
);

-- ============================ TIME & ATTENDANCE =============================
CREATE TABLE IF NOT EXISTS property.timesheet (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  week_ending date NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  submitted_at timestamptz, approval_id uuid REFERENCES property.approval_request(id) ON DELETE SET NULL,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT timesheet_status_chk CHECK (status IN ('draft','submitted','approved','rejected')),
  UNIQUE (employee_id, week_ending)
);
CREATE TABLE IF NOT EXISTS property.timesheet_entry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  timesheet_id uuid NOT NULL REFERENCES property.timesheet(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  start_min integer, end_min integer, break_min integer NOT NULL DEFAULT 0,
  note text
);
CREATE INDEX IF NOT EXISTS idx_tsentry_sheet ON property.timesheet_entry(timesheet_id);

-- ============================ PAYROLL & AWARD ================================
-- Base hourly rates by grade + step (drives award interpretation).
CREATE TABLE IF NOT EXISTS property.pay_rate (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  award text NOT NULL DEFAULT 'Local Government (State) Award',
  grade text NOT NULL, step integer NOT NULL, hourly_rate numeric NOT NULL,
  UNIQUE (award, grade, step)
);
CREATE TABLE IF NOT EXISTS property.public_holiday (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  holiday_date date UNIQUE NOT NULL, name text
);
CREATE TABLE IF NOT EXISTS property.pay_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text UNIQUE,
  period_start date NOT NULL, period_end date NOT NULL,
  award text NOT NULL DEFAULT 'Local Government (State) Award',
  status text NOT NULL DEFAULT 'draft',
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payrun_status_chk CHECK (status IN ('draft','approved','paid'))
);
CREATE TABLE IF NOT EXISTS property.payslip (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pay_run_id uuid NOT NULL REFERENCES property.pay_run(id) ON DELETE CASCADE,
  employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  gross numeric NOT NULL DEFAULT 0, deductions numeric NOT NULL DEFAULT 0,
  super_amount numeric NOT NULL DEFAULT 0, net numeric NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.payslip_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payslip_id uuid NOT NULL REFERENCES property.payslip(id) ON DELETE CASCADE,
  category text NOT NULL,
  description text NOT NULL, detail text,
  hours numeric, rate numeric, amount numeric NOT NULL DEFAULT 0,
  award_clause text, sort_order integer NOT NULL DEFAULT 0,
  CONSTRAINT paysline_cat_chk CHECK (category IN ('earning','deduction','super'))
);
CREATE INDEX IF NOT EXISTS idx_payslip_run ON property.payslip(pay_run_id);
CREATE INDEX IF NOT EXISTS idx_paysline_slip ON property.payslip_line(payslip_id);

-- ---- timestamps + audit triggers on the mutable parent tables ---------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['job_requisition','application','onboarding_case','hr_form_submission',
                           'perf_review','salary_round','whs_incident','timesheet','pay_run']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
