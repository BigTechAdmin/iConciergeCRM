-- =============================================================================
-- 0315  Set Up Your Council, for the modules it could not reach.
--
-- Five modules had no loader at all, so the one screen a council sets this
-- product up on said nothing about them. Four of them now have one, and three
-- of those needed nothing from the schema: permit types, permit questions and
-- knowledge base articles all have an id and a natural key already.
--
-- The two changes here are both for the waste loader, and both are about a
-- forty-thousand-row import being UNDOABLE.
--
-- 1. property.waste_property_service HAS NO id COLUMN. It was written as a
--    property-keyed extension table, which is a reasonable shape for a row a
--    person edits one at a time on a screen. The migration ledger is not that:
--    it records (table, record_id) for every row a batch wrote, and reverting a
--    batch runs DELETE FROM <table> WHERE id = <record_id>. A loader for a
--    table with no id column would therefore load forty thousand rows that
--    could never be reverted, which is exactly the import a council most wants
--    to be able to take back: a zone mapping extracted before a boundary change
--    is wrong for a whole suburb and wrong quietly.
--
--    So the table gets an id of its own, and property_id becomes a UNIQUE
--    constraint rather than the primary key. One service per property is still
--    enforced, by the unique index, which is also what the loader's
--    ON CONFLICT (property_id) needs.
--
-- 2. THE SEQUENCE THE KNOWLEDGE BASE ARTICLE NUMBERS COME FROM is referenced by
--    the article loader through ctx.seq(), which requires the generator to
--    exist. It is created by the knowledge base module on a fresh install, so
--    this is an insurance row for an install that predates it: inserted only if
--    missing, and nothing is changed where it is already there.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. A REVERTABLE WASTE SERVICE ROW
-- ---------------------------------------------------------------------------
ALTER TABLE property.waste_property_service
  ADD COLUMN IF NOT EXISTS id uuid NOT NULL DEFAULT gen_random_uuid();

DO $$
BEGIN
  -- The primary key moves to the id. Guarded, because this migration has to be
  -- re-runnable and because an install that already has the new shape must not
  -- be told its constraint is missing.
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'property.waste_property_service'::regclass
       AND contype = 'p' AND conname = 'waste_property_service_pkey'
       AND pg_get_constraintdef(oid) = 'PRIMARY KEY (property_id)'
  ) THEN
    ALTER TABLE property.waste_property_service DROP CONSTRAINT waste_property_service_pkey;
    ALTER TABLE property.waste_property_service ADD CONSTRAINT waste_property_service_pkey PRIMARY KEY (id);
  END IF;
END $$;

-- One service per property, still. This is the constraint the loader's
-- ON CONFLICT names, so it is not optional.
CREATE UNIQUE INDEX IF NOT EXISTS uq_waste_property_service_property
  ON property.waste_property_service (property_id);

-- ---------------------------------------------------------------------------
-- 2. THE ARTICLE NUMBER GENERATOR
-- ---------------------------------------------------------------------------
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits)
SELECT 'KB_ARTICLE_NUMBER', 'Knowledge base article number', 'KB-', 1, 5
 WHERE NOT EXISTS (SELECT 1 FROM meta.sequence_generator WHERE code = 'KB_ARTICLE_NUMBER');
