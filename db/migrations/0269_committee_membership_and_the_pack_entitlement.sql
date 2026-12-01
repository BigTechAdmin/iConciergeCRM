/* ---------------------------------------------------------------------------
 * A COMMITTEE IS A THING, AND MEMBERSHIP OF IT IS AN ENTITLEMENT TO CLOSED
 * SESSION PAPERS.
 *
 * WHAT WAS WRONG. Migration 0203 made a committee meeting expressible but not a
 * committee: property.gov_meeting points at property.meeting_type, and a
 * committee existed only as a meeting_type row whose category is 'committee'
 * (seed 0091 seeds two of them, CTTE and S355, and until this migration nothing
 * referenced either). There was therefore nowhere to record who sits on a
 * committee, and CouncillorService.pack() consequently handed EVERY serving
 * councillor EVERY published meeting's confidential pack, including the closed
 * session papers of every committee they are not on. That is the single widest
 * over-grant in the product: a councillor who is not a member of the Audit, Risk
 * and Improvement Committee could read its closed session business in full.
 *
 * WHAT THIS MIGRATION DOES. It makes the committee a first class record, records
 * membership against it with a date range, and puts the entitlement rule in the
 * DATABASE as one STABLE function so that every caller (the councillor's pack,
 * the councillor's meeting list, and the notification raised when an agenda is
 * published) reads the same rule. The rule is not in TypeScript because a
 * TypeScript helper can be forgotten by a new call site, for the same reason
 * migration 0265 put the service request search text in the database rather than
 * in five service methods.
 *
 * ================== THE TWO RULINGS THIS ENCODES ==========================
 *
 * The product owner decided both of these, and neither is for a later reader to
 * quietly widen. They are written here because this is where the rule lives.
 *
 * RULING 1. The Mayor is an ex officio member of every committee. The Deputy
 * Mayor is NOT: the Deputy gets only the committees they are actually a member
 * of. The reasoning is that the office of Mayor carries the whole of the
 * council's business, and a Mayor who had to be added to eleven committees by
 * hand would sooner or later be missing from one of them on the night it
 * mattered. The Deputy Mayor's office carries no such thing: it is a standing
 * arrangement for the chair of the council meeting, not a seat on everything.
 *
 * That ruling is expressed as property.committee.mayor_ex_officio, DEFAULT true,
 * so the Mayor is entitled everywhere without anybody doing anything, and
 * overridable per committee because councils differ: an Audit, Risk and
 * Improvement Committee under the NSW guidelines is deliberately constituted
 * WITHOUT the Mayor, and a council must be able to say so in its own data rather
 * than ask for a code change. Staff can still add the Mayor, or the Deputy,
 * explicitly as an ordinary member, and that membership stands on its own.
 *
 * There is no is_deputy_mayor branch anywhere in the function below, and there
 * must never be one. "The Mayor or the Deputy" is the most likely way for this
 * rule to be widened by accident, so db/governancetest.js asserts the Deputy
 * Mayor's refusal explicitly.
 *
 * RULING 2. A councillor who is not a member sees the meeting LISTED, with the
 * public agenda, and a sentence saying they are not a member of that committee.
 * Not a bare refusal, and not an invisible meeting. This mirrors what the product
 * already does with a confidential report in the register: the row is listed and
 * the content is withheld with the reason attached. The reasoning is that a
 * councillor must never be unable to tell WHICH of these is true: that they are
 * not a member, that the agenda is not published yet, or that the meeting was
 * cancelled. An empty list answers all three the same way, which is the failure
 * mode that gets a governance team accused of hiding a meeting.
 *
 * Ruling 2 is implemented in apps/api/src/governance/councillor.service.ts. The
 * public half of that response is taken from the three views in migration 0205,
 * never from a fresh is_confidential predicate, for the reason given in the note
 * at the top of 0205: the moment the rule is written in two places it is a rule
 * that can be right in one of them. A councillor who is not a member of the
 * committee is, for that meeting's closed session, exactly a member of the
 * public, so they read what the public reads.
 *
 * =========== WHAT "SERVING" MEANS, AND THE GAP THAT WAS IN IT ==============
 *
 * require() in councillor.service.ts checked is_active, customer.is_councillor
 * and term_end, and did NOT check term_start. A councillor whose term had not
 * begun therefore already held the confidential pack: in NSW the declaration of
 * office is taken at the first meeting after the election, and the register is
 * normally loaded before that, so the window was real rather than theoretical.
 * property.gov_serving_councillor_id below is now the ONLY definition of
 * serving, and it checks both ends of the term.
 * ------------------------------------------------------------------------- */

-- ---- 1. The committee -------------------------------------------------------
/**
 * A committee of the council.
 *
 * WHY A TABLE AND NOT A MEETING TYPE. property.meeting_type says what kind of
 * MEETING this is (ordinary, extraordinary, committee, workshop) and carries the
 * notice rule and the quorum override that follow from that. A committee is not a
 * kind of meeting, it is a BODY: it has members, terms of reference, and a
 * lifetime longer than any one of its meetings. Two meetings of the same
 * committee share a meeting_type row today, which is exactly why membership had
 * nowhere to live.
 *
 * `kind` is a different axis from meeting_type.category and does not duplicate
 * it. category answers "how much notice does this meeting need"; kind answers
 * "what sort of body is this", which is what decides whose instrument constitutes
 * it and what it may decide:
 *
 *   committee  a committee of the council under s 355(b) of the Local Government
 *              Act 1993, constituted by resolution, which may hold delegated
 *              functions.
 *   s355       a section 355 committee operating a facility or a function on the
 *              council's behalf (a hall committee, a showground trust). Often has
 *              community members who are not councillors, which is why
 *              committee_member points at property.councillor and is silent
 *              about everybody else: only a councillor can be entitled to the
 *              council's own closed session papers through this table.
 *   advisory   an advisory committee that recommends and does not decide.
 */
CREATE TABLE IF NOT EXISTS property.committee (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code               text NOT NULL UNIQUE,
  name               text NOT NULL,
  kind               text NOT NULL DEFAULT 'committee',
  terms_of_reference text,
  /* RULING 1, as data. See the header. Defaulted ON so the Mayor is entitled
     everywhere without an administrative act, and overridable so a council can
     constitute a committee without her. */
  mayor_ex_officio   boolean NOT NULL DEFAULT true,
  is_active          boolean NOT NULL DEFAULT true,
  sort_order         int NOT NULL DEFAULT 0,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT committee_kind_chk CHECK (kind IN ('committee','s355','advisory'))
);
CREATE INDEX IF NOT EXISTS idx_committee_active ON property.committee (sort_order, name) WHERE is_active;

COMMENT ON TABLE property.committee IS
  'A committee of the council as a BODY, not as a meeting type. Membership of it is an entitlement to that committee''s closed session papers, so every change to it is audited. See migration 0269.';
COMMENT ON COLUMN property.committee.mayor_ex_officio IS
  'The Mayor is an ex officio member of this committee. Defaulted true (the Mayor holds the whole of the council''s business); set false for a committee deliberately constituted without her, such as an Audit, Risk and Improvement Committee. There is no equivalent for the Deputy Mayor, by decision, not by omission.';

-- ---- 2. Membership ----------------------------------------------------------
/**
 * Who sits on a committee, and when they did.
 *
 * MODELLED ON property.property_role (migration 0007), which is how this product
 * already expresses membership as entitlement: a join table, a date range, an
 * is_current flag, and a predicate in the SQL of every read that depends on it
 * rather than a permission cached anywhere.
 *
 * THE DATE RANGE IS THE FACT; is_current IS A STATEMENT OF INTENT. The
 * entitlement function requires BOTH, which means the flag can only ever
 * withhold and never grant. That combination is deliberate:
 *
 *   * A councillor who comes off a committee loses the pack because
 *     CURRENT_DATE moved past end_date, at the next read, with nobody having to
 *     remember to clear anything. An entitlement that depends on a flag somebody
 *     clears is an entitlement that outlives the appointment.
 *   * A membership marked not current is refused even if its dates still look
 *     open, because the safe direction to be wrong in, on a table that grants
 *     access to closed session papers, is closed.
 *
 * A councillor may hold only one CURRENT membership of a committee at a time
 * (the partial unique index), while their historical rows stay on the record. A
 * membership is ENDED, never deleted, for the same reason: the question a
 * council has to answer later is "who was entitled to read this on the night",
 * and a deleted row cannot answer it.
 */
CREATE TABLE IF NOT EXISTS property.committee_member (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  committee_id  uuid NOT NULL REFERENCES property.committee(id) ON DELETE CASCADE,
  councillor_id uuid NOT NULL REFERENCES property.councillor(id) ON DELETE CASCADE,
  role          text NOT NULL DEFAULT 'member',
  start_date    date NOT NULL DEFAULT current_date,
  end_date      date,
  is_current    boolean NOT NULL DEFAULT true,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT committee_member_role_chk  CHECK (role IN ('chair','deputy_chair','member')),
  CONSTRAINT committee_member_range_chk CHECK (end_date IS NULL OR end_date >= start_date)
);

/* THE INDEX THE ENTITLEMENT CHECK RUNS ON. A councillor opens their meeting list
   and their packs many times a day, and the list evaluates the rule once per
   meeting row, so the membership probe has to be an index lookup rather than a
   scan. This index serves that probe (committee_id, councillor_id, is_current)
   AND enforces one current membership per person per committee, which is the
   same pair of columns, so the council pays for one index and not two. */
CREATE UNIQUE INDEX IF NOT EXISTS ux_committee_member_current
    ON property.committee_member (committee_id, councillor_id) WHERE is_current;
/* The other direction: "which committees is this councillor on", which is what a
   staff screen and a councillor's own profile both ask. */
CREATE INDEX IF NOT EXISTS idx_committee_member_councillor
    ON property.committee_member (councillor_id) WHERE is_current;
/* Every row including the ended ones, for the history a committee screen shows. */
CREATE INDEX IF NOT EXISTS idx_committee_member_committee
    ON property.committee_member (committee_id, start_date DESC);

COMMENT ON TABLE property.committee_member IS
  'Committee membership, which IS the entitlement to that committee''s confidential meeting papers. Evaluated against CURRENT_DATE at read time (see property.gov_may_read_pack), never cached on a session or a token. Ended, never deleted.';
COMMENT ON COLUMN property.committee_member.end_date IS
  'The day the appointment ends, inclusive. The entitlement lapses the day after, at the next read, with nothing cleared by hand.';
COMMENT ON COLUMN property.committee_member.is_current IS
  'Staff''s own statement that this appointment stands. Required by the entitlement check IN ADDITION to the date range, so it can only ever withhold access, never grant it.';

-- ---- 3. The meeting's committee ---------------------------------------------
/**
 * Which committee's meeting this is.
 *
 * NULLABLE, and that is the model rather than an omission. An ordinary or
 * extraordinary meeting of the whole council has no committee, and a workshop has
 * none, and those are exactly the cases where every serving councillor is
 * entitled. NULL therefore means "the whole council", which is why the
 * entitlement function grants on NULL rather than refusing on it.
 */
ALTER TABLE property.gov_meeting
  ADD COLUMN IF NOT EXISTS committee_id uuid REFERENCES property.committee(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_gov_meeting_committee
    ON property.gov_meeting (committee_id) WHERE committee_id IS NOT NULL;

COMMENT ON COLUMN property.gov_meeting.committee_id IS
  'The committee whose meeting this is, or NULL for a meeting of the whole council (and for a workshop). NULL is what makes every serving councillor entitled to the pack, so it is never a default that happens to be there: see the consistency trigger below.';

/**
 * ---- WHAT IS ENFORCED BETWEEN committee_id AND meeting_type.category, AND
 *      WHAT IS DELIBERATELY NOT ----------------------------------------------
 *
 * A CHECK constraint cannot read another table, so this is a trigger. Two of the
 * four categories are constrained and two are not, and the asymmetry is the point:
 *
 *   category = 'committee'  MUST carry a committee_id. This is the direction that
 *     matters, because a committee meeting with no committee is a meeting every
 *     serving councillor may read the closed session of. In other words, the
 *     exact over-grant this migration exists to close would come straight back as
 *     a data entry mistake. Refusing it is worth the friction.
 *
 *   category IN ('ordinary','workshop')  MUST NOT carry one. An ordinary meeting
 *     is the whole council by definition, and a workshop is not a meeting of a
 *     body at all. A committee here would be a narrowing of entitlement nobody
 *     intended.
 *
 *   category = 'extraordinary'  is left free, in both directions, because an
 *     extraordinary meeting OF A COMMITTEE is a real thing that councils call
 *     (s 366 notice, same body), and so is an extraordinary meeting of the whole
 *     council. Constraining it would force a council to model one of the two with
 *     a meeting type that misstates its notice rule, and a wrong notice rule is a
 *     statutory failure rather than a tidiness one.
 *
 * The two seeded meetings (MTG-00001 and MTG-00002, seed 0092) are ordinary with
 * no committee and satisfy this, as does every meeting the API can create today.
 */
CREATE OR REPLACE FUNCTION property.gov_meeting_committee_consistency()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cat text;
BEGIN
  SELECT mt.category INTO cat FROM property.meeting_type mt WHERE mt.id = NEW.meeting_type_id;
  IF cat = 'committee' AND NEW.committee_id IS NULL THEN
    RAISE EXCEPTION 'A committee meeting has to say which committee it is a meeting of. Without one, every serving councillor would be entitled to its closed session papers.'
      USING ERRCODE = '23514';
  END IF;
  IF cat IN ('ordinary','workshop') AND NEW.committee_id IS NOT NULL THEN
    RAISE EXCEPTION 'A % meeting is a meeting of the whole council and cannot belong to a committee. Use a meeting type whose category is committee.', cat
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_gov_meeting_committee_chk ON property.gov_meeting;
CREATE TRIGGER trg_gov_meeting_committee_chk
  BEFORE INSERT OR UPDATE OF meeting_type_id, committee_id ON property.gov_meeting
  FOR EACH ROW EXECUTE FUNCTION property.gov_meeting_committee_consistency();

-- ---- 4. THE ONE ENTITLEMENT RULE --------------------------------------------
/**
 * Is this customer a SERVING councillor, and which one?
 *
 * THE single definition of serving, and the only place the four conditions are
 * written. Returns the property.councillor id, or NULL, which is what makes it
 * usable both as a resolver (require()) and as a predicate (IS NOT NULL).
 *
 * Re-read on every request and never carried on a session token, so a councillor
 * whose flag is cleared or whose term ends loses the confidential pack on their
 * next request rather than at token expiry.
 *
 * term_start is checked here for the first time. Without it, a councillor loaded
 * into the register before the declaration of office already held the pack.
 */
CREATE OR REPLACE FUNCTION property.gov_serving_councillor_id(p_customer_id uuid)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT cr.id
    FROM property.councillor cr
    JOIN property.customer cu ON cu.id = cr.customer_id
   WHERE cr.customer_id = p_customer_id
     AND cr.is_active
     AND cu.is_councillor
     AND (cr.term_start IS NULL OR cr.term_start <= CURRENT_DATE)
     AND (cr.term_end   IS NULL OR cr.term_end   >= CURRENT_DATE)
   LIMIT 1;
$$;

/**
 * MAY THIS CUSTOMER READ THIS MEETING'S CONFIDENTIAL PACK?
 *
 * The whole rule, in one place, taking a CUSTOMER id rather than a councillor id
 * on purpose: the serving check is inside the function, so there is no way to
 * call it and forget the half that decides whether the caller holds a seat at
 * all. Every caller passes the portal principal's customerId straight in.
 *
 *   a serving councillor may read a meeting's confidential pack when the
 *   meeting's agenda is PUBLISHED, and either
 *     * the meeting has no committee (the whole council, or a workshop), or
 *     * they are a CURRENT member of that committee, or
 *     * they are the Mayor and that committee has mayor_ex_officio.
 *
 * Two things it deliberately does not test:
 *
 *   * committee.is_active. Standing a committee down does not un-hold the
 *     meetings it held, and a member who could read the pack in March should not
 *     be unable to check what was resolved in March because the committee was
 *     dissolved in June.
 *   * gov_meeting.status = 'cancelled'. A cancelled meeting's papers stay
 *     readable to the people who were entitled to them, and cancellation is
 *     reported to the councillor as its own fact (ruling 2: they must be able to
 *     tell cancellation from a missing membership).
 *
 * Returns false, not NULL, for an unknown meeting or a caller who is nobody, so
 * a caller that treats the answer as a boolean cannot be wrong-footed by NULL.
 *
 * ---- WHY plpgsql AND NOT ONE SQL EXPRESSION --------------------------------
 * Because of what the planner did with the SQL version, which is worth recording
 * so nobody tidies this back into one SELECT. Written as a single expression, the
 * caller had to be resolved in a join condition
 * (JOIN councillor cr ON cr.id = gov_serving_councillor_id(p_customer_id)), and
 * PostgreSQL planned that as a SEQUENTIAL SCAN of the elected members register
 * with the function in the filter, so the resolver ran once per councillor row
 * rather than once. Measured on a register of 15 councillors, 43 committees, 330
 * appointments and 2,804 meetings: 0.15 ms a call, 384 shared buffers, and the
 * cost growing with the size of the chamber for no reason at all.
 *
 * Here the resolver lands in a local variable and every lookup is an index scan:
 * the councillor by ux_councillor_customer, the meeting by primary key, and the
 * membership by ux_committee_member_current. It also reads in the order the rule
 * is written, which for a rule about closed session papers is worth something on
 * its own. Measured at the same volume:
 *
 *     a member of the committee                          0.023 ms a call
 *     the Mayor, ex officio and not an explicit member    0.022 ms a call
 *     the whole-council case (no committee at all)        two index lookups
 *     the councillor meeting list, 100 rows              5.1 ms, of which
 *                                                       4.3 ms is this column
 *     the same list with 20 councillors loading it
 *       at once, 400 loads                              4.8 ms each
 *
 * The order of the two granting branches is chosen for that: membership is tested
 * BEFORE the ex officio branch because it is the commoner answer and it saves the
 * councillor lookup. Neither branch takes precedence over the other, because both
 * grant and neither refuses, so the order cannot change an answer.
 *
 * The one thing a plpgsql function gives up is inlining, so a list evaluating it
 * per row pays a call each time. The councillor meeting list is capped at 100
 * rows, so that is bounded at a hundred calls however large the register grows.
 */
CREATE OR REPLACE FUNCTION property.gov_may_read_pack(p_meeting_id uuid, p_customer_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_councillor  uuid;
  v_committee   uuid;
  v_published   timestamptz;
  v_ex_officio  boolean;
BEGIN
  -- Are they a serving councillor at all? One definition, one place.
  v_councillor := property.gov_serving_councillor_id(p_customer_id);
  IF v_councillor IS NULL THEN RETURN false; END IF;

  SELECT m.committee_id, m.agenda_published_at, k.mayor_ex_officio
    INTO v_committee, v_published, v_ex_officio
    FROM property.gov_meeting m
    LEFT JOIN property.committee k ON k.id = m.committee_id
   WHERE m.id = p_meeting_id;
  -- No such meeting, or an agenda still in preparation. Papers reach councillors
  -- when the agenda is published, because until then the report is still moving
  -- through the officer chain and is not yet the council's business.
  IF v_published IS NULL THEN RETURN false; END IF;

  -- No committee means the whole council (or a workshop), and every serving
  -- councillor is entitled. This is the case the module only ever had, and it is
  -- answered in two index lookups without touching the membership register.
  IF v_committee IS NULL THEN RETURN true; END IF;

  -- A current appointment, measured against today's date rather than against a
  -- flag somebody has to remember to clear. Tested BEFORE the ex officio branch
  -- only because it is the commoner answer and it saves a lookup, never because
  -- it takes precedence: both grant, neither refuses.
  IF EXISTS (
    SELECT 1
      FROM property.committee_member cm
     WHERE cm.committee_id  = v_committee
       AND cm.councillor_id = v_councillor
       AND cm.is_current
       AND cm.start_date <= CURRENT_DATE
       AND (cm.end_date IS NULL OR cm.end_date >= CURRENT_DATE)) THEN
    RETURN true;
  END IF;

  -- RULING 1. The Mayor, ex officio, where the committee says so. There is no
  -- is_deputy_mayor branch here and there must never be one: see the header.
  IF NOT COALESCE(v_ex_officio, false) THEN RETURN false; END IF;
  RETURN EXISTS (SELECT 1 FROM property.councillor cr WHERE cr.id = v_councillor AND cr.is_mayor);
END $$;

COMMENT ON FUNCTION property.gov_serving_councillor_id(uuid) IS
  'THE definition of a serving councillor: active, flagged on the customer register, and inside both ends of the term. Returns the councillor id or NULL. Migration 0269.';
COMMENT ON FUNCTION property.gov_may_read_pack(uuid, uuid) IS
  'THE entitlement to a meeting''s confidential pack: published agenda, and either no committee, or current membership, or the Mayor where the committee has mayor_ex_officio. Used by the councillor pack, the councillor meeting list and the publication notification. Do not write a second copy of this predicate. Migration 0269.';

-- ---- 5. Timestamps + audit --------------------------------------------------
/* Committee membership grants access to closed session papers, so a change to it
   has to be answerable later: who added whom, when, and who took them off. Same
   pattern as migration 0203 part 8, over audit.log_change_ex. The committee
   record itself is audited too, because flipping mayor_ex_officio is an
   entitlement change even though it names nobody. */
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['committee','committee_member'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s
                    FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s
                    FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex(''id'', '''')', t);
  END LOOP;
END $$;
