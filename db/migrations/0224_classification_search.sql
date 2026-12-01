-- =============================================================================
-- 0224_classification_search.sql
--
-- A RECORDS OFFICER DOES NOT KNOW THE AUTHORITY'S OWN WORDS, AND UNTIL NOW THE
-- PICKER ONLY ANSWERED SOMEBODY WHO DID.
--
-- The classification picker searched `number` and `name` and nothing else. On
-- the eight schemes this install ships that means:
--
--     "abandoned vehicle"  ->  nothing
--     "dumping"            ->  nothing
--     "rates notice"       ->  nothing
--
-- and yet all three ARE in the authority — in the SCOPE NOTE. "Dumping" is in
-- the scope note of 450.17.02 Inspections and investigations; "rates notice" is
-- in 450.20.05 Payment and non-payment of rates. A person configuring an
-- "Abandoned Vehicles" request type types the words their council uses, gets an
-- empty list, and concludes the scheme does not cover it. What actually happens
-- next is that nothing gets mapped, and an unmapped type is a document nothing
-- sentences.
--
-- So the searchable text of a classification is widened to everything that
-- identifies it to a human:
--
--     its number            450.17.02
--     its own name          Inspections and investigations
--     its scope note        "…illegal dumping, unauthorised…"
--     its ANCESTORS' names  450 Local Government › 450.17 LAWS, ENFORCEMENT…
--
-- The ancestors matter as much as the note. "Waste" appears in the name of the
-- heading 450.22 WASTE MANAGEMENT and in almost none of the class names beneath
-- it, so a search for "waste" that does not look at the parent finds the one row
-- that cannot be chosen and none of the rows that can.
--
-- WHY THIS IS A STORED COLUMN AND NOT A JOIN AT QUERY TIME
-- -----------------------------------------------------------------------------
-- The ancestor walk is recursive: this is a type-ahead firing on every keystroke
-- against 1,472 rows, and a recursive CTE per row per keystroke on a council PC
-- over a council LAN is exactly the search box that gets slower the more of the
-- scheme a council loads. Computed once on write, indexed, and read as one GIN
-- lookup.
--
-- WHY THE ANCESTOR WALK FOLLOWS parent_number AND NOT THE DOTTED NUMBER
-- -----------------------------------------------------------------------------
-- It is tempting to say the parent of 450.10.01 is 450.10 and be done with it.
-- It is not: the published export gives that row's parent as **450.1** — the
-- authority's own numbering writes the tenth function as "450.10" in the child
-- and "450.1" in the parent, and 97 of the 1,472 rows disagree with their own
-- number in exactly this way. A dotted-prefix walk silently drops the whole of
-- ELECTIONS, REFERENDA AND POLLS out of every ancestor path and every search.
-- `parent_number` is the authority's own answer, so it is the one followed, and
-- `ancestor_numbers` is stored so the reverse question ("what is inside this
-- heading?") is an index lookup rather than a second recursive walk.
--
-- WHAT IS NOT DONE HERE
-- -----------------------------------------------------------------------------
-- No ranking, no tiering, no notion of "exact number first". That belongs in the
-- query, where it can be read beside the ordering it produces — see
-- TypeMappingService.listClassifications. This migration only makes the words
-- findable and fast.
--
-- Additive and idempotent.
-- =============================================================================

-- --- 1. The columns ---------------------------------------------------------
ALTER TABLE disposal.classification
  ADD COLUMN IF NOT EXISTS ancestor_numbers text[],
  ADD COLUMN IF NOT EXISTS ancestor_names   text[],
  ADD COLUMN IF NOT EXISTS search_text      text;

COMMENT ON COLUMN disposal.classification.ancestor_numbers IS
  'The numbers of this entry''s ancestors, root first, following parent_number rather than the dotted number (97 rows disagree with their own number). Filled by the trigger below; used for the breadcrumb a picker shows and for "what is inside this heading" as an index lookup.';
COMMENT ON COLUMN disposal.classification.ancestor_names IS
  'The names of the same ancestors, in the same order, so a screen can print "450 Local Government › 450.22 WASTE MANAGEMENT › …" without a second query.';
COMMENT ON COLUMN disposal.classification.search_text IS
  'Everything that identifies this entry to a person — number, name, scope note, and the names of its ancestors. Denormalised on purpose: the alternative is a recursive CTE on every keystroke of a type-ahead over 1,472 rows.';

-- The tsvector is GENERATED because it depends only on this row's own
-- search_text, which is what a generated column is allowed to see. That is also
-- the reason search_text itself CANNOT be generated: it depends on other rows.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema='disposal' AND table_name='classification'
                    AND column_name='search_tsv') THEN
    ALTER TABLE disposal.classification
      ADD COLUMN search_tsv tsvector
        GENERATED ALWAYS AS (to_tsvector('english', COALESCE(search_text, ''))) STORED;
  END IF;
END $$;

-- --- 2. Indexes — one per question the picker actually asks ------------------
-- Words, stemmed, with prefix matching ('develop:*'). GIN because the query is a
-- containment test and the table is written once per authority load and read on
-- every keystroke.
CREATE INDEX IF NOT EXISTS idx_classification_search_tsv
    ON disposal.classification USING gin (search_tsv);

-- A NUMBER PREFIX ('450.12'). text_pattern_ops because the default collation's
-- btree cannot answer LIKE 'x%' with an index scan — without it, typing a number
-- is a sequential scan on every keystroke, which is the one search a records
-- officer does fastest.
CREATE INDEX IF NOT EXISTS idx_classification_number_prefix
    ON disposal.classification (upper(number) text_pattern_ops);

-- "What is inside this heading?" — the count a heading row shows instead of a
-- paragraph of warning. GIN on the array turns a recursive descendant walk into
-- one lookup.
CREATE INDEX IF NOT EXISTS idx_classification_ancestors
    ON disposal.classification USING gin (ancestor_numbers);

-- --- 3. Filling it in -------------------------------------------------------
/**
 * The ancestors of one entry, root first.
 *
 * Bounded by a depth guard rather than trusting the data: `parent_number` is
 * loaded from a published CSV, and a cycle in it (a row naming itself, two rows
 * naming each other) would otherwise be an authority load that never finishes
 * and a council staring at a spinner. The published schemes are four levels
 * deep; 12 is generous and finite.
 */
CREATE OR REPLACE FUNCTION disposal.classification_ancestors(
  p_authority uuid, p_parent text)
RETURNS TABLE (number text, name text) LANGUAGE sql STABLE AS $$
  WITH RECURSIVE up AS (
    SELECT c.number, c.name, c.parent_number, 1 AS depth
      FROM disposal.classification c
     WHERE c.authority_id = p_authority AND c.number = p_parent
    UNION ALL
    SELECT c.number, c.name, c.parent_number, up.depth + 1
      FROM disposal.classification c
      JOIN up ON up.parent_number = c.number
     WHERE c.authority_id = p_authority AND up.depth < 12
  )
  -- Collected child-first by the walk, returned root-first, because that is the
  -- order a breadcrumb is read in.
  SELECT up.number, up.name FROM up ORDER BY up.depth DESC
$$;

/**
 * Keep the three denormalised columns true for the row being written.
 *
 * BEFORE, not AFTER, so the generated tsvector is computed from the value this
 * statement is about to store rather than from the previous one.
 */
CREATE OR REPLACE FUNCTION disposal.classification_search_fill()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE nums text[]; nms text[];
BEGIN
  SELECT COALESCE(array_agg(a.number ORDER BY ord), '{}'),
         COALESCE(array_agg(a.name   ORDER BY ord), '{}')
    INTO nums, nms
    FROM disposal.classification_ancestors(NEW.authority_id, NEW.parent_number)
         WITH ORDINALITY AS a(number, name, ord);

  NEW.ancestor_numbers := nums;
  NEW.ancestor_names   := nms;
  -- The number twice, once whole and once with the dots turned into spaces, so
  -- "450 12" and "450.12" both find it: an officer reading a number off a file
  -- cover types it either way and neither should be a dead end.
  NEW.search_text := concat_ws(' ',
    NEW.number, replace(COALESCE(NEW.number, ''), '.', ' '),
    NEW.name, NEW.notes, NEW.record_pattern, NEW.sub_pattern,
    NEW.schedule_class_no,
    array_to_string(nms, ' '));
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_classification_search ON disposal.classification;
CREATE TRIGGER trg_classification_search
  BEFORE INSERT OR UPDATE OF number, name, notes, parent_number, record_pattern,
                             sub_pattern, schedule_class_no, authority_id
  ON disposal.classification
  FOR EACH ROW EXECUTE FUNCTION disposal.classification_search_fill();

/**
 * A HEADING'S NAME IS PART OF ITS CHILDREN'S SEARCHABLE TEXT, so renaming one
 * has to reach them. Without this, a council that corrects "WASTE MANGEMENT" to
 * "WASTE MANAGEMENT" fixes the heading and leaves 30 classes that can still only
 * be found by the typo.
 *
 * The refresh UPDATE deliberately does not mention `name` in its SET list, so
 * this AFTER trigger — which fires only `OF name` — cannot fire itself. The
 * BEFORE trigger above does fire, which is the point.
 */
CREATE OR REPLACE FUNCTION disposal.classification_search_cascade()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE disposal.classification d
     SET updated_at = d.updated_at
   WHERE d.authority_id = NEW.authority_id
     AND d.ancestor_numbers @> ARRAY[NEW.number];
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS trg_classification_search_cascade ON disposal.classification;
CREATE TRIGGER trg_classification_search_cascade
  AFTER UPDATE OF name ON disposal.classification
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
  EXECUTE FUNCTION disposal.classification_search_cascade();

/**
 * Rebuild every row's ancestors and search text for one authority, or for all.
 *
 * Needed because a CSV load inserts children before parents as often as not —
 * the row trigger then had no parent to walk to and stored an empty path. This
 * is the second pass that makes the order of the file irrelevant.
 *
 * It walks the tree once per row, which is about two seconds for the 1,472 rows
 * shipped here. That is a real cost and it is deliberately paid HERE: this runs
 * at the end of an authority load, once, where two seconds is invisible — so
 * that the type-ahead, which runs on every keystroke, is a single index lookup.
 * Moving the walk to query time would reverse both of those.
 */
CREATE OR REPLACE FUNCTION disposal.refresh_classification_search(p_authority uuid DEFAULT NULL)
RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  -- Touching a column the BEFORE trigger recomputes anyway. `parent_number =
  -- parent_number` is in the SET list because the trigger fires `OF ... ` on the
  -- columns NAMED in it, not on the ones that change.
  UPDATE disposal.classification cl
     SET parent_number = cl.parent_number
   WHERE p_authority IS NULL OR cl.authority_id = p_authority;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

/**
 * Resolving a classification to its schedule class and rebuilding its search
 * text are the same moment: both are "the load has finished, make the scheme
 * usable". Folding the refresh in here means every existing caller — the seed,
 * the CSV loader in disposal.loaders.ts, a council loading an authority next
 * year — gets it without one of them being forgotten, and a forgotten one is a
 * whole authority that cannot be searched by anything but its numbers.
 *
 * The resolution body is 0219's, unchanged, and the return value is still the
 * number of classifications RESOLVED — callers log it and one of them asserts on
 * it.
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
  PERFORM disposal.refresh_classification_search(p_authority);
  RETURN n;
END
$$;

-- --- 4. The retention schedule is searched too, for the council with no scheme
--
-- A council that sentences without a business classification scheme picks the
-- SCHEDULE directly, and until now that was a <select> carrying all 1,491
-- classes — the whole authority shipped to the browser to be scrolled. It is the
-- same unusable-search problem wearing a different control, so it gets the same
-- answer: searched on the server, over the words that identify a class to a
-- person.
--
-- This one CAN be a plain generated column: a class's number, title and scope
-- note are all its own, with no ancestor walk in sight.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema='disposal' AND table_name='class'
                    AND column_name='search_tsv') THEN
    -- Written with || and COALESCE rather than concat_ws: concat_ws is only
    -- STABLE (it reaches type-output functions), and PostgreSQL refuses a
    -- generation expression that is not IMMUTABLE. The failure is at ALTER
    -- TABLE time — "generation expression is not immutable" — so it cannot
    -- reach an install, but it costs an afternoon if the reason is not written
    -- down.
    ALTER TABLE disposal.class
      ADD COLUMN search_tsv tsvector
        GENERATED ALWAYS AS (to_tsvector('english',
          COALESCE(class_no, '') || ' '
          || replace(COALESCE(class_no, ''), '-', ' ') || ' '
          || COALESCE(title, '') || ' '
          || COALESCE(function_name, '') || ' '
          || COALESCE(activity_name, '') || ' '
          || COALESCE(description, '') || ' '
          || COALESCE(retention_note, ''))) STORED;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_class_search_tsv
    ON disposal.class USING gin (search_tsv);
CREATE INDEX IF NOT EXISTS idx_class_no_prefix
    ON disposal.class (upper(class_no) text_pattern_ops);

-- "Which places in the scheme file to this schedule?" — the question that makes
-- choosing a schedule set the classification. Without an index it is a scan of
-- the classification table every time somebody picks a class.
CREATE INDEX IF NOT EXISTS idx_classification_class_active
    ON disposal.classification (class_id) WHERE is_active;

-- --- 5. Backfill for an install that already has a scheme loaded ------------
SELECT disposal.refresh_classification_search();
