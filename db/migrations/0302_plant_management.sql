-- =============================================================================
-- 0302_plant_management.sql  —  THE PLANT MASTER RECORD AND WHAT HANGS OFF IT.
--
-- ============================== WHAT WAS THERE ===============================
--
-- Nothing. Measured against the council's own requirements, plant management was
-- 0 met, 0 partial, 27 absent. What existed was `property.asset` with an asset
-- class, which holds a grader as a depreciable asset and knows nothing about
-- what a plant officer does with it: no charging basis, no charge-out rate, no
-- hour meter, no fuel, no service regime, no fuel tax credit eligibility, and no
-- way to recover the cost of using it from the job that used it.
--
-- ============== WHY PLANT IS NOT A FLAVOUR OF FIXED ASSET ===================
--
-- The obvious shape is to put these columns on `property.asset` and give plant an
-- asset class. It is wrong, and the reason is requirement F232: HIRED PLANT. A
-- council's grader is an asset; the excavator it hires for six weeks is not, has
-- no acquisition cost, no depreciation and no written-down value, and must never
-- appear in the asset register or in Special Schedule 7. But it has a plant
-- number, a charging basis, a charge-out rate, a service regime and fuel, and it
-- is used on jobs exactly like the grader.
--
-- So plant is its own register, LINKED to a fixed asset where there is one
-- (F229), and `is_hired` is the flag that says there is not. The alternative was
-- asset rows that are not assets, which is the kind of thing that ends up in a
-- financial statement.
--
-- =================== THE TWO LEDGERS, AND WHY THERE ARE TWO ================
--
-- Requirement F238 asks for a job that compares a plant item's lifetime and
-- periodic RECOVERY against its ownership and operating COST. Those two figures
-- come from two different places, and keeping them in one table would mean one
-- of them was a copy:
--
--   COST is the general ledger. Every plant item has a maintenance job
--   (`plant.maintenance_job_id`, created with the plant item), and a repair, a
--   part, a tyre or a tank of fuel is an expense coded to that job through the
--   ordinary purchase and bill path. So the cost of owning a machine is the job
--   costing module's own answer, and it reconciles to the financial statements
--   because it IS the financial statements.
--
--   RECOVERY is `property.plant_usage`, one row per machine per job per day,
--   each carrying the journal that posted it. A recovery is money moving between
--   two of the council's own accounts, which is not a transaction anything else
--   records, so this register is the only place it exists.
--
-- `property.plant_fuel` holds LITRES, and its money column is the value of the
-- issue for consumption reporting; the expense itself is on the job, once. That
-- split is stated on the column, because two places holding a cost is how a plant
-- report comes to disagree with the ledger.
--
-- ========================= WHAT IT REFUSES, AND WHY ========================
--
--   * A PLANT RECORD BEING DELETED (F246). There is no delete in the service and
--     no cascade into this table from anywhere. A machine that has had a cost or
--     a recovery against it is part of the ledger's history.
--   * A CHARGE-OUT ON A DECOMMISSIONED MACHINE (F243). The usage posting refuses
--     it, and the service-due sweep skips it, so decommissioning really does
--     stop both rather than only stopping the screen offering them.
--   * A CHARGE-OUT WITH NO RATE. Nothing is ever recovered at a guessed rate: an
--     item with no effective rate on the day of use is reported, by name, and
--     left unposted.
--   * TWO OPEN RATES ON ONE MACHINE, by partial unique index, because two rates
--     with no end date is an arithmetic question nobody can answer.
-- =============================================================================

/* ---------------------------------------------------------------------------
 * 1. NUMBERING (F227). Chronological and gap-free, like every other register.
 * ------------------------------------------------------------------------- */
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('PLANT_NUMBER',      'Plant Number',            'P',  1, 5),
  ('PLANT_USAGE_BATCH', 'Plant Usage Batch',       'PU', 1, 5)
ON CONFLICT (code) DO NOTHING;

/* ---------------------------------------------------------------------------
 * 2. THE PLANT GROUP (F228). A council prices and reports plant by group, and
 *    the group carries the defaults a new machine starts from.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.plant_group (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL,
  name            text NOT NULL,
  description     text,
  -- The cost element plant hire is recovered under, and where the recovery posts.
  default_element_code_id uuid REFERENCES property.job_code(id),
  recovery_account_id     uuid REFERENCES property.gl_account(id),
  expense_account_id      uuid REFERENCES property.gl_account(id),
  default_basis   text NOT NULL DEFAULT 'hours',
  is_active       boolean NOT NULL DEFAULT true,
  sort_order      int NOT NULL DEFAULT 100,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plant_group_basis_chk CHECK (default_basis IN ('hours','kilometres'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_plant_group_code ON property.plant_group (lower(code));

/* ---------------------------------------------------------------------------
 * 3. FUEL TAX CREDIT ELIGIBILITY (F239, F241).
 *
 * The ATO's fuel tax credit rate depends on what the fuel was used in and what
 * it was used for, it changes twice a year with the consumer price index, and a
 * council claims it on its business activity statement. So the code is a row
 * with an EFFECTIVE-DATED rate, and the claim is computed from the rate that
 * applied on the day the fuel was issued rather than today's.
 *
 * `rate_cents_per_litre` is the COUNCIL'S OWN FIGURE, typed from the ATO's
 * published table. Nothing is seeded with a rate, deliberately: a tax rate
 * shipped by a software vendor is a figure nobody checked that goes straight
 * onto a BAS, and it is wrong every February and every August.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.plant_ftc_code (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL,
  name          text NOT NULL,
  description   text,
  -- False for a use that earns no credit, which still needs a code so the
  -- decision is recorded against the machine rather than left blank.
  is_eligible   boolean NOT NULL DEFAULT true,
  is_active     boolean NOT NULL DEFAULT true,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_plant_ftc_code ON property.plant_ftc_code (lower(code));

CREATE TABLE IF NOT EXISTS property.plant_ftc_rate (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ftc_code_id   uuid NOT NULL REFERENCES property.plant_ftc_code(id) ON DELETE CASCADE,
  effective_from date NOT NULL,
  effective_to   date,
  cents_per_litre numeric NOT NULL,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plant_ftc_rate_nonneg_chk CHECK (cents_per_litre >= 0),
  CONSTRAINT plant_ftc_rate_period_chk CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
/* One open rate per code. Two rates with no end date is a question about which
   one applies that nobody can answer, and the answer would land on a BAS. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_plant_ftc_rate_open
  ON property.plant_ftc_rate (ftc_code_id) WHERE effective_to IS NULL;
CREATE INDEX IF NOT EXISTS idx_plant_ftc_rate_code ON property.plant_ftc_rate (ftc_code_id, effective_from DESC);

/* ---------------------------------------------------------------------------
 * 4. THE PLANT MASTER RECORD (F222, F227 to F232).
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.plant (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plant_number    text UNIQUE NOT NULL,
  name            text NOT NULL,
  description     text,
  group_id        uuid REFERENCES property.plant_group(id),
  /* THE CHARGING BASIS (F228). Hours for a grader, kilometres for a utility.
     One basis per machine, because a machine charged on both would need two
     meters and two rates and would be two machines. */
  charging_basis  text NOT NULL DEFAULT 'hours',
  -- What it is, in the words a plant officer uses.
  registration    text,
  make            text,
  model           text,
  year_built      int,
  serial_number   text,
  fuel_type       text,
  -- Where it lives and who looks after it.
  depot           text,
  responsible_officer text,
  cost_centre_id  uuid REFERENCES property.gl_cost_centre(id),
  /* THE FIXED ASSET LINK (F229), so depreciation and written-down value are the
     asset register's answer rather than a second one kept here. NULL on hired
     plant, which has no asset and must never create one. */
  asset_id        uuid REFERENCES property.asset(id) ON DELETE SET NULL,
  /* HIRED PLANT (F232): managed beside owned plant and outside the
     capitalisation lifecycle entirely. */
  is_hired        boolean NOT NULL DEFAULT false,
  hire_supplier   text,
  hire_agreement_ref text,
  hire_rate       numeric,
  hire_from       date,
  hire_to         date,
  /* THE JOB THE MACHINE'S OWN COSTS ARE BOOKED TO. Created with the plant item
     by the service, which is what makes "what has this machine cost us" the
     general ledger's own answer. See the header. */
  maintenance_job_id uuid REFERENCES property.job(id) ON DELETE SET NULL,
  /* FUEL TAX CREDITS (F239). */
  ftc_code_id     uuid REFERENCES property.plant_ftc_code(id),
  /* THE OPERATOR'S CLASSIFICATION (F236). The award level an operator must hold
     to drive this machine, which is what a higher-duties or step-up allowance on
     their timesheet is calculated from. Text rather than a FK because a council's
     award levels are in its own enterprise agreement, not in this product. */
  operator_classification text,
  status          text NOT NULL DEFAULT 'active',
  commissioned_date date,
  decommissioned_date date,
  notes           text,
  created_by      uuid,
  updated_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plant_basis_chk CHECK (charging_basis IN ('hours','kilometres')),
  CONSTRAINT plant_status_chk CHECK (status IN ('commissioning','active','workshop','decommissioned','disposed')),
  /* A hired machine is not a fixed asset. Stated as a constraint rather than as
     a convention, because the whole reason plant is its own register is that one
     of these two things must never become the other. */
  CONSTRAINT plant_hired_has_no_asset_chk CHECK (NOT is_hired OR asset_id IS NULL)
);
CREATE INDEX IF NOT EXISTS idx_plant_group ON property.plant (group_id, status);
CREATE INDEX IF NOT EXISTS idx_plant_status ON property.plant (status);
CREATE INDEX IF NOT EXISTS idx_plant_asset ON property.plant (asset_id) WHERE asset_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_plant_registration ON property.plant (lower(registration)) WHERE registration IS NOT NULL;
/* One plant record per fixed asset. Two machines pointing at one asset would
   depreciate one thing twice in a plant report. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_plant_asset ON property.plant (asset_id) WHERE asset_id IS NOT NULL;

/* ---------------------------------------------------------------------------
 * 5. THE CHARGE-OUT RATE (F224, N57), EFFECTIVE DATED.
 *
 * A rate is not a column on the plant item, because a recovery posted last
 * quarter has to stay explainable after the rate changes. So rates are rows with
 * a period, the recovery reads the one that applied on the day of use, and the
 * history is the record of what the council resolved.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.plant_rate (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plant_id        uuid NOT NULL REFERENCES property.plant(id) ON DELETE CASCADE,
  effective_from  date NOT NULL,
  effective_to    date,
  -- Per hour or per kilometre, on the machine's own basis.
  rate_per_unit   numeric NOT NULL,
  -- A standing charge per day the machine is booked, where a council has one.
  standing_per_day numeric NOT NULL DEFAULT 0,
  recovery_account_id uuid REFERENCES property.gl_account(id),
  note            text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plant_rate_nonneg_chk CHECK (rate_per_unit >= 0 AND standing_per_day >= 0),
  CONSTRAINT plant_rate_period_chk CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_plant_rate_open ON property.plant_rate (plant_id) WHERE effective_to IS NULL;
CREATE INDEX IF NOT EXISTS idx_plant_rate_plant ON property.plant_rate (plant_id, effective_from DESC);

/* ---------------------------------------------------------------------------
 * 6. THE METER (F233, F230). What the hour meter or the odometer read.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.plant_meter_reading (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plant_id      uuid NOT NULL REFERENCES property.plant(id) ON DELETE CASCADE,
  reading_date  date NOT NULL,
  reading       numeric NOT NULL,
  source        text NOT NULL DEFAULT 'manual',
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plant_meter_nonneg_chk CHECK (reading >= 0),
  CONSTRAINT plant_meter_source_chk CHECK (source IN ('manual','service','fuel','timesheet','import'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_plant_meter_day ON property.plant_meter_reading (plant_id, reading_date);
CREATE INDEX IF NOT EXISTS idx_plant_meter_plant ON property.plant_meter_reading (plant_id, reading_date DESC);

/* ---------------------------------------------------------------------------
 * 7. THE COSTING DIMENSION ON A TIMESHEET (F233, F234, F236).
 *
 * ========================= WHAT WAS THERE, AND WHY THIS =====================
 *
 * `property.timesheet_entry` is a CLOCKING: a date, minutes from midnight, a
 * break and a note. It has no job, no activity, no account and no plant, so
 * "capture plant utilisation directly from employee timesheets" had nothing to
 * attach to, and a line could not be split across jobs because there was no
 * second dimension to split on.
 *
 * This is a CHILD TABLE rather than columns on the entry, and that is what
 * requirement F234 asks for: one clocking split across several jobs, each with
 * its own hours and its own plant. Columns on the entry would allow exactly one.
 *
 * The hours on the cost lines are not required to equal the clocking, and that
 * is deliberate rather than lax: an operator who worked eight hours and ran the
 * grader for six has six plant hours and eight labour hours, and a product that
 * insisted the two match would be wrong about one of them. The service reports
 * the difference instead of refusing it.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.timesheet_cost (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  timesheet_entry_id uuid NOT NULL REFERENCES property.timesheet_entry(id) ON DELETE CASCADE,
  job_id        uuid REFERENCES property.job(id) ON DELETE SET NULL,
  activity_code_id uuid REFERENCES property.job_code(id),
  -- The labour on this job, in hours.
  hours         numeric NOT NULL DEFAULT 0,
  -- And the machine, if one was used on it, with its own units (hours or km).
  plant_id      uuid REFERENCES property.plant(id) ON DELETE SET NULL,
  plant_units   numeric NOT NULL DEFAULT 0,
  /* F236: the classification the MACHINE requires, captured at the time, so a
     higher-duties calculation is explainable after the plant record changes. */
  operator_classification text,
  /* WHAT STOPS THE LABOUR HALF BEING POSTED TWICE.
   *
   * The PLANT half of a recovery is guarded by `plant_usage`: one row per
   * costing line, with a unique index on `timesheet_cost_id`, so a second
   * attempt is refused by the database. The labour half writes no such row —
   * labour is not plant and does not belong in a plant register — and for as
   * long as there was nothing here, recovering one timesheet twice posted the
   * LABOUR again, at full value, onto the same job. Both journals looked
   * ordinary and the job was simply dearer than the work.
   *
   * So the line itself records the journal that costed its labour. It is the
   * journal rather than a flag, because "already done" is not the question an
   * officer asks when the figures look wrong: they ask WHICH journal, and a
   * boolean cannot answer that. NULL means the labour on this line has not been
   * costed yet, which is also the right answer for a line that is plant only. */
  labour_journal_id uuid REFERENCES property.gl_journal(id) ON DELETE SET NULL,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT timesheet_cost_nonneg_chk CHECK (hours >= 0 AND plant_units >= 0),
  /* A cost line that books neither labour nor plant to anything is a row
     somebody started and abandoned, and it would be counted as a zero in a
     report that is meant to be about work done. */
  CONSTRAINT timesheet_cost_something_chk CHECK (hours > 0 OR plant_units > 0)
);
CREATE INDEX IF NOT EXISTS idx_timesheet_cost_entry ON property.timesheet_cost (timesheet_entry_id);
CREATE INDEX IF NOT EXISTS idx_timesheet_cost_job ON property.timesheet_cost (job_id) WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_timesheet_cost_plant ON property.timesheet_cost (plant_id) WHERE plant_id IS NOT NULL;
/* The lines whose labour is still to be costed, which is what the recovery reads. */
CREATE INDEX IF NOT EXISTS idx_timesheet_cost_uncosted ON property.timesheet_cost (timesheet_entry_id) WHERE labour_journal_id IS NULL;

/* ---------------------------------------------------------------------------
 * 8. THE RECOVERY LEDGER (F235, F238).
 *
 * One row per machine per job per day of use, with the rate it was charged at
 * and the journal that posted it. This is the only record of a recovery, because
 * a recovery is money moving between two of the council's own accounts and
 * nothing else in the product records that.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.plant_usage (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plant_id      uuid NOT NULL REFERENCES property.plant(id) ON DELETE RESTRICT,
  job_id        uuid REFERENCES property.job(id) ON DELETE SET NULL,
  usage_date    date NOT NULL,
  units         numeric NOT NULL DEFAULT 0,
  basis         text NOT NULL DEFAULT 'hours',
  rate_id       uuid REFERENCES property.plant_rate(id),
  rate_per_unit numeric NOT NULL DEFAULT 0,
  standing_amount numeric NOT NULL DEFAULT 0,
  amount        numeric NOT NULL DEFAULT 0,
  -- Where it came from: a timesheet cost line, or entered on the plant screen.
  timesheet_cost_id uuid REFERENCES property.timesheet_cost(id) ON DELETE SET NULL,
  employee_id   uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  state         text NOT NULL DEFAULT 'recorded',
  batch         text,
  gl_journal_id uuid REFERENCES property.gl_journal(id) ON DELETE SET NULL,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plant_usage_basis_chk CHECK (basis IN ('hours','kilometres')),
  CONSTRAINT plant_usage_state_chk CHECK (state IN ('recorded','posted','cancelled')),
  CONSTRAINT plant_usage_nonneg_chk CHECK (units >= 0 AND amount >= 0),
  /* A POSTED RECOVERY NAMES ITS JOURNAL. The state and the journal are one fact,
     and a posted row with no journal would be a recovery nobody can trace. */
  CONSTRAINT plant_usage_posted_chk CHECK (state <> 'posted' OR gl_journal_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_plant_usage_plant ON property.plant_usage (plant_id, usage_date DESC);
CREATE INDEX IF NOT EXISTS idx_plant_usage_job ON property.plant_usage (job_id) WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_plant_usage_state ON property.plant_usage (state) WHERE state = 'recorded';
/* One recovery per timesheet cost line. The line is the authority for the
   charge, so charging it twice is a double recovery, and a unique index is the
   only thing that makes that impossible rather than unlikely. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_plant_usage_from_timesheet
  ON property.plant_usage (timesheet_cost_id) WHERE timesheet_cost_id IS NOT NULL;

/* ---------------------------------------------------------------------------
 * 9. FUEL (F240, F241, F242).
 *
 * `cost_amount` is the VALUE OF THE ISSUE for consumption reporting and is NOT
 * the expense: the expense is on the machine's maintenance job, posted once,
 * through the bill or the stores issue that bought the fuel. Two places holding
 * one cost is how a plant report comes to disagree with the ledger, so it is
 * said here on the column rather than left to be worked out.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.plant_fuel (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plant_id      uuid NOT NULL REFERENCES property.plant(id) ON DELETE RESTRICT,
  issue_date    date NOT NULL,
  litres        numeric NOT NULL,
  fuel_type     text,
  -- The value of the issue. See the note above: this is not the expense.
  cost_amount   numeric NOT NULL DEFAULT 0,
  source        text NOT NULL DEFAULT 'bowser',
  docket_ref    text,
  -- The meter when it was filled, which is what turns litres into litres per hour.
  meter_reading numeric,
  -- The eligibility that applied to this issue, captured at the time: a machine's
  -- code can change, and a claim already lodged must stay explainable.
  ftc_code_id   uuid REFERENCES property.plant_ftc_code(id),
  ap_invoice_id uuid REFERENCES property.ap_invoice(id) ON DELETE SET NULL,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plant_fuel_litres_chk CHECK (litres > 0),
  CONSTRAINT plant_fuel_source_chk CHECK (source IN ('bowser','card','supplier','stores','transfer'))
);
CREATE INDEX IF NOT EXISTS idx_plant_fuel_plant ON property.plant_fuel (plant_id, issue_date DESC);
CREATE INDEX IF NOT EXISTS idx_plant_fuel_date ON property.plant_fuel (issue_date);

/* THE CLAIM AS LODGED (F242).
 *
 * A claim is a ROW rather than a report run again, because what went on a
 * business activity statement is a fact about the past: the rates change, a
 * machine's eligibility is corrected, a docket is entered late, and a report
 * re-run next year would not reproduce the number the council lodged. */
CREATE TABLE IF NOT EXISTS property.plant_ftc_claim (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_from   date NOT NULL,
  period_to     date NOT NULL,
  state         text NOT NULL DEFAULT 'draft',
  total_litres  numeric NOT NULL DEFAULT 0,
  eligible_litres numeric NOT NULL DEFAULT 0,
  claim_amount  numeric NOT NULL DEFAULT 0,
  -- The working, line by line, as it stood when the claim was locked.
  detail        jsonb NOT NULL DEFAULT '[]'::jsonb,
  lodged_at     timestamptz,
  lodged_by     uuid REFERENCES platform.app_user(id),
  bas_reference text,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plant_ftc_claim_state_chk CHECK (state IN ('draft','lodged','cancelled')),
  CONSTRAINT plant_ftc_claim_period_chk CHECK (period_to >= period_from),
  CONSTRAINT plant_ftc_claim_lodged_chk CHECK (state <> 'lodged' OR (lodged_at IS NOT NULL AND lodged_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_plant_ftc_claim_period ON property.plant_ftc_claim (period_to DESC);

/* ---------------------------------------------------------------------------
 * 10. THE SERVICE REGIME (F230, F243).
 *
 * Time-based, usage-based, or both: a machine serviced every 250 hours or every
 * six months, whichever comes first, which is how a manufacturer writes it. The
 * due calculation is in the service rather than a generated column because it
 * depends on the latest meter reading, and a stored "next due" would be wrong
 * from the moment the machine was used again.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.plant_service_regime (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plant_id      uuid NOT NULL REFERENCES property.plant(id) ON DELETE CASCADE,
  name          text NOT NULL,
  interval_days int,
  interval_units numeric,
  last_service_date date,
  last_service_reading numeric,
  -- How far ahead the due list warns.
  lead_days     int NOT NULL DEFAULT 14,
  lead_units    numeric NOT NULL DEFAULT 25,
  is_active     boolean NOT NULL DEFAULT true,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  /* A regime that measures nothing can never fall due, which would be a line on
     a screen quietly doing nothing for years. */
  CONSTRAINT plant_regime_interval_chk CHECK (
    (interval_days IS NOT NULL AND interval_days > 0) OR (interval_units IS NOT NULL AND interval_units > 0))
);
CREATE INDEX IF NOT EXISTS idx_plant_regime_plant ON property.plant_service_regime (plant_id) WHERE is_active;

/* ---------------------------------------------------------------------------
 * 11. THE TOOLS REGISTRY (F226). What came with the machine, and when it was
 *     last checked, which is the whole point of the requirement: a periodic
 *     audit of the things that go missing off a truck.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.plant_tool (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plant_id      uuid NOT NULL REFERENCES property.plant(id) ON DELETE CASCADE,
  name          text NOT NULL,
  serial_number text,
  quantity      numeric NOT NULL DEFAULT 1,
  status        text NOT NULL DEFAULT 'present',
  last_audited_date date,
  last_audited_by text,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plant_tool_status_chk CHECK (status IN ('present','missing','damaged','retired')),
  CONSTRAINT plant_tool_qty_chk CHECK (quantity > 0)
);
CREATE INDEX IF NOT EXISTS idx_plant_tool_plant ON property.plant_tool (plant_id, status);

/* ---------------------------------------------------------------------------
 * 12. DECOMMISSIONING AND DISPOSAL (F243 to F248).
 *
 * The checklist is a register rather than a text field, because the requirement
 * is that the tasks are tracked: deregistration, branding removal, the physical
 * swap-over. A paragraph in a notes field is not a checklist anybody can be
 * asked about.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.plant_decommission_task (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plant_id      uuid NOT NULL REFERENCES property.plant(id) ON DELETE CASCADE,
  seq           int NOT NULL DEFAULT 1,
  task          text NOT NULL,
  is_done       boolean NOT NULL DEFAULT false,
  done_at       timestamptz,
  done_by       uuid REFERENCES platform.app_user(id),
  note          text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_plant_task_plant ON property.plant_decommission_task (plant_id, seq);

CREATE TABLE IF NOT EXISTS property.plant_disposal (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plant_id      uuid NOT NULL REFERENCES property.plant(id) ON DELETE CASCADE,
  method        text NOT NULL,
  disposal_date date NOT NULL,
  sale_price    numeric NOT NULL DEFAULT 0,
  purchaser     text,
  reference     text,
  /* F248: the disposal triggers fixed asset register maintenance, and this is
     the state of that hand-off rather than a silent assumption that somebody
     did it. `not_applicable` is hired plant and anything with no asset behind
     it, which is a different thing from "nobody has done it yet". */
  asset_action  text NOT NULL DEFAULT 'pending',
  asset_actioned_at timestamptz,
  asset_actioned_by uuid REFERENCES platform.app_user(id),
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plant_disposal_method_chk CHECK (method IN ('auction','tender','trade_in','private_sale','scrap','transfer','written_off')),
  CONSTRAINT plant_disposal_asset_chk CHECK (asset_action IN ('pending','done','not_applicable')),
  CONSTRAINT plant_disposal_price_chk CHECK (sale_price >= 0)
);
CREATE INDEX IF NOT EXISTS idx_plant_disposal_plant ON property.plant_disposal (plant_id, disposal_date DESC);
CREATE INDEX IF NOT EXISTS idx_plant_disposal_pending ON property.plant_disposal (asset_action) WHERE asset_action = 'pending';

/* ---------------------------------------------------------------------------
 * 13. SETTINGS. A singleton, like the rates, water and job costing ones.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.plant_settings (
  id                      int PRIMARY KEY DEFAULT 1,
  /* F231: where the commissioning notice goes. A council's stores and
     procurement team has no inbox in this product, so it is an email address an
     administrator types, exactly as the due-date reminders work. An EMPTY
     address means the notice is not sent, which is the honest default: a product
     that invented an address would send a council's mail to nobody. */
  commissioning_notify_email text,
  -- The default checklist a decommissioning starts with, in order.
  decommission_checklist  text[] NOT NULL DEFAULT ARRAY[
    'Deregister the vehicle with Transport for NSW and return the plates',
    'Remove council branding, decals and radio identifiers',
    'Remove the fuel card and the toll tag, and cancel roadside assistance',
    'Return tools and equipment on the plant record to the store',
    'Physically swap over to the replacement machine',
    'Download and retain any telematics or camera data',
    'Advise the insurer and remove it from the schedule',
    'Advise Finance so the fixed asset register can be updated'
  ],
  -- How far ahead the service-due list looks by default.
  service_due_lead_days   int NOT NULL DEFAULT 14,
  -- Litres per hour above which a fuel issue is worth a second look.
  fuel_watch_litres_per_hour numeric NOT NULL DEFAULT 0,
  updated_by              uuid REFERENCES platform.app_user(id),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plant_settings_singleton_chk CHECK (id = 1)
);
INSERT INTO property.plant_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

/* ---------------------------------------------------------------------------
 * 14. TIMESTAMPS AND THE AUDIT TRAIL (F225).
 *
 * The requirement asks for a comprehensive changelog of every change to a plant
 * record, naming status changes, rate adjustments and disposal updates
 * specifically. All three are here, and so is everything else a person can edit.
 *
 * `plant_meter_reading` and `plant_usage` are the two deliberate omissions from
 * the timestamp loop only: a reading and a recovery are each one row per event
 * that already happened. Both are still AUDITED, because a corrected reading
 * changes a service due date and a cancelled recovery changes a job's cost.
 * ------------------------------------------------------------------------- */
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['plant_group','plant_ftc_code','plant_ftc_rate','plant','plant_rate','timesheet_cost',
                           'plant_usage','plant_fuel','plant_ftc_claim','plant_service_regime','plant_tool',
                           'plant_decommission_task','plant_disposal','plant_settings']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_' || t || '_ts') THEN
      EXECUTE format(
        'CREATE TRIGGER trg_%s_ts BEFORE INSERT OR UPDATE ON property.%I '
        || 'FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t, t);
    END IF;
  END LOOP;
END $$;

DROP TRIGGER IF EXISTS trg_audit_plant_group ON property.plant_group;
CREATE TRIGGER trg_audit_plant_group AFTER INSERT OR UPDATE OR DELETE ON property.plant_group
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_plant_ftc_code ON property.plant_ftc_code;
CREATE TRIGGER trg_audit_plant_ftc_code AFTER INSERT OR UPDATE OR DELETE ON property.plant_ftc_code
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_plant_ftc_rate ON property.plant_ftc_rate;
CREATE TRIGGER trg_audit_plant_ftc_rate AFTER INSERT OR UPDATE OR DELETE ON property.plant_ftc_rate
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_plant ON property.plant;
CREATE TRIGGER trg_audit_plant AFTER INSERT OR UPDATE OR DELETE ON property.plant
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_plant_rate ON property.plant_rate;
CREATE TRIGGER trg_audit_plant_rate AFTER INSERT OR UPDATE OR DELETE ON property.plant_rate
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_plant_meter_reading ON property.plant_meter_reading;
CREATE TRIGGER trg_audit_plant_meter_reading AFTER INSERT OR UPDATE OR DELETE ON property.plant_meter_reading
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_timesheet_cost ON property.timesheet_cost;
CREATE TRIGGER trg_audit_timesheet_cost AFTER INSERT OR UPDATE OR DELETE ON property.timesheet_cost
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_plant_usage ON property.plant_usage;
CREATE TRIGGER trg_audit_plant_usage AFTER INSERT OR UPDATE OR DELETE ON property.plant_usage
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_plant_fuel ON property.plant_fuel;
CREATE TRIGGER trg_audit_plant_fuel AFTER INSERT OR UPDATE OR DELETE ON property.plant_fuel
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_plant_ftc_claim ON property.plant_ftc_claim;
CREATE TRIGGER trg_audit_plant_ftc_claim AFTER INSERT OR UPDATE OR DELETE ON property.plant_ftc_claim
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_plant_service_regime ON property.plant_service_regime;
CREATE TRIGGER trg_audit_plant_service_regime AFTER INSERT OR UPDATE OR DELETE ON property.plant_service_regime
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_plant_tool ON property.plant_tool;
CREATE TRIGGER trg_audit_plant_tool AFTER INSERT OR UPDATE OR DELETE ON property.plant_tool
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_plant_decommission_task ON property.plant_decommission_task;
CREATE TRIGGER trg_audit_plant_decommission_task AFTER INSERT OR UPDATE OR DELETE ON property.plant_decommission_task
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_plant_disposal ON property.plant_disposal;
CREATE TRIGGER trg_audit_plant_disposal AFTER INSERT OR UPDATE OR DELETE ON property.plant_disposal
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_plant_settings ON property.plant_settings;
CREATE TRIGGER trg_audit_plant_settings AFTER INSERT OR UPDATE OR DELETE ON property.plant_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* ---------------------------------------------------------------------------
 * 15. THE TWO THINGS LABOUR COSTING NEEDS, on the job costing settings.
 *
 * A timesheet cost line books HOURS to a job, and those hours have to become
 * money on that job or the job's labour cost is nothing and a private works
 * recovery under-bills every time. The rate is the award rate for the
 * employee's position (property.pay_rate, through property.position's grade and
 * step), which is the figure payroll already pays them at: a second rate kept
 * here would be a second answer to "what does an hour of this person cost".
 *
 * What is NOT in the award rate is the on-cost: superannuation, leave, workers
 * compensation, training. A council recovers labour to jobs at the rate plus an
 * on-cost percentage, and the percentage is the council's own figure, so it is a
 * setting with a default of ZERO. Zero is deliberate rather than lazy: an
 * invented on-cost would put a number a council never resolved into a private
 * works invoice it sends a resident.
 *
 * `labour_recovery_account_id` is the credit side. Until a council sets it, the
 * labour posting REFUSES and says so, rather than crediting an account somebody
 * guessed at.
 * ------------------------------------------------------------------------- */
ALTER TABLE property.job_settings
  ADD COLUMN IF NOT EXISTS labour_recovery_account_id uuid REFERENCES property.gl_account(id),
  ADD COLUMN IF NOT EXISTS labour_oncost_percent numeric NOT NULL DEFAULT 0;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'job_settings_oncost_chk') THEN
    ALTER TABLE property.job_settings
      ADD CONSTRAINT job_settings_oncost_chk CHECK (labour_oncost_percent >= 0 AND labour_oncost_percent <= 200);
  END IF;
END $$;

COMMENT ON COLUMN property.job_settings.labour_oncost_percent IS
  'Added to the award hourly rate when labour hours are costed to a job: superannuation, leave, workers '
  'compensation, training. Defaults to ZERO because an invented on-cost would put a figure the council '
  'never resolved into a private works invoice.';

COMMENT ON TABLE property.plant IS
  'The plant master record: the financial, operational and maintenance facts about a machine in one place. '
  'Its own register rather than a flavour of property.asset, because hired plant has a plant number, a '
  'charge-out rate and a service regime and must never be a fixed asset. Linked to one where there is one.';
COMMENT ON COLUMN property.plant.maintenance_job_id IS
  'The job this machine''s own costs are booked to, created with the plant item. This is what makes "what '
  'has this machine cost us" the general ledger''s answer rather than a second set of numbers kept here.';
COMMENT ON COLUMN property.plant_fuel.cost_amount IS
  'The VALUE OF THE ISSUE, for consumption reporting. NOT the expense: the expense is on the machine''s '
  'maintenance job, posted once by the bill or the stores issue that bought the fuel.';
COMMENT ON TABLE property.timesheet_cost IS
  'What a clocking was spent on: the job, the hours, and the machine with its own units. A child table '
  'rather than columns on property.timesheet_entry because requirement F234 is one clocking split across '
  'several jobs, and columns would allow exactly one.';
