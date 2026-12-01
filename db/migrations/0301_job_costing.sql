-- =============================================================================
-- 0301_job_costing.sql  —  JOBS, WORK ORDERS AND ACTIVITIES.
--
-- ============================== WHAT WAS THERE ===============================
--
-- Nothing, and that is a stronger statement than it sounds. Measured against the
-- council's own requirements, job costing was 0 met, 0 partial, 26 absent, and
-- the reason is structural rather than a gap in a screen: THIS PRODUCT HAD NO
-- COST OBJECT OTHER THAN A GENERAL LEDGER ACCOUNT.
--
-- A ledger line could carry an account and, since migration 0061, a cost centre.
-- That is the whole set. So "what did the Bellevue Road job cost" was not a
-- question with a hard answer anywhere in LGERP: you could total an expense
-- account, which mixes every job that used it, or a cost centre, which mixes
-- every job in a function. A council that runs roadworks lives on that question.
--
-- ========================= THE SHAPE, AND WHY THIS ONE ======================
--
-- Requirement F196 asks for a multi-level drill-down: PARENT JOB, then WORK
-- ORDER, then ACTIVITY. That is modelled here as ONE self-referencing table with
-- a `level`, rather than as three tables, for three reasons:
--
--   1. A TRANSACTION CAN BE CODED TO ANY LEVEL (F201 asks for creation at any
--      level, and a council codes a small job straight to the job). Three tables
--      means three nullable foreign keys on every costed line, and then every
--      report has to work out which one is filled in.
--   2. THE DRILL-DOWN IS A TREE WALK, which is one recursive query over one
--      table rather than three unions kept in step by hand.
--   3. A COUNCIL'S HIERARCHY IS NOT ALWAYS THREE DEEP. Some jobs have work
--      orders and no activities; some have activities straight off the job. A
--      level column describes that; three tables prescribe it.
--
-- The hierarchy is still ENFORCED rather than merely recorded: a trigger refuses
-- a work order whose parent is not a job, an activity whose parent is not a work
-- order, and any cycle. A tree nobody checks is a tree that eventually contains
-- its own ancestor.
--
-- ==================== ACTUALS ARE THE LEDGER, NOT A COPY ====================
--
-- `gl_entry` gains `job_id`. That is the central decision in this migration and
-- the alternative was a job cost ledger of its own, which is what a good many
-- products do and what this one deliberately does not:
--
--   * A SIDE LEDGER DRIFTS. Two tables that both claim to hold what a job cost
--     will disagree the first time a journal is reversed, a period is closed, or
--     a correction is posted straight to the ledger. Then the job report and the
--     financial statements tell a councillor two different numbers and nobody
--     can say which is right.
--   * A JOB COST IS NOT A NEW FACT. It is an expense that already has to be in
--     the general ledger. The job is a second DIMENSION on that line, exactly as
--     the cost centre is, and that is the model this product already has.
--
-- So "actual expenditure on this job" is `sum(debit - credit)` over `gl_entry`
-- where `job_id` is in the job's subtree, and it reconciles to the ledger by
-- construction. `property.gl_commitment` gains `job_id` for the same reason, so
-- committed-but-not-spent is the procurement module's own figure rather than a
-- second guess at it.
--
-- =========================== WHAT A JOB IS NOT ==============================
--
-- It is not a GL account. `job.account_id` is the account its costs POST to
-- (F197), and several jobs can share one. It is not a cost centre either. And it
-- is not an asset work order: `property.asset_work_order` stays exactly what it
-- is, a maintenance instruction with an estimated cost on it, and a plant or
-- asset job that needs costing gets a job as well. Collapsing the two would have
-- meant either giving every reactive work order a GL coding it does not need, or
-- giving every job a priority and an assignee it does not have.
-- =============================================================================

/* ---------------------------------------------------------------------------
 * 1. NUMBERING.
 * ------------------------------------------------------------------------- */
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('JOB_NUMBER',            'Job / Work Order Number',      'J',    1, 6),
  ('RMPC_SCHEDULE_NUMBER',  'Contract Schedule Number',     'SCH',  1, 4),
  ('RMPC_CLAIM_NUMBER',     'Contract Claim Number',        'CLM',  1, 5)
ON CONFLICT (code) DO NOTHING;

/* ---------------------------------------------------------------------------
 * 2. THE ACTIVITY AND ELEMENT CODE CATALOGUE (F200).
 *
 * A council does not let a works officer pick any activity code on any job: a
 * drainage job offers drainage activities. So the codes are a catalogue, and a
 * job TYPE names the subset it offers. The restriction is a real one and is
 * enforced in the service, not drawn in the screen: a code outside the type's
 * list is refused on save, because an officer with an old browser tab is exactly
 * the person who files a cost against the wrong activity.
 *
 * `kind` separates the two things a council means by "code": an ACTIVITY is the
 * work being done (patching, slashing, line marking) and an ELEMENT is the cost
 * element it falls under (labour, plant, materials, overhead). Both are picked on
 * the same screens and both restrict the same way, so they share a table and are
 * told apart by this column rather than by two tables with identical shapes.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.job_code (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL,
  name        text NOT NULL,
  kind        text NOT NULL DEFAULT 'activity',
  -- The unit a claim or a quantity is measured in, where the code has one.
  unit        text,
  description text,
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 100,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_code_kind_chk CHECK (kind IN ('activity','element'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_job_code ON property.job_code (kind, lower(code));

/* ---------------------------------------------------------------------------
 * 3. THE JOB TYPE, which is what decides what a job may be coded to.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.job_type (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL,
  name            text NOT NULL,
  description     text,
  -- A private works job is recovered from a customer with a margin on it (F203).
  is_private_works boolean NOT NULL DEFAULT false,
  -- A contract-claim job is claimed from an agency against a schedule (F208).
  is_contract_claim boolean NOT NULL DEFAULT false,
  -- Defaults a new job of this type starts with, so a council sets the coding
  -- once rather than on every job.
  default_account_id     uuid REFERENCES property.gl_account(id),
  default_cost_centre_id uuid REFERENCES property.gl_cost_centre(id),
  -- Where private works income posts for this type.
  recovery_account_id    uuid REFERENCES property.gl_account(id),
  default_margin_percent numeric NOT NULL DEFAULT 0,
  is_active       boolean NOT NULL DEFAULT true,
  sort_order      int NOT NULL DEFAULT 100,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_type_margin_chk CHECK (default_margin_percent >= 0 AND default_margin_percent <= 500)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_job_type_code ON property.job_type (lower(code));

/* Which codes a type offers. An EMPTY list means "every active code", which is
 * the right default for a council that has not set this up: the alternative is a
 * product that refuses every save until somebody fills in a join table. */
CREATE TABLE IF NOT EXISTS property.job_type_code (
  job_type_id uuid NOT NULL REFERENCES property.job_type(id) ON DELETE CASCADE,
  job_code_id uuid NOT NULL REFERENCES property.job_code(id) ON DELETE CASCADE,
  PRIMARY KEY (job_type_id, job_code_id)
);

/* ---------------------------------------------------------------------------
 * 4. THE JOB ITSELF (F196, F197, F199, F201, F202).
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.job (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_number    text UNIQUE NOT NULL,
  /* The council's own code for it, where it has one: a road number, a scheme
     reference, the number the last system used. Unique where present, because a
     code two jobs share is a code nobody can search on. */
  code          text,
  name          text NOT NULL,
  description   text,
  level         text NOT NULL DEFAULT 'job',
  parent_id     uuid REFERENCES property.job(id) ON DELETE RESTRICT,
  job_type_id   uuid REFERENCES property.job_type(id),
  status        text NOT NULL DEFAULT 'open',
  -- THE CODING (F197). Where this job's costs post, and under which function.
  account_id    uuid REFERENCES property.gl_account(id),
  cost_centre_id uuid REFERENCES property.gl_cost_centre(id),
  activity_code_id uuid REFERENCES property.job_code(id),
  element_code_id  uuid REFERENCES property.job_code(id),
  /* THE CROSS-LINKS (F199). A job can be about an asset, be funded by a grant,
     be for a customer, or be on a property, and all four are nullable because
     most jobs are none of them. They are FOUR COLUMNS rather than a polymorphic
     pair because a job can be all four at once: a grant-funded footpath renewal
     on a named asset outside a resident's property. */
  asset_id      uuid REFERENCES property.asset(id) ON DELETE SET NULL,
  grant_id      uuid REFERENCES property.grant_award(id) ON DELETE SET NULL,
  customer_id   uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  property_id   uuid REFERENCES property.property(id) ON DELETE SET NULL,
  -- Private works (F204). The margin is per job, defaulted from the type.
  is_private_works boolean NOT NULL DEFAULT false,
  margin_percent   numeric NOT NULL DEFAULT 0,
  recovery_account_id uuid REFERENCES property.gl_account(id),
  start_date    date,
  target_date   date,
  completed_date date,
  /* ARCHIVED, NOT DELETED (F202). A job that has had a cent posted to it is part
     of the ledger's own history, so the cleanse is a status and a date, and
     everything stays searchable. */
  archived_at   timestamptz,
  archived_by   uuid,
  notes         text,
  created_by    uuid,
  updated_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_level_chk CHECK (level IN ('job','work_order','activity')),
  CONSTRAINT job_status_chk CHECK (status IN ('planning','open','on_hold','complete','cancelled')),
  CONSTRAINT job_margin_chk CHECK (margin_percent >= 0 AND margin_percent <= 500),
  /* A job is the top of its own tree; the other two levels must hang off
     something. The parent's LEVEL is checked by trigger below. */
  CONSTRAINT job_parent_chk CHECK ((level = 'job' AND parent_id IS NULL) OR (level <> 'job' AND parent_id IS NOT NULL)),
  CONSTRAINT job_not_own_parent_chk CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_job_code_value ON property.job (lower(code)) WHERE code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_job_parent ON property.job (parent_id);
CREATE INDEX IF NOT EXISTS idx_job_status ON property.job (status) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_job_type ON property.job (job_type_id);
CREATE INDEX IF NOT EXISTS idx_job_asset ON property.job (asset_id) WHERE asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_job_grant ON property.job (grant_id) WHERE grant_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_job_customer ON property.job (customer_id) WHERE customer_id IS NOT NULL;

/* THE HIERARCHY, ENFORCED.
 *
 * A work order's parent must be a job and an activity's parent must be a work
 * order. In the database rather than only in the service, because the tree is
 * walked by recursive SQL in half a dozen places and a cycle in it is not a bad
 * report, it is a query that never returns. */
CREATE OR REPLACE FUNCTION property.job_hierarchy_is_sound() RETURNS trigger AS $$
DECLARE parent_level text; walker uuid; depth int := 0;
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    SELECT level INTO parent_level FROM property.job WHERE id = NEW.parent_id;
    IF parent_level IS NULL THEN
      RAISE EXCEPTION 'The parent job does not exist.';
    END IF;
    IF NEW.level = 'work_order' AND parent_level <> 'job' THEN
      RAISE EXCEPTION 'A work order belongs to a job, not to a %.', parent_level;
    END IF;
    IF NEW.level = 'activity' AND parent_level <> 'work_order' THEN
      RAISE EXCEPTION 'An activity belongs to a work order, not to a %.', parent_level;
    END IF;
    -- And no cycles, which a two-level check cannot catch on a re-parent.
    walker := NEW.parent_id;
    WHILE walker IS NOT NULL AND depth < 20 LOOP
      IF walker = NEW.id THEN
        RAISE EXCEPTION 'That would make the job its own ancestor.';
      END IF;
      SELECT parent_id INTO walker FROM property.job WHERE id = walker;
      depth := depth + 1;
    END LOOP;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_job_hierarchy ON property.job;
CREATE TRIGGER trg_job_hierarchy BEFORE INSERT OR UPDATE OF parent_id, level ON property.job
  FOR EACH ROW EXECUTE FUNCTION property.job_hierarchy_is_sound();

/* ---------------------------------------------------------------------------
 * 5. THE BUDGET ON A JOB (F217, F218, F219).
 *
 * Separate from `property.gl_budget`, which is per account per year and cannot
 * express this: two jobs on one account have one budget between them there, and
 * that is the figure a works manager cannot use. A job budget is per job per
 * financial year, with the adopted figure kept beside the revised one on the
 * same terms 0096 set for the GL budget.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.job_budget (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id            uuid NOT NULL REFERENCES property.job(id) ON DELETE CASCADE,
  financial_year_id uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE CASCADE,
  amount            numeric NOT NULL DEFAULT 0,
  original_amount   numeric,
  notes             text,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_job_budget UNIQUE (job_id, financial_year_id)
);

/* ---------------------------------------------------------------------------
 * 6. THE JOB DIMENSION ON THE LEDGER, THE COMMITMENT AND THE PURCHASE ORDER.
 *
 * Three columns, and they are what make a job cost the same fact as a general
 * ledger cost rather than a second opinion about it.
 * ------------------------------------------------------------------------- */
ALTER TABLE property.gl_entry
  ADD COLUMN IF NOT EXISTS job_id uuid REFERENCES property.job(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_gl_entry_job ON property.gl_entry (job_id) WHERE job_id IS NOT NULL;

ALTER TABLE property.gl_commitment
  ADD COLUMN IF NOT EXISTS job_id uuid REFERENCES property.job(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_gl_commitment_job ON property.gl_commitment (job_id) WHERE job_id IS NOT NULL;

ALTER TABLE property.purchase_order_line
  ADD COLUMN IF NOT EXISTS job_id uuid REFERENCES property.job(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_po_line_job ON property.purchase_order_line (job_id) WHERE job_id IS NOT NULL;

ALTER TABLE property.purchase_requisition_line
  ADD COLUMN IF NOT EXISTS job_id uuid REFERENCES property.job(id) ON DELETE SET NULL;

/* ---------------------------------------------------------------------------
 * 7. PRIVATE WORKS RECOVERY (F203 to F207).
 *
 * One row per recovery raised against a private works job: what the costs were
 * when it was raised, the margin applied, and the debtor invoice it produced.
 * Kept as a row rather than computed on demand because the costs keep moving
 * after an invoice is sent, and an invoice has to be explainable from the figures
 * it was raised on rather than from today's.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.job_recovery (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id          uuid NOT NULL REFERENCES property.job(id) ON DELETE CASCADE,
  state           text NOT NULL DEFAULT 'draft',
  -- The cost types, aggregated at the moment of raising (F203).
  labour_cost     numeric NOT NULL DEFAULT 0,
  plant_cost      numeric NOT NULL DEFAULT 0,
  material_cost   numeric NOT NULL DEFAULT 0,
  other_cost      numeric NOT NULL DEFAULT 0,
  cost_total      numeric NOT NULL DEFAULT 0,
  margin_percent  numeric NOT NULL DEFAULT 0,
  markup_amount   numeric NOT NULL DEFAULT 0,
  recovery_total  numeric NOT NULL DEFAULT 0,
  -- Which costs were included, so a second recovery does not bill them again.
  costs_to_date   date,
  ar_invoice_id   uuid REFERENCES property.ar_invoice(id) ON DELETE SET NULL,
  notes           text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_recovery_state_chk CHECK (state IN ('draft','invoiced','cancelled')),
  /* AN INVOICED RECOVERY MUST NAME ITS INVOICE. The whole requirement (F206) is
     that cost and income can be reconciled, which is impossible if the link is
     optional in the state that is supposed to have it. */
  CONSTRAINT job_recovery_invoiced_chk CHECK (state <> 'invoiced' OR ar_invoice_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_job_recovery_job ON property.job_recovery (job_id, created_at DESC);

/* ---------------------------------------------------------------------------
 * 8. CONTRACT CLAIM SCHEDULES (F208 to F216).
 *
 * The NSW Road Maintenance Council Contract is the one every council in the
 * state has, so it is the shape this is built to: an annual schedule of roads and
 * activities with approved lump sums and unit rates, claimed periodically by
 * converting actual cost into units, with a CSV for the agency.
 *
 * It is NOT named after RMPC in the schema, deliberately. The same mechanism is
 * every other agency schedule a council claims against, and a table called
 * rmpc_claim would have to be renamed or worked around the first time one of
 * those arrived. `property.contract_schedule` says what it is.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.contract_schedule (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_number   text UNIQUE NOT NULL,
  name              text NOT NULL,
  agency            text,
  agreement_ref     text,
  financial_year_id uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE RESTRICT,
  /* F216: schedules from different years run concurrently. That is why the year
     is a column rather than the key, and why nothing here is unique per year. */
  state             text NOT NULL DEFAULT 'draft',
  total_budget      numeric NOT NULL DEFAULT 0,
  -- Where a claim's income posts, and who it is invoiced to.
  debtor_id         uuid REFERENCES property.ar_debtor(id) ON DELETE SET NULL,
  income_account_id uuid REFERENCES property.gl_account(id),
  notes             text,
  created_by        uuid,
  updated_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contract_schedule_state_chk CHECK (state IN ('draft','approved','closed'))
);
CREATE INDEX IF NOT EXISTS idx_contract_schedule_year ON property.contract_schedule (financial_year_id, state);

CREATE TABLE IF NOT EXISTS property.contract_schedule_activity (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id   uuid NOT NULL REFERENCES property.contract_schedule(id) ON DELETE CASCADE,
  seq           int NOT NULL DEFAULT 1,
  -- The road and the length of it this line covers.
  road_name     text,
  road_number   text,
  chainage_from numeric,
  chainage_to   numeric,
  activity_code_id uuid REFERENCES property.job_code(id),
  description   text NOT NULL,
  /* F211 against F212: a unit-rate line converts cost into units; a lump sum
     line is claimed as money and must not be divided by anything. */
  claim_basis   text NOT NULL DEFAULT 'unit_rate',
  unit          text,
  unit_rate     numeric,
  budget_amount numeric NOT NULL DEFAULT 0,
  -- The job the actual costs are being booked against.
  job_id        uuid REFERENCES property.job(id) ON DELETE SET NULL,
  notes         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT csa_basis_chk CHECK (claim_basis IN ('unit_rate','lump_sum')),
  /* A unit-rate line with no rate would divide by nothing and claim nothing, and
     it would look like a line that had simply not been worked on yet. */
  CONSTRAINT csa_rate_chk CHECK (claim_basis <> 'unit_rate' OR (unit_rate IS NOT NULL AND unit_rate > 0)),
  CONSTRAINT csa_chainage_chk CHECK (chainage_to IS NULL OR chainage_from IS NULL OR chainage_to >= chainage_from)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_csa_seq ON property.contract_schedule_activity (schedule_id, seq);
CREATE INDEX IF NOT EXISTS idx_csa_job ON property.contract_schedule_activity (job_id) WHERE job_id IS NOT NULL;

/* F210: a reallocation between activities, documented, and refused if it takes
 * the schedule's total above what was approved. Kept as a register rather than
 * applied silently to the two budgets, because "who moved the money and why" is
 * the question an agency asks at the end of the year. */
CREATE TABLE IF NOT EXISTS property.contract_reallocation (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id   uuid NOT NULL REFERENCES property.contract_schedule(id) ON DELETE CASCADE,
  from_activity_id uuid NOT NULL REFERENCES property.contract_schedule_activity(id) ON DELETE CASCADE,
  to_activity_id   uuid NOT NULL REFERENCES property.contract_schedule_activity(id) ON DELETE CASCADE,
  amount        numeric NOT NULL,
  reason        text NOT NULL,
  moved_by      uuid REFERENCES platform.app_user(id),
  moved_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contract_realloc_amount_chk CHECK (amount > 0),
  CONSTRAINT contract_realloc_distinct_chk CHECK (from_activity_id <> to_activity_id)
);
CREATE INDEX IF NOT EXISTS idx_contract_realloc_schedule ON property.contract_reallocation (schedule_id, moved_at DESC);

CREATE TABLE IF NOT EXISTS property.contract_claim (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_number  text UNIQUE NOT NULL,
  schedule_id   uuid NOT NULL REFERENCES property.contract_schedule(id) ON DELETE CASCADE,
  period_from   date NOT NULL,
  period_to     date NOT NULL,
  /* F213: a claim is DRAFT until somebody has looked at it against the tracking
     totals. A submitted claim is what went to the agency and is not edited. */
  state         text NOT NULL DEFAULT 'draft',
  total_claimed numeric NOT NULL DEFAULT 0,
  submitted_at  timestamptz,
  submitted_by  uuid REFERENCES platform.app_user(id),
  ar_invoice_id uuid REFERENCES property.ar_invoice(id) ON DELETE SET NULL,
  notes         text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contract_claim_state_chk CHECK (state IN ('draft','submitted','cancelled')),
  CONSTRAINT contract_claim_period_chk CHECK (period_to >= period_from)
);
CREATE INDEX IF NOT EXISTS idx_contract_claim_schedule ON property.contract_claim (schedule_id, period_to DESC);

CREATE TABLE IF NOT EXISTS property.contract_claim_line (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id      uuid NOT NULL REFERENCES property.contract_claim(id) ON DELETE CASCADE,
  activity_id   uuid NOT NULL REFERENCES property.contract_schedule_activity(id) ON DELETE CASCADE,
  -- What the ledger said the activity's job had cost in the period.
  actual_cost   numeric NOT NULL DEFAULT 0,
  /* F214: the manual adjustment, and the reason for it. A payroll run or a plant
     recovery that lands after the period closes is the ordinary case, not an
     exception, and a claim that could not be adjusted would be wrong every month
     in the same direction. */
  adjustment    numeric NOT NULL DEFAULT 0,
  adjustment_reason text,
  unit_rate     numeric,
  quantity      numeric,
  unit          text,
  amount        numeric NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_claim_line UNIQUE (claim_id, activity_id),
  /* An adjustment with nothing beside it is the one an auditor asks about. */
  CONSTRAINT ccl_adjustment_chk CHECK (adjustment = 0 OR (adjustment_reason IS NOT NULL AND btrim(adjustment_reason) <> ''))
);

/* ---------------------------------------------------------------------------
 * 9. SETTINGS. A singleton, like the rates and water ones.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.job_settings (
  id                      int PRIMARY KEY DEFAULT 1,
  /* F219: warn when a purchase order would take a job over its budget. A WARNING
     rather than a refusal by default, because a works manager committing the
     last of a budget on purpose is the normal end of a financial year. A council
     that wants it refused sets the second flag. */
  warn_over_job_budget    boolean NOT NULL DEFAULT true,
  block_over_job_budget   boolean NOT NULL DEFAULT false,
  -- F218: the two thresholds the red/amber/green flags use.
  amber_at_percent        numeric NOT NULL DEFAULT 80,
  red_at_percent          numeric NOT NULL DEFAULT 100,
  default_margin_percent  numeric NOT NULL DEFAULT 15,
  -- How long a job must be untouched before the cleanse offers to archive it.
  archive_after_months    int NOT NULL DEFAULT 24,
  updated_by              uuid REFERENCES platform.app_user(id),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_settings_singleton_chk CHECK (id = 1),
  CONSTRAINT job_settings_thresholds_chk CHECK (amber_at_percent > 0 AND red_at_percent >= amber_at_percent)
);
INSERT INTO property.job_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

/* ---------------------------------------------------------------------------
 * 10. TIMESTAMPS AND THE AUDIT TRAIL.
 *
 * Every table a person edits is audited, on the terms 0298 set for the finance
 * tables, and for the reason job costing exists at all: a job's cost is a figure
 * a council reports to an agency and invoices a customer from, so who changed a
 * budget, a margin, a unit rate or a claim has to have a name on it.
 *
 * `job_type_code` and `contract_reallocation` are NOT timestamped: the first is a
 * pure join row, and the second is one row per event that already happened and
 * carries its own `moved_at` and `moved_by`.
 * ------------------------------------------------------------------------- */
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['job_code','job_type','job','job_budget','job_recovery','contract_schedule',
                           'contract_schedule_activity','contract_claim','job_settings']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_' || t || '_ts') THEN
      EXECUTE format(
        'CREATE TRIGGER trg_%s_ts BEFORE INSERT OR UPDATE ON property.%I '
        || 'FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t, t);
    END IF;
  END LOOP;
END $$;

DROP TRIGGER IF EXISTS trg_audit_job_code ON property.job_code;
CREATE TRIGGER trg_audit_job_code AFTER INSERT OR UPDATE OR DELETE ON property.job_code
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_job_type ON property.job_type;
CREATE TRIGGER trg_audit_job_type AFTER INSERT OR UPDATE OR DELETE ON property.job_type
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
/* The join table is keyed by two foreign keys and has no `id`, so it is audited
 * through log_change_ex, which joins the key columns into the record id. That
 * variant exists for exactly this shape (see migration 0188); plain log_change
 * would write a NULL record_id and the insert would fail on the audit table's
 * own NOT NULL, which is how this was found. Worth auditing rather than
 * skipping: which codes a job type offers is a control over what a cost can be
 * filed against. */
DROP TRIGGER IF EXISTS trg_audit_job_type_code ON property.job_type_code;
CREATE TRIGGER trg_audit_job_type_code AFTER INSERT OR UPDATE OR DELETE ON property.job_type_code
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('job_type_id,job_code_id');
DROP TRIGGER IF EXISTS trg_audit_job ON property.job;
CREATE TRIGGER trg_audit_job AFTER INSERT OR UPDATE OR DELETE ON property.job
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_job_budget ON property.job_budget;
CREATE TRIGGER trg_audit_job_budget AFTER INSERT OR UPDATE OR DELETE ON property.job_budget
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_job_recovery ON property.job_recovery;
CREATE TRIGGER trg_audit_job_recovery AFTER INSERT OR UPDATE OR DELETE ON property.job_recovery
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contract_schedule ON property.contract_schedule;
CREATE TRIGGER trg_audit_contract_schedule AFTER INSERT OR UPDATE OR DELETE ON property.contract_schedule
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contract_schedule_activity ON property.contract_schedule_activity;
CREATE TRIGGER trg_audit_contract_schedule_activity AFTER INSERT OR UPDATE OR DELETE ON property.contract_schedule_activity
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contract_reallocation ON property.contract_reallocation;
CREATE TRIGGER trg_audit_contract_reallocation AFTER INSERT OR UPDATE OR DELETE ON property.contract_reallocation
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contract_claim ON property.contract_claim;
CREATE TRIGGER trg_audit_contract_claim AFTER INSERT OR UPDATE OR DELETE ON property.contract_claim
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_contract_claim_line ON property.contract_claim_line;
CREATE TRIGGER trg_audit_contract_claim_line AFTER INSERT OR UPDATE OR DELETE ON property.contract_claim_line
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_job_settings ON property.job_settings;
CREATE TRIGGER trg_audit_job_settings AFTER INSERT OR UPDATE OR DELETE ON property.job_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

COMMENT ON TABLE property.job IS
  'A cost object: a parent job, a work order under it, or an activity under that. One table with a '
  'level rather than three, because a transaction can be coded to any level and a council''s hierarchy '
  'is not always three deep. Actual cost is property.gl_entry.job_id summed over the subtree, so the '
  'job report and the financial statements cannot disagree.';
COMMENT ON COLUMN property.gl_entry.job_id IS
  'The job dimension on a ledger line, exactly as cost_centre_id is a dimension. This is what makes '
  '"what did this job cost" the general ledger''s own answer rather than a side ledger''s.';
COMMENT ON TABLE property.contract_schedule IS
  'An annual agency works schedule claimed against periodically, of which the NSW Road Maintenance '
  'Council Contract is the one every council has. Not named after it, because the same mechanism is '
  'every other agency schedule and a table called rmpc_claim would need renaming the first time one '
  'of those arrived.';
