-- =============================================================================
-- 0203 — Council Meeting Management: the COMPLIANCE layer and the calendar.
--
-- This is the first of three migrations for the governance module (0203 rules
-- and meetings, 0204 reports, 0205 the meeting itself and what is published
-- from it). It deliberately comes first because everything above it asks this
-- layer a question before it will let a person do anything:
--
--     "May this happen yet, and by when did it have to happen?"
--
-- ---- WHY THE RULES ARE DATA AND NOT CODE ------------------------------------
-- The product specification is written against the NSW Local Government Act
-- 1993, the Local Government (General) Regulation and the Office of Local
-- Government's Model Code of Meeting Practice. Every other state has an
-- equivalent Act with different numbers in it — Victoria's Local Government Act
-- 2020 and its Governance Rules, Queensland's Local Government Regulation 2012,
-- and so on. A notice period of three days is therefore a FACT ABOUT NSW, not a
-- fact about council meetings, and the moment it is written into a service it
-- has to be found and edited in TypeScript to sell the product across a border.
--
-- So the notice periods, the quorum rule, the publication timeframes, the
-- business-paper cut-off and the grounds on which a meeting may be closed to the
-- public all live in `governance_ruleset` and `governance_closure_ground`, keyed
-- by jurisdiction, and the shipped NSW ruleset is a SEED row like any other. A
-- council in another state gets a second row, not a second build.
--
-- ---- WHY THE NOTICE CLOCK IS BUSINESS DAYS, AND WHOSE HOLIDAYS -------------
-- A statutory notice period is not a count of squares on a wall calendar. LGERP
-- already owns the only correct answer to "is this a working day here": migration
-- 0202 and apps/api/src/public-holidays/holiday-rules.ts compute
-- property.public_holiday for all eight states and territories, from the statutes,
-- with the council's own jurisdiction on platform.council. Counting calendar days
-- in the governance module — or, worse, keeping a second list of holidays beside
-- the one payroll reads — would mean an agenda published on Good Friday looked
-- compliant.
--
-- `property.add_business_days` and `property.business_days_between` below are the
-- single implementation, in SQL so that a service, a view and a report all get
-- the same answer. They read the register the payroll engine reads.
--
--   WHICH ROWS COUNT. Only holiday_kind='public' with no region. A NSW/ACT August
--   BANK holiday binds banks, not councils, so council staff are at their desks
--   and the business-paper clock keeps running. A PART_DAY holiday (SA/NT from
--   19:00) is a working day for the purposes of a deadline that falls at 5pm. A
--   REGIONAL show day closes one district, and the register cannot tell us which
--   district this council is in — counting it would stop the clock statewide,
--   which is worse than not counting it. A council that does observe one can add
--   it as a statewide manual row; that is a deliberate, visible act.
--
-- ---- WHAT ELSE IS IN HERE ---------------------------------------------------
--   councillor            The elected body. Points AT property.customer rather
--                         than copying it — see the note on the table.
--   meeting_type          Ordinary / extraordinary / committee, each carrying the
--                         notice rule it is governed by.
--   gov_meeting           One meeting, with the two deadlines that the rest of
--                         the module enforces stamped on it at creation time.
--   agenda_section        The configurable running order (mayoral minutes,
--                         notices of motion, then reports in department order).
--   gov_settings          The council's own choices — ruleset, default template,
--                         cut-off time of day, and the transcription seam.
--
-- Additive and idempotent throughout.
-- =============================================================================

-- ---- 1. Business days -------------------------------------------------------

/** Is this a working day for a council in `juris`? See the note above for which
 *  kinds of holiday count and why the other three deliberately do not. */
CREATE OR REPLACE FUNCTION property.is_business_day(d date, juris text DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT extract(isodow FROM d) < 6
     AND NOT EXISTS (
           SELECT 1 FROM property.public_holiday h
            WHERE h.holiday_date = d
              AND h.is_observed
              AND h.holiday_kind = 'public'
              AND h.region IS NULL
              AND h.jurisdiction = property.state_code(COALESCE(juris, property.council_state_code())));
$$;

/**
 * Move `n` business days from `d` — forward for a positive n, BACKWARD for a
 * negative one, which is the direction every deadline in this module runs in
 * ("three business days before the meeting").
 *
 * The starting day is never counted, so add_business_days(friday, 1) is the
 * following Monday and add_business_days(monday, -1) is the preceding Friday.
 * That is the convention the Act uses for "at least n days before".
 *
 * Bounded at ten years so a bad parameter cannot spin: a governance deadline is
 * measured in days, and anything asking for four thousand of them is a defect,
 * not a requirement.
 */
CREATE OR REPLACE FUNCTION property.add_business_days(d date, n int, juris text DEFAULT NULL)
RETURNS date LANGUAGE plpgsql STABLE AS $$
DECLARE
  step int  := CASE WHEN n < 0 THEN -1 ELSE 1 END;
  togo int  := abs(COALESCE(n, 0));
  cur  date := d;
  spun int  := 0;
BEGIN
  IF d IS NULL THEN RETURN NULL; END IF;
  IF togo = 0 THEN RETURN d; END IF;
  IF togo > 3650 THEN
    RAISE EXCEPTION 'add_business_days: % is not a plausible number of days', n;
  END IF;
  WHILE togo > 0 LOOP
    cur := cur + step;
    spun := spun + 1;
    IF spun > 20000 THEN RAISE EXCEPTION 'add_business_days did not terminate'; END IF;
    IF property.is_business_day(cur, juris) THEN togo := togo - 1; END IF;
  END LOOP;
  RETURN cur;
END $$;

/** How many business days lie between two dates, counting neither endpoint.
 *  Negative when `b` is before `a`, so it reads as a signed distance. */
CREATE OR REPLACE FUNCTION property.business_days_between(a date, b date, juris text DEFAULT NULL)
RETURNS int LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN a IS NULL OR b IS NULL THEN NULL
    WHEN b >= a THEN (SELECT count(*)::int FROM generate_series(a + 1, b, interval '1 day') g
                       WHERE property.is_business_day(g::date, juris))
    ELSE          -(SELECT count(*)::int FROM generate_series(b + 1, a, interval '1 day') g
                       WHERE property.is_business_day(g::date, juris))
  END;
$$;

COMMENT ON FUNCTION property.add_business_days(date, int, text) IS
  'Statutory day arithmetic for the governance module. Reads property.public_holiday (migration 0202) so the notice clock and the payroll engine agree about what a working day is.';

-- ---- 2. The compliance ruleset ---------------------------------------------
-- One row per jurisdiction. The NSW row ships in db/seed/0091.
CREATE TABLE IF NOT EXISTS property.governance_ruleset (
  id                            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  jurisdiction                  text NOT NULL,
  name                          text NOT NULL,
  legislation                   text,
  -- Notice of meeting. NSW LGA 1993 s 9(1): notice of an ordinary meeting and
  -- the business to be transacted must be given at least 3 days before.
  notice_days_ordinary          int  NOT NULL DEFAULT 3,
  notice_days_extraordinary     int  NOT NULL DEFAULT 2,
  notice_basis                  text NOT NULL DEFAULT 'business',
  -- The business-paper cut-off: how many days before the meeting a report has to
  -- have been AUTHORISED to reach the agenda without an exception. This is the
  -- council's own administrative deadline, sitting inside the statutory one.
  business_paper_cutoff_days    int  NOT NULL DEFAULT 5,
  -- Publication. Agenda available to the public before; minutes after.
  agenda_publish_days_before    int  NOT NULL DEFAULT 3,
  minutes_publish_days_after    int  NOT NULL DEFAULT 10,
  -- Quorum. NSW LGA 1993 s 368: a majority of the councillors holding office.
  quorum_basis                  text NOT NULL DEFAULT 'majority',
  quorum_fixed                  int,
  quorum_enforced               boolean NOT NULL DEFAULT true,
  -- Interests. NSW: a pecuniary interest must be declared AND the councillor
  -- must leave the chamber; other states word this differently.
  interest_declaration_required boolean NOT NULL DEFAULT true,
  pecuniary_interest_excludes   boolean NOT NULL DEFAULT true,
  -- Minutes are confirmed at the following meeting rather than on the night.
  minutes_confirmation_required boolean NOT NULL DEFAULT true,
  -- Free-form extras a jurisdiction needs that these columns do not name, so a
  -- new state does not need a migration to be configurable.
  extra                         jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active                     boolean NOT NULL DEFAULT true,
  created_by                    uuid,
  created_at                    timestamptz NOT NULL DEFAULT now(),
  updated_at                    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT governance_ruleset_basis_chk  CHECK (notice_basis IN ('business','calendar')),
  CONSTRAINT governance_ruleset_quorum_chk CHECK (quorum_basis IN ('majority','fixed','two_thirds'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_governance_ruleset_juris
    ON property.governance_ruleset (jurisdiction) WHERE is_active;

/**
 * The grounds on which a meeting may be closed to the public, and the WORDS the
 * resolution to close has to use.
 *
 * NSW s 10A(2)(a)–(g) is the shipped set. The wording matters as much as the
 * ground: the Act requires the resolution to state the ground AND the reason
 * why the item is confidential, and a closure recorded without that wording is a
 * defect an auditor finds later. Holding the wording here means the resolution
 * text can be produced by the system rather than remembered by an officer at
 * 9pm.
 */
CREATE TABLE IF NOT EXISTS property.governance_closure_ground (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ruleset_id         uuid NOT NULL REFERENCES property.governance_ruleset(id) ON DELETE CASCADE,
  code               text NOT NULL,               -- '10A(2)(a)'
  short_name         text NOT NULL,               -- 'Personnel matters'
  description        text NOT NULL,
  resolution_wording text NOT NULL,
  requires_public_interest_statement boolean NOT NULL DEFAULT true,
  sort_order         int  NOT NULL DEFAULT 0,
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_closure_ground_code
    ON property.governance_closure_ground (ruleset_id, code);

-- ---- 3. The elected body ----------------------------------------------------
/**
 * A councillor.
 *
 * DELIBERATE REUSE, and the reason the table is this thin: an elected member is
 * already in this database twice over. They are a `property.customer` with
 * is_councillor set (migration 0147), which is how the Councillor Requests
 * module — 0157, where a councillor request IS a service request whose type is
 * kind='councillor' — knows who they are, and which gives them a portal account
 * to sign in to. Some of them are also a `platform.app_user`. This table adds
 * only what the MEETING needs and nothing that either of those already holds: a
 * term, a ward, whether they chair, and a place for votes to point at.
 *
 * customer_id is therefore the join that makes §10 work in both directions — a
 * resolution can be linked to the councillor request that prompted it, and a
 * councillor can be shown which of their own requests became a formal report.
 */
CREATE TABLE IF NOT EXISTS property.councillor (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  app_user_id   uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  full_name     text NOT NULL,
  ward          text,
  party         text,
  is_mayor      boolean NOT NULL DEFAULT false,
  is_deputy_mayor boolean NOT NULL DEFAULT false,
  email         text,
  phone         text,
  term_start    date,
  term_end      date,
  is_active     boolean NOT NULL DEFAULT true,
  sort_order    int NOT NULL DEFAULT 0,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_councillor_customer ON property.councillor(customer_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_councillor_customer
    ON property.councillor (customer_id) WHERE customer_id IS NOT NULL;

-- ---- 4. Meeting types -------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.meeting_type (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           text NOT NULL UNIQUE,
  name           text NOT NULL,
  category       text NOT NULL DEFAULT 'ordinary',
  -- Which notice rule on the ruleset governs it.
  notice_rule    text NOT NULL DEFAULT 'ordinary',
  -- A committee may have its own quorum; NULL means "use the ruleset".
  quorum_override int,
  -- Committees of a council are open to the public in the same way; a workshop
  -- is not a meeting at all. Held here so a council can say so per type.
  is_public      boolean NOT NULL DEFAULT true,
  minutes_confirmed_by_type_id uuid REFERENCES property.meeting_type(id) ON DELETE SET NULL,
  sort_order     int NOT NULL DEFAULT 0,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meeting_type_cat_chk    CHECK (category IN ('ordinary','extraordinary','committee','workshop')),
  CONSTRAINT meeting_type_notice_chk CHECK (notice_rule IN ('ordinary','extraordinary'))
);

-- ---- 5. The meeting ---------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS meta.seq_gov_meeting;
CREATE SEQUENCE IF NOT EXISTS meta.seq_gov_report;
CREATE SEQUENCE IF NOT EXISTS meta.seq_gov_resolution;
CREATE SEQUENCE IF NOT EXISTS meta.seq_gov_action;

/**
 * One meeting.
 *
 * The two deadline columns are the point of the table. They are computed ONCE,
 * when the meeting is created or its date moves, from the ruleset and the
 * business-day functions above, and then stamped here — so every later question
 * ("is this report late?", "was notice given in time?") is answered against a
 * value that is visible on the record rather than recomputed from whatever the
 * holiday table happens to say today. A council that moves a meeting recomputes
 * them, and that is an auditable change to this row.
 */
CREATE TABLE IF NOT EXISTS property.gov_meeting (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference               text UNIQUE,
  meeting_type_id         uuid NOT NULL REFERENCES property.meeting_type(id),
  ruleset_id              uuid REFERENCES property.governance_ruleset(id),
  title                   text NOT NULL,
  meeting_date            date NOT NULL,
  start_time              time NOT NULL DEFAULT '18:00',
  location                text,
  status                  text NOT NULL DEFAULT 'planned',
  -- The deadlines, in this council's own business days.
  notice_due_by           date,
  notice_given_at         timestamptz,
  business_paper_cutoff_at timestamptz,
  agenda_due_by           date,
  minutes_due_by          date,
  -- Publication stamps. NULL means "not yet".
  agenda_published_at     timestamptz,
  agenda_published_by     uuid,
  minutes_published_at    timestamptz,
  minutes_confirmed_at    timestamptz,
  minutes_confirmed_meeting_id uuid REFERENCES property.gov_meeting(id) ON DELETE SET NULL,
  -- Live meeting.
  opened_at               timestamptz,
  closed_at               timestamptz,
  chair_councillor_id     uuid REFERENCES property.councillor(id) ON DELETE SET NULL,
  quorum_required         int,
  recording_url           text,
  recording_started_at    timestamptz,
  created_by              uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_meeting_status_chk CHECK (status IN
    ('planned','agenda_draft','agenda_published','in_progress','closed','minutes_published','confirmed','cancelled'))
);
CREATE INDEX IF NOT EXISTS idx_gov_meeting_date   ON property.gov_meeting(meeting_date);
CREATE INDEX IF NOT EXISTS idx_gov_meeting_status ON property.gov_meeting(status);

-- Attendance and apologies, per meeting. Quorum at an ITEM is recorded on the
-- agenda item (0205); this is the register of who was in the room at all.
CREATE TABLE IF NOT EXISTS property.gov_meeting_attendance (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_id     uuid NOT NULL REFERENCES property.gov_meeting(id) ON DELETE CASCADE,
  councillor_id  uuid NOT NULL REFERENCES property.councillor(id) ON DELETE CASCADE,
  status         text NOT NULL DEFAULT 'present',
  arrived_at     timestamptz,
  left_at        timestamptz,
  note           text,
  recorded_by    uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_attendance_status_chk CHECK (status IN ('present','apology','absent','leave_of_absence')),
  CONSTRAINT gov_attendance_uq UNIQUE (meeting_id, councillor_id)
);

-- ---- 6. The running order ---------------------------------------------------
/**
 * The order of business. Configurable, because councils differ: some take
 * notices of motion before reports, some after; some group reports by
 * directorate and some by report number.
 *
 * `orders_by` says how the items WITHIN a section are sequenced —
 * 'manual' keeps the order the governance officer put them in, 'department'
 * sorts by the org unit's own sort_order (migration 0158), so "reports in
 * department order" is read from the org chart rather than typed a second time.
 */
CREATE TABLE IF NOT EXISTS property.agenda_section (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_type_id uuid REFERENCES property.meeting_type(id) ON DELETE CASCADE,
  code            text NOT NULL,
  label           text NOT NULL,
  sort_order      int  NOT NULL DEFAULT 0,
  orders_by       text NOT NULL DEFAULT 'manual',
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agenda_section_orders_chk CHECK (orders_by IN ('manual','department','report_number'))
);
-- One row per code per type, and one "applies to every type" row per code.
CREATE UNIQUE INDEX IF NOT EXISTS ux_agenda_section_typed
    ON property.agenda_section (meeting_type_id, code) WHERE meeting_type_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_agenda_section_default
    ON property.agenda_section (code) WHERE meeting_type_id IS NULL;

-- ---- 7. The council's own governance settings -------------------------------
CREATE TABLE IF NOT EXISTS property.gov_settings (
  id                      int PRIMARY KEY DEFAULT 1,
  ruleset_id              uuid REFERENCES property.governance_ruleset(id),
  default_template_id     uuid,
  default_chain_id        uuid,
  -- The time of day the business-paper cut-off falls on its computed date.
  cutoff_time             time NOT NULL DEFAULT '17:00',
  -- Minute wording house style, handed to the language model as guidance.
  minute_style            text,
  -- THE TRANSCRIPTION SEAM (§8.1). Nothing here calls a speech-to-text service:
  -- this install has no such provider and no internet. These columns exist so
  -- that when one is attached, the module already knows where to look, and so
  -- that the UI can say "no transcription provider is configured" out loud
  -- instead of a transcript never appearing for reasons nobody can see.
  transcription_provider  text,
  transcription_endpoint  text,
  transcription_api_key   text,
  ai_minutes_enabled      boolean NOT NULL DEFAULT true,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_settings_singleton CHECK (id = 1)
);
INSERT INTO property.gov_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ---- 8. Timestamps + audit --------------------------------------------------
-- §12 requires a full audit log of every edit, approval and status change. The
-- pattern is migration 0188's: audit.log_change_ex on the tables whose history
-- somebody will one day have to defend.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['governance_ruleset','councillor','meeting_type','gov_meeting',
                           'gov_meeting_attendance','gov_settings'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s
                    FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['governance_ruleset','gov_meeting','gov_settings','councillor'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s
                    FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex(''id'', '''')', t);
  END LOOP;
END $$;

COMMENT ON TABLE property.governance_ruleset IS
  'Per-jurisdiction meeting compliance rules — notice periods, quorum, publication timeframes, the business-paper cut-off. Seeded for NSW; another state is another ROW, not another build.';
COMMENT ON TABLE property.councillor IS
  'The elected body. Points at property.customer (is_councillor) rather than copying it, so a resolution and the councillor request that prompted it are the same person''s records.';
