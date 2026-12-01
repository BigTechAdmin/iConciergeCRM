-- =============================================================================
-- 0461_developer_contributions_complete.sql: THE REST OF A DEVELOPER
-- CONTRIBUTIONS SYSTEM (BTC-SPEC-DC-01, DC-01 to DC-16).
--
-- What was here already and is reused rather than rebuilt: contribution plans and
-- their rate schedules, levies raised on a consent and receipted to the ledger,
-- expenditure, the works schedule, works in kind, indexation, interest and the
-- annual statement (0082, 0098, 0106, 0324).
--
-- What this adds, in the order of the specification:
--
--   DC-01..04  planning agreements: the register, its parties, the applications,
--              land and plans each one touches, its obligations, the securities
--              held against it, and its status history.
--   DC-05      a forecast: scenarios, the officer's growth assumptions, and saved
--              forecasts so this year's actuals can be read against last year's.
--   DC-06      what is owed and how late: a levy now carries a due trigger, a due
--              date, the land it sits on, and any deferral or instalment plan.
--   DC-07..08  infrastructure projects as a record of their own, funded from one
--              or more sources by year, with spending split across those sources.
--   DC-09..12  TechnologyOne: the interface settings, what came in from it
--              (receipts, properties and parcels, applications, consent
--              conditions, certificates, ledger lines and balances), the levies
--              proposed from a consent, and the export batches sent back.
--   DC-14      compliance alerts and the one email each sends.
--   DC-15      the audit trigger on every contributions table.
--
-- Additive and idempotent. Nothing here removes or rewrites a released object
-- except contribution_plan_position, which is replaced (CREATE OR REPLACE) so the
-- figure every screen asks for also takes refunds off what was received.
-- =============================================================================

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('PLANNING_AGREEMENT_NUMBER', 'Planning Agreement Number', 'PA', 1, 5),
  ('CONTRIB_SECURITY_NUMBER',   'Contributions Security Number', 'SEC', 1, 5),
  ('INFRA_PROJECT_NUMBER',      'Infrastructure Project Number', 'IP', 1, 4),
  ('CONTRIB_LEVY_NUMBER',       'Contribution Levy Number', 'CL', 1, 6),
  ('CONTRIB_T1_EXPORT_NUMBER',  'TechnologyOne Export Batch', 'T1X', 1, 5)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 0. THE PLAN: a catchment, and the TechnologyOne accounts it reconciles to.
-- ---------------------------------------------------------------------------
ALTER TABLE property.contribution_plan
  ADD COLUMN IF NOT EXISTS catchment                text,
  ADD COLUMN IF NOT EXISTS reserve_account_code     text,
  ADD COLUMN IF NOT EXISTS expenditure_account_code text,
  ADD COLUMN IF NOT EXISTS expected_spend_years     integer;

-- ---------------------------------------------------------------------------
-- 1. INFRASTRUCTURE PROJECTS (DC-07)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.infrastructure_project (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                 text NOT NULL UNIQUE,
  t1_project_number    text,
  name                 text NOT NULL,
  asset_class          text,
  location             text,
  property_id          uuid REFERENCES property.property(id) ON DELETE SET NULL,
  estimated_cost       numeric(14,2) NOT NULL DEFAULT 0,
  estimate_date        date,
  indexation_basis     text NOT NULL DEFAULT 'cpi',
  planned_start        date,
  planned_completion   date,
  actual_start         date,
  actual_completion    date,
  status               text NOT NULL DEFAULT 'planned',
  responsible_officer_id uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  notes                text,
  created_by           uuid,
  updated_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT infra_project_name_chk CHECK (btrim(name) <> ''),
  CONSTRAINT infra_project_status_chk CHECK (status IN
    ('proposed', 'planned', 'design', 'construction', 'completed', 'deferred', 'cancelled')),
  CONSTRAINT infra_project_index_chk CHECK (indexation_basis IN ('none', 'cpi', 'ppi_roads', 'fixed_pct')),
  CONSTRAINT infra_project_cost_chk CHECK (estimated_cost >= 0),
  CONSTRAINT infra_project_dates_chk CHECK (
    (planned_start IS NULL OR planned_completion IS NULL OR planned_completion >= planned_start)
    AND (actual_start IS NULL OR actual_completion IS NULL OR actual_completion >= actual_start))
);

/* ONE PROJECT, SEVERAL SOURCES OF MONEY, BY YEAR. The source decides which other
   record the allocation points at: a s7.11 or s7.12 allocation names its plan, a
   planning agreement allocation names the agreement, a works in kind allocation
   names the work. A grant, general revenue or a loan names nothing in this module
   and carries its own reference. */
CREATE TABLE IF NOT EXISTS property.infrastructure_project_funding (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES property.infrastructure_project(id) ON DELETE CASCADE,
  source_type     text NOT NULL,
  plan_id         uuid REFERENCES property.contribution_plan(id),
  agreement_id    uuid,
  wik_id          uuid REFERENCES property.contribution_wik(id) ON DELETE SET NULL,
  source_reference text,
  financial_year  text NOT NULL,
  amount          numeric(14,2) NOT NULL DEFAULT 0,
  notes           text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT infra_funding_source_chk CHECK (source_type IN
    ('s7_11', 's7_12', 'planning_agreement', 'works_in_kind', 'grant', 'general_revenue', 'loan')),
  CONSTRAINT infra_funding_year_chk CHECK (financial_year ~ '^[0-9]{4}/[0-9]{2}$'),
  CONSTRAINT infra_funding_amount_chk CHECK (amount >= 0),
  CONSTRAINT infra_funding_link_chk CHECK (
    (source_type IN ('s7_11', 's7_12') AND plan_id IS NOT NULL)
    OR (source_type = 'planning_agreement' AND agreement_id IS NOT NULL)
    OR (source_type = 'works_in_kind')
    OR (source_type IN ('grant', 'general_revenue', 'loan')))
);
CREATE INDEX IF NOT EXISTS idx_infra_funding_project ON property.infrastructure_project_funding (project_id);
CREATE INDEX IF NOT EXISTS idx_infra_funding_plan ON property.infrastructure_project_funding (plan_id);

/* SPENDING ON A PROJECT, AND HOW IT WAS SPLIT. One spend is one invoice or one
   claim; its lines are the share of it each funding source carried. A line drawn
   from a plan is ALSO a contribution_expenditure row, so the plan's own figures
   (received less spent) move by exactly that amount and nothing else had to learn
   about projects to stay right. */
CREATE TABLE IF NOT EXISTS property.infrastructure_project_spend (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL REFERENCES property.infrastructure_project(id) ON DELETE CASCADE,
  spent_date    date NOT NULL DEFAULT current_date,
  description   text NOT NULL,
  reference     text,
  amount        numeric(14,2) NOT NULL,
  work_id       uuid REFERENCES property.contribution_work(id) ON DELETE SET NULL,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT infra_spend_amount_chk CHECK (amount > 0),
  CONSTRAINT infra_spend_desc_chk CHECK (btrim(description) <> '')
);
CREATE INDEX IF NOT EXISTS idx_infra_spend_project ON property.infrastructure_project_spend (project_id, spent_date);

CREATE TABLE IF NOT EXISTS property.infrastructure_project_spend_line (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  spend_id        uuid NOT NULL REFERENCES property.infrastructure_project_spend(id) ON DELETE CASCADE,
  source_type     text NOT NULL,
  plan_id         uuid REFERENCES property.contribution_plan(id),
  agreement_id    uuid,
  share_pct       numeric(9,4) NOT NULL,
  amount          numeric(14,2) NOT NULL,
  expenditure_id  uuid REFERENCES property.contribution_expenditure(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_infra_spend_line ON property.infrastructure_project_spend_line (spend_id);
CREATE INDEX IF NOT EXISTS idx_infra_spend_line_agreement ON property.infrastructure_project_spend_line (agreement_id);

ALTER TABLE property.contribution_work
  ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES property.infrastructure_project(id) ON DELETE SET NULL;
ALTER TABLE property.contribution_expenditure
  ADD COLUMN IF NOT EXISTS project_id   uuid REFERENCES property.infrastructure_project(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS t1_reference text,
  ADD COLUMN IF NOT EXISTS t1_export_id uuid;
CREATE INDEX IF NOT EXISTS idx_contrib_work_project ON property.contribution_work (project_id);
CREATE INDEX IF NOT EXISTS idx_contrib_exp_project ON property.contribution_expenditure (project_id);

-- ---------------------------------------------------------------------------
-- 2. PLANNING AGREEMENTS (DC-01)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.planning_agreement (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference           text NOT NULL UNIQUE,
  title               text NOT NULL,
  agreement_type      text NOT NULL DEFAULT 'vpa',
  status              text NOT NULL DEFAULT 'draft',
  exhibition_start    date,
  exhibition_end      date,
  resolution_date     date,
  resolution_ref      text,
  executed_date       date,
  registered_date     date,
  registration_dealing text,
  discharged_date     date,
  terminated_date     date,
  terminated_reason   text,
  total_value         numeric(14,2) NOT NULL DEFAULT 0,
  income_account_code text NOT NULL DEFAULT '4500',
  description         text,
  public_summary      text,
  notes               text,
  responsible_officer_id uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  created_by          uuid,
  updated_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pa_title_chk CHECK (btrim(title) <> ''),
  CONSTRAINT pa_type_chk CHECK (agreement_type IN ('vpa', 'works_agreement', 'land_dedication')),
  CONSTRAINT pa_status_chk CHECK (status IN ('draft', 'on_exhibition', 'executed', 'registered',
    'partly_delivered', 'delivered', 'discharged', 'terminated')),
  CONSTRAINT pa_value_chk CHECK (total_value >= 0),
  CONSTRAINT pa_exhibition_chk CHECK (exhibition_start IS NULL OR exhibition_end IS NULL OR exhibition_end >= exhibition_start),
  CONSTRAINT pa_terminated_chk CHECK (status <> 'terminated' OR (terminated_date IS NOT NULL AND COALESCE(btrim(terminated_reason), '') <> ''))
);
CREATE INDEX IF NOT EXISTS idx_pa_status ON property.planning_agreement (status);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'infra_funding_agreement_fk') THEN
    ALTER TABLE property.infrastructure_project_funding
      ADD CONSTRAINT infra_funding_agreement_fk FOREIGN KEY (agreement_id) REFERENCES property.planning_agreement(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'infra_spend_line_agreement_fk') THEN
    ALTER TABLE property.infrastructure_project_spend_line
      ADD CONSTRAINT infra_spend_line_agreement_fk FOREIGN KEY (agreement_id) REFERENCES property.planning_agreement(id);
  END IF;
END $$;

/* THE PARTIES. A developer is usually a company and sometimes a person; either
   way it can be linked to the customer register so the agreement is found from
   the customer. A public authority (Transport for NSW, Sydney Water) is named
   and not linked. */
CREATE TABLE IF NOT EXISTS property.planning_agreement_party (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agreement_id  uuid NOT NULL REFERENCES property.planning_agreement(id) ON DELETE CASCADE,
  role          text NOT NULL DEFAULT 'developer',
  customer_id   uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  party_name    text NOT NULL,
  abn           text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pa_party_role_chk CHECK (role IN ('developer', 'council', 'public_authority', 'landowner', 'other')),
  CONSTRAINT pa_party_name_chk CHECK (btrim(party_name) <> '')
);
CREATE INDEX IF NOT EXISTS idx_pa_party_agreement ON property.planning_agreement_party (agreement_id);
CREATE INDEX IF NOT EXISTS idx_pa_party_customer ON property.planning_agreement_party (customer_id);

CREATE TABLE IF NOT EXISTS property.planning_agreement_application (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agreement_id   uuid NOT NULL REFERENCES property.planning_agreement(id) ON DELETE CASCADE,
  application_id uuid NOT NULL REFERENCES property.da_application(id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agreement_id, application_id)
);
CREATE INDEX IF NOT EXISTS idx_pa_app_application ON property.planning_agreement_application (application_id);

CREATE TABLE IF NOT EXISTS property.planning_agreement_land (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agreement_id  uuid NOT NULL REFERENCES property.planning_agreement(id) ON DELETE CASCADE,
  property_id   uuid REFERENCES property.property(id) ON DELETE SET NULL,
  parcel_id     uuid REFERENCES property.parcel(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pa_land_some_chk CHECK (property_id IS NOT NULL OR parcel_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_pa_land_agreement ON property.planning_agreement_land (agreement_id);
CREATE INDEX IF NOT EXISTS idx_pa_land_property ON property.planning_agreement_land (property_id);
CREATE INDEX IF NOT EXISTS idx_pa_land_parcel ON property.planning_agreement_land (parcel_id);

/* WHAT AN AGREEMENT DOES TO A PLAN. A planning agreement can exclude the s7.11 or
   s7.12 contribution altogether, offset it by what the agreement delivers, or be
   in addition to it, and the levy screen has to know which. */
CREATE TABLE IF NOT EXISTS property.planning_agreement_plan (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agreement_id  uuid NOT NULL REFERENCES property.planning_agreement(id) ON DELETE CASCADE,
  plan_id       uuid NOT NULL REFERENCES property.contribution_plan(id) ON DELETE CASCADE,
  treatment     text NOT NULL DEFAULT 'additional',
  notes         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pa_plan_treatment_chk CHECK (treatment IN ('excluded', 'offset', 'additional')),
  UNIQUE (agreement_id, plan_id)
);

CREATE TABLE IF NOT EXISTS property.planning_agreement_event (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agreement_id  uuid NOT NULL REFERENCES property.planning_agreement(id) ON DELETE CASCADE,
  from_status   text,
  to_status     text NOT NULL,
  event_date    date NOT NULL,
  detail        text,
  officer_id    uuid,
  officer_name  text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pa_event_agreement ON property.planning_agreement_event (agreement_id, created_at);

-- ---------------------------------------------------------------------------
-- 3. OBLIGATIONS (DC-02)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.planning_agreement_obligation (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agreement_id      uuid NOT NULL REFERENCES property.planning_agreement(id) ON DELETE CASCADE,
  seq               integer NOT NULL DEFAULT 1,
  reference         text NOT NULL,
  obligation_type   text NOT NULL,
  description       text NOT NULL,
  value             numeric(14,2) NOT NULL DEFAULT 0,
  indexation_basis  text NOT NULL DEFAULT 'none',
  index_base_date   date,
  trigger_type      text NOT NULL DEFAULT 'by_date',
  trigger_detail    text,
  trigger_lots      integer,
  due_date          date,
  expected_date     date,
  status            text NOT NULL DEFAULT 'not_triggered',
  triggered_date    date,
  plan_id           uuid REFERENCES property.contribution_plan(id) ON DELETE SET NULL,
  project_id        uuid REFERENCES property.infrastructure_project(id) ON DELETE SET NULL,
  parcel_id         uuid REFERENCES property.parcel(id) ON DELETE SET NULL,
  application_id    uuid REFERENCES property.da_application(id) ON DELETE SET NULL,
  -- money
  pay_reference     text UNIQUE,
  received_amount   numeric(14,2) NOT NULL DEFAULT 0,
  received_date     date,
  index_factor      numeric,
  journal_id        uuid REFERENCES property.gl_journal(id),
  t1_receipt_number text,
  t1_reference      text,
  t1_export_id      uuid,
  -- land and works
  delivered_date    date,
  inspected_date    date,
  inspection_notes  text,
  accepted_date     date,
  accepted_value    numeric(14,2),
  accepted_by_name  text,
  handover_date     date,
  waived_reason     text,
  responsible_officer_id uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  created_by        uuid,
  updated_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pa_obl_type_chk CHECK (obligation_type IN ('monetary', 'land', 'works', 'other')),
  CONSTRAINT pa_obl_desc_chk CHECK (btrim(description) <> ''),
  CONSTRAINT pa_obl_value_chk CHECK (value >= 0 AND received_amount >= 0 AND (accepted_value IS NULL OR accepted_value >= 0)),
  CONSTRAINT pa_obl_index_chk CHECK (indexation_basis IN ('none', 'cpi', 'fixed_pct')),
  CONSTRAINT pa_obl_trigger_chk CHECK (trigger_type IN ('construction_certificate', 'occupation_certificate',
    'subdivision_certificate', 'by_date', 'lots_released', 'on_execution', 'other')),
  CONSTRAINT pa_obl_status_chk CHECK (status IN ('not_triggered', 'due', 'overdue', 'delivered', 'accepted', 'paid', 'waived')),
  CONSTRAINT pa_obl_waived_chk CHECK (status <> 'waived' OR COALESCE(btrim(waived_reason), '') <> ''),
  CONSTRAINT pa_obl_accepted_chk CHECK (status <> 'accepted'
    OR (accepted_date IS NOT NULL AND accepted_value IS NOT NULL AND COALESCE(btrim(accepted_by_name), '') <> '')),
  CONSTRAINT pa_obl_paid_chk CHECK (status <> 'paid' OR (obligation_type = 'monetary' AND received_date IS NOT NULL)),
  UNIQUE (agreement_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_pa_obl_agreement ON property.planning_agreement_obligation (agreement_id);
CREATE INDEX IF NOT EXISTS idx_pa_obl_due ON property.planning_agreement_obligation (due_date) WHERE status IN ('not_triggered', 'due', 'overdue');

-- ---------------------------------------------------------------------------
-- 4. SECURITIES (DC-03)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.contribution_security (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  security_number   text NOT NULL UNIQUE,
  security_type     text NOT NULL DEFAULT 'bank_guarantee',
  issuer            text,
  issuer_reference  text,
  original_amount   numeric(14,2) NOT NULL,
  held_amount       numeric(14,2) NOT NULL,
  received_date     date NOT NULL DEFAULT current_date,
  expiry_date       date,
  held_location     text,
  status            text NOT NULL DEFAULT 'held',
  agreement_id      uuid REFERENCES property.planning_agreement(id) ON DELETE SET NULL,
  obligation_id     uuid REFERENCES property.planning_agreement_obligation(id) ON DELETE SET NULL,
  wik_id            uuid REFERENCES property.contribution_wik(id) ON DELETE SET NULL,
  purpose           text,
  notes             text,
  responsible_officer_id uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  created_by        uuid,
  updated_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_sec_type_chk CHECK (security_type IN ('bank_guarantee', 'bond', 'insurance_bond', 'cash')),
  CONSTRAINT contrib_sec_status_chk CHECK (status IN ('held', 'called', 'partly_released', 'released')),
  CONSTRAINT contrib_sec_amount_chk CHECK (original_amount > 0 AND held_amount >= 0 AND held_amount <= original_amount),
  CONSTRAINT contrib_sec_released_chk CHECK (status <> 'released' OR held_amount = 0),
  CONSTRAINT contrib_sec_link_chk CHECK (agreement_id IS NOT NULL OR wik_id IS NOT NULL OR obligation_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_contrib_sec_expiry ON property.contribution_security (expiry_date) WHERE status IN ('held', 'partly_released');

CREATE TABLE IF NOT EXISTS property.contribution_security_event (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  security_id    uuid NOT NULL REFERENCES property.contribution_security(id) ON DELETE CASCADE,
  kind           text NOT NULL,
  amount         numeric(14,2) NOT NULL DEFAULT 0,
  event_date     date NOT NULL DEFAULT current_date,
  held_after     numeric(14,2) NOT NULL,
  approver_id    uuid,
  approver_name  text,
  reason         text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_sec_event_kind_chk CHECK (kind IN ('lodged', 'partial_release', 'release', 'call', 'expiry_extended')),
  CONSTRAINT contrib_sec_event_amount_chk CHECK (amount >= 0)
);
CREATE INDEX IF NOT EXISTS idx_contrib_sec_event ON property.contribution_security_event (security_id, created_at);

-- ---------------------------------------------------------------------------
-- 5. THE LEVY: its number, the land it sits on, when it falls due (DC-06, DC-10)
-- ---------------------------------------------------------------------------
ALTER TABLE property.contribution_levy
  ADD COLUMN IF NOT EXISTS levy_number       text,
  ADD COLUMN IF NOT EXISTS pay_reference     text,
  ADD COLUMN IF NOT EXISTS property_id       uuid REFERENCES property.property(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS parcel_id         uuid REFERENCES property.parcel(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS project_id        uuid REFERENCES property.infrastructure_project(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS agreement_id      uuid REFERENCES property.planning_agreement(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS due_trigger       text NOT NULL DEFAULT 'construction_certificate',
  ADD COLUMN IF NOT EXISTS due_date          date,
  ADD COLUMN IF NOT EXISTS condition_id      uuid REFERENCES property.da_condition(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS t1_receipt_number text,
  ADD COLUMN IF NOT EXISTS t1_reference      text,
  ADD COLUMN IF NOT EXISTS t1_export_id      uuid;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contrib_levy_trigger_chk') THEN
    ALTER TABLE property.contribution_levy ADD CONSTRAINT contrib_levy_trigger_chk CHECK (due_trigger IN
      ('construction_certificate', 'occupation_certificate', 'subdivision_certificate', 'by_date', 'on_consent'));
  END IF;
END $$;

/* Every levy gets a number and a payment reference, the existing ones included,
   in the order they were raised. The reference is what a developer quotes at the
   TechnologyOne cashier or on a BPAY payment, and it is what an imported receipt
   is matched on. */
DO $$
DECLARE r record; n text;
BEGIN
  FOR r IN SELECT id FROM property.contribution_levy WHERE levy_number IS NULL ORDER BY created_at, id LOOP
    n := meta.next_sequence_value('CONTRIB_LEVY_NUMBER');
    UPDATE property.contribution_levy SET levy_number = n, pay_reference = COALESCE(pay_reference, n) WHERE id = r.id;
  END LOOP;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS uq_contrib_levy_number ON property.contribution_levy (levy_number) WHERE levy_number IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_contrib_levy_payref ON property.contribution_levy (pay_reference) WHERE pay_reference IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_contrib_levy_parcel ON property.contribution_levy (parcel_id);
CREATE INDEX IF NOT EXISTS idx_contrib_levy_property ON property.contribution_levy (property_id);
CREATE INDEX IF NOT EXISTS idx_contrib_levy_due ON property.contribution_levy (due_date) WHERE status = 'outstanding';

UPDATE property.contribution_levy l SET property_id = a.property_id
  FROM property.da_application a
 WHERE a.id = l.application_id AND l.property_id IS NULL AND a.property_id IS NOT NULL;

/* A DEFERRAL OR AN INSTALMENT PLAN, agreed by the council. One live arrangement
   per levy. The instalments are computed from the count, the first date and the
   interval, so there is no second table to keep in step with the first. */
CREATE TABLE IF NOT EXISTS property.contribution_levy_arrangement (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  levy_id          uuid NOT NULL REFERENCES property.contribution_levy(id) ON DELETE CASCADE,
  kind             text NOT NULL,
  deferred_until   date,
  instalments      integer,
  first_due        date,
  interval_months  integer,
  approved_by_name text NOT NULL,
  approved_on      date NOT NULL DEFAULT current_date,
  reason           text,
  is_active        boolean NOT NULL DEFAULT true,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_arr_kind_chk CHECK (kind IN ('deferred', 'instalments')),
  CONSTRAINT contrib_arr_shape_chk CHECK (
    (kind = 'deferred' AND deferred_until IS NOT NULL)
    OR (kind = 'instalments' AND instalments BETWEEN 2 AND 60 AND first_due IS NOT NULL AND interval_months BETWEEN 1 AND 12))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_contrib_arr_live ON property.contribution_levy_arrangement (levy_id) WHERE is_active;

/* A REFUND of money received, on a levy or on a planning agreement obligation. */
CREATE TABLE IF NOT EXISTS property.contribution_refund (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  levy_id        uuid REFERENCES property.contribution_levy(id) ON DELETE SET NULL,
  obligation_id  uuid REFERENCES property.planning_agreement_obligation(id) ON DELETE SET NULL,
  plan_id        uuid REFERENCES property.contribution_plan(id),
  amount         numeric(14,2) NOT NULL,
  refund_date    date NOT NULL DEFAULT current_date,
  reason         text NOT NULL,
  journal_id     uuid REFERENCES property.gl_journal(id),
  t1_reference   text,
  t1_export_id   uuid,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_refund_amount_chk CHECK (amount > 0),
  CONSTRAINT contrib_refund_reason_chk CHECK (btrim(reason) <> ''),
  CONSTRAINT contrib_refund_link_chk CHECK (levy_id IS NOT NULL OR obligation_id IS NOT NULL)
);

ALTER TABLE property.contribution_interest
  ADD COLUMN IF NOT EXISTS t1_reference text,
  ADD COLUMN IF NOT EXISTS t1_export_id uuid;

-- ---------------------------------------------------------------------------
-- 6. LAND THAT WAS SUBDIVIDED (DC-10). A contribution follows the land.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.contribution_parcel_lineage (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_parcel_id uuid NOT NULL REFERENCES property.parcel(id) ON DELETE CASCADE,
  child_parcel_id  uuid NOT NULL REFERENCES property.parcel(id) ON DELETE CASCADE,
  registered_on    date,
  plan_number      text,
  source           text NOT NULL DEFAULT 'manual',
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_lineage_self_chk CHECK (parent_parcel_id <> child_parcel_id),
  CONSTRAINT contrib_lineage_source_chk CHECK (source IN ('manual', 't1')),
  UNIQUE (parent_parcel_id, child_parcel_id)
);
CREATE INDEX IF NOT EXISTS idx_contrib_lineage_child ON property.contribution_parcel_lineage (child_parcel_id);

/* The parcels a parcel came from, nearest first, bounded at eight generations so
   a loop typed in by mistake stops rather than spins. */
CREATE OR REPLACE FUNCTION property.contribution_parcel_ancestry(p_parcel uuid)
RETURNS TABLE (parcel_id uuid, depth integer) LANGUAGE sql STABLE AS $$
  WITH RECURSIVE up(parcel_id, depth) AS (
    SELECT p_parcel, 0
    UNION
    SELECT l.parent_parcel_id, up.depth + 1
      FROM property.contribution_parcel_lineage l JOIN up ON l.child_parcel_id = up.parcel_id
     WHERE up.depth < 8
  )
  SELECT parcel_id, min(depth)::integer FROM up GROUP BY parcel_id
$$;

-- ---------------------------------------------------------------------------
-- 7. FORECASTING (DC-05)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.contribution_forecast_scenario (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL UNIQUE,
  kind          text NOT NULL DEFAULT 'base',
  index_pct     numeric(6,3) NOT NULL DEFAULT 3.0,
  notes         text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_scen_kind_chk CHECK (kind IN ('base', 'low', 'high', 'custom')),
  CONSTRAINT contrib_scen_index_chk CHECK (index_pct BETWEEN -10 AND 25)
);

CREATE TABLE IF NOT EXISTS property.contribution_growth_assumption (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario_id     uuid NOT NULL REFERENCES property.contribution_forecast_scenario(id) ON DELETE CASCADE,
  plan_id         uuid NOT NULL REFERENCES property.contribution_plan(id) ON DELETE CASCADE,
  financial_year  text NOT NULL,
  dwellings       numeric(10,2) NOT NULL DEFAULT 0,
  lots            numeric(10,2) NOT NULL DEFAULT 0,
  notes           text,
  created_by      uuid,
  updated_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_growth_year_chk CHECK (financial_year ~ '^[0-9]{4}/[0-9]{2}$'),
  CONSTRAINT contrib_growth_qty_chk CHECK (dwellings >= 0 AND lots >= 0),
  UNIQUE (scenario_id, plan_id, financial_year)
);

/* A FORECAST AS IT STOOD ON THE DAY IT WAS SAVED. Next year's actual receipts are
   read against this, not against a forecast recomputed with hindsight. */
CREATE TABLE IF NOT EXISTS property.contribution_forecast_snapshot (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario_id    uuid REFERENCES property.contribution_forecast_scenario(id) ON DELETE SET NULL,
  scenario_name  text NOT NULL,
  label          text NOT NULL,
  saved_on       date NOT NULL DEFAULT current_date,
  lines          jsonb NOT NULL DEFAULT '[]'::jsonb,
  saved_by       uuid,
  saved_by_name  text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 8. TECHNOLOGYONE (DC-09 to DC-12)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.contribution_t1_settings (
  id                     smallint PRIMARY KEY DEFAULT 1,
  interface_style        text NOT NULL DEFAULT 'file',
  api_base_url           text,
  /* THE CREDENTIAL IS NOT HERE. It is the NAME of an environment variable on the
     server, so the token never sits in the database, a backup or an export. */
  api_token_env          text NOT NULL DEFAULT 'T1_API_TOKEN',
  cash_account_code      text NOT NULL DEFAULT '1100',
  interest_account_code  text NOT NULL DEFAULT '4510',
  expenditure_debit_account text NOT NULL DEFAULT '5900',
  receipt_match_tolerance numeric(10,2) NOT NULL DEFAULT 0,
  trigger_due_days       integer NOT NULL DEFAULT 0,
  notes                  text,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_t1_singleton_chk CHECK (id = 1),
  CONSTRAINT contrib_t1_style_chk CHECK (interface_style IN ('file', 'api', 'both')),
  CONSTRAINT contrib_t1_tol_chk CHECK (receipt_match_tolerance >= 0 AND receipt_match_tolerance <= 100),
  CONSTRAINT contrib_t1_days_chk CHECK (trigger_due_days BETWEEN 0 AND 365)
);
INSERT INTO property.contribution_t1_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.contribution_t1_import (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feed          text NOT NULL,
  channel       text NOT NULL DEFAULT 'file',
  file_name     text,
  sha256        text,
  rows_read     integer NOT NULL DEFAULT 0,
  rows_applied  integer NOT NULL DEFAULT 0,
  rows_skipped  integer NOT NULL DEFAULT 0,
  problems      jsonb NOT NULL DEFAULT '[]'::jsonb,
  run_by        uuid,
  run_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_t1_feed_chk CHECK (feed IN ('receipts', 'properties', 'applications', 'conditions', 'events', 'ledger', 'balances')),
  CONSTRAINT contrib_t1_channel_chk CHECK (channel IN ('file', 'api'))
);

/* A RECEIPT TAKEN IN TECHNOLOGYONE, at the cashier or by BPAY. Matched to a levy
   or an obligation by the payment reference the developer quoted. */
CREATE TABLE IF NOT EXISTS property.contribution_t1_receipt (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id        uuid REFERENCES property.contribution_t1_import(id) ON DELETE SET NULL,
  receipt_number   text NOT NULL UNIQUE,
  receipt_date     date NOT NULL,
  amount           numeric(14,2) NOT NULL,
  pay_reference    text,
  channel          text,
  status           text NOT NULL DEFAULT 'unmatched',
  levy_id          uuid REFERENCES property.contribution_levy(id) ON DELETE SET NULL,
  obligation_id    uuid REFERENCES property.planning_agreement_obligation(id) ON DELETE SET NULL,
  note             text,
  matched_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_t1_rcpt_status_chk CHECK (status IN ('matched', 'unmatched', 'exception', 'ignored'))
);

/* THE TECHNOLOGYONE COPY OF A PROPERTY AND ITS PARCEL. Keyed on the council's own
   property key, and linked to the property and parcel registers here. Ownership
   is carried as TechnologyOne's own owner key and nothing else: the owners
   themselves are already on the property register, and a second copy of a name
   would be a second thing for a privacy request to find. */
CREATE TABLE IF NOT EXISTS property.contribution_t1_property (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  t1_property_key   text NOT NULL,
  t1_parcel_key     text NOT NULL,
  address           text,
  lot               text,
  section           text,
  plan_label        text,
  parent_parcel_key text,
  owner_key         text,
  status            text NOT NULL DEFAULT 'active',
  property_id       uuid REFERENCES property.property(id) ON DELETE SET NULL,
  parcel_id         uuid REFERENCES property.parcel(id) ON DELETE SET NULL,
  import_id         uuid REFERENCES property.contribution_t1_import(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (t1_parcel_key)
);
CREATE INDEX IF NOT EXISTS idx_contrib_t1_prop_key ON property.contribution_t1_property (t1_property_key);

/* A LEVY PROPOSED FROM A CONSENT CONDITION. An officer accepts it (and the levy
   is raised from the plan rate) or rejects it with a reason. Nothing is levied
   without that review. */
CREATE TABLE IF NOT EXISTS property.contribution_levy_proposal (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id  uuid NOT NULL REFERENCES property.da_application(id) ON DELETE CASCADE,
  condition_id    uuid REFERENCES property.da_condition(id) ON DELETE SET NULL,
  plan_id         uuid NOT NULL REFERENCES property.contribution_plan(id),
  rate_id         uuid REFERENCES property.contribution_rate(id),
  quantity        numeric(12,2) NOT NULL DEFAULT 1,
  base_amount     numeric(14,2) NOT NULL DEFAULT 0,
  indexed_amount  numeric(14,2) NOT NULL DEFAULT 0,
  index_factor    numeric,
  source          text NOT NULL DEFAULT 't1',
  status          text NOT NULL DEFAULT 'proposed',
  levy_id         uuid REFERENCES property.contribution_levy(id) ON DELETE SET NULL,
  reviewed_by     uuid,
  reviewed_by_name text,
  reviewed_at     timestamptz,
  reject_reason   text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_prop_status_chk CHECK (status IN ('proposed', 'accepted', 'rejected')),
  CONSTRAINT contrib_prop_reject_chk CHECK (status <> 'rejected' OR COALESCE(btrim(reject_reason), '') <> ''),
  UNIQUE (application_id, condition_id, rate_id)
);

/* A CERTIFICATE ISSUED ON A CONSENT: construction, occupation or subdivision.
   Imported from TechnologyOne or recorded by hand, and the thing that sets when
   a levy (and an obligation triggered by it) falls due. */
CREATE TABLE IF NOT EXISTS property.contribution_trigger_event (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id     uuid NOT NULL REFERENCES property.da_application(id) ON DELETE CASCADE,
  event_type         text NOT NULL,
  event_date         date NOT NULL,
  certificate_number text,
  source             text NOT NULL DEFAULT 'manual',
  import_id          uuid REFERENCES property.contribution_t1_import(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_trig_type_chk CHECK (event_type IN ('construction_certificate', 'occupation_certificate', 'subdivision_certificate')),
  CONSTRAINT contrib_trig_source_chk CHECK (source IN ('manual', 't1')),
  UNIQUE (application_id, event_type, certificate_number)
);

/* WHICH CONSENT CONDITION WORDING MEANS WHICH PLAN RATE, for conditions that come
   across without a plan and rate code on them. */
CREATE TABLE IF NOT EXISTS property.contribution_condition_rule (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_text     text NOT NULL,
  rate_id        uuid NOT NULL REFERENCES property.contribution_rate(id) ON DELETE CASCADE,
  quantity_from  text NOT NULL DEFAULT 'dwellings',
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_cond_rule_text_chk CHECK (length(btrim(match_text)) >= 3),
  CONSTRAINT contrib_cond_rule_qty_chk CHECK (quantity_from IN ('dwellings', 'lots', 'one'))
);

CREATE TABLE IF NOT EXISTS property.contribution_t1_ledger_line (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id       uuid REFERENCES property.contribution_t1_import(id) ON DELETE SET NULL,
  account_code    text NOT NULL,
  txn_date        date NOT NULL,
  amount          numeric(14,2) NOT NULL,
  reference       text,
  t1_journal      text NOT NULL,
  description     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (t1_journal, account_code, reference, amount)
);
CREATE INDEX IF NOT EXISTS idx_contrib_t1_ledger ON property.contribution_t1_ledger_line (account_code, txn_date);

CREATE TABLE IF NOT EXISTS property.contribution_t1_balance (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id     uuid REFERENCES property.contribution_t1_import(id) ON DELETE SET NULL,
  account_code  text NOT NULL,
  as_at         date NOT NULL,
  balance       numeric(14,2) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_code, as_at)
);

CREATE TABLE IF NOT EXISTS property.contribution_t1_export (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_number  text NOT NULL UNIQUE,
  date_from     date NOT NULL,
  date_to       date NOT NULL,
  lines         integer NOT NULL DEFAULT 0,
  total         numeric(14,2) NOT NULL DEFAULT 0,
  sha256        text,
  channel       text NOT NULL DEFAULT 'file',
  run_by        uuid,
  run_at        timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 9. COMPLIANCE ALERTS (DC-14)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.contribution_alert_setting (
  alert_key        text PRIMARY KEY,
  is_enabled       boolean NOT NULL DEFAULT true,
  lead_days        integer NOT NULL DEFAULT 30,
  send_email       boolean NOT NULL DEFAULT false,
  default_officer_id uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  updated_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_alert_lead_chk CHECK (lead_days BETWEEN 0 AND 365)
);
INSERT INTO property.contribution_alert_setting (alert_key, lead_days) VALUES
  ('obligation_due', 90), ('security_expiring', 60), ('funds_held', 0),
  ('works_behind', 0), ('levy_overdue', 0), ('statement_due', 60)
ON CONFLICT (alert_key) DO NOTHING;

/* ONE EMAIL PER ALERT, PER RECORD, PER DUE DATE. The unique key is what stops a
   daily sweep sending the same officer the same reminder every day. A row that
   was withheld (email switched off for the council) is tried again; a row that
   was sent is never sent again. */
CREATE TABLE IF NOT EXISTS property.contribution_alert_sent (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_key     text NOT NULL,
  record_id     text NOT NULL,
  due_key       text NOT NULL,
  officer_id    uuid,
  email         text,
  status        text NOT NULL,
  reason        text,
  attempts      integer NOT NULL DEFAULT 1,
  first_at      timestamptz NOT NULL DEFAULT now(),
  last_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_alert_sent_status_chk CHECK (status IN ('sent', 'withheld', 'failed', 'no_email')),
  UNIQUE (alert_key, record_id, due_key)
);

-- ---------------------------------------------------------------------------
-- 10. SETTINGS the new screens read
-- ---------------------------------------------------------------------------
ALTER TABLE property.contribution_settings
  ADD COLUMN IF NOT EXISTS expected_payment_lag_months integer NOT NULL DEFAULT 12,
  ADD COLUMN IF NOT EXISTS proposal_lag_months integer NOT NULL DEFAULT 18,
  ADD COLUMN IF NOT EXISTS statement_due_mmdd text NOT NULL DEFAULT '11-30',
  ADD COLUMN IF NOT EXISTS demo_loaded_at timestamptz;

-- ---------------------------------------------------------------------------
-- 11. WHAT IS HELD: received less refunds, plus interest, less spent.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION property.contribution_plan_position(p_plan uuid)
RETURNS TABLE (
  received numeric, interest numeric, spent numeric, held numeric,
  outstanding numeric, committed numeric, delivered_in_kind numeric,
  uncommitted numeric, works_open integer, works_completed integer
) LANGUAGE sql STABLE AS $$
  WITH cash AS (
    SELECT
      (COALESCE((SELECT sum(l.amount) FROM property.contribution_levy l
                 WHERE l.plan_id = p_plan AND l.status = 'paid'), 0)
       - COALESCE((SELECT sum(r.amount) FROM property.contribution_refund r
                 WHERE r.plan_id = p_plan), 0))::numeric AS received,
      COALESCE((SELECT sum(i.amount) FROM property.contribution_interest i
                 WHERE i.plan_id = p_plan), 0)::numeric AS interest,
      COALESCE((SELECT sum(e.amount) FROM property.contribution_expenditure e
                 WHERE e.plan_id = p_plan), 0)::numeric AS spent,
      COALESCE((SELECT sum(l.amount) FROM property.contribution_levy l
                 WHERE l.plan_id = p_plan AND l.status = 'outstanding'), 0)::numeric AS outstanding
  ), works AS (
    SELECT
      COALESCE(sum(w.contribution_funded) FILTER (
        WHERE w.status NOT IN ('completed', 'abandoned')), 0)::numeric AS committed,
      count(*) FILTER (WHERE w.status NOT IN ('completed', 'abandoned'))::integer AS works_open,
      count(*) FILTER (WHERE w.status = 'completed')::integer AS works_completed
      FROM property.contribution_work w WHERE w.plan_id = p_plan
  ), kind AS (
    SELECT COALESCE(sum(k.accepted_value), 0)::numeric AS delivered_in_kind
      FROM property.contribution_wik k
     WHERE k.plan_id = p_plan AND k.status = 'accepted'
  )
  SELECT cash.received, cash.interest, cash.spent,
         (cash.received + cash.interest - cash.spent)::numeric AS held,
         cash.outstanding,
         works.committed, kind.delivered_in_kind,
         ((cash.received + cash.interest - cash.spent) - works.committed)::numeric AS uncommitted,
         works.works_open, works.works_completed
    FROM cash, works, kind
$$;

-- ---------------------------------------------------------------------------
-- 12. TIMESTAMPS AND THE AUDIT TRAIL ON EVERY CONTRIBUTIONS TABLE (DC-15)
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'infrastructure_project', 'infrastructure_project_funding', 'infrastructure_project_spend',
    'infrastructure_project_spend_line', 'planning_agreement', 'planning_agreement_party',
    'planning_agreement_plan', 'planning_agreement_obligation', 'contribution_security',
    'contribution_levy_arrangement', 'contribution_refund', 'contribution_forecast_scenario',
    'contribution_growth_assumption', 'contribution_t1_receipt', 'contribution_t1_property',
    'contribution_levy_proposal', 'contribution_condition_rule'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY[
    -- the tables that were here and had no trail
    'contribution_plan', 'contribution_rate', 'contribution_levy', 'contribution_expenditure',
    'contribution_work', 'contribution_interest', 'contribution_index', 'contribution_work_event',
    -- and every new one
    'infrastructure_project', 'infrastructure_project_funding', 'infrastructure_project_spend',
    'infrastructure_project_spend_line', 'planning_agreement', 'planning_agreement_party',
    'planning_agreement_application', 'planning_agreement_land', 'planning_agreement_plan',
    'planning_agreement_event', 'planning_agreement_obligation', 'contribution_security',
    'contribution_security_event', 'contribution_levy_arrangement', 'contribution_refund',
    'contribution_parcel_lineage', 'contribution_forecast_scenario', 'contribution_growth_assumption',
    'contribution_forecast_snapshot', 'contribution_t1_settings', 'contribution_t1_import',
    'contribution_t1_receipt', 'contribution_t1_property', 'contribution_levy_proposal',
    'contribution_trigger_event', 'contribution_condition_rule', 'contribution_t1_ledger_line',
    'contribution_t1_balance', 'contribution_t1_export', 'contribution_alert_setting',
    'contribution_alert_sent'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 13. THE RECORDS CLASSIFICATION PLACEHOLDERS for the two new files (DC-04)
--
-- One row each, on the terms every other register has: no disposal class is
-- shipped, because a sentence that arrives in a migration is a sentence nobody
-- made. The note is what a records officer reads on the mapping screen.
-- ---------------------------------------------------------------------------
INSERT INTO platform.record_class_map (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
SELECT 'planning_agreement', NULL, 'Planning agreement', NULL, 'council', 'Planning agreement {ref}',
  'Placeholder, and the disposal class is deliberately empty like every other register. '
  || 'This register is THE PLANNING AGREEMENT FILE: the executed agreement, the explanatory note, the exhibition '
  || 'material and submissions, the council resolution, the registration on title and the discharge. '
  || 'An executed agreement is a legal instrument that binds the land and the parties, often for many years, and '
  || 'the council must keep it available for public inspection, so map it to the class your council uses for '
  || 'agreements and contracts under its retention and disposal authority, and check the authority''s rule for '
  || 'agreements registered on title before choosing a shorter one.'
WHERE NOT EXISTS (SELECT 1 FROM platform.record_class_map WHERE register_code = 'planning_agreement' AND document_type IS NULL);

INSERT INTO platform.record_class_map (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
SELECT 'contribution_security', NULL, 'Contributions security', NULL, 'confidential', 'Security {ref}',
  'Placeholder, and the disposal class is deliberately empty like every other register. '
  || 'This register is A SECURITY HELD BY THE COUNCIL: the bank guarantee or bond itself, its amendments, and the '
  || 'release or call letters. The original guarantee is a document of value and is usually held in a safe; what '
  || 'is filed here is its copy and the correspondence about it. Security marking is confidential because a '
  || 'guarantee carries a bank''s and a developer''s commercial details.'
WHERE NOT EXISTS (SELECT 1 FROM platform.record_class_map WHERE register_code = 'contribution_security' AND document_type IS NULL);

-- ---------------------------------------------------------------------------
-- 14. THE STANDARD REPORTS AS PUBLISHED LISTS (DC-16)
--
-- One published list per report, over the curated sources in
-- apps/api/src/contributions/dc-lists.ts, so each report can be opened and
-- adjusted in the Query Builder and sent by Scheduled Reports. A council that
-- has already made a list with one of these keys keeps its own.
-- ---------------------------------------------------------------------------
DO $$
DECLARE v_q uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM meta.query WHERE key = 'dc_received') THEN
    INSERT INTO meta.query (key, name, source_code, description) VALUES ('dc_received', 'Contributions received by plan and period', 'dc_received', 'Developer contributions standard report.') RETURNING id INTO v_q;
    INSERT INTO meta.query_version (query_id, version, state, published_at, notes, definition)
      VALUES (v_q, 1, 'published', now(), 'Shipped with the developer contributions reports', $json${"source": "dc_received", "columns": ["plan", "levy", "application", "description", "paid", "levied", "received", "t1_receipt"], "filters": [{"field": "status", "op": "eq", "value": "paid"}], "sort": [{"field": "paid", "dir": "desc"}], "limit": 1000}$json$::jsonb);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM meta.query WHERE key = 'dc_outstanding_by_development') THEN
    INSERT INTO meta.query (key, name, source_code, description) VALUES ('dc_outstanding_by_development', 'Outstanding contributions by development', 'dc_outstanding_by_development', 'Developer contributions standard report.') RETURNING id INTO v_q;
    INSERT INTO meta.query_version (query_id, version, state, published_at, notes, definition)
      VALUES (v_q, 1, 'published', now(), 'Shipped with the developer contributions reports', $json${"source": "dc_outstanding_by_development", "columns": ["application", "developer", "property", "plan", "levy", "due", "days_past_due", "outstanding"], "filters": [{"field": "status", "op": "eq", "value": "outstanding"}], "sort": [{"field": "application", "dir": "asc"}], "limit": 1000}$json$::jsonb);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM meta.query WHERE key = 'dc_restricted_balances') THEN
    INSERT INTO meta.query (key, name, source_code, description) VALUES ('dc_restricted_balances', 'Restricted balances by plan', 'dc_restricted_balances', 'Developer contributions standard report.') RETURNING id INTO v_q;
    INSERT INTO meta.query_version (query_id, version, state, published_at, notes, definition)
      VALUES (v_q, 1, 'published', now(), 'Shipped with the developer contributions reports', $json${"source": "dc_restricted_balances", "columns": ["plan", "name", "catchment", "received", "interest", "spent", "held", "committed", "outstanding"], "filters": [], "sort": [{"field": "plan", "dir": "asc"}], "limit": 1000}$json$::jsonb);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM meta.query WHERE key = 'dc_expenditure_by_project') THEN
    INSERT INTO meta.query (key, name, source_code, description) VALUES ('dc_expenditure_by_project', 'Expenditure by infrastructure project', 'dc_expenditure_by_project', 'Developer contributions standard report.') RETURNING id INTO v_q;
    INSERT INTO meta.query_version (query_id, version, state, published_at, notes, definition)
      VALUES (v_q, 1, 'published', now(), 'Shipped with the developer contributions reports', $json${"source": "dc_expenditure_by_project", "columns": ["project", "project_name", "t1_project", "plan", "spent_on", "description", "reference", "amount"], "filters": [], "sort": [{"field": "spent_on", "dir": "desc"}], "limit": 1000}$json$::jsonb);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM meta.query WHERE key = 'dc_works_delivery') THEN
    INSERT INTO meta.query (key, name, source_code, description) VALUES ('dc_works_delivery', 'Works schedule and delivery status', 'dc_works_delivery', 'Developer contributions standard report.') RETURNING id INTO v_q;
    INSERT INTO meta.query_version (query_id, version, state, published_at, notes, definition)
      VALUES (v_q, 1, 'published', now(), 'Shipped with the developer contributions reports', $json${"source": "dc_works_delivery", "columns": ["plan", "ref", "work", "project", "programmed", "current_year", "status", "contribution_funded"], "filters": [], "sort": [{"field": "current_year", "dir": "asc"}], "limit": 1000}$json$::jsonb);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM meta.query WHERE key = 'dc_obligations') THEN
    INSERT INTO meta.query (key, name, source_code, description) VALUES ('dc_obligations', 'Planning agreement obligations', 'dc_obligations', 'Developer contributions standard report.') RETURNING id INTO v_q;
    INSERT INTO meta.query_version (query_id, version, state, published_at, notes, definition)
      VALUES (v_q, 1, 'published', now(), 'Shipped with the developer contributions reports', $json${"source": "dc_obligations", "columns": ["agreement", "obligation", "type", "description", "trigger", "due", "status", "value", "received", "accepted"], "filters": [], "sort": [{"field": "due", "dir": "asc"}], "limit": 1000}$json$::jsonb);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM meta.query WHERE key = 'dc_securities') THEN
    INSERT INTO meta.query (key, name, source_code, description) VALUES ('dc_securities', 'Securities held', 'dc_securities', 'Developer contributions standard report.') RETURNING id INTO v_q;
    INSERT INTO meta.query_version (query_id, version, state, published_at, notes, definition)
      VALUES (v_q, 1, 'published', now(), 'Shipped with the developer contributions reports', $json${"source": "dc_securities", "columns": ["security", "type", "issuer", "agreement", "expires", "status", "original", "held", "location"], "filters": [{"field": "held", "op": "gt", "value": 0}], "sort": [{"field": "expires", "dir": "asc"}], "limit": 1000}$json$::jsonb);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM meta.query WHERE key = 'dc_forecast_vs_actual') THEN
    INSERT INTO meta.query (key, name, source_code, description) VALUES ('dc_forecast_vs_actual', 'Contributions forecast against actual', 'dc_forecast_vs_actual', 'Developer contributions standard report.') RETURNING id INTO v_q;
    INSERT INTO meta.query_version (query_id, version, state, published_at, notes, definition)
      VALUES (v_q, 1, 'published', now(), 'Shipped with the developer contributions reports', $json${"source": "dc_forecast_vs_actual", "columns": ["forecast_saved", "forecast_label", "plan", "year", "forecast", "actual"], "filters": [{"field": "source", "op": "eq", "value": "total"}], "sort": [{"field": "year", "dir": "asc"}], "limit": 1000}$json$::jsonb);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM meta.query WHERE key = 'dc_reconciliation') THEN
    INSERT INTO meta.query (key, name, source_code, description) VALUES ('dc_reconciliation', 'Contributions reconciliation with TechnologyOne', 'dc_reconciliation', 'Developer contributions standard report.') RETURNING id INTO v_q;
    INSERT INTO meta.query_version (query_id, version, state, published_at, notes, definition)
      VALUES (v_q, 1, 'published', now(), 'Shipped with the developer contributions reports', $json${"source": "dc_reconciliation", "columns": ["plan", "month", "account", "register", "technologyone"], "filters": [], "sort": [{"field": "month", "dir": "desc"}], "limit": 1000}$json$::jsonb);
  END IF;
END $$;
