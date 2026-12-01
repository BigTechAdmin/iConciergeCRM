-- =============================================================================
-- 0219_classification_and_type_mapping.sql
--
-- THE OTHER HALF OF RECORDKEEPING, AND THE ONE SCREEN A COUNCIL ACTUALLY USES.
--
-- 0215-0218 model the SCHEDULE: what a class of record is kept for, from what
-- trigger, and what happens at the end. That is the disposal side, and on its
-- own it is unusable — because nobody in a council sits down and picks a
-- retention rule. They pick a place to file something.
--
-- The other half is the CLASSIFICATION — the business classification scheme:
-- the named, numbered tree an officer files into. The two are joined, and the
-- join is in the authority's own export:
--
--   Classification 450.01.02  "Routine administration and correspondence"
--        -> Retention Schedule  FA450-01.02
--                                   -> Destroyed, 5 years after Completed Date
--
-- The classification is what a person chooses. The schedule is what follows from
-- it. Model only the second and the council has a retention engine nobody can
-- drive; model both and choosing the filing place sentences the record.
--
-- 1,472 classifications across the eight schemes supplied, 1,468 of them
-- carrying a retention schedule reference.
--
-- WHY `type_sentence` — THE PART THAT MAKES ANY OF THIS REACH A COUNCIL
-- -----------------------------------------------------------------------------
-- A council does not classify documents one at a time either. What they actually
-- do — with an EDRMS or without one — is decide ONCE that a kind of record
-- belongs in a particular place: "a Development Application is filed at 450.12.01
-- and sentenced under FA450-12.01"; "an Illegal Dumping request is 450.28.03".
-- Then every DA and every dumping report inherits it, for ever, without anybody
-- choosing anything.
--
-- So the mapping hangs off the RECORD TYPE — the service request type, the
-- application type, the permit type — on the screen where that type is already
-- configured. That is the same field a council with Content Manager fills in to
-- say which CM record type to capture into, which is why `edrms_record_type`
-- sits beside it: one screen answers both "where does this file" and "what does
-- the EDRMS call it", and a council that later buys an EDRMS has already done
-- the work.
--
-- Deliberately NOT a column on each type table. There are service request types,
-- application types, permit types, animal registration types and more to come;
-- a column on each is a migration per register for ever, and the register that
-- gets forgotten is the one filed nowhere. One table, keyed by (entity, type),
-- means a new register is mappable the day it exists.
--
-- Additive and idempotent.
-- =============================================================================

-- --- 1. The classification (business classification scheme) ------------------
CREATE TABLE IF NOT EXISTS disposal.classification (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  authority_id   uuid NOT NULL REFERENCES disposal.authority(id) ON DELETE CASCADE,
  /** The scheme's own number, e.g. '450.01.02'. This is what an officer quotes,
   *  what appears on a file cover, and what a council's existing EDRMS already
   *  uses — so it is the identity, not a surrogate of ours. */
  number         text NOT NULL,
  name           text NOT NULL,
  parent_number  text,
  level_number   text,
  /** The link to the retention side, as the export gives it — a schedule class
   *  NUMBER. Resolved to `class_id` after loading, because the classification
   *  file and the schedule file are loaded separately and either may arrive
   *  first. The text is kept even after resolution so an unresolved reference is
   *  visible as a fact rather than as a silent NULL. */
  schedule_class_no text,
  class_id       uuid REFERENCES disposal.class(id) ON DELETE SET NULL,
  notes          text,
  record_pattern text,
  sub_pattern    text,
  approved       boolean NOT NULL DEFAULT true,
  active_from    date,
  active_to      date,
  source_identifier text,
  council_edited boolean NOT NULL DEFAULT false,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_classification_number
    ON disposal.classification (authority_id, upper(number));
CREATE INDEX IF NOT EXISTS idx_classification_parent
    ON disposal.classification (authority_id, parent_number);
CREATE INDEX IF NOT EXISTS idx_classification_class
    ON disposal.classification (class_id);
-- The work list after a load: classifications that name a schedule class which
-- is not there. Never silently ignored — an unresolved link is a classification
-- that sentences nothing, and a council must be shown it.
CREATE INDEX IF NOT EXISTS idx_classification_unresolved
    ON disposal.classification (authority_id)
    WHERE schedule_class_no IS NOT NULL AND class_id IS NULL;

-- --- 2. Record type -> where it files, and what it is sentenced under --------
CREATE TABLE IF NOT EXISTS disposal.type_sentence (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  /** Which register: 'service_request_type', 'application_type', 'permit_type',
   *  'property', 'customer', … Free text rather than an enum because the whole
   *  point is that a register added next year is mappable without a migration. */
  entity_code    text NOT NULL,
  /** The type's own key within that register. NULL means "everything in this
   *  register that has no mapping of its own" — the default, and the reason
   *  there are two partial unique indexes below rather than one composite. */
  type_key       text,
  /** A label kept alongside the key so the mapping screen reads as English
   *  ("Illegal Dumping") without joining to six different type tables. */
  type_label     text,

  /** What a person chooses. */
  classification_id uuid REFERENCES disposal.classification(id) ON DELETE SET NULL,
  /** What follows from it. Normally derived from the classification; may be set
   *  directly for a council that sentences without a classification scheme. */
  class_id       uuid REFERENCES disposal.class(id) ON DELETE SET NULL,

  /** For a council WITH an EDRMS: what that system calls this kind of record.
   *  Beside the other two on purpose — the same decision, asked once. */
  edrms_record_type text,
  edrms_container   text,

  note           text,
  set_by         uuid REFERENCES platform.app_user(id),
  set_at         timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),

  -- A mapping that names nothing is a row that looks like a decision and is not.
  CONSTRAINT type_sentence_names_something_chk CHECK (
    classification_id IS NOT NULL OR class_id IS NOT NULL
    OR (edrms_record_type IS NOT NULL AND edrms_record_type <> ''))
);

-- TWO PARTIAL INDEXES, NOT ONE COMPOSITE UNIQUE. In PostgreSQL NULL does not
-- collide with itself, so `UNIQUE (entity_code, type_key)` would accept any
-- number of register defaults and the lookup would depend on which came back
-- first. The same trap as 0179, 0198 and 0214.
CREATE UNIQUE INDEX IF NOT EXISTS uq_type_sentence_typed
    ON disposal.type_sentence (entity_code, type_key) WHERE type_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_type_sentence_default
    ON disposal.type_sentence (entity_code) WHERE type_key IS NULL;

-- --- 3. Resolving a classification to its schedule class --------------------
/**
 * Run after either file is loaded, in either order. Idempotent, and it only ever
 * ADDS a resolution — it will not blank one that already exists, because a
 * council may have pointed a classification at a class by hand.
 */
CREATE OR REPLACE FUNCTION disposal.resolve_classifications(p_authority uuid DEFAULT NULL)
RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  UPDATE disposal.classification cl
     SET class_id = c.id, updated_at = now()
    FROM disposal.class c
   WHERE c.authority_id = cl.authority_id
     AND upper(c.class_no) = upper(cl.schedule_class_no)
     AND cl.class_id IS NULL
     AND cl.schedule_class_no IS NOT NULL
     AND (p_authority IS NULL OR cl.authority_id = p_authority);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

/**
 * What a record type actually resolves to, following classification -> class
 * where the class was not set directly. One function so the mapping screen, the
 * capture path and the sentencing pass cannot each answer it differently.
 */
CREATE OR REPLACE FUNCTION disposal.class_for_type(p_entity text, p_type text)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(ts.class_id, cl.class_id)
    FROM disposal.type_sentence ts
    LEFT JOIN disposal.classification cl ON cl.id = ts.classification_id
   WHERE ts.entity_code = p_entity
     AND (ts.type_key = p_type OR (ts.type_key IS NULL AND p_type IS NOT NULL))
   ORDER BY (ts.type_key IS NOT NULL) DESC   -- the specific mapping beats the default
   LIMIT 1
$$;

COMMENT ON TABLE disposal.classification IS
  'The business classification scheme — the named, numbered tree an officer files into, and the half of recordkeeping a person actually chooses. Each entry points at the retention schedule class that follows from it.';
COMMENT ON TABLE disposal.type_sentence IS
  'Record type -> where it files and what it is sentenced under, decided once per type rather than per document. Keyed by (entity_code, type_key) so a register added later is mappable without a migration. edrms_record_type sits beside it because it is the same decision asked once.';
