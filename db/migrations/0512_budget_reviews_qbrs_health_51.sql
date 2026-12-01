-- =============================================================================
-- 0512  Build 51 (Changes v14)
--
--   1. BUDGET SETTINGS. Which parts of the four-part account number the budget
--      screens budget at (Cost Centre, Natural Account, Project, Sub Project),
--      and the council's approval chain for a budget review.
--   2. BUDGET REVIEW ROUNDS. A quarterly (or monthly, or annual) review of an
--      adopted budget: the variations asked for in it, each cost centre's
--      submission up the configured chain (the directorate head approves
--      last, by default), the Responsible Accounting Officer's statement and
--      the council's resolution.
--   3. THE QUARTERLY BUDGET REVIEW STATEMENT (OLG format). Each income and
--      expense account carries the statement line it is reported on (defaulted
--      from its nature); each project carries its capital category and the
--      way it is funded.
--   4. SYSTEM HEALTH. An administrator can acknowledge a failing check and
--      dismiss dead-lettered background jobs, so the page is clean at go-live.
--   5. BACKUPS. A backup record can be removed from the list (kept, marked
--      removed, never deleted).
--
-- Nothing is dropped or deleted.
-- =============================================================================

/* ---- 1. budget settings --------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.budget_setting (
  id               boolean PRIMARY KEY DEFAULT true CHECK (id),
  use_cost_centre  boolean NOT NULL DEFAULT true,
  use_account      boolean NOT NULL DEFAULT true,
  use_project      boolean NOT NULL DEFAULT true,
  use_sub_project  boolean NOT NULL DEFAULT true,
  allow_nominee    boolean NOT NULL DEFAULT true,
  rao_name         text,
  rao_title        text NOT NULL DEFAULT 'Responsible Accounting Officer',
  updated_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.budget_setting (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.budget_approval_step (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sort_order   integer NOT NULL DEFAULT 0,
  rule         text NOT NULL CHECK (rule IN ('unit_manager','next_up','directorate_head','executive','position','person')),
  position_id  uuid REFERENCES property.position(id) ON DELETE SET NULL,
  employee_id  uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  label        text,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid
);
/* The default chain: the manager of the cost centre's unit, then the head of
   its directorate, who approves last. A council changes it in Budget Settings. */
INSERT INTO property.budget_approval_step (sort_order, rule, label)
SELECT x.o, x.r, x.l FROM (VALUES (1, 'unit_manager', 'Manager of the cost centre''s unit'), (2, 'directorate_head', 'Head of the directorate (final approval)')) AS x(o, r, l)
 WHERE NOT EXISTS (SELECT 1 FROM property.budget_approval_step);

/* The head of the directorate (or division) a unit sits in: the manager of the
   nearest unit above it, or itself, whose kind is directorate; the executive
   when there is no directorate on the way up. */
CREATE OR REPLACE FUNCTION property.budget_directorate_head(p_unit uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE up AS (
    SELECT id, parent_id, kind, manager_position_id, 0 AS depth FROM property.org_unit WHERE id = p_unit
    UNION ALL
    SELECT o.id, o.parent_id, o.kind, o.manager_position_id, up.depth + 1 FROM property.org_unit o JOIN up ON o.id = up.parent_id WHERE up.depth < 20
  )
  SELECT manager_position_id FROM up
   WHERE manager_position_id IS NOT NULL AND kind IN ('directorate','executive')
   ORDER BY (kind = 'directorate') DESC, depth LIMIT 1
$$;
CREATE OR REPLACE FUNCTION property.budget_executive_head(p_unit uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE up AS (
    SELECT id, parent_id, kind, manager_position_id, 0 AS depth FROM property.org_unit WHERE id = p_unit
    UNION ALL
    SELECT o.id, o.parent_id, o.kind, o.manager_position_id, up.depth + 1 FROM property.org_unit o JOIN up ON o.id = up.parent_id WHERE up.depth < 20
  )
  SELECT manager_position_id FROM up WHERE manager_position_id IS NOT NULL ORDER BY (kind = 'executive') DESC, depth DESC LIMIT 1
$$;

/* ---- 2. review rounds ----------------------------------------------------- */
CREATE SEQUENCE IF NOT EXISTS meta.seq_budget_review;
CREATE TABLE IF NOT EXISTS property.budget_review_round (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference          text NOT NULL UNIQUE,
  version_id         uuid NOT NULL REFERENCES property.budget_version(id) ON DELETE CASCADE,
  review_kind        text NOT NULL CHECK (review_kind IN ('monthly','quarterly','annual')),
  quarter            integer CHECK (quarter BETWEEN 1 AND 4),
  period_no          integer CHECK (period_no BETWEEN 1 AND 13),
  name               text NOT NULL,
  opens_on           date,
  closes_on          date,
  status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','reported','resolved')),
  rao_position       text CHECK (rao_position IN ('satisfactory','unsatisfactory')),
  rao_statement      text,
  rao_recommendations text,
  rao_signed_by      text,
  rao_signed_at      date,
  resolution_ref     text,
  resolution_date    date,
  notes              text,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS budget_review_round_q_uq ON property.budget_review_round (version_id, review_kind, COALESCE(quarter, 0), COALESCE(period_no, 0));

ALTER TABLE property.budget_variation ADD COLUMN IF NOT EXISTS review_round_id uuid REFERENCES property.budget_review_round(id) ON DELETE SET NULL;
ALTER TABLE property.budget_variation ADD COLUMN IF NOT EXISTS comment text;
CREATE INDEX IF NOT EXISTS budget_variation_round_idx ON property.budget_variation (review_round_id);

CREATE TABLE IF NOT EXISTS property.budget_review_submission (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id        uuid NOT NULL REFERENCES property.budget_review_round(id) ON DELETE CASCADE,
  cost_centre_id  uuid NOT NULL REFERENCES property.gl_cost_centre(id),
  status          text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','approved','declined','withdrawn')),
  current_step    integer NOT NULL DEFAULT 1,
  step_count      integer NOT NULL DEFAULT 1,
  nominee_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  comment         text,
  submitted_by    uuid,
  submitted_at    timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz,
  UNIQUE (round_id, cost_centre_id)
);
CREATE TABLE IF NOT EXISTS property.budget_review_step (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id   uuid NOT NULL REFERENCES property.budget_review_submission(id) ON DELETE CASCADE,
  step_no         integer NOT NULL,
  rule            text NOT NULL,
  label           text,
  position_id     uuid REFERENCES property.position(id) ON DELETE SET NULL,
  approval_id     uuid REFERENCES property.approval_request(id) ON DELETE SET NULL,
  status          text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','pending','approved','declined','skipped')),
  decided_by      uuid,
  decided_at      timestamptz,
  UNIQUE (submission_id, step_no)
);

INSERT INTO property.approval_kind (code, label, is_system, route_rule, due_days, escalate_after_days, allow_nominate)
VALUES ('budget_review', 'Budget review', true, 'manager', 5, 10, true)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE property.held_change DROP CONSTRAINT IF EXISTS held_change_kind_chk;
ALTER TABLE property.held_change ADD CONSTRAINT held_change_kind_chk
  CHECK (kind IN ('payroll_change','position_change','supplier_bank','write_off','capitalisation','budget_variation','budget_review_step'));

/* ---- 3. the quarterly budget review statement ------------------------------ */
ALTER TABLE property.gl_account ADD COLUMN IF NOT EXISTS qbrs_line text;
ALTER TABLE property.gl_account DROP CONSTRAINT IF EXISTS gl_account_qbrs_line_chk;
ALTER TABLE property.gl_account ADD CONSTRAINT gl_account_qbrs_line_chk CHECK (qbrs_line IS NULL OR qbrs_line IN (
  'rates_annual_charges','user_charges_fees','other_revenue','grants_operating','grants_capital','interest_investment','other_income','net_gain_disposal',
  'employee_benefits','materials_services','borrowing_costs','other_expenses','depreciation','net_loss_disposal','not_reported'));

ALTER TABLE property.gl_project ADD COLUMN IF NOT EXISTS capital_category text;
ALTER TABLE property.gl_project DROP CONSTRAINT IF EXISTS gl_project_capital_category_chk;
ALTER TABLE property.gl_project ADD CONSTRAINT gl_project_capital_category_chk CHECK (capital_category IS NULL OR capital_category IN ('wip','new','renewal','other'));
ALTER TABLE property.gl_project ADD COLUMN IF NOT EXISTS funding_source text;
ALTER TABLE property.gl_project DROP CONSTRAINT IF EXISTS gl_project_funding_source_chk;
ALTER TABLE property.gl_project ADD CONSTRAINT gl_project_funding_source_chk CHECK (funding_source IS NULL OR funding_source IN
  ('rates_untied','grants_contributions','reserves_external','reserves_internal','new_loans','asset_sales','other'));
ALTER TABLE property.gl_project ADD COLUMN IF NOT EXISTS status_comment text;

/* ---- 4. system health ----------------------------------------------------- */
CREATE TABLE IF NOT EXISTS platform.ops_check_ack (
  check_key        text PRIMARY KEY,
  acknowledged_by  uuid,
  acknowledged_at  timestamptz NOT NULL DEFAULT now(),
  note             text NOT NULL,
  expires_at       timestamptz
);
ALTER TABLE platform.job ADD COLUMN IF NOT EXISTS dismissed_at timestamptz;
ALTER TABLE platform.job ADD COLUMN IF NOT EXISTS dismissed_by uuid;
ALTER TABLE platform.job ADD COLUMN IF NOT EXISTS dismissed_note text;
CREATE INDEX IF NOT EXISTS idx_job_failed_open ON platform.job (finished_at) WHERE status = 'failed' AND dismissed_at IS NULL;

/* ---- 5. backups ----------------------------------------------------------- */
ALTER TABLE platform.backup_run ADD COLUMN IF NOT EXISTS removed_at timestamptz;
ALTER TABLE platform.backup_run ADD COLUMN IF NOT EXISTS removed_by uuid;
ALTER TABLE platform.backup_run ADD COLUMN IF NOT EXISTS removed_note text;
