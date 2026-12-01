-- =============================================================================
-- 0222_type_mapping_resolution.sql
--
-- MAKING THE TYPE MAPPING ACTUALLY REACH A DOCUMENT.
--
-- 0219 gave a council the place to record the decision it really makes: "a
-- Development Application files at 450.12.01 and is sentenced under FA450-12.01".
-- `disposal.class_for_type(entity, type)` answers it. What 0219 could not do is
-- connect that answer to a stored FILE, because a file knows its blob table and
-- its row id and nothing at all about the business record it hangs off.
--
-- Until it is connected the mapping is a preference nobody acts on: the bulk
-- sentencing pass still reads platform.record_class_map and only that, so a
-- council that spent an afternoon mapping fifty request types would find every
-- document still sentenced under the register catch-all.
--
-- -----------------------------------------------------------------------------
-- WHY THE TYPE IS RESOLVED, NOT STORED
-- -----------------------------------------------------------------------------
-- The obvious move is a `record_type_key` column on platform.record_metadata,
-- filled in at capture. It was rejected twice over:
--
--   * It would be WRONG THE MOMENT A TYPE CHANGES. An officer re-typing a
--     service request from "Abandoned Vehicle" to "Illegal Dumping" is ordinary
--     work; a stored copy of the old type would keep sentencing that request's
--     photographs under the old class for ever, and nothing on any screen would
--     say so. The sentence must follow the record, and the record's type lives
--     on the record.
--
--   * It would only ever be right GOING FORWARD. Every document a council
--     already holds — the whole reason the backfill exists — has no such column
--     filled in, so mapping a type would change nothing about the four hundred
--     thousand documents that are the actual problem, until a second backfill
--     pass had been written, run and finished.
--
-- Resolving it in SQL costs an index lookup per document per sentencing pass
-- (five hundred per pass) and is correct for every document ever filed, past and
-- future, without a migration of anybody's data.
--
-- -----------------------------------------------------------------------------
-- RECONCILING WITH platform.record_class_map (0214)
-- -----------------------------------------------------------------------------
-- Two tables now have an opinion about what a document is sentenced under, and a
-- council must never be left with two places to answer one question. They are
-- NOT rivals — they are keyed on different things and answer different halves:
--
--   record_class_map   register + DOCUMENT type   ("service requests → …",
--                                                   "property + Certificate → …")
--   type_sentence      register + RECORD type     ("Illegal Dumping → 450.28.03")
--
-- The precedence, decided once and expressed once, in `class_for_record` below:
--
--   1. the mapping on the record's OWN TYPE  (disposal.class_for_type),
--   2. failing that, the register's classification map — typed row, then the
--      register default,
--   3. failing that, NOTHING, and the document is COUNTED as unmapped rather
--      than sentenced under something nobody chose.
--
-- So `type_sentence` is authoritative for SENTENCING and record_class_map defers
-- to it; record_class_map keeps everything the type mapping does not answer —
-- the council's own classification wording, the security marking, the EDRMS
-- container pattern — and remains the fallback that stops anything landing
-- unsentenced. Nothing is answered in two places: each fact has exactly one
-- owner, and the ORDER between them is in one function.
--
-- Additive and idempotent.
-- =============================================================================

-- --- 1. What business record does a stored file belong to, and what TYPE is it?
/**
 * (entity_code, type_key, type_label) for one blob row, or no row at all.
 *
 * The entity codes are the ones a council's mapping screen writes — the same
 * strings `disposal.type_sentence.entity_code` carries — so this function and
 * that table cannot drift apart into two vocabularies.
 *
 * A register that is NOT here is not broken; it simply has no record type to map
 * yet and falls to the classification map, which is the honest answer. Adding
 * one is a UNION arm, not a schema change, which is the whole reason 0219 keyed
 * the mapping on (entity, type) text rather than on a column per register.
 *
 * `LIMIT 1` because the arms are mutually exclusive by blob table and entity
 * code; it is there so that a future arm added carelessly degrades to "one
 * answer" rather than to a set-returning surprise inside a scalar context.
 */
CREATE OR REPLACE FUNCTION disposal.record_type_of(p_blob_table text, p_row_id uuid)
RETURNS TABLE (entity_code text, type_key text, type_label text)
LANGUAGE sql STABLE AS $$
  -- Service request photographs and documents.
  SELECT 'service_request_type'::text, rt.code::text, rt.name::text
    FROM property.sr_attachment a
    JOIN property.service_request  s  ON s.id  = a.request_id
    JOIN property.sr_request_type  rt ON rt.id = s.type_id
   WHERE p_blob_table = 'property.sr_attachment' AND a.id = p_row_id
  UNION ALL
  -- Planning / DA files. `entity_code` is open text written by three services
  -- and a cutover manifest, so every spelling the attachments controller accepts
  -- is accepted here too — the register that is forgotten is the one filed
  -- nowhere.
  SELECT 'application_type', dt.code::text, dt.name::text
    FROM property.attachment a
    JOIN property.da_application      da ON da.id = a.record_id
    JOIN property.da_application_type dt ON dt.id = da.type_id
   WHERE p_blob_table = 'property.attachment' AND a.id = p_row_id
     AND lower(a.entity_code::text) IN ('planning_application','development_application','da','planning')
  UNION ALL
  -- Permits and approvals.
  SELECT 'permit_type', pt.code::text, pt.name::text
    FROM property.attachment a
    JOIN property.permit      pm ON pm.id = a.record_id
    JOIN property.permit_type pt ON pt.id = pm.permit_type_id
   WHERE p_blob_table = 'property.attachment' AND a.id = p_row_id
     AND lower(a.entity_code::text) = 'permit'
  LIMIT 1
$$;

-- --- 2. The winning mapping ROW, for a screen ------------------------------
/**
 * Which type_sentence row governs (entity, type) — the specific one where there
 * is one, otherwise the register's default.
 *
 * The ordering is `class_for_type`'s, deliberately duplicated in the one way
 * that is safe: the two functions must agree about WHICH row wins, and a screen
 * that showed one mapping while the sentencing pass applied another would be a
 * lie told on the screen where a council checks its own configuration.
 * db/typemappingtest.js asserts, for every mapping there is, that the two agree.
 */
CREATE OR REPLACE FUNCTION disposal.type_sentence_for(p_entity text, p_type text)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT ts.id
    FROM disposal.type_sentence ts
   WHERE ts.entity_code = p_entity
     AND (ts.type_key = p_type OR (ts.type_key IS NULL AND p_type IS NOT NULL))
   ORDER BY (ts.type_key IS NOT NULL) DESC   -- the specific mapping beats the default
   LIMIT 1
$$;

-- --- 3. THE ONE FUNCTION THAT SAYS WHAT A DOCUMENT IS SENTENCED UNDER -------
/**
 * The whole precedence, in one place: the record's type mapping, then the
 * classification map, then nothing.
 *
 * WHY THE HEADING AND is_active FILTER IS ON THE TYPE ARM AND NOT AFTER IT.
 * 429 of the 1,472 loaded classifications resolve to a class that is a HEADING —
 * a function or an activity in the authority's tree, carrying no period and
 * authorising nothing (0220 puts a trigger on record_sentence to refuse one). If
 * the filter came after the COALESCE, a mapping pointed at a heading would
 * resolve to a class id, be refused downstream, and the document would come out
 * UNSENTENCED with the register's perfectly good default sitting unused. Filtered
 * inside the arm, the same document falls back to the register default and is
 * sentenced under something the council did choose. The bad mapping is still
 * visible — the mapping screen refuses to save one, and the overview names it.
 *
 * NOT filtered here: a classification that resolves to NO class at all. It comes
 * out NULL from `class_for_type`, which is the same fallback path, for the same
 * reason.
 */
CREATE OR REPLACE FUNCTION disposal.class_for_record(
  p_blob_table text, p_row_id uuid, p_register text, p_document_type text)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    -- 1. What this council decided about this KIND OF RECORD.
    (SELECT c.id
       FROM disposal.record_type_of(p_blob_table, p_row_id) rt
       JOIN disposal.class c ON c.id = disposal.class_for_type(rt.entity_code, rt.type_key)
      WHERE c.is_active AND NOT c.is_heading),
    -- 2. The classification map: the typed row for this document type, then the
    --    register's default. Identical to the chain the classification itself
    --    uses (record-metadata.service.ts), because a document must not be
    --    DESCRIBED under one mapping and SENTENCED under another.
    (SELECT cm.disposal_class_id
       FROM platform.record_class_map cm
      WHERE cm.is_active
        AND lower(cm.register_code) = lower(p_register)
        AND (cm.document_type IS NULL OR lower(cm.document_type) = lower(p_document_type))
      ORDER BY (cm.document_type IS NOT NULL) DESC
      LIMIT 1))
$$;

-- --- 4. Indexes the mapping screens actually use ----------------------------
-- "Which types file under this classification" is asked every time a records
-- manager opens a classification, and again by the re-sentence preview before a
-- mapping is changed. Without it that is a scan of the mapping table per row of
-- the overview.
CREATE INDEX IF NOT EXISTS idx_type_sentence_classification
    ON disposal.type_sentence (classification_id) WHERE classification_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_type_sentence_class
    ON disposal.type_sentence (class_id) WHERE class_id IS NOT NULL;
-- The overview lists every record type of one register at a time.
CREATE INDEX IF NOT EXISTS idx_type_sentence_entity
    ON disposal.type_sentence (entity_code);

COMMENT ON FUNCTION disposal.class_for_record(text, uuid, text, text) IS
  'What one stored file is sentenced under: the mapping on its record''s own type first (disposal.class_for_type), then the register''s classification map, then nothing — and "nothing" is counted as unmapped rather than guessed at. The single expression of the precedence between disposal.type_sentence and platform.record_class_map.';
COMMENT ON FUNCTION disposal.record_type_of(text, uuid) IS
  'The business record type a stored file belongs to, resolved live rather than copied onto the file — an officer re-typing a request must re-sentence its documents, and a stored copy of the old type never would.';
