-- =============================================================================
-- 0300 — WATER BILLING. Meters, readings, consumption and the bill.
--
-- ---- WHAT WAS THERE --------------------------------------------------------
-- Nothing. Twenty-five requirements, and the measured answer against the code
-- was 0 met, 0 partial, 25 absent. There is no meter, no reading and no
-- consumption column anywhere in the product: a case-insensitive search for
-- "meter" across the migrations, the seeds, the API and both apps returns the
-- word "parameter", the word "cemetery", and the NSW disposal authority's own
-- class FA367-06.01, which is literally called "Charges and meter reading".
--
-- What DID exist is the half that is not the water: `rate_charge.charge_kind`
-- allows the value 'water', and `postToGl` maps that kind to the WATER FUND, so
-- a council could already raise a flat or ad valorem water charge on the rates
-- levy and have it post to the right fund. Nothing computed a volume. A water
-- charge in this product was an access charge with no consumption behind it.
--
-- ---- THE SHAPE, AND WHY IT IS NOT PART OF RATES ----------------------------
-- A water account is NOT a rate assessment, and the temptation to make it one
-- had to be refused. They differ on every axis that matters:
--
--   * CARDINALITY. One lot has one assessment and can have many water accounts
--     and many meters: a block of units is one rateable parcel and twelve water
--     accounts. Requirement F489 says so explicitly.
--   * PERIOD. Rates are levied once a year against a financial year. Water is
--     billed on a reading cycle (quarterly here, monthly for bulk supply), and
--     the annual bill is a RECONCILIATION of the cycles against the year's
--     allocation, not a second levy.
--   * ARITHMETIC. A rate charge is value times a rate in the dollar. A water
--     charge is (reading now minus reading then) times a rate, after an
--     allocation threshold the council sets per year, possibly in tiers.
--
-- So water gets its own account, its own ledger and its own bill, and it LINKS
-- to the assessment rather than living inside it (F487). The payer is synced
-- from the assessment's ratepayer rather than typed again (F488, N124), by a
-- trigger, so the two cannot drift.
--
-- ---- WHAT IT REUSES --------------------------------------------------------
-- The general ledger (the water fund already exists, four funds since 0097),
-- `meta.sequence_generator` for account and bill numbers, `platform.council`
-- settings for the scheme defaults, the notification fan-out for a consumption
-- alert, and `property.payment_arrangement` for an account already on a plan
-- (F501), which is the table the rates module uses for exactly that.
-- =============================================================================

/* ---------------------------------------------------------------------------
 * 1. NUMBERING. Gap-free and row-locked, like every other register: a bill
 *    number with a hole in it is a question at the audit.
 * ------------------------------------------------------------------------- */
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('WATER_ACCOUNT_NUMBER', 'Water Account Number', 'W', 100001, 6),
  ('WATER_BILL_NUMBER',    'Water Bill Number',    'WB', 1, 6),
  ('WATER_READING_BATCH',  'Water Reading Import Batch', 'RB', 1, 5)
ON CONFLICT (code) DO NOTHING;

/* ---------------------------------------------------------------------------
 * 2. THE SCHEME. A council does not have one water supply, it has several, and
 *    they are priced differently (F490). Bulk supply is the one that changes the
 *    arithmetic rather than the price: it is billed on consumption alone, with no
 *    allocation threshold at all (F498), so that is a flag on the scheme and not
 *    a special case in the billing code.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.water_scheme (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           text NOT NULL,
  name           text NOT NULL,
  -- A bulk scheme has no allocation: every kilolitre is charged.
  is_bulk        boolean NOT NULL DEFAULT false,
  -- How often a reading cycle closes. The annual reconciliation is separate.
  billing_cycle  text NOT NULL DEFAULT 'quarterly',
  -- Which GL fund the income belongs to. Water and sewer are separate funds in
  -- NSW and a council with a sewer scheme bills it through this same register.
  fund           text NOT NULL DEFAULT 'water',
  notes          text,
  is_active      boolean NOT NULL DEFAULT true,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT water_scheme_cycle_chk CHECK (billing_cycle IN ('monthly','quarterly','four_monthly','half_yearly','annual')),
  CONSTRAINT water_scheme_fund_chk CHECK (fund IN ('general','water','sewer','dwm'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_water_scheme_code ON property.water_scheme (lower(code));

/* ---------------------------------------------------------------------------
 * 3. THE TARIFF, PER SCHEME PER FINANCIAL YEAR.
 *
 * `allocation_kl` is the standard allocation a property gets for the YEAR
 * (F496): consumption up to it is covered by the access charge and only the
 * excess is charged. It is per financial year because that is how a council
 * resolves it, and because the annual reconciliation needs the year's figure
 * rather than today's.
 *
 * THE TARIFF IS CONFIRMED BEFORE IT IS USED, which is requirement F504 and the
 * reason `confirmed_at` is on this table rather than in a settings blob. An
 * unconfirmed tariff is visible, editable and REFUSED by the billing run: the
 * run names the year and the scheme and says who has to confirm it. The council
 * confirms the figures, the GL accounts and the charge codes together, because
 * that is the one review the requirement asks for and splitting it would let
 * half of it be skipped.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.water_tariff (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scheme_id         uuid NOT NULL REFERENCES property.water_scheme(id) ON DELETE CASCADE,
  financial_year_id uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE CASCADE,
  -- The fixed charge for being connected, per billing cycle.
  access_charge     numeric NOT NULL DEFAULT 0,
  -- The year's standard allocation in kilolitres. 0 on a bulk scheme.
  allocation_kl     numeric NOT NULL DEFAULT 0,
  -- The flat rate beyond the allocation, where a council does not use tiers.
  excess_rate       numeric NOT NULL DEFAULT 0,
  -- Where the income posts. Checked by the confirmation step, so a tariff cannot
  -- be confirmed with no account behind it.
  revenue_account_id uuid REFERENCES property.gl_account(id),
  notes             text,
  confirmed_at      timestamptz,
  confirmed_by      uuid REFERENCES platform.app_user(id),
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT water_tariff_nonneg_chk CHECK (access_charge >= 0 AND allocation_kl >= 0 AND excess_rate >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_water_tariff ON property.water_tariff (scheme_id, financial_year_id);

/* A tiered tariff, where a council charges more per kilolitre the more is used.
 * Separate rows rather than a jsonb blob because the billing run has to show its
 * working on the bill, line by line, and because a tier with no rate is a
 * refusable mistake rather than a missing key. */
CREATE TABLE IF NOT EXISTS property.water_tariff_tier (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tariff_id   uuid NOT NULL REFERENCES property.water_tariff(id) ON DELETE CASCADE,
  seq         int NOT NULL,
  -- Kilolitres from (inclusive) and to (exclusive). A NULL `to_kl` is "and
  -- everything above", and exactly one tier may have it.
  from_kl     numeric NOT NULL DEFAULT 0,
  to_kl       numeric,
  rate_per_kl numeric NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT water_tier_order_chk CHECK (to_kl IS NULL OR to_kl > from_kl),
  CONSTRAINT water_tier_rate_chk CHECK (rate_per_kl >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_water_tier_seq ON property.water_tariff_tier (tariff_id, seq);
CREATE UNIQUE INDEX IF NOT EXISTS uq_water_tier_open ON property.water_tariff_tier (tariff_id) WHERE to_kl IS NULL;

/* ---------------------------------------------------------------------------
 * 4. THE ACCOUNT.
 *
 * `assessment_id` is the link to the rates record (F487) and it is REQUIRED:
 * a water account with no assessment behind it has no rateable property, no
 * ratepayer and nobody to bill, and the one case that looks like an exception
 * (a standpipe or a construction supply) is a property in the register too.
 *
 * `customer_id` is the payer and is SYNCED from the assessment's ratepayer by a
 * trigger below (F488, N124), not typed. `property_id` is which lot or unit this
 * account supplies, which on a unit block is not the same question as which
 * assessment it belongs to.
 *
 * `comms_preference` is requirement F484: one setting per account that governs
 * every notice the system issues for it.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.water_account (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_number   text UNIQUE NOT NULL,
  assessment_id    uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE RESTRICT,
  property_id      uuid REFERENCES property.property(id) ON DELETE SET NULL,
  scheme_id        uuid NOT NULL REFERENCES property.water_scheme(id) ON DELETE RESTRICT,
  -- The payer. Kept in step with the assessment's ratepayer by trigger.
  customer_id      uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  -- What this supply is, where a council distinguishes them for SWIM reporting.
  supply_kind      text NOT NULL DEFAULT 'residential',
  unit_label       text,
  status           text NOT NULL DEFAULT 'active',
  connected_date   date,
  disconnected_date date,
  comms_preference text NOT NULL DEFAULT 'post',
  -- The account's own balance, recomputed from its bills and transactions. The
  -- same arithmetic the rates module uses, and like it, maintained by code
  -- rather than by a trigger, so one statement moves money and one place
  -- recomputes what it means.
  balance          numeric NOT NULL DEFAULT 0,
  notes            text,
  created_by       uuid,
  updated_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT water_account_status_chk CHECK (status IN ('active','inactive','disconnected','closed')),
  CONSTRAINT water_account_comms_chk CHECK (comms_preference IN ('email','post','both')),
  CONSTRAINT water_account_supply_chk CHECK (supply_kind IN ('residential','commercial','industrial','rural','standpipe','bulk','council','other'))
);
CREATE INDEX IF NOT EXISTS idx_water_account_assessment ON property.water_account (assessment_id);
CREATE INDEX IF NOT EXISTS idx_water_account_property ON property.water_account (property_id);
CREATE INDEX IF NOT EXISTS idx_water_account_customer ON property.water_account (customer_id);
CREATE INDEX IF NOT EXISTS idx_water_account_scheme ON property.water_account (scheme_id, status);

/* THE PAYER FOLLOWS THE RATEPAYER, which is requirement N124 ("100%
 * synchronisation accuracy between the Rates module and Water Billing regarding
 * payer names and addresses") expressed as a constraint rather than as a
 * procedure.
 *
 * A TRIGGER AND NOT A COPY OF THE NAME. The account holds the customer ID and
 * nothing else about the person: no name, no address. So "the payer name on the
 * water bill matches the rates notice" is not something that can drift, because
 * there is only one name and both documents read it from the same row. What the
 * trigger does is narrower and still necessary: when a property is sold, the
 * rates module repoints `rate_assessment.ratepayer_customer_id`, and every water
 * account on that assessment has to follow in the same statement rather than at
 * the next billing run. */
CREATE OR REPLACE FUNCTION property.water_account_follows_ratepayer()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.ratepayer_customer_id IS DISTINCT FROM OLD.ratepayer_customer_id THEN
    UPDATE property.water_account
       SET customer_id = NEW.ratepayer_customer_id
     WHERE assessment_id = NEW.id
       AND customer_id IS DISTINCT FROM NEW.ratepayer_customer_id;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_water_follows_ratepayer ON property.rate_assessment;
CREATE TRIGGER trg_water_follows_ratepayer
  AFTER UPDATE OF ratepayer_customer_id ON property.rate_assessment
  FOR EACH ROW EXECUTE FUNCTION property.water_account_follows_ratepayer();

/* ---------------------------------------------------------------------------
 * 5. THE METER.
 *
 * A meter belongs to an ACCOUNT, and an account can have more than one (F489,
 * F491). A replacement is a new row with `replaces_meter_id` pointing back, the
 * old row getting `removed_date` and its final reading: the readings stay with
 * the meter that produced them, which is the only way a consumption history
 * survives a meter change honestly.
 *
 * `external_ref` is the smart meter platform's own identifier (F492, N122), so
 * an import can match on it rather than on a meter number somebody retyped, and
 * so the two systems can be RECONCILED rather than hoped about. `digits` and
 * `multiplier` are what turn a dial reading into kilolitres, and a rollover past
 * the digit count is why consumption cannot simply be a subtraction.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.water_meter (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meter_number   text NOT NULL,
  account_id     uuid NOT NULL REFERENCES property.water_account(id) ON DELETE CASCADE,
  kind           text NOT NULL DEFAULT 'manual',
  make           text,
  model          text,
  size_mm        int,
  digits         int NOT NULL DEFAULT 6,
  multiplier     numeric NOT NULL DEFAULT 1,
  installed_date date,
  removed_date   date,
  -- The reading on the dial when it came out, so the final consumption on a
  -- replaced meter is a fact rather than an inference.
  removed_reading numeric,
  replaces_meter_id uuid REFERENCES property.water_meter(id) ON DELETE SET NULL,
  -- The smart meter platform's own id for this device (Aqualus and the like).
  external_ref   text,
  external_system text,
  location_note  text,
  status         text NOT NULL DEFAULT 'active',
  notes          text,
  created_by     uuid,
  updated_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT water_meter_kind_chk CHECK (kind IN ('manual','smart')),
  CONSTRAINT water_meter_status_chk CHECK (status IN ('active','removed','faulty','suspended')),
  CONSTRAINT water_meter_digits_chk CHECK (digits BETWEEN 3 AND 12),
  CONSTRAINT water_meter_multiplier_chk CHECK (multiplier > 0),
  CONSTRAINT water_meter_removed_chk CHECK (removed_date IS NULL OR installed_date IS NULL OR removed_date >= installed_date)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_water_meter_number ON property.water_meter (lower(meter_number));
CREATE UNIQUE INDEX IF NOT EXISTS uq_water_meter_external
  ON property.water_meter (lower(external_system), lower(external_ref))
  WHERE external_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_water_meter_account ON property.water_meter (account_id, status);

/* ---------------------------------------------------------------------------
 * 6. THE READING, AND WHY CONSUMPTION IS STORED RATHER THAN DERIVED.
 *
 * `consumption_kl` is written when the reading is accepted, from the previous
 * reading named in `previous_reading_id`. It is not computed on read, and that is
 * deliberate: the chain is what makes a consumption figure defensible, and a
 * figure recomputed later against a chain somebody has since corrected would
 * silently restate a bill that has already been sent. The bill holds its own
 * figures too, for the same reason.
 *
 * `status` is requirement F494: an imported reading is VALIDATED before a period
 * can close, and a reading that fails validation is an exception with a reason
 * rather than a row quietly dropped. The billing run refuses a period with
 * exceptions still open on it and names them.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.water_reading (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meter_id       uuid NOT NULL REFERENCES property.water_meter(id) ON DELETE CASCADE,
  reading_date   date NOT NULL,
  -- What the dial said. Not consumption.
  reading        numeric NOT NULL,
  source         text NOT NULL DEFAULT 'manual',
  reader_name    text,
  -- The reading this one is measured from, and the kilolitres between them.
  previous_reading_id uuid REFERENCES property.water_reading(id) ON DELETE SET NULL,
  consumption_kl numeric,
  days           int,
  status         text NOT NULL DEFAULT 'recorded',
  exception_code text,
  exception_note text,
  -- An estimated reading is a real thing on a manual round and must never be
  -- mistaken for a read one.
  is_estimate    boolean NOT NULL DEFAULT false,
  import_batch   text,
  external_ref   text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT water_reading_source_chk CHECK (source IN ('manual','smart','import','estimate','final')),
  CONSTRAINT water_reading_status_chk CHECK (status IN ('recorded','validated','exception','billed','superseded')),
  CONSTRAINT water_reading_nonneg_chk CHECK (reading >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_water_reading_meter_date
  ON property.water_reading (meter_id, reading_date) WHERE status <> 'superseded';
CREATE INDEX IF NOT EXISTS idx_water_reading_meter ON property.water_reading (meter_id, reading_date DESC);
CREATE INDEX IF NOT EXISTS idx_water_reading_status ON property.water_reading (status) WHERE status IN ('recorded','exception');
CREATE INDEX IF NOT EXISTS idx_water_reading_batch ON property.water_reading (import_batch) WHERE import_batch IS NOT NULL;

/* ---------------------------------------------------------------------------
 * 7. THE BILLING RUN, THE BILL AND ITS LINES.
 *
 * A run is a RUN, in the shape 0267 settled on for the levy: it has a state, it
 * records what it did, and it can be looked at afterwards. It is not a button
 * that either worked or did not.
 *
 * A bill holds its own opening and closing readings and its own consumption
 * figures, copied at the moment it was raised. A bill that recomputed itself
 * from the reading chain would change after it had been posted, which is the one
 * thing a tax invoice may not do.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.water_bill_run (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scheme_id         uuid REFERENCES property.water_scheme(id) ON DELETE SET NULL,
  financial_year_id uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE RESTRICT,
  run_kind          text NOT NULL DEFAULT 'cycle',
  period_code       text,
  period_from       date NOT NULL,
  period_to         date NOT NULL,
  due_date          date,
  state             text NOT NULL DEFAULT 'draft',
  accounts_billed   int NOT NULL DEFAULT 0,
  accounts_skipped  int NOT NULL DEFAULT 0,
  consumption_kl    numeric NOT NULL DEFAULT 0,
  total_access      numeric NOT NULL DEFAULT 0,
  total_consumption numeric NOT NULL DEFAULT 0,
  total_billed      numeric NOT NULL DEFAULT 0,
  gl_journal_id     uuid REFERENCES property.gl_journal(id) ON DELETE SET NULL,
  skipped           jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_error        text,
  requested_by      uuid REFERENCES platform.app_user(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  finished_at       timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT water_run_kind_chk CHECK (run_kind IN ('cycle','annual','bulk','adhoc')),
  CONSTRAINT water_run_state_chk CHECK (state IN ('draft','preview','posted','cancelled','failed')),
  CONSTRAINT water_run_period_chk CHECK (period_to >= period_from)
);
CREATE INDEX IF NOT EXISTS idx_water_run_year ON property.water_bill_run (financial_year_id, period_from DESC);

CREATE TABLE IF NOT EXISTS property.water_bill (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_number     text UNIQUE NOT NULL,
  account_id      uuid NOT NULL REFERENCES property.water_account(id) ON DELETE CASCADE,
  run_id          uuid REFERENCES property.water_bill_run(id) ON DELETE SET NULL,
  financial_year_id uuid REFERENCES property.financial_year(id) ON DELETE SET NULL,
  bill_kind       text NOT NULL DEFAULT 'cycle',
  period_from     date NOT NULL,
  period_to       date NOT NULL,
  issued_date     date NOT NULL DEFAULT current_date,
  due_date        date NOT NULL DEFAULT current_date,
  -- The readings this bill was raised from, by value and by reference.
  opening_reading numeric,
  closing_reading numeric,
  opening_reading_id uuid REFERENCES property.water_reading(id) ON DELETE SET NULL,
  closing_reading_id uuid REFERENCES property.water_reading(id) ON DELETE SET NULL,
  consumption_kl  numeric NOT NULL DEFAULT 0,
  allocation_kl   numeric NOT NULL DEFAULT 0,
  excess_kl       numeric NOT NULL DEFAULT 0,
  access_amount   numeric NOT NULL DEFAULT 0,
  consumption_amount numeric NOT NULL DEFAULT 0,
  adjustment_amount numeric NOT NULL DEFAULT 0,
  total           numeric NOT NULL DEFAULT 0,
  balance         numeric NOT NULL DEFAULT 0,
  status          text NOT NULL DEFAULT 'issued',
  -- How the arithmetic was done, kept so a bill can be explained years later
  -- even if the tariff has since changed.
  calc_detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes           text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT water_bill_kind_chk CHECK (bill_kind IN ('cycle','annual','bulk','adhoc','final')),
  CONSTRAINT water_bill_status_chk CHECK (status IN ('draft','issued','part_paid','paid','cancelled')),
  CONSTRAINT water_bill_period_chk CHECK (period_to >= period_from)
);
CREATE INDEX IF NOT EXISTS idx_water_bill_account ON property.water_bill (account_id, period_to DESC);
CREATE INDEX IF NOT EXISTS idx_water_bill_run ON property.water_bill (run_id);
CREATE INDEX IF NOT EXISTS idx_water_bill_due ON property.water_bill (due_date) WHERE balance > 0.005 AND status <> 'cancelled';
/* One cycle bill per account per period. The annual reconciliation is a
 * different kind and is allowed to overlap the cycles it reconciles. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_water_bill_cycle
  ON property.water_bill (account_id, period_from, period_to, bill_kind)
  WHERE status <> 'cancelled';

CREATE TABLE IF NOT EXISTS property.water_bill_line (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_id     uuid NOT NULL REFERENCES property.water_bill(id) ON DELETE CASCADE,
  seq         int NOT NULL DEFAULT 1,
  line_kind   text NOT NULL DEFAULT 'consumption',
  description text NOT NULL,
  quantity    numeric,
  unit        text,
  rate        numeric,
  amount      numeric NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT water_line_kind_chk CHECK (line_kind IN ('access','allocation','consumption','tier','adjustment','arrears'))
);
CREATE INDEX IF NOT EXISTS idx_water_bill_line ON property.water_bill_line (bill_id, seq);

/* ---------------------------------------------------------------------------
 * 8. THE LEDGER. Signed amounts, the same shape as assessment_transaction, so
 *    an officer who understands the rates ledger understands this one.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.water_transaction (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     uuid NOT NULL REFERENCES property.water_account(id) ON DELETE CASCADE,
  bill_id        uuid REFERENCES property.water_bill(id) ON DELETE SET NULL,
  txn_type       text NOT NULL,
  -- Signed: a payment is negative, a charge is positive.
  amount         numeric NOT NULL,
  method         text,
  reference      text,
  reason         text,
  effective_date date NOT NULL DEFAULT current_date,
  gl_journal_id  uuid REFERENCES property.gl_journal(id) ON DELETE SET NULL,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT water_txn_type_chk CHECK (txn_type IN ('bill','payment','writeoff','adjustment','refund','interest'))
);
CREATE INDEX IF NOT EXISTS idx_water_txn_account ON property.water_transaction (account_id, effective_date DESC);

/* ---------------------------------------------------------------------------
 * 9. THE CONSUMPTION ALERT (F499).
 *
 * One row per alert raised, which is the same "we already told them" discipline
 * migration 0299 settled on: a sweep that runs over readings must not tell the
 * same household about the same reading twice, and the unique index is what
 * guarantees it rather than a flag.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.water_alert (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     uuid NOT NULL REFERENCES property.water_account(id) ON DELETE CASCADE,
  reading_id     uuid REFERENCES property.water_reading(id) ON DELETE CASCADE,
  alert_kind     text NOT NULL,
  consumption_kl numeric,
  threshold_kl   numeric,
  -- The notice this produced, so the register reads from either end.
  message_id     uuid,
  customer_id    uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  sent_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT water_alert_kind_chk CHECK (alert_kind IN ('over_allocation','high_consumption','possible_leak','no_consumption'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_water_alert_once
  ON property.water_alert (reading_id, alert_kind) WHERE reading_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_water_alert_account ON property.water_alert (account_id, sent_at DESC);

/* ---------------------------------------------------------------------------
 * 10. RECOVERY, AND THE APPROVAL BEFORE IT (F501, F502).
 *
 * Two requirements that are really one rule: an overdue water account does not
 * go to recovery while it is on an arrangement, and nothing goes to legal action
 * without the General Manager having said so. The approval is a ROW, with a name
 * and a time on it, because "the CEO approved it" is the fact a court asks about.
 *
 * `property.payment_arrangement` is the table the rates module already uses for
 * an account on a plan, and it is what the arrangement check reads: a council
 * does not keep two registers of the same promise.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.water_recovery (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES property.water_account(id) ON DELETE CASCADE,
  stage         text NOT NULL DEFAULT 'reminder',
  balance_at    numeric NOT NULL DEFAULT 0,
  oldest_days   int,
  -- Why it was not escalated, where it was not: the arrangement that stopped it.
  held_reason   text,
  arrangement_id uuid REFERENCES property.payment_arrangement(id) ON DELETE SET NULL,
  -- The approval. Nothing moves to 'legal' without both of these.
  approval_state text NOT NULL DEFAULT 'not_required',
  approved_by   uuid REFERENCES platform.app_user(id),
  approved_at   timestamptz,
  approval_note text,
  action_date   date NOT NULL DEFAULT current_date,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT water_recovery_stage_chk CHECK (stage IN ('reminder','first_notice','final_notice','held','approval_sought','legal','referred','withdrawn')),
  CONSTRAINT water_recovery_approval_chk CHECK (approval_state IN ('not_required','sought','approved','refused')),
  /* THE RULE, IN THE DATABASE. A legal step with no approval on it is not a
     data-entry mistake somebody can argue about later: it is refused. */
  CONSTRAINT water_recovery_legal_needs_approval_chk CHECK (
    stage <> 'legal' OR (approval_state = 'approved' AND approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_water_recovery_account ON property.water_recovery (account_id, action_date DESC);

/* ---------------------------------------------------------------------------
 * 11. SETTINGS. A singleton, like property.rates_settings, holding the figures a
 *     council tunes rather than the ones it sets per year.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.water_settings (
  id                     int PRIMARY KEY DEFAULT 1,
  -- A reading this many times the account's own average raises an alert.
  high_consumption_factor numeric NOT NULL DEFAULT 2.0,
  -- Continuous flow with no zero reading in the period suggests a leak.
  leak_min_kl_per_day    numeric NOT NULL DEFAULT 1.0,
  alerts_enabled         boolean NOT NULL DEFAULT false,
  -- How far past the due date before an account is a recovery candidate.
  recovery_after_days    int NOT NULL DEFAULT 30,
  -- A reading more than this many kilolitres over the last one is held as an
  -- exception for an officer rather than billed (F494).
  validate_max_kl        numeric NOT NULL DEFAULT 1000,
  -- SWIM is the NSW Statewide Water Information Management return (F503). The
  -- extract is built from the registers; this is the identity that goes on it.
  swim_utility_code      text,
  swim_contact_name      text,
  swim_contact_email     text,
  updated_by             uuid REFERENCES platform.app_user(id),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT water_settings_singleton_chk CHECK (id = 1),
  CONSTRAINT water_settings_factor_chk CHECK (high_consumption_factor > 1)
);
INSERT INTO property.water_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

/* ---------------------------------------------------------------------------
 * 12. THE GL, AND WHY THE POSTING RULES ARE NOT HERE.
 *
 * A water billing run posts through property.gl_posting_rule, the same mechanism
 * the rates module uses, so a council sets the accounts in the one screen it
 * already knows. The two rules (water_billing, water_payment) are created in
 * db/seed/0139_water_posting_rules.sql rather than in this migration, because a
 * rule has to NAME two accounts and the chart of accounts does not exist yet
 * when migrations run: written here, the rows were created with both account
 * columns null, and the first billing run of a council's life refused with "the
 * water_billing posting rule has no accounts against it". A rule with no
 * accounts is worse than no rule, because it looks configured.
 * ------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
 * 13. TIMESTAMPS AND THE AUDIT TRAIL.
 *
 * Every table a person edits is audited, on the terms 0298 set for the finance
 * tables: a council has to be able to ask who changed a tariff, who adjusted a
 * bill, who approved legal action.
 *
 * `water_reading` IS audited and `water_alert` is NOT, and that is the same
 * distinction 0261 drew for kerbside. A reading is a figure an officer can
 * correct and a bill is raised from it, so who changed it matters. An alert is
 * one row per event that already happened, and an audit row would be a second
 * copy of the same fact.
 * ------------------------------------------------------------------------- */
DO $$
DECLARE t text;
BEGIN
  /* ONLY THE TABLES THAT CARRY AN `updated_at`, which is what
     platform.set_row_timestamps maintains: on a table without one it raises
     "record new has no field updated_at" and the insert fails. So
     water_tariff_tier, water_bill_line, water_transaction and water_alert are
     deliberately absent. A tier and a bill line are written as a set and
     rewritten rather than edited, and a transaction and an alert are each one row
     per event that has already happened: none of the four has a last-changed time
     to keep. Being audited is a different question and is settled separately
     below. */
  FOREACH t IN ARRAY ARRAY['water_scheme','water_tariff','water_account','water_meter',
                           'water_reading','water_bill_run','water_bill','water_recovery','water_settings']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_' || t || '_ts') THEN
      EXECUTE format(
        'CREATE TRIGGER trg_%s_ts BEFORE INSERT OR UPDATE ON property.%I '
        || 'FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t, t);
    END IF;
  END LOOP;
END $$;

DROP TRIGGER IF EXISTS trg_audit_water_scheme ON property.water_scheme;
CREATE TRIGGER trg_audit_water_scheme AFTER INSERT OR UPDATE OR DELETE ON property.water_scheme
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_water_tariff ON property.water_tariff;
CREATE TRIGGER trg_audit_water_tariff AFTER INSERT OR UPDATE OR DELETE ON property.water_tariff
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_water_tariff_tier ON property.water_tariff_tier;
CREATE TRIGGER trg_audit_water_tariff_tier AFTER INSERT OR UPDATE OR DELETE ON property.water_tariff_tier
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_water_account ON property.water_account;
CREATE TRIGGER trg_audit_water_account AFTER INSERT OR UPDATE OR DELETE ON property.water_account
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_water_meter ON property.water_meter;
CREATE TRIGGER trg_audit_water_meter AFTER INSERT OR UPDATE OR DELETE ON property.water_meter
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_water_reading ON property.water_reading;
CREATE TRIGGER trg_audit_water_reading AFTER INSERT OR UPDATE OR DELETE ON property.water_reading
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_water_bill_run ON property.water_bill_run;
CREATE TRIGGER trg_audit_water_bill_run AFTER INSERT OR UPDATE OR DELETE ON property.water_bill_run
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_water_bill ON property.water_bill;
CREATE TRIGGER trg_audit_water_bill AFTER INSERT OR UPDATE OR DELETE ON property.water_bill
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_water_bill_line ON property.water_bill_line;
CREATE TRIGGER trg_audit_water_bill_line AFTER INSERT OR UPDATE OR DELETE ON property.water_bill_line
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_water_transaction ON property.water_transaction;
CREATE TRIGGER trg_audit_water_transaction AFTER INSERT OR UPDATE OR DELETE ON property.water_transaction
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_water_recovery ON property.water_recovery;
CREATE TRIGGER trg_audit_water_recovery AFTER INSERT OR UPDATE OR DELETE ON property.water_recovery
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_water_settings ON property.water_settings;
CREATE TRIGGER trg_audit_water_settings AFTER INSERT OR UPDATE OR DELETE ON property.water_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

COMMENT ON TABLE property.water_account IS
  'A water account: one supply, billed on consumption. Linked to a rate assessment rather than part '
  'of one, because a single rateable lot can hold many accounts and many meters, and because water '
  'is billed on a reading cycle rather than levied once a year. The payer follows the assessment''s '
  'ratepayer by trigger, so the name on a water bill and the name on a rate notice are the same row.';
COMMENT ON TABLE property.water_reading IS
  'What the dial said, and the kilolitres since the previous reading. Consumption is STORED rather '
  'than derived on read: the chain is what makes the figure defensible, and recomputing it later '
  'against a corrected chain would silently restate a bill already sent.';
COMMENT ON COLUMN property.water_tariff.confirmed_at IS
  'A tariff is REFUSED by the billing run until it is confirmed. That is the review step requirement '
  'F504 asks for: the figures, the GL account and the charge codes are confirmed together, because '
  'splitting the review would let half of it be skipped.';
