-- =============================================================================
-- 0305_registers.sql
--
-- THE THREE REGISTERS: CEMETERY, LEASES AND LICENCES, AND LEGAL DOCUMENTS.
--
-- One module in the requirements, three registers in it, and they are together
-- because of what they share rather than what they are about: a unified search
-- across all three, a dashboard each, document attachments against any record,
-- and access control strict enough that legal documents are visible only to the
-- people a council chooses.
--
-- ========================= THE CEMETERY IS NOT LIKE THE OTHERS ===============
--
-- Every other register in this product is about a council's own business: its
-- properties, its plant, its stock, its contracts. The cemetery register is
-- about somebody's family, and two things follow from that which are worth
-- stating before any table appears.
--
-- 1. THE INTERMENT REGISTER IS A STATUTORY RECORD AND IS KEPT FOR EVER. Under
--    the Cemeteries and Crematoria Act 2013 (NSW) an interment authority must
--    keep a register of interments, and in NSW a burial register is retained as
--    a State archive. A resident's right to erasure does not reach it, which is
--    the same answer this product already gives for a rate assessment, and the
--    erasure plan says so in those words rather than silently failing to erase.
--
-- 2. A PLOT IS AN INTEREST IN LAND, NOT A BOOKING. A right of burial (the
--    "Right of Burial" the requirement names) is granted, can be transferred and
--    can be surrendered, and the council cannot forget who holds one: a future
--    interment is authorised on the strength of it. So the right is its own
--    record with its own history, not a status on the plot.
--
-- ===================== WHY THE PLOT'S STATUS IS A CACHE ======================
--
-- `cemetery_plot.status` and `interment_count` are maintained by trigger from
-- the rights and the interments, on the same argument migration 0303 makes about
-- stock on hand and 0304 makes about a contract's value: a status somebody sets
-- by hand is a status that is wrong the first time two officers work on the same
-- plot, and "available" on an occupied grave is the one error in this register
-- that cannot be apologised for.
--
-- ========================= THE LEASE REGISTER'S ONE IDEA =====================
--
-- A LEASE'S RENT IS A SCHEDULE, NOT A FIELD. The charge rows carry the amount,
-- the frequency and the period they have been invoiced to, so generating the
-- next invoice is a question with one answer and running it twice cannot charge
-- a tenant twice. A rent review produces a NEW charge row rather than editing
-- the old one, so what the tenant was charged last year is still readable after
-- the review, which is exactly the property the contract module's variations
-- give a contract value.
--
-- ======================= AND THE LEGAL REGISTER'S ============================
--
-- A DOCUMENT IS SUPERSEDED, NEVER OVERWRITTEN. A deed of variation does not
-- replace the deed; it follows it. So the register is a chain: each document can
-- name the one it supersedes, the version number is maintained from that chain,
-- and the question "what was the agreement in March" has an answer.
-- =============================================================================

-- --- 1. The cemeteries, their sections and their plots ---------------------
CREATE TABLE IF NOT EXISTS property.cemetery (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL,
  name          text NOT NULL,
  address       text,
  description   text,
  -- Where the council holds the physical register, which for most councils is
  -- still a bound book for anything before the system.
  historic_register_location text,
  is_active     boolean NOT NULL DEFAULT true,
  sort_order    int NOT NULL DEFAULT 100,
  notes         text,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cemetery_code_uq UNIQUE (code)
);

CREATE TABLE IF NOT EXISTS property.cemetery_section (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cemetery_id   uuid NOT NULL REFERENCES property.cemetery(id) ON DELETE CASCADE,
  code          text NOT NULL,
  name          text NOT NULL,
  -- What kind of ground it is, which decides what can be placed on it.
  kind          text NOT NULL DEFAULT 'lawn',
  description   text,
  sort_order    int NOT NULL DEFAULT 100,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cemetery_section_kind_chk
    CHECK (kind IN ('lawn','monumental','niche_wall','memorial_garden','ashes','vault','denominational','other')),
  CONSTRAINT cemetery_section_uq UNIQUE (cemetery_id, code)
);

CREATE TABLE IF NOT EXISTS property.cemetery_plot (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cemetery_id   uuid NOT NULL REFERENCES property.cemetery(id) ON DELETE RESTRICT,
  section_id    uuid REFERENCES property.cemetery_section(id) ON DELETE SET NULL,
  -- The three parts of how a council actually finds a grave, which the
  -- requirement names: Section, Row and Number.
  row_ref       text,
  plot_number   text NOT NULL,
  plot_type     text NOT NULL DEFAULT 'single',
  /* A CACHE, maintained by trigger from the rights and the interments below.
     See the header: a status an officer sets by hand goes wrong the first time
     two of them work on the same plot. */
  status        text NOT NULL DEFAULT 'available',
  -- How many interments the plot can take. A double grave is 2; a family vault
  -- can be more; a niche is 1.
  capacity      int NOT NULL DEFAULT 1,
  interment_count int NOT NULL DEFAULT 0,
  right_count   int NOT NULL DEFAULT 0,
  /* THE SPATIAL PART (F: view and update plot statuses on an integrated map).
     Latitude and longitude rather than a geometry type, for the reason the rest
     of this product stores coordinates that way: PostGIS is not a dependency a
     council installing this on a Windows box should need, and a plot is a point.
     The GIS module reads these and draws them. */
  latitude      numeric,
  longitude     numeric,
  -- Not for sale: a path, a service corridor, ground that cannot be dug.
  is_reservable boolean NOT NULL DEFAULT true,
  unavailable_reason text,
  notes         text,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cemetery_plot_type_chk
    CHECK (plot_type IN ('single','double','family','niche','ashes','vault','memorial','other')),
  CONSTRAINT cemetery_plot_status_chk
    CHECK (status IN ('available','reserved','occupied','full','unavailable','reclaimed')),
  CONSTRAINT cemetery_plot_capacity_chk CHECK (capacity >= 1),
  CONSTRAINT cemetery_plot_uq UNIQUE (cemetery_id, section_id, row_ref, plot_number)
);
CREATE INDEX IF NOT EXISTS idx_cemetery_plot_status ON property.cemetery_plot (cemetery_id, status);
CREATE INDEX IF NOT EXISTS idx_cemetery_plot_find
  ON property.cemetery_plot (cemetery_id, section_id, row_ref, plot_number);

-- --- 2. The right of burial ------------------------------------------------
/* The interest in the plot, granted to a living person. `holder_customer_id` is
 * the NAR link the requirement asks for; `debtor_id` is who the fee is invoiced
 * to, which is not always the same person and is a different register.
 *
 * A TRANSFER IS A NEW ROW, not an edit. The requirement is about recording who
 * holds the right, and a right that changed hands in 1998 and again in 2014 is
 * three facts rather than one current value. The old row is marked transferred
 * and names the one it went to. */
CREATE TABLE IF NOT EXISTS property.cemetery_right (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plot_id       uuid NOT NULL REFERENCES property.cemetery_plot(id) ON DELETE RESTRICT,
  reference     text NOT NULL,
  holder_customer_id uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  -- Named as well as linked, because a right granted in 1974 has a holder who
  -- was never in the customer register and may no longer be alive.
  holder_name   text NOT NULL,
  holder_contact text,
  holder_address text,
  debtor_id     uuid REFERENCES property.ar_debtor(id) ON DELETE SET NULL,
  granted_date  date,
  -- A perpetual right has no term. A renewable interment right under the
  -- Cemeteries and Crematoria Act has one, and the expiry is the date the
  -- council has to write before.
  term_years    int,
  expires_on    date,
  state         text NOT NULL DEFAULT 'current',
  transferred_to_right_id uuid REFERENCES property.cemetery_right(id) ON DELETE SET NULL,
  transferred_at timestamptz,
  transfer_note text,
  surrendered_at timestamptz,
  surrender_note text,
  fee_amount    numeric,
  ar_invoice_id uuid REFERENCES property.ar_invoice(id) ON DELETE SET NULL,
  note          text,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cemetery_right_reference_uq UNIQUE (reference),
  CONSTRAINT cemetery_right_state_chk
    CHECK (state IN ('current','exercised','transferred','surrendered','expired','cancelled'))
);
CREATE INDEX IF NOT EXISTS idx_cemetery_right_plot ON property.cemetery_right (plot_id);
CREATE INDEX IF NOT EXISTS idx_cemetery_right_holder ON property.cemetery_right (holder_customer_id);
CREATE INDEX IF NOT EXISTS idx_cemetery_right_expiry
  ON property.cemetery_right (expires_on) WHERE state = 'current' AND expires_on IS NOT NULL;

-- --- 3. The interment ------------------------------------------------------
/* THE STATUTORY REGISTER ENTRY. Everything the requirement names is here:
 * deceased name, date of death, cause of death, date of burial and the funeral
 * director. So is the APPLICANT, who is the living person who arranged it and
 * the one a council rings.
 *
 * `cause_of_death` is recorded because the requirement asks for it and because
 * an interment authority is given it on the certificate. It is health
 * information about a deceased person, it is treated as the most sensitive
 * column in this register, and the privacy classification says so. */
CREATE TABLE IF NOT EXISTS property.cemetery_interment (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plot_id       uuid NOT NULL REFERENCES property.cemetery_plot(id) ON DELETE RESTRICT,
  right_id      uuid REFERENCES property.cemetery_right(id) ON DELETE SET NULL,
  reference     text NOT NULL,
  kind          text NOT NULL DEFAULT 'burial',
  deceased_name text NOT NULL,
  deceased_date_of_birth date,
  date_of_death date,
  age_at_death  text,
  cause_of_death text,
  place_of_death text,
  last_address  text,
  date_of_interment date,
  time_of_interment time,
  depth_metres  numeric,
  funeral_director text,
  funeral_director_contact text,
  officiant     text,
  denomination  text,
  -- Who arranged it. A living person, and the one the council deals with.
  applicant_customer_id uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  applicant_name text,
  applicant_contact text,
  -- The death certificate or Births Deaths and Marriages reference, and the
  -- certificate of disposal the funeral director supplies.
  bdm_reference text,
  disposal_certificate_ref text,
  debtor_id     uuid REFERENCES property.ar_debtor(id) ON DELETE SET NULL,
  fee_amount    numeric,
  ar_invoice_id uuid REFERENCES property.ar_invoice(id) ON DELETE SET NULL,
  -- An exhumation is recorded against the interment it moved, rather than by
  -- deleting it, because the register has to say the body was there and is not.
  exhumed_at    date,
  exhumed_to    text,
  exhumation_authority text,
  note          text,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cemetery_interment_reference_uq UNIQUE (reference),
  CONSTRAINT cemetery_interment_kind_chk
    CHECK (kind IN ('burial','ashes_interment','ashes_scattering','entombment','exhumation','other'))
);
CREATE INDEX IF NOT EXISTS idx_cemetery_interment_plot ON property.cemetery_interment (plot_id);
CREATE INDEX IF NOT EXISTS idx_cemetery_interment_applicant
  ON property.cemetery_interment (applicant_customer_id);
/* THE SEARCH A COUNCIL ACTUALLY DOES. Somebody rings to ask where their
   grandmother is buried, and they have a name and a rough year. */
CREATE INDEX IF NOT EXISTS idx_cemetery_interment_name
  ON property.cemetery_interment (lower(deceased_name));
CREATE INDEX IF NOT EXISTS idx_cemetery_interment_dates
  ON property.cemetery_interment (date_of_interment);

CREATE TABLE IF NOT EXISTS property.cemetery_memorial (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plot_id       uuid NOT NULL REFERENCES property.cemetery_plot(id) ON DELETE CASCADE,
  interment_id  uuid REFERENCES property.cemetery_interment(id) ON DELETE SET NULL,
  kind          text NOT NULL DEFAULT 'headstone',
  inscription   text,
  material      text,
  mason         text,
  applied_date  date,
  approved_by   uuid REFERENCES platform.app_user(id),
  approved_at   timestamptz,
  installed_date date,
  -- A council inspects memorials for safety; a leaning headstone is a hazard.
  last_inspected date,
  condition     text,
  note          text,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cemetery_memorial_kind_chk
    CHECK (kind IN ('headstone','plaque','niche_plaque','monument','kerbing','other'))
);
CREATE INDEX IF NOT EXISTS idx_cemetery_memorial_plot ON property.cemetery_memorial (plot_id);

/* ---- THE PLOT'S STATUS, MAINTAINED HERE AND NOWHERE ELSE -----------------
 * Recomputed from the rights and the interments rather than adjusted by a
 * delta, so correcting an interment cannot leave a plot saying "occupied" with
 * nothing in it. Driven from both tables, because either can change it.
 * ------------------------------------------------------------------------- */
CREATE OR REPLACE FUNCTION property.cemetery_recalc_plot() RETURNS trigger AS $$
DECLARE
  pid uuid := COALESCE(NEW.plot_id, OLD.plot_id);
  n_int int; n_right int; cap int; keep boolean; reservable boolean;
BEGIN
  SELECT capacity, is_reservable, status IN ('unavailable','reclaimed')
    INTO cap, reservable, keep
    FROM property.cemetery_plot WHERE id = pid;
  IF cap IS NULL THEN RETURN NULL; END IF;
  SELECT count(*) INTO n_int FROM property.cemetery_interment
   WHERE plot_id = pid AND exhumed_at IS NULL AND kind <> 'exhumation';
  SELECT count(*) INTO n_right FROM property.cemetery_right
   WHERE plot_id = pid AND state IN ('current','exercised');
  UPDATE property.cemetery_plot
     SET interment_count = n_int,
         right_count = n_right,
         /* A plot a council has taken out of use STAYS out of use: that
            decision is about the ground, not about what is in it. */
         status = CASE
           WHEN keep THEN status
           WHEN NOT reservable THEN 'unavailable'
           WHEN n_int >= cap THEN 'full'
           WHEN n_int > 0 THEN 'occupied'
           WHEN n_right > 0 THEN 'reserved'
           ELSE 'available' END
   WHERE id = pid;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

/* AND THE STATUS A PLOT IS BORN WITH.
 * The recomputation above is driven from the rights and the interments, so a
 * plot inserted with nothing against it keeps whatever status the insert gave
 * it. That is a hole: a plot loaded at cutover as ground that will not take a
 * grave would read as 'available' until the first right was granted over it,
 * which is precisely the error this register cannot apologise for. So the
 * status is settled on the way in as well, from the one fact an officer is
 * allowed to assert about a plot. */
CREATE OR REPLACE FUNCTION property.cemetery_plot_status() RETURNS trigger AS $$
BEGIN
  IF NOT NEW.is_reservable THEN
    NEW.status := 'unavailable';
  ELSIF NEW.status = 'unavailable' THEN
    /* The ground has been made reservable again, so 'unavailable' is no longer
       a fact about it. 'reclaimed' is a different decision and is left alone. */
    NEW.status := CASE
      WHEN COALESCE(NEW.interment_count, 0) >= NEW.capacity THEN 'full'
      WHEN COALESCE(NEW.interment_count, 0) > 0 THEN 'occupied'
      WHEN COALESCE(NEW.right_count, 0) > 0 THEN 'reserved'
      ELSE 'available' END;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_cemetery_plot_status ON property.cemetery_plot;
CREATE TRIGGER trg_cemetery_plot_status
  BEFORE INSERT OR UPDATE ON property.cemetery_plot
  FOR EACH ROW EXECUTE FUNCTION property.cemetery_plot_status();

DROP TRIGGER IF EXISTS trg_cemetery_plot_from_interment ON property.cemetery_interment;
CREATE TRIGGER trg_cemetery_plot_from_interment
  AFTER INSERT OR UPDATE OR DELETE ON property.cemetery_interment
  FOR EACH ROW EXECUTE FUNCTION property.cemetery_recalc_plot();
DROP TRIGGER IF EXISTS trg_cemetery_plot_from_right ON property.cemetery_right;
CREATE TRIGGER trg_cemetery_plot_from_right
  AFTER INSERT OR UPDATE OR DELETE ON property.cemetery_right
  FOR EACH ROW EXECUTE FUNCTION property.cemetery_recalc_plot();

-- --- 4. Leases and licences ------------------------------------------------
/* A tenant or licensee occupying council property. A LEASE and a LICENCE are the
 * same shape here and genuinely different in law (a lease grants exclusive
 * possession and a licence does not), so `kind` keeps them apart on screen and
 * in the register a council publishes.
 *
 * `is_community_land` matters: leasing or licensing community land under the
 * Local Government Act requires public notice, and a term over five years can
 * require the Minister's consent. The register carries the fact and the planning
 * checklist on the contract module carries the steps. */
CREATE TABLE IF NOT EXISTS property.lease_agreement (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference     text NOT NULL,
  kind          text NOT NULL DEFAULT 'lease',
  title         text NOT NULL,
  -- Who holds it, as a register link and as a name, for the reason the cemetery
  -- right carries both.
  lessee_customer_id uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  lessee_name   text NOT NULL,
  lessee_contact text,
  debtor_id     uuid REFERENCES property.ar_debtor(id) ON DELETE SET NULL,
  -- What they occupy. The property register link where the premises is a
  -- council property, and the description either way.
  property_id   uuid REFERENCES property.property(id) ON DELETE SET NULL,
  premises      text NOT NULL,
  permitted_use text,
  is_community_land boolean NOT NULL DEFAULT false,
  public_notice_date date,
  ministerial_consent_date date,
  start_date    date,
  end_date      date,
  state         text NOT NULL DEFAULT 'draft',
  -- How much notice either side has to give, and the date that produces. The
  -- date is what the reminder watches.
  notice_days   int,
  notice_due_date date,
  -- The contract record behind it, where the council manages it as one.
  contract_id   uuid REFERENCES property.procurement_contract(id) ON DELETE SET NULL,
  -- How the rent moves, which is what the review schedule is computed from.
  review_kind   text NOT NULL DEFAULT 'none',
  review_percent numeric,
  review_month  int,
  next_review_date date,
  bond_amount   numeric,
  bond_held     boolean NOT NULL DEFAULT false,
  terminated_at date,
  termination_note text,
  notes         text,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lease_reference_uq UNIQUE (reference),
  CONSTRAINT lease_kind_chk
    CHECK (kind IN ('lease','licence','permissive_occupancy','easement','agreement','other')),
  CONSTRAINT lease_state_chk
    CHECK (state IN ('draft','current','holdover','expired','terminated','surrendered')),
  CONSTRAINT lease_review_kind_chk
    CHECK (review_kind IN ('none','cpi','fixed_percent','market','as_agreed')),
  CONSTRAINT lease_review_month_chk CHECK (review_month IS NULL OR review_month BETWEEN 1 AND 12)
);
CREATE INDEX IF NOT EXISTS idx_lease_state ON property.lease_agreement (state);
CREATE INDEX IF NOT EXISTS idx_lease_lessee ON property.lease_agreement (lessee_customer_id);
CREATE INDEX IF NOT EXISTS idx_lease_property ON property.lease_agreement (property_id);
CREATE INDEX IF NOT EXISTS idx_lease_end ON property.lease_agreement (end_date)
  WHERE state IN ('current','holdover');

/* THE OPTION PERIODS the requirement names. A row each, because an option is
 * exercised or it lapses and both are facts with dates: "two by five years" on
 * one field cannot say which of them was taken. */
CREATE TABLE IF NOT EXISTS property.lease_option (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lease_id      uuid NOT NULL REFERENCES property.lease_agreement(id) ON DELETE CASCADE,
  option_no     int NOT NULL DEFAULT 1,
  years         numeric,
  -- The date the lessee has to exercise it by, which is the date the council
  -- has to be ready for.
  exercise_by   date,
  new_end_date  date,
  state         text NOT NULL DEFAULT 'available',
  exercised_at  date,
  note          text,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lease_option_state_chk CHECK (state IN ('available','exercised','lapsed','declined')),
  CONSTRAINT lease_option_uq UNIQUE (lease_id, option_no)
);

/* THE RENT, AS A SCHEDULE. See the header: `invoiced_to` is what makes
 * generating the next invoice a question with one answer and makes running the
 * generator twice harmless. */
CREATE TABLE IF NOT EXISTS property.lease_charge (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lease_id      uuid NOT NULL REFERENCES property.lease_agreement(id) ON DELETE CASCADE,
  charge_kind   text NOT NULL DEFAULT 'rent',
  description   text,
  -- Per period, exclusive of GST. The period is `frequency`.
  amount        numeric NOT NULL DEFAULT 0,
  frequency     text NOT NULL DEFAULT 'monthly',
  is_taxable    boolean NOT NULL DEFAULT true,
  revenue_account_id uuid REFERENCES property.gl_account(id) ON DELETE SET NULL,
  effective_from date NOT NULL DEFAULT current_date,
  effective_to  date,
  /* The last day already invoiced. NULL means nothing has been invoiced yet and
     the schedule starts at `effective_from`. */
  invoiced_to   date,
  is_active     boolean NOT NULL DEFAULT true,
  -- The review that produced this row, where one did. A rent review creates a
  -- new charge rather than editing the old one, so the history survives.
  superseded_by uuid REFERENCES property.lease_charge(id) ON DELETE SET NULL,
  note          text,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lease_charge_kind_chk
    CHECK (charge_kind IN ('rent','outgoings','rates_recovery','insurance','service','other')),
  CONSTRAINT lease_charge_frequency_chk
    CHECK (frequency IN ('weekly','fortnightly','monthly','quarterly','half_yearly','annual','one_off')),
  CONSTRAINT lease_charge_amount_chk CHECK (amount >= 0)
);
CREATE INDEX IF NOT EXISTS idx_lease_charge_lease ON property.lease_charge (lease_id);
CREATE INDEX IF NOT EXISTS idx_lease_charge_due
  ON property.lease_charge (invoiced_to) WHERE is_active AND superseded_by IS NULL;

/* ONE ROW PER INVOICE RAISED, so what was charged for which period is readable
 * from the register as well as from accounts receivable, and the generator can
 * prove it has not charged a period twice. */
CREATE TABLE IF NOT EXISTS property.lease_invoice (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lease_id      uuid NOT NULL REFERENCES property.lease_agreement(id) ON DELETE CASCADE,
  charge_id     uuid REFERENCES property.lease_charge(id) ON DELETE SET NULL,
  ar_invoice_id uuid REFERENCES property.ar_invoice(id) ON DELETE SET NULL,
  period_from   date NOT NULL,
  period_to     date NOT NULL,
  amount        numeric NOT NULL DEFAULT 0,
  raised_at     timestamptz NOT NULL DEFAULT now(),
  raised_by     uuid REFERENCES platform.app_user(id),
  note          text,
  created_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lease_invoice_period_chk CHECK (period_to >= period_from)
);
CREATE INDEX IF NOT EXISTS idx_lease_invoice_lease ON property.lease_invoice (lease_id, period_from);
/* The guard against charging a period twice, as an index rather than as a
   check in service code: one invoice per charge per period, and a second
   attempt is a database refusal rather than a duplicate a tenant disputes. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_lease_invoice_period
  ON property.lease_invoice (charge_id, period_from) WHERE charge_id IS NOT NULL;

/* THE RENT REVIEW. CPI or a fixed percentage, which is what the requirement
 * names, and the figures it was computed from are kept so the tenant can be
 * shown the working. */
CREATE TABLE IF NOT EXISTS property.lease_review (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lease_id      uuid NOT NULL REFERENCES property.lease_agreement(id) ON DELETE CASCADE,
  charge_id     uuid REFERENCES property.lease_charge(id) ON DELETE SET NULL,
  review_date   date NOT NULL DEFAULT current_date,
  kind          text NOT NULL DEFAULT 'cpi',
  -- For a CPI review: the two index numbers. Entered rather than fetched,
  -- because the Australian Bureau of Statistics series a lease names is the
  -- lease's own term and a product that guessed would be wrong quietly.
  index_from    numeric,
  index_to      numeric,
  index_series  text,
  percent_applied numeric,
  old_amount    numeric,
  new_amount    numeric,
  effective_from date,
  applied_at    timestamptz,
  applied_by    uuid REFERENCES platform.app_user(id),
  note          text,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lease_review_kind_chk2 CHECK (kind IN ('cpi','fixed_percent','market','as_agreed'))
);
CREATE INDEX IF NOT EXISTS idx_lease_review_lease ON property.lease_review (lease_id, review_date);

/* WHAT THE LESSEE OR THE COUNCIL HAS TO KEEP DOING. The requirement names
 * insurance certificates; in practice it is also an annual report, a condition
 * inspection, a cleaning obligation and a licence to be renewed. Recurring, so
 * satisfying one sets the next due date rather than ending the obligation. */
CREATE TABLE IF NOT EXISTS property.lease_obligation (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lease_id      uuid NOT NULL REFERENCES property.lease_agreement(id) ON DELETE CASCADE,
  kind          text NOT NULL DEFAULT 'insurance',
  name          text NOT NULL,
  detail        text,
  responsible   text NOT NULL DEFAULT 'lessee',
  due_date      date,
  -- Months between occurrences. NULL is a one-off.
  recurs_months int,
  notice_days   int,
  -- What was produced, and when it was accepted.
  evidence_reference text,
  evidence_expiry date,
  satisfied_at  timestamptz,
  satisfied_by  uuid REFERENCES platform.app_user(id),
  satisfied_note text,
  note          text,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lease_obligation_kind_chk
    CHECK (kind IN ('insurance','certificate','inspection','report','maintenance','payment','licence','other')),
  CONSTRAINT lease_obligation_responsible_chk CHECK (responsible IN ('lessee','council','both'))
);
CREATE INDEX IF NOT EXISTS idx_lease_obligation_lease ON property.lease_obligation (lease_id);
CREATE INDEX IF NOT EXISTS idx_lease_obligation_due
  ON property.lease_obligation (due_date) WHERE satisfied_at IS NULL;

-- --- 5. The legal document register ---------------------------------------
/* Deeds, agreements, contracts and land titles, which is the requirement's own
 * list. Three things it asks for that are easy to get wrong:
 *
 * THE PHYSICAL LOCATION OF THE ORIGINAL, alongside the digital copy. A land
 * title or an executed deed under seal has an original that matters, and a
 * council that has scanned it and cannot say which safe it is in has lost it in
 * every practical sense.
 *
 * ACTION DATES AND EXPIRY DATES, which are different: an action date is when
 * somebody has to do something about the document (exercise an option, review a
 * deed, give notice), and an expiry is when it stops operating. Both get
 * reminders and they are not the same reminder.
 *
 * VERSION CONTROL over superseded documents for a single agreement. A chain,
 * not an overwrite. */
CREATE TABLE IF NOT EXISTS property.legal_document (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference     text NOT NULL,
  category      text NOT NULL DEFAULT 'agreement',
  title         text NOT NULL,
  description   text,
  -- Who it is with. Named, and linked where the other party is in a register.
  parties       text,
  party_customer_id uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  party_creditor_id uuid REFERENCES property.ap_creditor(id) ON DELETE SET NULL,
  -- What it is about, where that is a record in this product.
  property_id   uuid REFERENCES property.property(id) ON DELETE SET NULL,
  parcel_id     uuid REFERENCES property.parcel(id) ON DELETE SET NULL,
  lease_id      uuid REFERENCES property.lease_agreement(id) ON DELETE SET NULL,
  contract_id   uuid REFERENCES property.procurement_contract(id) ON DELETE SET NULL,
  executed_date date,
  commenced_date date,
  -- The two different dates. See the header.
  action_date   date,
  action_detail text,
  expiry_date   date,
  notice_days   int,
  -- WHERE THE ORIGINAL IS.
  original_held boolean NOT NULL DEFAULT true,
  physical_location text,
  custodian     text,
  -- The version chain.
  version_no    int NOT NULL DEFAULT 1,
  supersedes_id uuid REFERENCES property.legal_document(id) ON DELETE SET NULL,
  superseded_by uuid REFERENCES property.legal_document(id) ON DELETE SET NULL,
  state         text NOT NULL DEFAULT 'current',
  -- Governance material is restricted by the module's own permission; this flag
  -- is the council's own marking on the record, which the screen shows.
  is_confidential boolean NOT NULL DEFAULT false,
  -- When the records officer was told it can go to the business classification
  -- scheme, which the requirement asks the product to notify about.
  archive_ready_at timestamptz,
  records_notified_at timestamptz,
  notes         text,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT legal_document_reference_uq UNIQUE (reference),
  CONSTRAINT legal_document_category_chk
    CHECK (category IN ('deed','agreement','contract','land_title','easement','covenant',
                        'court_order','licence','memorandum','policy','other')),
  CONSTRAINT legal_document_state_chk
    CHECK (state IN ('draft','current','superseded','expired','terminated','archived'))
);
CREATE INDEX IF NOT EXISTS idx_legal_document_category ON property.legal_document (category, state);
CREATE INDEX IF NOT EXISTS idx_legal_document_action
  ON property.legal_document (action_date) WHERE state = 'current' AND action_date IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_legal_document_expiry
  ON property.legal_document (expiry_date) WHERE state = 'current' AND expiry_date IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_legal_document_property ON property.legal_document (property_id);
CREATE INDEX IF NOT EXISTS idx_legal_document_chain ON property.legal_document (supersedes_id);

-- --- 6. The module's settings ---------------------------------------------
CREATE TABLE IF NOT EXISTS property.register_settings (
  id            int PRIMARY KEY DEFAULT 1,
  -- Where a cemetery fee and a lease charge post. Left NULL on arrival for the
  -- reason every other module leaves an account NULL: an account that arrives in
  -- a seed is a decision nobody made, and the service refuses rather than
  -- posting somewhere plausible.
  cemetery_revenue_account_id uuid REFERENCES property.gl_account(id) ON DELETE SET NULL,
  lease_revenue_account_id uuid REFERENCES property.gl_account(id) ON DELETE SET NULL,
  -- Days before a date the responsible officer is told.
  cemetery_right_notice_days int NOT NULL DEFAULT 90,
  lease_end_notice_days int NOT NULL DEFAULT 180,
  lease_obligation_notice_days int NOT NULL DEFAULT 30,
  legal_action_notice_days int NOT NULL DEFAULT 30,
  -- Where a legal document ready for archiving is reported.
  records_notify_email text,
  -- The ABS series a CPI review reads, as a note on the screen rather than as a
  -- feed: the series a lease names is the lease's own term.
  cpi_series_note text,
  created_by    uuid REFERENCES platform.app_user(id),
  updated_by    uuid REFERENCES platform.app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT register_settings_one_row CHECK (id = 1)
);
INSERT INTO property.register_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- --- 7. Sequences ---------------------------------------------------------
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('CEMETERY_RIGHT_NUMBER',  'Right of burial number',  'ROB', 1, 5),
  ('INTERMENT_NUMBER',       'Interment number',        'INT', 1, 5),
  ('LEASE_NUMBER',           'Lease or licence number',  'L',  1, 5),
  ('LEGAL_DOCUMENT_NUMBER',  'Legal document number',   'LD',  1, 5)
ON CONFLICT (code) DO NOTHING;

-- --- 8. Timestamps --------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cemetery','cemetery_section','cemetery_plot','cemetery_right',
                           'cemetery_interment','cemetery_memorial',
                           'lease_agreement','lease_option','lease_charge','lease_invoice',
                           'lease_review','lease_obligation','legal_document','register_settings']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_' || t || '_ts') THEN
      EXECUTE format(
        'CREATE TRIGGER trg_%s_ts BEFORE INSERT OR UPDATE ON property.%I '
        || 'FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t, t);
    END IF;
  END LOOP;
END $$;

-- --- 9. The audit trail ---------------------------------------------------
/* One statement each, because db/attributiontest.js reads the migrations with a
 * regular expression and a trigger created inside a format() string is invisible
 * to it. The requirement here is explicit: a full audit trail for every record,
 * capturing the user, the timestamp and the before and after values. */
DROP TRIGGER IF EXISTS trg_audit_cemetery ON property.cemetery;
CREATE TRIGGER trg_audit_cemetery AFTER INSERT OR UPDATE OR DELETE ON property.cemetery
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_cemetery_section ON property.cemetery_section;
CREATE TRIGGER trg_audit_cemetery_section AFTER INSERT OR UPDATE OR DELETE ON property.cemetery_section
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_cemetery_plot ON property.cemetery_plot;
CREATE TRIGGER trg_audit_cemetery_plot AFTER INSERT OR UPDATE OR DELETE ON property.cemetery_plot
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_cemetery_right ON property.cemetery_right;
CREATE TRIGGER trg_audit_cemetery_right AFTER INSERT OR UPDATE OR DELETE ON property.cemetery_right
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_cemetery_interment ON property.cemetery_interment;
CREATE TRIGGER trg_audit_cemetery_interment AFTER INSERT OR UPDATE OR DELETE ON property.cemetery_interment
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_cemetery_memorial ON property.cemetery_memorial;
CREATE TRIGGER trg_audit_cemetery_memorial AFTER INSERT OR UPDATE OR DELETE ON property.cemetery_memorial
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_lease_agreement ON property.lease_agreement;
CREATE TRIGGER trg_audit_lease_agreement AFTER INSERT OR UPDATE OR DELETE ON property.lease_agreement
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_lease_option ON property.lease_option;
CREATE TRIGGER trg_audit_lease_option AFTER INSERT OR UPDATE OR DELETE ON property.lease_option
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_lease_charge ON property.lease_charge;
CREATE TRIGGER trg_audit_lease_charge AFTER INSERT OR UPDATE OR DELETE ON property.lease_charge
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_lease_invoice ON property.lease_invoice;
CREATE TRIGGER trg_audit_lease_invoice AFTER INSERT OR UPDATE OR DELETE ON property.lease_invoice
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_lease_review ON property.lease_review;
CREATE TRIGGER trg_audit_lease_review AFTER INSERT OR UPDATE OR DELETE ON property.lease_review
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_lease_obligation ON property.lease_obligation;
CREATE TRIGGER trg_audit_lease_obligation AFTER INSERT OR UPDATE OR DELETE ON property.lease_obligation
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_legal_document ON property.legal_document;
CREATE TRIGGER trg_audit_legal_document AFTER INSERT OR UPDATE OR DELETE ON property.legal_document
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_register_settings ON property.register_settings;
CREATE TRIGGER trg_audit_register_settings AFTER INSERT OR UPDATE OR DELETE ON property.register_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
