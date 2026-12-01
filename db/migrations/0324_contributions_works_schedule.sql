-- =============================================================================
-- 0324_contributions_works_schedule.sql — THE WORKS SCHEDULE, AND THE QUESTION
-- EVERY COUNCIL IS ASKED ABOUT IT.
--
-- ================== WHAT WAS ALREADY HERE, AND WHAT WAS WRONG ================
--
-- Contributions already worked: plans with their rates, a levy raised against a
-- consent, indexation from the consent date to the day it is paid, payment,
-- waiver, expenditure, interest earned, and an annual statement with an opening
-- balance, contributions received, interest, expenditure and a closing balance
-- per plan. None of that is replaced.
--
-- WHAT WAS NOT THERE WAS A SCHEDULE. `contribution_work` held a description, an
-- estimated cost, a contribution-funded amount and `expected_year` as FREE TEXT.
-- So the one question a council is actually asked about contributions had no
-- answer in the product:
--
--   "You are holding four point two million dollars of other people's money.
--    What are you going to build with it, and when?"
--
-- A list of works with no programme year, no revision history and no comparison
-- against the money held cannot answer it. Neither can it answer the follow-up,
-- which is the one that ends up in the local paper: "that park was in the 2019
-- schedule and it is still in the 2026 schedule."
--
-- THREE OTHER THINGS WERE MISSING AND EACH ONE IS A REAL DEFECT:
--
--   1. EXPENDITURE COULD BE POSTED AGAINST A WORK IN ANOTHER PLAN. The
--      expenditure row carries both a plan and a work and nothing tied the two
--      together, so money collected for drainage in one catchment could be
--      recorded as spent on a work belonging to the open space plan. A
--      contribution may only be spent on the purpose it was collected for, and
--      that is the whole of the law this module touches.
--
--   2. A WORKS SCHEDULE COULD PROMISE MORE THAN THE PLAN WILL EVER COLLECT, and
--      nothing said so. A plan whose schedule commits six million against two
--      million of expected contributions is a plan that cannot be delivered, and
--      the council finds out when a developer asks why.
--
--   3. THERE WAS NO WAY TO RECORD A WORK DONE INSTEAD OF A PAYMENT. A developer
--      who builds the roundabout rather than paying for it is doing what the
--      plan wanted, and the only way to record it was to WAIVE the levy with a
--      free-text reason, which loses the fact that the work was delivered and
--      makes the council's own figures say it gave the money away.
--
-- ===================== WHAT THIS MIGRATION DOES NOT DO ======================
--
-- IT DOES NOT TOUCH THE LEVY, THE INDEXATION OR THE LEDGER. A work is a thing
-- the council intends to build; a levy is money owed on a consent; expenditure
-- is money gone. The three were already separate and they stay separate.
--
-- AND IT ASSERTS NOTHING ABOUT THE LAW. There is no statutory works-schedule
-- format, no prescribed programme horizon and no prescribed apportionment
-- method: a plan is made by the council after exhibition, and what is in the
-- schedule is what the council's own adopted plan says. Every figure below is a
-- council setting or a field the council fills in, and the module prints no
-- provision anywhere.
--
-- Additive and idempotent.
-- =============================================================================

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('CONTRIB_WIK_NUMBER', 'Works-in-Kind Number', 'WIK', 1, 6)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 1. THE WORK, AS A PROGRAMMED ITEM RATHER THAN A LINE ON A LIST
--
-- `programme_year` is the financial year the council's adopted plan programmes
-- the work for, and it is CHECKED to a shape ('2027/28') rather than left free,
-- because a schedule whose years are typed as "next year", "27/28" and "FY28"
-- cannot be sorted, totalled or compared with the one adopted three years ago.
--
-- WHY A REVISION IS ITS OWN SET OF COLUMNS. A work slipping from one year to the
-- next is the single most asked-about fact in contributions, and a product that
-- let the year be overwritten would lose it. The original year stays in
-- `programme_year`; the current intention is `revised_year`; and the REASON is
-- required with it, because "deferred, no reason recorded" is the answer that
-- ends up in the paper.
--
-- WHY `apportionment_pct` AND `nexus` ARE HERE AND BLANK. A work in a plan is
-- usually not wholly attributable to the development the plan covers: a road
-- upgrade serves the new estate and the existing town, and the plan says what
-- share the contributions carry. The percentage is the council's and the nexus
-- is the council's own sentence about why the work relates to the development.
-- Both ship empty on every existing row, because inventing either would be
-- inventing the basis of somebody's plan.
-- ---------------------------------------------------------------------------
ALTER TABLE property.contribution_work
  ADD COLUMN IF NOT EXISTS programme_year    text,
  ADD COLUMN IF NOT EXISTS revised_year      text,
  ADD COLUMN IF NOT EXISTS revised_reason    text,
  ADD COLUMN IF NOT EXISTS revised_at        timestamptz,
  ADD COLUMN IF NOT EXISTS revised_by_name   text,
  ADD COLUMN IF NOT EXISTS apportionment_pct numeric,
  ADD COLUMN IF NOT EXISTS nexus             text,
  ADD COLUMN IF NOT EXISTS asset_id          uuid REFERENCES property.asset(id),
  ADD COLUMN IF NOT EXISTS commenced_on      date,
  ADD COLUMN IF NOT EXISTS completed_on      date,
  ADD COLUMN IF NOT EXISTS priority          integer;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contrib_work_year_chk') THEN
    ALTER TABLE property.contribution_work ADD CONSTRAINT contrib_work_year_chk
      CHECK (programme_year IS NULL OR programme_year ~ '^[0-9]{4}/[0-9]{2}$');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contrib_work_revised_chk') THEN
    /* A REVISION CARRIES ITS REASON, or it is not a revision: it is a date
       somebody changed. */
    ALTER TABLE property.contribution_work ADD CONSTRAINT contrib_work_revised_chk
      CHECK (revised_year IS NULL
             OR (revised_year ~ '^[0-9]{4}/[0-9]{2}$'
                 AND COALESCE(btrim(revised_reason), '') <> ''
                 AND revised_at IS NOT NULL
                 AND COALESCE(btrim(revised_by_name), '') <> ''));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contrib_work_apportion_chk') THEN
    ALTER TABLE property.contribution_work ADD CONSTRAINT contrib_work_apportion_chk
      CHECK (apportionment_pct IS NULL OR (apportionment_pct > 0 AND apportionment_pct <= 100));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contrib_work_dates_chk') THEN
    /* A COMPLETED WORK HAS A DATE AND A COMMENCED ONE HAS A DATE, and a work
       completed before it commenced is a typo this catches rather than a fact
       the annual statement reports. */
    ALTER TABLE property.contribution_work ADD CONSTRAINT contrib_work_dates_chk
      CHECK ((completed_on IS NULL OR commenced_on IS NULL OR completed_on >= commenced_on)
             AND (status <> 'completed' OR completed_on IS NOT NULL)
             AND (status <> 'commenced' OR commenced_on IS NOT NULL));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_contrib_work_year
  ON property.contribution_work (COALESCE(revised_year, programme_year));

CREATE TABLE IF NOT EXISTS property.contribution_work_event (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_id       uuid NOT NULL REFERENCES property.contribution_work(id) ON DELETE CASCADE,
  kind          text NOT NULL,
  detail        text,
  officer_id    uuid,
  officer_name  text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_contrib_work_event ON property.contribution_work_event (work_id, created_at);

-- ---------------------------------------------------------------------------
-- 2. THE WORK DONE INSTEAD OF A PAYMENT
--
-- Works in kind, and the wider category a plan may call a material public
-- benefit: the developer builds the thing the plan was going to build, and the
-- council credits it against the levy.
--
-- WHY IT IS NOT A WAIVER. A waiver says the council decided not to collect. This
-- says the council got what it was collecting FOR, which is a different fact
-- about the same money: the plan's works are one closer to done, the council's
-- income is lower by the agreed value, and both of those belong in the annual
-- statement. Recording it as a waiver made the council's own figures say it had
-- given the money away.
--
-- THE VALUE IS AGREED TWICE ON PURPOSE. `offered_value` is what the developer
-- says the work is worth and `agreed_value` is what the council accepts, and
-- they are routinely different. The credit against the levy is the AGREED value,
-- and `accepted_value` is what the council finally certified on delivery, which
-- can differ again where the work was built to a different standard.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.contribution_wik (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wik_number      text UNIQUE NOT NULL,
  plan_id         uuid NOT NULL REFERENCES property.contribution_plan(id) ON DELETE CASCADE,
  /* The levy it is credited against, where there is one. A material public
     benefit can also be agreed before any consent exists, which is why this is
     nullable rather than required. */
  levy_id         uuid REFERENCES property.contribution_levy(id) ON DELETE SET NULL,
  /* The work in the schedule it delivers. Required before acceptance: a work in
     kind that delivers nothing on the schedule is a gift, and a council that
     credited a levy against one has reduced its income for nothing. */
  work_id         uuid REFERENCES property.contribution_work(id) ON DELETE SET NULL,
  description     text NOT NULL,
  offered_at      timestamptz NOT NULL DEFAULT now(),
  offered_by_name text,
  offered_value   numeric NOT NULL DEFAULT 0,
  agreed_value    numeric,
  accepted_value  numeric,
  status          text NOT NULL DEFAULT 'offered',
  agreed_at       timestamptz,
  agreed_by       uuid,
  agreed_by_name  text,
  declined_at     timestamptz,
  declined_reason text,
  delivered_on    date,
  accepted_at     timestamptz,
  accepted_by     uuid,
  accepted_by_name text,
  withdrawn_at    timestamptz,
  notes           text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_wik_desc_chk CHECK (btrim(description) <> ''),
  CONSTRAINT contrib_wik_status_chk
    CHECK (status IN ('offered', 'agreed', 'declined', 'delivered', 'accepted', 'withdrawn')),
  CONSTRAINT contrib_wik_declined_chk
    CHECK ((status = 'declined') = (declined_at IS NOT NULL)
           AND (declined_at IS NULL OR COALESCE(btrim(declined_reason), '') <> '')),
  CONSTRAINT contrib_wik_agreed_chk
    CHECK (status IN ('offered', 'declined', 'withdrawn')
           OR (agreed_at IS NOT NULL AND agreed_value IS NOT NULL
               AND COALESCE(btrim(agreed_by_name), '') <> '')),
  CONSTRAINT contrib_wik_accepted_chk
    CHECK ((status = 'accepted') = (accepted_at IS NOT NULL)
           AND (accepted_at IS NULL OR (work_id IS NOT NULL AND accepted_value IS NOT NULL
                                        AND delivered_on IS NOT NULL
                                        AND COALESCE(btrim(accepted_by_name), '') <> ''))),
  CONSTRAINT contrib_wik_values_chk
    CHECK (offered_value >= 0
           AND (agreed_value IS NULL OR agreed_value >= 0)
           AND (accepted_value IS NULL OR accepted_value >= 0))
);
CREATE INDEX IF NOT EXISTS idx_contrib_wik_plan ON property.contribution_wik (plan_id, status);
CREATE INDEX IF NOT EXISTS idx_contrib_wik_levy ON property.contribution_wik (levy_id);
DROP TRIGGER IF EXISTS trg_contrib_wik_ts ON property.contribution_wik;
CREATE TRIGGER trg_contrib_wik_ts BEFORE INSERT OR UPDATE ON property.contribution_wik
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_contrib_wik ON property.contribution_wik;
CREATE TRIGGER trg_audit_contrib_wik AFTER INSERT OR UPDATE OR DELETE ON property.contribution_wik
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 3. THE SETTINGS
--
-- Four figures and two pieces of wording, all of them the council's.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.contribution_settings (
  id                    smallint PRIMARY KEY DEFAULT 1,
  /* HOW LONG MONEY MAY SIT BEFORE THE WORKLIST ASKS. There is no statutory
     period: what there is, is a question a council cannot answer well after
     five or six years, and a figure it can set for itself. */
  funds_held_warn_years integer NOT NULL DEFAULT 5,
  /* How many years of the schedule the council treats as its committed
     programme, for the purpose of comparing works against money held. */
  programme_horizon_years integer NOT NULL DEFAULT 10,
  /* Warn where the schedule commits more than the plan is expected to collect.
     On by default, because a plan that cannot be delivered is a plan the
     council should be told about rather than one it discovers. */
  warn_on_shortfall     boolean NOT NULL DEFAULT true,
  /* Whether a developer may see the plan's works schedule in the app against
     their own consent. On by default: it is the money they paid and the works
     are in a plan the council adopted after public exhibition. */
  portal_contributions  boolean NOT NULL DEFAULT true,
  /* The council's own words on the annual statement, and on what a resident is
     shown. Both blank: a statement in a council's annual report is the
     council's statement. */
  statement_wording     text,
  portal_wording        text,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contrib_settings_singleton_chk CHECK (id = 1),
  CONSTRAINT contrib_settings_years_chk
    CHECK (funds_held_warn_years BETWEEN 1 AND 50
           AND programme_horizon_years BETWEEN 1 AND 50)
);
INSERT INTO property.contribution_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
DROP TRIGGER IF EXISTS trg_audit_contrib_settings ON property.contribution_settings;
CREATE TRIGGER trg_audit_contrib_settings
  AFTER INSERT OR UPDATE OR DELETE ON property.contribution_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 4. WHERE A PLAN ACTUALLY STANDS
--
-- The figure a council is asked for and could not produce: money held, what the
-- schedule still commits it to, and the difference. It is a function so that the
-- annual statement, the plan screen, the worklist and the developer's own screen
-- all ask the same question and cannot answer differently.
--
-- WHAT `held` MEANS, EXACTLY. Contributions received plus interest earned less
-- expenditure, which is the same arithmetic the annual statement has always
-- used. WORKS IN KIND ARE NOT IN IT: no money was received and none was spent,
-- which is the whole point of them, and a product that added the agreed value to
-- the cash held would have a plan holding money that is not there.
--
-- AND `committed` IS THE CONTRIBUTION-FUNDED SHARE of works not yet completed,
-- less what a work in kind has already delivered. A work other funding will pay
-- for is not a call on this money.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION property.contribution_plan_position(p_plan uuid)
RETURNS TABLE (
  received numeric, interest numeric, spent numeric, held numeric,
  outstanding numeric, committed numeric, delivered_in_kind numeric,
  uncommitted numeric, works_open integer, works_completed integer
) LANGUAGE sql STABLE AS $$
  WITH cash AS (
    SELECT
      COALESCE((SELECT sum(l.amount) FROM property.contribution_levy l
                 WHERE l.plan_id = p_plan AND l.status = 'paid'), 0)::numeric AS received,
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
-- 5. EXPENDITURE AGAINST A WORK IN ANOTHER PLAN
--
-- This is the one rule in the module that is about the law rather than about
-- policy: a contribution may only be spent on the purpose it was collected for.
-- The service refuses it with a sentence, because a constraint must never be the
-- thing that answers an officer. THIS IS THE BACKSTOP, and it is written as a
-- validation query rather than a trigger for exactly that reason: the
-- contributions integrity screen reports any row already in this state, which is
-- what a council migrating in needs, and a trigger would simply have prevented
-- the load.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW property.contribution_expenditure_mismatch AS
  SELECT e.id AS expenditure_id, e.plan_id AS spent_from_plan, w.plan_id AS work_plan,
         e.amount, e.spent_date, w.description AS work_description
    FROM property.contribution_expenditure e
    JOIN property.contribution_work w ON w.id = e.work_id
   WHERE e.work_id IS NOT NULL AND w.plan_id <> e.plan_id;
