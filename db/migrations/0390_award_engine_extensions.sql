/* =============================================================================
 * 0390 THE AWARD ENGINE: APPROVED RULE SETS, ALLOWANCES, HIGHER DUTIES, TOIL,
 * RDO, EXCESS TIME, CALL-OUT, STANDBY, SHIFTS AND DAILY OVERTIME
 * (M12 WF-B1 to WF-B11, WF-C2)
 *
 * APPROVED RULE SETS. Award rules are dated as a set. A set now has an owner,
 * a status and an approval with the test evidence; the engine applies only
 * approved sets. Sets already in use are recorded as approved.
 *
 * ALLOWANCES. A catalogue the council keeps (tool, wet weather, height, dirty
 * work, vehicle, licence), claimed on a timesheet line or held standing by an
 * employee and applied for each day worked, with evidence where required.
 *
 * HIGHER DUTIES. A period, or a machine, at a higher classification, approved,
 * and paid as the difference on the hours worked.
 *
 * TOIL, RDO AND EXCESS TIME. Overtime taken as time in lieu at its rate; RDO
 * accrual on a 19 day month; hours over the week for staff not paid overtime,
 * treated as the council decides. Banks have a cap and an expiry.
 *
 * CALL-OUT, STANDBY AND SHIFTS. A line is work, a call-out (paid at least the
 * minimum) or standby (an allowance per day). Afternoon and night penalties,
 * broken shifts, and overtime on daily as well as weekly hours.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.award_rule_set (
  effective_from  date PRIMARY KEY,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'withdrawn')),
  title           text,
  owner_user      uuid,
  test_evidence   text,
  submitted_by    uuid,
  submitted_at    timestamptz,
  approved_by     uuid,
  approved_at     timestamptz,
  note            text
);
INSERT INTO property.award_rule_set (effective_from, status, title, note, approved_at)
SELECT DISTINCT effective_from, 'approved', 'Rules in force before rule-set approval', 'Recorded as approved when rule-set approval was introduced (migration 0390).', now()
  FROM property.award_rule ON CONFLICT DO NOTHING;
DROP TRIGGER IF EXISTS trg_audit_award_rule_set ON property.award_rule_set;
CREATE TRIGGER trg_audit_award_rule_set AFTER INSERT OR UPDATE OR DELETE ON property.award_rule_set FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* The engine's new rules, added to each set in force with the defaults the
   code also falls back to. Values are proposals to confirm against the award. */
INSERT INTO property.award_rule (award, effective_from, code, label, kind, value, clause, note, sort_order)
SELECT s.award, s.effective_from, v.code, v.label, v.kind, v.value, v.clause, 'Proposal to confirm against the award (migration 0390).', v.ord
  FROM (SELECT DISTINCT award, effective_from FROM property.award_rule) s
  CROSS JOIN (VALUES
    ('daily_ot_hours',         'Overtime after this many hours in a day (0 is off)', 'threshold', 0.0, 'Hours of work', 200),
    ('afternoon_penalty',      'Afternoon shift penalty (finish after 6.30pm)', 'multiplier', 0.125, 'Shift work', 210),
    ('night_penalty',          'Night shift penalty (start before 6am)',        'multiplier', 0.15, 'Shift work', 211),
    ('broken_shift_allowance', 'Broken shift allowance, per broken shift',      'allowance',  17.50, 'Broken shifts', 212),
    ('callout_min_hours',      'Minimum payment for a call-out, in hours',      'threshold',  3.0, 'Call-out', 220),
    ('callout_rate',           'Call-out rate',                                 'multiplier', 2.0, 'Call-out', 221),
    ('standby_allowance',      'Standby allowance, per day',                    'allowance',  45.00, 'On call', 222),
    ('rest_break_hours',       'Rest break after a call-out, in hours',         'threshold',  10.0, 'Call-out', 223),
    ('rdo_daily_accrual',      'RDO accrual per day worked, in hours',          'threshold',  0.4, '19 day month', 230)
  ) v(code, label, kind, value, clause, ord)
ON CONFLICT (award, effective_from, code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.allowance_type (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code              text NOT NULL UNIQUE,
  name              text NOT NULL,
  unit              text NOT NULL CHECK (unit IN ('per_day', 'per_hour', 'per_km', 'per_week', 'each')),
  rate              numeric(12,4) NOT NULL CHECK (rate >= 0),
  evidence_required boolean NOT NULL DEFAULT false,
  clause            text,
  is_active         boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.allowance_type (code, name, unit, rate, evidence_required, clause) VALUES
  ('TOOL', 'Tool allowance', 'per_week', 18.20, false, 'Proposal'),
  ('WET', 'Wet weather allowance', 'per_day', 6.40, false, 'Proposal'),
  ('HEIGHT', 'Height allowance', 'per_day', 9.80, false, 'Proposal'),
  ('DIRTY', 'Dirty work allowance', 'per_hour', 0.95, false, 'Proposal'),
  ('VEHICLE', 'Private vehicle allowance', 'per_km', 0.88, true, 'Proposal'),
  ('LICENCE', 'Licence allowance', 'per_week', 12.50, true, 'Proposal')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.employee_allowance (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id       uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  allowance_type_id uuid NOT NULL REFERENCES property.allowance_type(id),
  start_date        date NOT NULL DEFAULT current_date,
  end_date          date,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.timesheet_allowance_claim (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  timesheet_id      uuid NOT NULL REFERENCES property.timesheet(id) ON DELETE CASCADE,
  work_date         date NOT NULL,
  allowance_type_id uuid NOT NULL REFERENCES property.allowance_type(id),
  quantity          numeric(10,2) NOT NULL CHECK (quantity > 0),
  note              text,
  evidence_document_id uuid REFERENCES property.hr_document(id) ON DELETE SET NULL,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.higher_duties (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id     uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  from_date       date NOT NULL,
  to_date         date NOT NULL,
  grade           text,
  step            int,
  hourly_rate     numeric(12,4),
  plant_id        uuid,
  reason          text NOT NULL,
  status          text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'declined')),
  requested_by    uuid,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  decided_by      uuid,
  decided_at      timestamptz,
  decision_note   text,
  CHECK (to_date >= from_date),
  CHECK (hourly_rate IS NOT NULL OR grade IS NOT NULL)
);
DROP TRIGGER IF EXISTS trg_audit_higher_duties ON property.higher_duties;
CREATE TRIGGER trg_audit_higher_duties AFTER INSERT OR UPDATE OR DELETE ON property.higher_duties FOR EACH ROW EXECUTE FUNCTION audit.log_change();

ALTER TABLE property.timesheet ADD COLUMN IF NOT EXISTS overtime_as_toil boolean NOT NULL DEFAULT false;
ALTER TABLE property.timesheet ADD COLUMN IF NOT EXISTS banked_in_run uuid;
ALTER TABLE property.timesheet_entry ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'work';
DO $$ BEGIN
  ALTER TABLE property.timesheet_entry ADD CONSTRAINT timesheet_entry_kind_chk CHECK (kind IN ('work', 'callout', 'standby'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
/* WF-C2: what the line was, where, and what it is costed to. */
ALTER TABLE property.timesheet_entry ADD COLUMN IF NOT EXISTS work_type text;
ALTER TABLE property.timesheet_entry ADD COLUMN IF NOT EXISTS location text;
ALTER TABLE property.timesheet_entry ADD COLUMN IF NOT EXISTS job_id uuid;
ALTER TABLE property.timesheet_entry ADD COLUMN IF NOT EXISTS cost_centre_code text;
ALTER TABLE property.timesheet_entry ADD COLUMN IF NOT EXISTS higher_duties boolean NOT NULL DEFAULT false;

ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS rdo_pattern text;
/* Afternoon, night and broken shift penalties are for staff rostered on shifts,
   not for a day worker who stays late, which is overtime. */
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS shift_worker boolean NOT NULL DEFAULT false;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS overtime_eligible boolean NOT NULL DEFAULT true;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS excess_time_treatment text NOT NULL DEFAULT 'toil';
DO $$ BEGIN
  ALTER TABLE property.employee ADD CONSTRAINT employee_rdo_pattern_chk CHECK (rdo_pattern IS NULL OR rdo_pattern IN ('19_day_month', '9_day_fortnight'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE property.employee ADD CONSTRAINT employee_excess_treatment_chk CHECK (excess_time_treatment IN ('toil', 'pay', 'record'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE property.leave_type ADD COLUMN IF NOT EXISTS cap_hours numeric(8,2);
ALTER TABLE property.leave_type ADD COLUMN IF NOT EXISTS expiry_months int;
UPDATE property.leave_type SET cap_hours = COALESCE(cap_hours, 76), expiry_months = COALESCE(expiry_months, 6) WHERE code = 'TOIL';
UPDATE property.leave_type SET cap_hours = COALESCE(cap_hours, 38) WHERE code = 'RDO';

INSERT INTO property.external_pay_code (bucket, pay_code, effective_from)
SELECT b, c, DATE '2020-01-01' FROM (VALUES ('AFT', '260'), ('NIGHT', '265'), ('CALLOUT', '270'), ('STANDBY', '275'), ('BROKEN', '280'), ('HD', '285'),
  ('TOIL_BANK', '290'), ('RDO_BANK', '292'), ('EXCESS', '294'), ('AL_TOOL', '400'), ('AL_WET', '401'), ('AL_HEIGHT', '402'), ('AL_DIRTY', '403'), ('AL_VEHICLE', '404'), ('AL_LICENCE', '405')) v(b, c)
WHERE NOT EXISTS (SELECT 1 FROM property.external_pay_code x WHERE x.bucket = v.b);

/* A TOIL or RDO payout is paid in the next pay run like back pay. */
ALTER TABLE property.pay_adjustment DROP CONSTRAINT IF EXISTS pay_adjustment_kind_check;
DO $$ BEGIN
  ALTER TABLE property.pay_adjustment ADD CONSTRAINT pay_adjustment_kind_check CHECK (kind IN ('back_pay', 'bank_payout'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
