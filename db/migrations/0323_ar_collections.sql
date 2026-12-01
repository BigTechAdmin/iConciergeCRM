-- =============================================================================
-- 0323_ar_collections.sql — SUNDRY-DEBTOR COLLECTIONS: the ladder a council
-- adopts, the arrangement a debtor asks for, and the two things that stop the
-- clock.
--
-- ================== WHAT WAS ALREADY HERE, AND WHAT WAS WRONG ================
--
-- 0105 gave this product a dunning run: it scans overdue invoices, works out a
-- stage from the oldest overdue days, writes an action per debtor and emails a
-- notice with a PDF attached. All of that stands and none of it is replaced.
--
-- THREE THINGS WERE WRITTEN INTO THE PRODUCT THAT BELONG TO THE COUNCIL, and
-- the third is the one that sends a letter somebody will complain about.
--
--   1. THE LADDER ITSELF. One day, thirty days, sixty days; four stage names;
--      the words "First notice" and "Final notice". A council's debt recovery
--      policy is adopted by resolution and they are not the same: one council
--      chases at seven days and one at twenty-one, one has two steps and one
--      has five, one adds an administration fee at the second step, one refers
--      to a collection agency and one to the Local Court. A ladder in the code
--      is a ladder nobody adopted.
--
--   2. A DEBTOR PAYING BY ARRANGEMENT WAS CHASED ANYWAY. This is the defect
--      worth the whole migration. Somebody rings the council, agrees to pay
--      fifty dollars a fortnight, pays it, and the overdue balance is still
--      overdue, so the next run sends them a final notice. The council then
--      receives the complaint, apologises, and the officer who agreed the
--      arrangement has no way to show the system was told. An arrangement is
--      part of the ledger, not a note in somebody's diary.
--
--   3. AN INVOICE UNDER QUERY KEPT AGEING. A debtor who writes "I was never at
--      that hall on the 14th" has not refused to pay; they have asked a
--      question. The invoice carried on ageing through the stages while the
--      council worked out the answer, and the demand went out anyway.
--
-- And one quieter thing: a council does not chase a dollar twenty, because the
-- stamp costs more than the debt. There was no floor.
--
-- ===================== WHAT THIS MIGRATION DOES NOT DO ======================
--
-- IT DOES NOT TOUCH THE GENERAL LEDGER, and neither did 0105. Collections is a
-- workflow over invoices that have already been raised and posted: an
-- arrangement does not re-date a debt, a query does not reverse one, and a
-- stage does not write a journal. The two places money moves are a receipt and
-- a credit note, and both of those are where they already were. An
-- administration fee at a stage is raised through Fees & Charges like every
-- other charge in this product, so it posts where fees post and is visible on
-- the fee register rather than invented here.
--
-- IT ASSERTS NO FIGURE AND NO PERIOD. Every day count and every amount below
-- is a council setting with a default the council is expected to change, and
-- the screens say so. There is no statutory period in sundry debt recovery: the
-- terms are the council's own terms of trade and the escalation is its own
-- adopted policy. What the law constrains is what a council may do at the END
-- of the ladder, and that end is a referral recorded here and carried out
-- somewhere else.
--
-- Additive and idempotent.
-- =============================================================================

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('AR_ARRANGEMENT_NUMBER', 'Payment Arrangement Number', 'ARR', 1, 6),
  ('AR_QUERY_NUMBER', 'Invoice Query Number', 'AQ', 1, 6)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 1. THE LADDER THE COUNCIL ADOPTED
--
-- One row per step, in order, each with the day it starts at and what happens
-- there. `from_days` is days past the due date of the OLDEST overdue invoice,
-- which is the figure every published council policy is written in terms of.
--
-- WHY `is_referral` IS A FLAG AND NOT A STAGE NAME. The last step of a policy
-- is "we stop writing and hand it to somebody else", and what that somebody
-- else is differs: a mercantile agent, the council's solicitors, the Local
-- Court, a statement of claim. The product cannot know, so the flag says THIS
-- IS THE END OF THE LADDER and the council's own words say what happens there.
-- A referral step sends nothing: see the note on ar_dunning_settings.
--
-- WHY A FEE IS A FEE ID AND NOT AN AMOUNT. An administration fee at the second
-- step is a charge in the council's adopted fees and charges, with a GL account
-- behind it and a figure that changes every July. A number typed here would be
-- a second copy of it that did not.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.ar_dunning_stage (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           text UNIQUE NOT NULL,
  name           text NOT NULL,
  from_days      integer NOT NULL,
  /* Below this the step does not apply, however old the debt is. A council that
     chases a hundred dollars at thirty days and a thousand at fourteen says so
     here rather than in a spreadsheet. NULL means the settings floor alone. */
  min_amount     numeric,
  applies_fee    boolean NOT NULL DEFAULT false,
  fee_id         uuid REFERENCES property.fee(id),
  adds_interest  boolean NOT NULL DEFAULT false,
  is_referral    boolean NOT NULL DEFAULT false,
  /* How long this step is given before the ladder moves on. Reported on the
     screen beside from_days, because the two together are the policy and a
     council reading only one of them cannot check it against the resolution. */
  allow_days     integer,
  /* The council's own words. Blank on purpose: the wording of a demand for
     money is the thing a council most wants to write itself, and a product that
     shipped a form of words would have a council demanding money in sentences
     nobody there approved. */
  wording        text,
  is_active      boolean NOT NULL DEFAULT true,
  seq            integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ar_stage_name_chk CHECK (btrim(name) <> ''),
  CONSTRAINT ar_stage_days_chk CHECK (from_days BETWEEN 0 AND 3650),
  CONSTRAINT ar_stage_allow_chk CHECK (allow_days IS NULL OR allow_days BETWEEN 1 AND 365),
  CONSTRAINT ar_stage_amount_chk CHECK (min_amount IS NULL OR min_amount >= 0),
  /* A step that charges needs to say WHICH fee. "Applies a fee" with no fee
     behind it is a step that cannot do what it says, and the officer finds that
     out in the middle of a run of four hundred. */
  CONSTRAINT ar_stage_fee_chk CHECK (applies_fee = false OR fee_id IS NOT NULL),
  /* The end of the ladder neither charges nor adds interest: it hands the debt
     to somebody else, and what they charge is their business. */
  CONSTRAINT ar_stage_referral_chk
    CHECK (is_referral = false OR (applies_fee = false AND adds_interest = false))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_stage_days
  ON property.ar_dunning_stage (from_days) WHERE is_active;
DROP TRIGGER IF EXISTS trg_ar_stage_ts ON property.ar_dunning_stage;
CREATE TRIGGER trg_ar_stage_ts BEFORE INSERT OR UPDATE ON property.ar_dunning_stage
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_ar_stage ON property.ar_dunning_stage;
CREATE TRIGGER trg_audit_ar_stage AFTER INSERT OR UPDATE OR DELETE ON property.ar_dunning_stage
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 2. THE ARRANGEMENT
--
-- Somebody agreed to pay by instalments. The council's side of that is: stop
-- chasing them while they keep to it, and start again the moment they do not.
--
-- WHY `next_due_on` IS STORED RATHER THAN COMPUTED. The arrangement is checked
-- on every dunning run and on every screen that lists debtors, and a date
-- derived from "first due plus N periods, less the payments received" is a
-- calculation that has to agree with itself in four places. It is stored, it is
-- moved forward by the service when a payment lands, and `ar_arrangement_event`
-- records every time it moved and why.
--
-- WHY `total_at_start` IS KEPT. It is what the debtor agreed to pay off, and it
-- is not the balance: a debtor who is sent a new invoice halfway through an
-- arrangement has a bigger balance and has not broken anything. The run reads
-- the arrangement to decide whether to chase, and a council that treated every
-- new invoice as a breach would break every arrangement it ever made.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.ar_arrangement (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  arrangement_number text UNIQUE NOT NULL,
  debtor_id          uuid NOT NULL REFERENCES property.ar_debtor(id) ON DELETE CASCADE,
  requested_at       timestamptz NOT NULL DEFAULT now(),
  /* Where it came from, because an arrangement asked for in the app and one
     agreed over the counter are the same instrument and a council's figures
     about how its debtors reach it are worth having. */
  source             text NOT NULL DEFAULT 'counter',
  instalment_amount  numeric NOT NULL,
  frequency          text NOT NULL DEFAULT 'fortnightly',
  first_due_on       date NOT NULL,
  next_due_on        date,
  total_at_start     numeric NOT NULL DEFAULT 0,
  paid_since_start   numeric NOT NULL DEFAULT 0,
  status             text NOT NULL DEFAULT 'proposed',
  approved_at        timestamptz,
  approved_by        uuid,
  approved_by_name   text,
  declined_at        timestamptz,
  declined_reason    text,
  completed_at       timestamptz,
  broken_at          timestamptz,
  broken_reason      text,
  cancelled_at       timestamptz,
  cancelled_reason   text,
  /* What the debtor said when they asked. Their words, kept, because the
     officer deciding it is deciding on them and because the next officer will
     be asked why it was agreed. */
  requested_note     text,
  note               text,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ar_arr_source_chk CHECK (source IN ('counter', 'phone', 'portal', 'letter', 'other')),
  CONSTRAINT ar_arr_freq_chk CHECK (frequency IN ('weekly', 'fortnightly', 'monthly', 'quarterly')),
  CONSTRAINT ar_arr_status_chk
    CHECK (status IN ('proposed', 'active', 'completed', 'broken', 'declined', 'cancelled')),
  CONSTRAINT ar_arr_amount_chk CHECK (instalment_amount > 0),
  /* Each outcome needs the thing that explains it. A declined arrangement with
     no reason is a council saying no to somebody and not saying why. */
  CONSTRAINT ar_arr_declined_chk
    CHECK ((status = 'declined') = (declined_at IS NOT NULL)
           AND (declined_at IS NULL OR COALESCE(btrim(declined_reason), '') <> '')),
  CONSTRAINT ar_arr_broken_chk
    CHECK ((status = 'broken') = (broken_at IS NOT NULL)
           AND (broken_at IS NULL OR COALESCE(btrim(broken_reason), '') <> '')),
  CONSTRAINT ar_arr_cancelled_chk
    CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)
           AND (cancelled_at IS NULL OR COALESCE(btrim(cancelled_reason), '') <> '')),
  CONSTRAINT ar_arr_approved_chk
    CHECK (status IN ('proposed', 'declined') OR approved_at IS NOT NULL),
  /* AN APPROVAL CARRIES A NAME. The arrangement is a delegation exercised, and
     "who agreed to take fifty dollars a fortnight on a four thousand dollar
     debt" is the question an auditor asks. */
  CONSTRAINT ar_arr_approved_name_chk
    CHECK (approved_at IS NULL OR COALESCE(btrim(approved_by_name), '') <> '')
);
CREATE INDEX IF NOT EXISTS idx_ar_arr_debtor ON property.ar_arrangement (debtor_id, status);
/* ONE LIVE ARRANGEMENT PER DEBTOR, and the database is what says so rather than
   the service remembering. Two active arrangements over one ledger is two
   different promises about the same money, and the run would read whichever it
   happened to find first. A proposed one alongside an active one is refused for
   the same reason: the officer would be deciding a second promise without
   knowing the first exists. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_arr_live
  ON property.ar_arrangement (debtor_id) WHERE status IN ('proposed', 'active');
DROP TRIGGER IF EXISTS trg_ar_arr_ts ON property.ar_arrangement;
CREATE TRIGGER trg_ar_arr_ts BEFORE INSERT OR UPDATE ON property.ar_arrangement
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_ar_arr ON property.ar_arrangement;
CREATE TRIGGER trg_audit_ar_arr AFTER INSERT OR UPDATE OR DELETE ON property.ar_arrangement
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

CREATE TABLE IF NOT EXISTS property.ar_arrangement_event (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  arrangement_id  uuid NOT NULL REFERENCES property.ar_arrangement(id) ON DELETE CASCADE,
  kind            text NOT NULL,
  detail          text,
  officer_id      uuid,
  officer_name    text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ar_arr_event ON property.ar_arrangement_event (arrangement_id, created_at);

-- ---------------------------------------------------------------------------
-- 3. THE QUERY ON AN INVOICE
--
-- A debtor who has asked a question has not refused to pay. The query stops
-- that INVOICE ageing, and nothing else: the debtor's other invoices carry on
-- through the ladder, because a query about one hall booking is not a reason to
-- stop chasing a different debt.
--
-- WHAT THE OUTCOME CAN BE, and why none of them is "the invoice is cancelled".
-- Answering a query does not move money. If the council agrees the invoice was
-- wrong, the money comes back through a credit note, which is where credit
-- notes have always been; the query records that the question was answered and
-- how. A product that let an answer cancel an invoice would have a ledger that
-- could be altered from a correspondence screen.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.ar_invoice_query (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  query_number    text UNIQUE NOT NULL,
  invoice_id      uuid NOT NULL REFERENCES property.ar_invoice(id) ON DELETE CASCADE,
  debtor_id       uuid NOT NULL REFERENCES property.ar_debtor(id) ON DELETE CASCADE,
  raised_at       timestamptz NOT NULL DEFAULT now(),
  raised_how      text NOT NULL DEFAULT 'counter',
  /* THE DEBTOR'S OWN WORDS, kept and never rewritten. They are the question the
     council's answer has to answer, and a summary of them written by an officer
     is the council answering itself. */
  question        text NOT NULL,
  raised_by_name  text,
  status          text NOT NULL DEFAULT 'open',
  answered_at     timestamptz,
  answered_by     uuid,
  answered_by_name text,
  answer          text,
  outcome         text,
  withdrawn_at    timestamptz,
  note            text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ar_query_how_chk CHECK (raised_how IN ('counter', 'phone', 'email', 'portal', 'letter', 'other')),
  CONSTRAINT ar_query_question_chk CHECK (btrim(question) <> ''),
  CONSTRAINT ar_query_status_chk CHECK (status IN ('open', 'answered', 'withdrawn')),
  CONSTRAINT ar_query_outcome_chk
    CHECK (outcome IS NULL OR outcome IN ('invoice_stands', 'credit_raised', 'invoice_cancelled', 'other')),
  CONSTRAINT ar_query_answered_chk
    CHECK ((status = 'answered') = (answered_at IS NOT NULL)
           AND (answered_at IS NULL OR (COALESCE(btrim(answer), '') <> '' AND outcome IS NOT NULL))),
  CONSTRAINT ar_query_withdrawn_chk CHECK ((status = 'withdrawn') = (withdrawn_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_ar_query_invoice ON property.ar_invoice_query (invoice_id, status);
CREATE INDEX IF NOT EXISTS idx_ar_query_debtor ON property.ar_invoice_query (debtor_id, status);
/* One open query per invoice. A second one is the same question asked twice,
   and two open questions about one invoice is two clocks stopped by one fact. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_query_open
  ON property.ar_invoice_query (invoice_id) WHERE status = 'open';
DROP TRIGGER IF EXISTS trg_ar_query_ts ON property.ar_invoice_query;
CREATE TRIGGER trg_ar_query_ts BEFORE INSERT OR UPDATE ON property.ar_invoice_query
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_ar_query ON property.ar_invoice_query;
CREATE TRIGGER trg_audit_ar_query AFTER INSERT OR UPDATE OR DELETE ON property.ar_invoice_query
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 4. THE HOLD ON A DEBTOR
--
-- Not a query about one invoice: a reason to stop writing to this person at
-- all. A deceased estate, an insolvency, a hardship case the council is
-- working through, a dispute that has gone to a solicitor.
--
-- A HELD DEBTOR IS REPORTED, NEVER HIDDEN. The worklist has a group of its own
-- for them with the review date, because a hold put on in March and forgotten
-- is a debt the council has quietly stopped collecting, and that is a figure an
-- auditor asks about. The review date is required for exactly that reason.
-- ---------------------------------------------------------------------------
ALTER TABLE property.ar_debtor
  ADD COLUMN IF NOT EXISTS hold_reason      text,
  ADD COLUMN IF NOT EXISTS held_at          timestamptz,
  ADD COLUMN IF NOT EXISTS held_by          uuid,
  ADD COLUMN IF NOT EXISTS held_by_name     text,
  ADD COLUMN IF NOT EXISTS hold_review_on   date,
  /* How this debtor is written to. A debtor with no email is not a debtor the
     council cannot chase: they get a notice printed and posted, and the run has
     to be able to say which of the two happened to each one. */
  ADD COLUMN IF NOT EXISTS delivery         text,
  ADD COLUMN IF NOT EXISTS referred_at      timestamptz,
  ADD COLUMN IF NOT EXISTS referred_to      text,
  ADD COLUMN IF NOT EXISTS referred_ref     text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ar_debtor_hold_chk') THEN
    ALTER TABLE property.ar_debtor ADD CONSTRAINT ar_debtor_hold_chk
      CHECK (held_at IS NULL
             OR (COALESCE(btrim(hold_reason), '') <> ''
                 AND COALESCE(btrim(held_by_name), '') <> ''
                 AND hold_review_on IS NOT NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ar_debtor_delivery_chk') THEN
    ALTER TABLE property.ar_debtor ADD CONSTRAINT ar_debtor_delivery_chk
      CHECK (delivery IS NULL OR delivery IN ('email', 'post', 'both'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ar_debtor_referred_chk') THEN
    ALTER TABLE property.ar_debtor ADD CONSTRAINT ar_debtor_referred_chk
      CHECK (referred_at IS NULL OR COALESCE(btrim(referred_to), '') <> '');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 5. THE SETTINGS
--
-- Every figure in collections, in one place, with a default the council is
-- expected to change. None of these is a statutory period: sundry debt is the
-- council's own terms of trade.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.ar_dunning_settings (
  id                      smallint PRIMARY KEY DEFAULT 1,
  /* THE FLOOR. Below this the ladder leaves a debtor alone, because the stamp
     and the officer's ten minutes cost more than the debt. Reported in the
     run's answer so the council can see what it chose not to chase. */
  min_chase_amount        numeric NOT NULL DEFAULT 20,
  /* Days after the due date before the ladder starts at all, whatever the first
     step says. A payment in the post and a payment run on the 15th both land
     inside this. */
  grace_days              integer NOT NULL DEFAULT 7,
  /* THE SAME DEBTOR IS NOT WRITTEN TO TWICE INSIDE THIS. The old run deduped
     by calendar day, so a council that ran collections on Monday and again on
     Thursday sent two demands in one week to the same person at two different
     stages. */
  min_days_between_actions integer NOT NULL DEFAULT 14,
  /* How late an instalment may be before the arrangement is treated as broken.
     A debtor who pays on the Monday after a Friday instalment has not broken
     anything, and a council that said they had would have made an arrangement
     nobody could keep. */
  arrangement_grace_days  integer NOT NULL DEFAULT 7,
  /* The smallest instalment the council will accept, and the longest it will
     let a debt run for. Both are policy and both are reported in the refusal
     rather than being silently rounded. */
  min_instalment          numeric NOT NULL DEFAULT 20,
  max_arrangement_months  integer NOT NULL DEFAULT 12,
  /* An invoice under query does not age. The council still has to answer it,
     and this is the number of days the worklist starts asking after. */
  query_answer_days       integer NOT NULL DEFAULT 14,
  /* WHETHER THE LADDER MAY SEND ANYTHING AT ALL. Off until the council has
     written its own wording: see the note on ar_dunning_stage.wording. A
     council with this off still gets the register, the stages and the
     worklist; what it does not get is this product writing to its debtors in
     words nobody there approved. */
  may_send                boolean NOT NULL DEFAULT false,
  portal_invoices         boolean NOT NULL DEFAULT true,
  portal_arrangements     boolean NOT NULL DEFAULT false,
  portal_queries          boolean NOT NULL DEFAULT true,
  /* The council's own wording, on the statement and on an arrangement it has
     agreed. Blank on purpose, both of them. */
  statement_wording       text,
  arrangement_wording     text,
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ar_settings_singleton_chk CHECK (id = 1),
  CONSTRAINT ar_settings_days_chk
    CHECK (grace_days BETWEEN 0 AND 180
           AND min_days_between_actions BETWEEN 1 AND 365
           AND arrangement_grace_days BETWEEN 0 AND 60
           AND query_answer_days BETWEEN 1 AND 180
           AND max_arrangement_months BETWEEN 1 AND 120),
  CONSTRAINT ar_settings_amount_chk CHECK (min_chase_amount >= 0 AND min_instalment > 0)
);
INSERT INTO property.ar_dunning_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
DROP TRIGGER IF EXISTS trg_audit_ar_settings ON property.ar_dunning_settings;
CREATE TRIGGER trg_audit_ar_settings AFTER INSERT OR UPDATE OR DELETE ON property.ar_dunning_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 6. WHAT THE ACTION ROW NOW RECORDS
--
-- 0105's ar_dunning_action said which stage and how much. It could not say WHY
-- a debtor was left out, and that is the half an officer is asked about: "did
-- the run go to Mrs Nguyen?" has three different answers and the register could
-- only give one of them.
-- ---------------------------------------------------------------------------
ALTER TABLE property.ar_dunning_action
  ADD COLUMN IF NOT EXISTS stage_id       uuid REFERENCES property.ar_dunning_stage(id),
  ADD COLUMN IF NOT EXISTS skipped_reason text,
  ADD COLUMN IF NOT EXISTS fee_charge_id  uuid REFERENCES property.fee_charge(id),
  ADD COLUMN IF NOT EXISTS arrangement_id uuid REFERENCES property.ar_arrangement(id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ar_dunning_action_status_chk') THEN
    /* 'skipped' is new and is the point of it: a debtor the ladder deliberately
       passed over is an action ROW saying so, not an absence. An absence is what
       an officer cannot explain at the counter. */
    ALTER TABLE property.ar_dunning_action ADD CONSTRAINT ar_dunning_action_status_chk
      CHECK (status IN ('recorded', 'queued', 'sent', 'failed', 'skipped', 'posted'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ar_dunning_action_skip_chk') THEN
    ALTER TABLE property.ar_dunning_action ADD CONSTRAINT ar_dunning_action_skip_chk
      CHECK (status <> 'skipped' OR COALESCE(btrim(skipped_reason), '') <> '');
  END IF;
END $$;

ALTER TABLE property.ar_dunning_run
  ADD COLUMN IF NOT EXISTS skipped_count   int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS posted_count    int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fees_raised     int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS officer_name    text;

-- ---------------------------------------------------------------------------
-- 7. WHAT A DEBTOR ACTUALLY OWES, FOR THE PURPOSE OF CHASING THEM
--
-- Not the ledger balance. The ledger balance is the ledger balance and nothing
-- here changes it. This is the figure the LADDER acts on, and it is different
-- in two ways that a council would otherwise have to remember:
--
--   an invoice with an OPEN QUERY on it is left out, because the debtor has
--   asked a question and has not refused to pay;
--
--   the grace period is applied, so an invoice one day past its due date is not
--   yet overdue for this purpose.
--
-- It is a function rather than a view so that the ladder, the register, the
-- worklist and the resident's own screen all ask the same question, and so that
-- a change to the rule is one change.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION property.ar_chaseable(p_debtor uuid)
RETURNS TABLE (overdue numeric, oldest_days integer, invoices integer, queried integer)
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(sum(i.balance) FILTER (WHERE q.id IS NULL), 0)::numeric AS overdue,
         COALESCE(max(current_date - i.due_date) FILTER (WHERE q.id IS NULL), 0)::integer AS oldest_days,
         count(*) FILTER (WHERE q.id IS NULL)::integer AS invoices,
         count(*) FILTER (WHERE q.id IS NOT NULL)::integer AS queried
    FROM property.ar_invoice i
    LEFT JOIN property.ar_invoice_query q
           ON q.invoice_id = i.id AND q.status = 'open'
   WHERE i.debtor_id = p_debtor
     AND i.balance > 0.005
     AND i.status <> 'cancelled'
     AND i.due_date < current_date
       - (SELECT s.grace_days FROM property.ar_dunning_settings s WHERE s.id = 1)
$$;

/* THE STEP THIS DEBTOR IS AT, read off the council's own ladder. NULL where no
   step applies, which is the honest answer for a debt below the floor or below
   a step's own minimum, and is what the register prints instead of guessing at
   the bottom rung. */
CREATE OR REPLACE FUNCTION property.ar_stage_for(p_days integer, p_amount numeric)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT st.id
    FROM property.ar_dunning_stage st
   WHERE st.is_active
     AND p_days >= st.from_days
     AND p_amount >= COALESCE(st.min_amount, 0)
     AND p_amount >= (SELECT s.min_chase_amount FROM property.ar_dunning_settings s WHERE s.id = 1)
   ORDER BY st.from_days DESC
   LIMIT 1
$$;

-- ---------------------------------------------------------------------------
-- 8. PERMISSIONS
--
-- TWO NEW ONES, AND NEITHER IS GRANTED TO ANYTHING by this migration.
--
--   finance.dunning     RUN THE LADDER. An ordinary revenue officer raises
--                       invoices, takes receipts and answers the counter all
--                       day on finance.edit. Pressing one button and sending
--                       four hundred demands for money is a different act: it
--                       is the one that generates the week's complaints, and at
--                       every council it is done by somebody who was told to
--                       do it.
--
--   finance.arrangement APPROVE AN ARRANGEMENT. A decision to accept fifty
--                       dollars a fortnight on a four thousand dollar debt is a
--                       decision not to collect it now, and it is a delegation
--                       a council makes by name. Recording that a debtor ASKED
--                       is ordinary work and stays on finance.edit.
--
-- The settings and the ladder itself sit on finance.config, which is the
-- existing shape for a module's own configuration.
-- ---------------------------------------------------------------------------
-- (Nothing granted. A council decides who holds these on the Users screen.)
