/* =============================================================================
 * KERBSIDE COLLECTIONS - which bin goes out, and when.
 *
 * Idempotent, and run twice against a migrated database to prove it.
 *
 * ============================== WHAT WAS MISSING =============================
 *
 * Everything. The waste module in this product is a BULKY WASTE BOOKING module
 * and a good one - entitlements, fees posted to AR, capacity-limited days,
 * change cut-offs, the reuse noticeboard. It models a booking. It has never
 * modelled a ROUND.
 *
 * The only kerbside data in the whole system was two free-text keys in
 * property.property.custom_data: `bin_collection_day`, holding a word such as
 * "Tuesday", and `collection_zone`, holding a string with no table behind it.
 * A resident opening the app saw "Tuesday" and nothing else: not which bin, not
 * which week, not what happens when Tuesday is Anzac Day.
 *
 * That single absence sat underneath the three questions residents actually
 * ask, and underneath reminders, the month view, the public calendar, the iCal
 * feed, the printable calendar, and every alert targeted at a collection day.
 * None of them could be built first. This is first.
 *
 * ========================= THE SHAPE, AND WHY THIS ONE =======================
 *
 * A council's kerbside service decomposes into three questions that are
 * answered by three different people, and they are three tables because of it:
 *
 *   WHICH BINS does this property have, and how often is each emptied?
 *     -> the SERVICE TYPE ("3-bin residential", "multi-unit"), and the bins on
 *        it. A waste officer decides this once per service the council offers.
 *
 *   WHICH DAY, and which week of the cycle?
 *     -> the ZONE (the round). An operations officer decides this, and it moves
 *        when a contractor re-routes.
 *
 *   WHICH of those does 9 Poplar Avenue get?
 *     -> the per-property ASSIGNMENT. Data, loaded in bulk, forty thousand rows
 *        at a time, and corrected one row at a time.
 *
 * Collapsing any two of them is the mistake worth naming. Putting the weekday
 * on the service type means a council with one 3-bin service and eleven rounds
 * needs eleven service types, and the A to Z guide, the education pages and the
 * bin colours multiply by eleven with them. Putting the bins on the zone means
 * re-routing a street silently changes what bins it has.
 *
 * ===================== FREQUENCY: WEEKS AND OFFSET, NOT NAMES ================
 *
 * `frequency_weeks` (1, 2, 4 ...) with `week_offset` (0 .. frequency_weeks-1),
 * counted from the zone's `cycle_anchor_date`.
 *
 *   weekly            = 1 / 0
 *   fortnightly, wk A = 2 / 0
 *   fortnightly, wk B = 2 / 1
 *   four-weekly       = 4 / n
 *
 * Deliberately NOT an enum of 'weekly' | 'fortnightly'. Councils run four-weekly
 * garden organics and six-weekly bundled branches, and an enum makes each of
 * those a migration. Two integers and a date are the whole of it, and the
 * arithmetic is one modulo.
 *
 * ======================== AND THEN THERE IS THE TRUTH ========================
 *
 * A rule computes a date. A council PUBLISHES a date. When those disagree the
 * published one is right, always, because it is what went out on the fridge
 * magnet and in the letterbox drop.
 *
 * So `waste_collection_change` overrides the arithmetic outright: this zone,
 * this bin (or all bins), this date, moved to that date or cancelled, with a
 * reason a resident can read. It is how Christmas is handled, how a flood is
 * handled, and how the one street the truck could not get down last Tuesday is
 * handled. The holiday RULE below is a convenience that fills this table in;
 * the table is the authority.
 * ===========================================================================*/

/* ---------------------------------------------------------------------------
 * 1. THE BINS
 *
 * A bin is a thing with a lid colour, and the lid colour is the whole of how a
 * resident identifies it. AS4123.7 is the Australian standard behind the red,
 * yellow and green lids; the colour is stored rather than derived because a
 * council with a purple-lid glass bin is not wrong, it is just newer than the
 * standard.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.waste_bin_type (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text UNIQUE NOT NULL,
  /** What the council calls it in full: "Green lid food and garden organics". */
  name          text NOT NULL,
  /** What it is called in a sentence on a phone: "FOGO". Kept separate because
   *  "Green lid food and garden organics: Tuesday 16 March" does not fit. */
  short_name    text NOT NULL,
  /** The lid, as a hex colour, drawn in the app and on the printed calendar. */
  lid_colour    text NOT NULL DEFAULT '#6b7280',
  /** The lid in words, for the resident who cannot see the colour. This is not
   *  decoration: a screen reader reads this, and so does a black and white
   *  print of the calendar. */
  lid_colour_name text NOT NULL DEFAULT 'Grey',
  /** One line: what goes in it. Longer guidance belongs in the A to Z guide. */
  goes_in       text,
  /** One line: what must not. The contamination message, where a council has
   *  one, said at the point the resident is looking at the bin. */
  keep_out      text,
  sort_order    integer NOT NULL DEFAULT 100,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

/* ---------------------------------------------------------------------------
 * 2. THE SERVICE: which bins a property gets, and how often
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.waste_service_type (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text UNIQUE NOT NULL,
  name          text NOT NULL,
  description   text,
  /** Shown on the public calendar and the resident app. A council may run a
   *  service it does not want residents browsing (a trial, a commercial round)
   *  without hiding it from staff. */
  is_public     boolean NOT NULL DEFAULT true,
  sort_order    integer NOT NULL DEFAULT 100,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.waste_service_bin (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_type_id uuid NOT NULL REFERENCES property.waste_service_type(id) ON DELETE CASCADE,
  bin_type_id     uuid NOT NULL REFERENCES property.waste_bin_type(id) ON DELETE RESTRICT,
  /** See the header. 1 = weekly, 2 = fortnightly, 4 = four-weekly. */
  frequency_weeks integer NOT NULL DEFAULT 1,
  /** Which week of that cycle, counted from the zone's anchor. 0-based. */
  week_offset     integer NOT NULL DEFAULT 0,
  /** Normally null, meaning "the zone's day". Set where one bin goes out on a
   *  different day from the rest of the round, which is common where recycling
   *  is a different contractor. 0 = Sunday, to match Postgres `dow`. */
  weekday         integer,
  sort_order      integer NOT NULL DEFAULT 100,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT waste_service_bin_unique UNIQUE (service_type_id, bin_type_id),
  CONSTRAINT waste_service_bin_freq_chk CHECK (frequency_weeks BETWEEN 1 AND 12),
  /** The offset has to be inside the cycle, or the bin is never collected: a
   *  fortnightly bin with offset 2 matches no week at all, and would have been
   *  a silently empty calendar rather than an error. */
  CONSTRAINT waste_service_bin_offset_chk CHECK (week_offset >= 0 AND week_offset < frequency_weeks),
  CONSTRAINT waste_service_bin_weekday_chk CHECK (weekday IS NULL OR weekday BETWEEN 0 AND 6)
);
CREATE INDEX IF NOT EXISTS idx_waste_service_bin_service ON property.waste_service_bin(service_type_id, sort_order);

/* ---------------------------------------------------------------------------
 * 3. THE ZONE: which day, and where the cycle starts
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.waste_zone (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text UNIQUE NOT NULL,
  name          text NOT NULL,
  /** The round's ordinary day. 0 = Sunday. */
  weekday       integer NOT NULL,
  /**
   * A DATE ON WHICH WEEK 0 OF THE CYCLE WAS COLLECTED.
   *
   * Everything fortnightly in the council hangs off this one value, so it is
   * worth being exact about what it means: week_offset 0 bins are collected in
   * the week containing this date, and the cycle repeats from there in both
   * directions. Changing it by seven days swaps week A and week B for every
   * property in the zone, which is precisely the operation a council needs when
   * a contractor re-phases a round, and precisely the mistake that puts every
   * resident's recycling out on the wrong week. The staff screen says so.
   */
  cycle_anchor_date date NOT NULL,
  notes         text,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT waste_zone_weekday_chk CHECK (weekday BETWEEN 0 AND 6)
);

/* ---------------------------------------------------------------------------
 * 4. WHICH OF THOSE 9 POPLAR AVENUE GETS
 *
 * One row per property, and the property id is the primary key rather than a
 * column with an index on it: a property has ONE kerbside service, and making
 * that a database fact means a bulk load that runs twice cannot give a house
 * two calendars. (The upsert in the loader depends on it.)
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.waste_property_service (
  property_id     uuid PRIMARY KEY REFERENCES property.property(id) ON DELETE CASCADE,
  zone_id         uuid NOT NULL REFERENCES property.waste_zone(id) ON DELETE RESTRICT,
  service_type_id uuid NOT NULL REFERENCES property.waste_service_type(id) ON DELETE RESTRICT,
  /** Where a property does not follow its zone: a bin count for a multi-unit
   *  block, a note that the truck cannot turn. Free text, shown to staff only. */
  notes           text,
  /** When this assignment started. A property that changes zone keeps no
   *  history here on purpose - the calendar is about what happens NEXT, and a
   *  resident asking "why did my day change" is answered by the change table
   *  below, not by an archaeology of assignments. */
  effective_from  date,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid
);
CREATE INDEX IF NOT EXISTS idx_waste_property_service_zone ON property.waste_property_service(zone_id);
CREATE INDEX IF NOT EXISTS idx_waste_property_service_type ON property.waste_property_service(service_type_id);

/* ---------------------------------------------------------------------------
 * 5. WHEN THE RULE IS WRONG, THIS IS RIGHT
 *
 * See the header. The arithmetic computes a date; the council publishes one.
 * This table is the published one and it always wins.
 *
 * `zone_id` null means every zone, `bin_type_id` null means every bin, so
 * "Christmas Day moves to the Saturday, everywhere" is one row.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.waste_collection_change (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  zone_id       uuid REFERENCES property.waste_zone(id) ON DELETE CASCADE,
  bin_type_id   uuid REFERENCES property.waste_bin_type(id) ON DELETE CASCADE,
  /** The date the arithmetic produced, and which is being overridden. */
  from_date     date NOT NULL,
  /** Where it moved to. NULL means the collection does not happen at all -
   *  which is a different thing from moving it, and a resident needs to be told
   *  which one it is. */
  to_date       date,
  /** Read by residents. "Anzac Day", "Flooding on the northern rounds". Not
   *  optional: a changed collection day with no reason generates the phone call
   *  it was published to prevent. */
  reason        text NOT NULL,
  /** How it got here: an officer, or the holiday rule filling it in. */
  source        text NOT NULL DEFAULT 'manual',
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT waste_change_source_chk CHECK (source IN ('manual', 'holiday')),
  /** A date cannot move to itself, which would read as a change and display as
   *  one while changing nothing. */
  CONSTRAINT waste_change_moved_chk CHECK (to_date IS NULL OR to_date <> from_date)
);
CREATE INDEX IF NOT EXISTS idx_waste_change_lookup
  ON property.waste_collection_change(from_date, zone_id, bin_type_id);
/* One statement per (scope, date): two rows moving the same collection to two
 * different days is a coin toss, discovered by a resident. Partial indexes
 * because NULL means "all" here and NULLs do not collide in a plain unique. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_waste_change_all_all
  ON property.waste_collection_change(from_date) WHERE zone_id IS NULL AND bin_type_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_waste_change_zone_all
  ON property.waste_collection_change(from_date, zone_id) WHERE zone_id IS NOT NULL AND bin_type_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_waste_change_all_bin
  ON property.waste_collection_change(from_date, bin_type_id) WHERE zone_id IS NULL AND bin_type_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_waste_change_zone_bin
  ON property.waste_collection_change(from_date, zone_id, bin_type_id) WHERE zone_id IS NOT NULL AND bin_type_id IS NOT NULL;

/* ---------------------------------------------------------------------------
 * 6. WHAT A PUBLIC HOLIDAY DOES
 *
 * Councils differ, and they differ in ways that matter to a resident standing
 * in the driveway. `property.public_holiday` has existed since migration 0160,
 * fully modelled, with a rules and sync service behind it, and waste has never
 * read it once.
 *
 * The default is 'none' - the behaviour this product had yesterday, which is no
 * behaviour at all. An upgrade must not silently start moving people's bin days
 * on a rule nobody chose.
 * ------------------------------------------------------------------------- */
ALTER TABLE property.waste_settings
  /** 'none'      collections run as normal on the holiday.
   *  'shift'     a collection ON a holiday moves one day later.
   *  'shift_week' a collection on a holiday moves one day later, AND so does
   *              every collection for the rest of that week. This is the
   *              commonest NSW arrangement and the one residents are told
   *              about as "collections will run one day later this week". */
  ADD COLUMN IF NOT EXISTS holiday_rule text NOT NULL DEFAULT 'none',
  /** Which jurisdiction's holidays count. A council in NSW wants NSW, and the
   *  table holds more than one. */
  ADD COLUMN IF NOT EXISTS holiday_jurisdiction text NOT NULL DEFAULT 'NSW',
  /** How far ahead a resident may look. Bounded because the calendar is
   *  generated, not stored, and "show me the year 2140" is a free denial of
   *  service on an endpoint that will one day be public. */
  ADD COLUMN IF NOT EXISTS calendar_months_ahead integer NOT NULL DEFAULT 14;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'waste_settings_holiday_rule_chk') THEN
    ALTER TABLE property.waste_settings
      ADD CONSTRAINT waste_settings_holiday_rule_chk CHECK (holiday_rule IN ('none', 'shift', 'shift_week'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'waste_settings_months_ahead_chk') THEN
    ALTER TABLE property.waste_settings
      ADD CONSTRAINT waste_settings_months_ahead_chk CHECK (calendar_months_ahead BETWEEN 1 AND 24);
  END IF;
END $$;

/* ---------------------------------------------------------------------------
 * 7. TIMESTAMPS AND AUDIT
 *
 * Audited, all of it. "Why did my bin day change, and who changed it" is the
 * question this module exists to be able to answer, and a zone's weekday or a
 * cycle anchor moving without a trail is the one change that reaches forty
 * thousand households at once.
 * ------------------------------------------------------------------------- */
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['waste_bin_type', 'waste_service_type', 'waste_service_bin',
                           'waste_zone', 'waste_property_service', 'waste_collection_change']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_' || t || '_ts') THEN
      EXECUTE format(
        'CREATE TRIGGER trg_%s_ts BEFORE INSERT OR UPDATE ON property.%I '
        || 'FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t, t);
    END IF;
  END LOOP;

  /* The per-property assignment is deliberately NOT audited row by row. A bulk
   * load writes forty thousand of them in one transaction, and an audit row per
   * property would make the audit log the largest table in the database and the
   * load itself slow enough to time out. The three tables a human edits are
   * audited; the rows a loader writes are reported by the loader. */
  FOREACH t IN ARRAY ARRAY['waste_bin_type', 'waste_service_type', 'waste_service_bin',
                           'waste_zone', 'waste_collection_change']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_audit_' || t) THEN
      EXECUTE format(
        'CREATE TRIGGER trg_audit_%s AFTER INSERT OR UPDATE OR DELETE ON property.%I '
        || 'FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t, t);
    END IF;
  END LOOP;
END $$;
