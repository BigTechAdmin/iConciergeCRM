-- =============================================================================
-- 0215_disposal_authorities.sql
--
-- SENTENCING AND DISPOSAL — what makes LGERP a recordkeeping system rather than
-- a filing cabinet with good labels.
--
-- WHY THIS EXISTS, GIVEN 0214 ALREADY CAPTURES A "DISPOSAL CLASS"
-- -----------------------------------------------------------------------------
-- 0214 gave every stored file a `disposal_class` column. It is free text with
-- nothing behind it, and on the classification screen it reads "Not set" for
-- every mapping — which is honest, because a label naming an authority is not
-- the same as being able to act on one.
--
-- The gap that matters is not cosmetic. A council WITHOUT an EDRMS still has
-- every obligation under the State Records Act 1998 that a council with one has;
-- they simply have nowhere else to discharge it. For them LGERP is the
-- recordkeeping system, and a recordkeeping system that cannot sentence a record
-- and cannot dispose of it lawfully is not one.
--
-- RETENTION IS ALMOST NEVER "N YEARS AFTER CREATION"
-- -----------------------------------------------------------------------------
-- This is the single design fact that a text column cannot express and that
-- everything below is shaped around. A retention period runs from a TRIGGER:
--
--     • after action completed            • after the file is closed
--     • after the property is sold        • after the asset is disposed of
--     • 25 years after a date of birth    • after administrative use ceases
--
-- The trigger date is frequently NOT KNOWN when the document is captured — a
-- development file sentenced today may not be triggered for a decade. So a
-- sentenced record with no trigger date is a normal, long-lived state, not an
-- error, and the system must be able to hold hundreds of thousands of them
-- without pretending they are due or pretending they are finished.
--
-- WHY NO CLASSES ARE SEEDED
-- -----------------------------------------------------------------------------
-- The authority HEADERS ship (FA450, and any authority it superseded, marked
-- as such). The CLASSES do
-- not, and that is deliberate: a disposal authority is a legal instrument, and a
-- retention period typed in from memory that comes out one year short is an
-- unlawful destruction that the system actively assured somebody was fine.
-- Destroyed is destroyed — it is the one error in this product with no recovery
-- path, so the failure mode is chosen to be "the council cannot dispose yet"
-- rather than "the council disposes of the wrong thing confidently".
--
-- Classes are therefore LOADED from the published authority (State Archives
-- publish FA450 as a spreadsheet; Excel saves it as CSV in two clicks, which is
-- the same reason MIGRATION.md gives for not shipping a spreadsheet parser).
-- `disposal.class_load_state` below is what stops disposal running against an
-- authority whose classes were never loaded.
--
-- Additive and idempotent.
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS disposal;

-- --- 1. The authority --------------------------------------------------------
/**
 * A retention and disposal authority, as issued.
 *
 * More than one is in force at a time and that is normal, not a mess: FA450
 * covers the records of local government AS SUCH, and a council still sentences
 * its ordinary administrative records (personnel, finance, IT) under the general
 * authorities. So a council runs FA450 plus several others, and a record is
 * sentenced under exactly one class of exactly one of them.
 *
 * `superseded_by` carries the fact that matters most about a replaced
 * authority: A SUPERSEDED AUTHORITY CAN NO LONGER AUTHORISE A DESTRUCTION. Such an
 * authority is kept rather than deleted — records sentenced under it must still
 * be resentenced, and the history of what a record was sentenced under before is
 * part of the evidence.
 */
CREATE TABLE IF NOT EXISTS disposal.authority (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number         text NOT NULL,
  title          text NOT NULL,
  issuer         text NOT NULL DEFAULT 'NSW State Archives and Records',
  kind           text NOT NULL DEFAULT 'functional',
  approved_on    date,
  in_force_from  date,
  superseded_by  text,
  status         text NOT NULL DEFAULT 'in_force',
  /**
   * Whether the class list has actually been loaded, and from what. A council
   * must never be able to authorise a destruction under an authority whose
   * classes are a guess or are half-loaded — see the header. 'not_loaded' is the
   * shipped state and it BLOCKS disposal, deliberately and visibly.
   */
  class_load_state text NOT NULL DEFAULT 'not_loaded',
  class_source   text,
  classes_loaded_at timestamptz,
  classes_loaded_by uuid REFERENCES platform.app_user(id),
  /** Shipped by BTC vs loaded by this council. Decides what an update may touch. */
  is_shipped     boolean NOT NULL DEFAULT false,
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT authority_kind_chk   CHECK (kind IN ('functional','general','council')),
  CONSTRAINT authority_status_chk CHECK (status IN ('draft','in_force','superseded','withdrawn')),
  CONSTRAINT authority_load_chk   CHECK (class_load_state IN ('not_loaded','partial','loaded'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_authority_number ON disposal.authority (upper(number));

-- --- 2. The class -----------------------------------------------------------
/**
 * One disposal class, verbatim from the authority.
 *
 * `retention_years` and `retention_note` are BOTH kept and neither is derived
 * from the other. Many classes are not a number of years at all — "until
 * administrative or reference use ceases" is a decision a person makes, not an
 * arithmetic one — and a system that forces every class into an integer will
 * either invent a number or drop the class. So: the number where there is one,
 * the authority's own words always, and `requires_review` for the classes where
 * no date can ever fall due on its own.
 *
 * `council_edited` and `shipped_fingerprint` exist for the override rule. A
 * council may correct a class; BTC may later ship a corrected authority. The
 * fingerprint of what was shipped is what lets an update replace the rows nobody
 * touched and leave the council's own corrections alone, rather than choosing
 * between clobbering their work and never updating anything.
 */
CREATE TABLE IF NOT EXISTS disposal.class (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  authority_id   uuid NOT NULL REFERENCES disposal.authority(id) ON DELETE CASCADE,
  class_no       text NOT NULL,
  function_name  text,
  activity_name  text,
  description    text,
  retention_years int,
  retention_note text,
  /** The event the retention period runs FROM. See disposal.trigger_kind. */
  trigger_code   text NOT NULL DEFAULT 'action_completed',
  disposal_action text NOT NULL,
  /** No date can fall due on its own — a person must decide. */
  requires_review boolean NOT NULL DEFAULT false,
  council_edited boolean NOT NULL DEFAULT false,
  shipped_fingerprint text,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT class_action_chk CHECK (disposal_action IN (
    'destroy','required_as_state_archive','retain_in_agency','transfer','retain_permanently')),
  CONSTRAINT class_years_chk CHECK (retention_years IS NULL OR retention_years >= 0),
  -- A class that destroys must say WHEN. A destroy action with neither a period
  -- nor a review flag is a class that would compute a due date of "now", which is
  -- the most dangerous possible default.
  CONSTRAINT class_destroy_needs_period_chk CHECK (
    disposal_action <> 'destroy' OR retention_years IS NOT NULL OR requires_review)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_class_no ON disposal.class (authority_id, upper(class_no));
CREATE INDEX IF NOT EXISTS idx_class_authority ON disposal.class (authority_id) WHERE is_active;

-- --- 3. The trigger vocabulary ----------------------------------------------
/**
 * Kept as a table rather than a CHECK list because a council's own authority can
 * introduce a trigger we have never seen, and because each trigger needs a
 * PLAIN-ENGLISH label that appears next to a record on screen. "Due 7 years
 * after the property is sold" is a sentence a records officer can check;
 * "trigger_code = property_sold" is not.
 *
 * `auto_source` names the register event that can supply the date without asking
 * anybody, where one exists. Where it is NULL the date is entered by a person or
 * arrives with a migration — and until it does, the record sits in
 * 'awaiting_trigger', which is a normal state that can last a decade.
 */
CREATE TABLE IF NOT EXISTS disposal.trigger_kind (
  code        text PRIMARY KEY,
  label       text NOT NULL,
  description text,
  auto_source text,
  is_builtin  boolean NOT NULL DEFAULT true
);

-- --- 4. What a record is sentenced to ---------------------------------------
/**
 * The sentence on one stored file. Keyed by the same (table, column, row)
 * identity as platform.record_metadata and everything else that describes a
 * stored file, so a seventh blob column is sentenceable for the same reason it
 * is encryptable.
 *
 * WHY `state` IS STORED RATHER THAN DERIVED. Most of it could be computed from
 * the dates. 'on_hold', 'approved' and 'disposed' cannot — they are decisions
 * somebody made and must survive the thing that caused them being released or
 * changed. Mixing computed and decided in one column would be worse, so the
 * whole column is stored and one function keeps it true.
 */
CREATE TABLE IF NOT EXISTS disposal.record_sentence (
  blob_table     text NOT NULL,
  blob_column    text NOT NULL,
  row_id         uuid NOT NULL,
  authority_id   uuid REFERENCES disposal.authority(id),
  class_id       uuid REFERENCES disposal.class(id),
  sentenced_at   timestamptz,
  sentenced_by   uuid REFERENCES platform.app_user(id),
  /** How the sentence was arrived at, because "the map did it" and "a records
   *  officer decided" are not the same evidence. */
  sentence_source text NOT NULL DEFAULT 'mapped',
  trigger_code   text,
  /** NULL until the triggering event has happened. Normal, and often long. */
  trigger_date   date,
  /** trigger_date + the class's retention. NULL while the trigger is unknown. */
  due_on         date,
  state          text NOT NULL DEFAULT 'unsentenced',
  /** Set when a resentence moves this record between authorities, so the
   *  transition between authorities leaves a trail rather than a silent overwrite. */
  previous_class_id uuid REFERENCES disposal.class(id),
  resentenced_at timestamptz,
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blob_table, blob_column, row_id),
  CONSTRAINT sentence_source_chk CHECK (sentence_source IN ('mapped','manual','migrated','resentenced','inherited')),
  CONSTRAINT sentence_state_chk CHECK (state IN (
    'unsentenced','awaiting_trigger','sentenced','due','on_hold','approved','disposed','retained_permanently','transferred')),
  -- Sentenced means sentenced: a state past 'unsentenced' must name the class it
  -- was sentenced under, or the register cannot say what authorised anything.
  CONSTRAINT sentence_class_chk CHECK (state = 'unsentenced' OR class_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_sentence_due ON disposal.record_sentence (due_on) WHERE state IN ('sentenced','due');
CREATE INDEX IF NOT EXISTS idx_sentence_state ON disposal.record_sentence (state);
CREATE INDEX IF NOT EXISTS idx_sentence_awaiting ON disposal.record_sentence (trigger_code) WHERE trigger_date IS NULL;
CREATE INDEX IF NOT EXISTS idx_sentence_class ON disposal.record_sentence (class_id);

-- --- 5. Holds ---------------------------------------------------------------
/**
 * A HOLD BEATS A DUE DATE, ALWAYS.
 *
 * A GIPA application, litigation, an investigation or an audit freezes disposal
 * of what it covers no matter what the authority says. This is the control that
 * turns "we destroy on schedule" into "we destroy lawfully", and it is the one
 * most often missing — a system without it will, eventually and automatically,
 * destroy the exact records somebody has just applied for.
 *
 * Scope is deliberately coarse and inclusive: a hold may cover a whole register,
 * a class, a container (one property, one customer) or a single record. Anything
 * a hold touches is frozen, and a disposal run does not merely skip it — it
 * REPORTS it, so the person authorising sees what was held back and why.
 *
 * Released rather than deleted. A hold that stopped a destruction is evidence.
 */
CREATE TABLE IF NOT EXISTS disposal.hold (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference     text,
  kind          text NOT NULL,
  reason        text NOT NULL,
  scope_kind    text NOT NULL,
  register_code text,
  class_id      uuid REFERENCES disposal.class(id),
  container     text,
  blob_table    text,
  blob_column   text,
  row_id        uuid,
  placed_by     uuid REFERENCES platform.app_user(id),
  placed_at     timestamptz NOT NULL DEFAULT now(),
  expires_on    date,
  released_at   timestamptz,
  released_by   uuid REFERENCES platform.app_user(id),
  release_reason text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hold_kind_chk CHECK (kind IN ('gipa','legal','investigation','audit','complaint','other')),
  CONSTRAINT hold_scope_chk CHECK (scope_kind IN ('register','class','container','record','everything')),
  -- A scope must actually name what it covers, or it is a hold over nothing that
  -- reads like a hold over something.
  CONSTRAINT hold_scope_named_chk CHECK (
    (scope_kind = 'everything')
    OR (scope_kind = 'register'  AND register_code IS NOT NULL)
    OR (scope_kind = 'class'     AND class_id IS NOT NULL)
    OR (scope_kind = 'container' AND container IS NOT NULL)
    OR (scope_kind = 'record'    AND blob_table IS NOT NULL AND blob_column IS NOT NULL AND row_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_hold_active ON disposal.hold (scope_kind) WHERE released_at IS NULL;

-- --- 6. The disposal run, and the register that outlives the records ---------
/**
 * PROPOSE, AUTHORISE, EXECUTE — three steps, and the middle one is a different
 * person.
 *
 * `authorised_by <> proposed_by` is enforced below rather than left to procedure,
 * because the whole defence of an automated destruction is that a human with the
 * authority to do so looked at the list. One person who can both propose and
 * authorise is not a control; it is a button.
 */
CREATE TABLE IF NOT EXISTS disposal.run (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference      text NOT NULL,
  state          text NOT NULL DEFAULT 'draft',
  scope_note     text,
  proposed_by    uuid REFERENCES platform.app_user(id),
  proposed_at    timestamptz,
  authorised_by  uuid REFERENCES platform.app_user(id),
  authorised_at  timestamptz,
  executed_at    timestamptz,
  cancelled_at   timestamptz,
  cancel_reason  text,
  item_count     int NOT NULL DEFAULT 0,
  destroyed_count int NOT NULL DEFAULT 0,
  held_count     int NOT NULL DEFAULT 0,
  failed_count   int NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT run_state_chk CHECK (state IN ('draft','proposed','authorised','executed','cancelled')),
  -- The two-person rule, in the schema.
  CONSTRAINT run_two_person_chk CHECK (
    authorised_by IS NULL OR proposed_by IS NULL OR authorised_by <> proposed_by),
  CONSTRAINT run_authorised_needs_who_chk CHECK (
    state NOT IN ('authorised','executed') OR (authorised_by IS NOT NULL AND authorised_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_run_reference ON disposal.run (reference);

/**
 * THE DISPOSAL REGISTER. The one table here that must OUTLIVE the records it
 * describes.
 *
 * After a destruction the bytes are gone and the description is gone. What has
 * to remain is proof that the destruction was lawful: what was destroyed, under
 * which authority and class, who authorised it and when. A destruction you
 * cannot evidence is indistinguishable from a data loss — and at audit, or on a
 * GIPA application asking for a record that no longer exists, this table is the
 * entire answer.
 *
 * It therefore keeps the document's title, which carries a property address by
 * design. That is deliberate and it is the normal shape of a destruction
 * certificate: a register that cannot say WHAT was destroyed does not discharge
 * the obligation it exists for. The disposal register is itself a permanent
 * record and should be sentenced as one.
 *
 * NO FOREIGN KEY to the record, on purpose — the record is the thing that goes.
 */
CREATE TABLE IF NOT EXISTS disposal.item (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id         uuid NOT NULL REFERENCES disposal.run(id) ON DELETE CASCADE,
  blob_table     text NOT NULL,
  blob_column    text NOT NULL,
  row_id         uuid NOT NULL,
  title_at_disposal text,
  register_code  text,
  external_container text,
  document_date  date,
  authority_number text,
  class_no       text,
  class_description text,
  disposal_action text,
  due_on         date,
  byte_size      bigint,
  checksum_sha256 text,
  outcome        text,
  outcome_detail text,
  executed_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT item_outcome_chk CHECK (outcome IS NULL OR outcome IN (
    'destroyed','transferred','retained','skipped_hold','skipped_changed','failed'))
);
CREATE INDEX IF NOT EXISTS idx_item_run ON disposal.item (run_id);
CREATE INDEX IF NOT EXISTS idx_item_record ON disposal.item (blob_table, blob_column, row_id);

-- --- 7. Resentencing: the superseded -> current authority map ---------------
/**
 * The published mapping tables, loaded the same way the classes are.
 *
 * The rule this exists to enforce: A RESENTENCE MUST NEVER SHORTEN A RETENTION
 * SILENTLY. Moving a corpus between authorities changes some periods in both
 * directions. A longer period is applied without comment. A SHORTER one is
 * reported and requires explicit confirmation before it is applied, because the
 * difference between "the current authority says seven years" and "we just made
 * four years of records destroyable by running an upgrade" is only visible if
 * somebody is shown it.
 */
CREATE TABLE IF NOT EXISTS disposal.class_map (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_authority  text NOT NULL,
  from_class_no   text NOT NULL,
  to_authority    text NOT NULL,
  to_class_no     text,
  note            text,
  /** NULL until both classes are resolved and their periods compared. */
  retention_change text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT class_map_change_chk CHECK (
    retention_change IS NULL OR retention_change IN ('same','longer','shorter','not_comparable','no_successor'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_class_map ON disposal.class_map (upper(from_authority), upper(from_class_no));

COMMENT ON TABLE disposal.item IS
  'The disposal register. Deliberately has no foreign key to the record and deliberately outlives it: after a destruction this is the only evidence that it was lawful. Keeps what was destroyed, under which authority and class, who authorised it and when.';
COMMENT ON TABLE disposal.hold IS
  'A hold beats a due date, always. A GIPA application, litigation, an investigation or an audit freezes disposal of what it covers regardless of the authority. Released, never deleted — a hold that stopped a destruction is evidence.';
COMMENT ON COLUMN disposal.authority.class_load_state IS
  'not_loaded is the shipped state and BLOCKS disposal. Classes come from the published authority, never from a guess: a retention period that is one year short is an unlawful destruction the system assured somebody was fine.';
