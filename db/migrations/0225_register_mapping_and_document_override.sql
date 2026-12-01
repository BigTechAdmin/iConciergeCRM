-- =============================================================================
-- 0225_register_mapping_and_document_override.sql
--
-- EVERY REGISTER THAT HOLDS DOCUMENTS CAN BE MAPPED — AND ONE DOCUMENT CAN BE
-- FILED SOMEWHERE ELSE WITHOUT A LATER RE-SENTENCE QUIETLY UNDOING IT.
--
-- -----------------------------------------------------------------------------
-- WHAT WAS WRONG
-- -----------------------------------------------------------------------------
-- 0219 keyed the mapping on (entity_code, type_key) text precisely so that "a
-- register added next year is mappable without a migration". 0222 connected that
-- mapping to a stored FILE through `disposal.record_type_of`, which had three
-- arms: service request types, planning application types, permit types.
--
-- Three arms is not "every register". A rates notice is a file on
-- property.attachment with entity_code 'rate_assessment'; a property file, a
-- customer file, a hardship application's income statements, a personnel file, a
-- WHS incident report, a waste booking photograph, a venue hire certificate of
-- currency and a knowledge base attachment are the same shape. Every one of them
-- is described as a record (0214), is counted, is exported to an EDRMS — and had
-- NO row anywhere a council could fill in to say how long it is kept. They fell
-- to platform.record_class_map's register default, which ships with no disposal
-- class in it, so in practice they were sentenced under nothing at all.
--
-- The words that started this were a records specialist's: "applications don't
-- have a mapping to the appropriate disposal/classification, same with rates
-- notices or any other module where documents/attachments might live."
--
-- -----------------------------------------------------------------------------
-- WHAT THIS DOES
-- -----------------------------------------------------------------------------
--   1. `disposal.normalise_register`  — the alias fold ('assessment' →
--      'rate_assessment') in SQL, mirroring records/record-registers.ts, so a
--      register cannot be two rows on the mapping screen and one of them filled
--      in.
--
--   2. `disposal.record_type_of`      — the same three typed arms, plus a typed
--      arm for waste bookings, plus a REGISTER-LEVEL arm for every other place a
--      document can live. A register with no record-type concept now resolves to
--      (register, NULL) rather than to nothing.
--
--   3. `disposal.class_for_register`  — what a REGISTER as a whole is mapped to:
--      the `type_key IS NULL` row of disposal.type_sentence keyed by the register
--      code. One decision covering a whole register, which is the only shape that
--      fits a register with nothing to enumerate.
--
--   4. `disposal.class_for_record`    — the precedence, restated to include it.
--
--   5. `trg_sentence_keep_manual`     — a document sentenced BY HAND is not moved
--      by a later mapping change.
--
-- -----------------------------------------------------------------------------
-- THE PRECEDENCE, AND WHY type_sentence NOW BEATS record_class_map OUTRIGHT
-- -----------------------------------------------------------------------------
--   1. the mapping on the record's own TYPE      (disposal.class_for_type)
--   2. the mapping on its REGISTER               (disposal.class_for_register)
--   3. the classification map — the typed row for this document type, then the
--      register default                          (platform.record_class_map)
--   4. nothing, and the document is COUNTED as unmapped rather than sentenced
--      under something nobody chose.
--
-- 1 and 2 are `disposal.type_sentence`: rows a records manager created on the
-- Records Mapping screen, on purpose, knowing what they were deciding. 3 is the
-- classification map, which is the SHIPPED fallback and the council's own
-- wording, marking and container pattern. 0222 already said "type_sentence is
-- authoritative for SENTENCING and record_class_map defers to it"; this keeps
-- that sentence true now that type_sentence can speak for a whole register.
--
-- Within each half, the more specific still wins: the type before the register's
-- own default, and the typed class-map row before the class-map register
-- default. The order is expressed ONCE, here, and nothing else has an opinion
-- about it.
--
-- -----------------------------------------------------------------------------
-- WHY THE ENTITY CODES CANNOT COLLIDE
-- -----------------------------------------------------------------------------
-- A typed register's entity_code is its type table's name and always ends in
-- '_type' ('service_request_type'). A register-level entity_code is the register
-- code itself ('rate_assessment'), and no register code ends in '_type'. So the
-- two live in one `entity_code` column without ever meaning each other — which
-- matters, because a collision would make one register's mapping silently govern
-- another register's documents. apps/api/src/disposal/type-registry.ts says the
-- same thing in TypeScript and db/registercoveragetest.js asserts it.
--
-- Additive and idempotent. Nothing is dropped, no column changes, and every
-- function is CREATE OR REPLACE — migrations are forward-only and tracked by
-- filename, so editing 0222 would leave every database that already has it
-- running the old function for ever while a fresh install got the new one.
-- =============================================================================

-- --- 1. The alias fold, in SQL ----------------------------------------------
/**
 * The same fold as REGISTER_ALIASES in apps/api/src/records/record-registers.ts,
 * for the SQL that has to answer "which register is this row's document in"
 * without going through TypeScript.
 *
 * `property.attachment.entity_code` and `property.hr_document.entity_code` are
 * open text written by three services and a cutover manifest, and the same
 * register already arrives under more than one spelling. Left alone, a records
 * manager would find TWO rows to fill in for one register — and the day they
 * filled in only one, half the rate notices would be unclassified and the screen
 * would look finished.
 *
 * Kept deliberately in step with the TypeScript: db/registercoveragetest.js
 * feeds every alias and every known register through both and fails if they
 * disagree. Two folds that drift apart is one register on the screen and two in
 * the database.
 */
CREATE OR REPLACE FUNCTION disposal.normalise_register(p_code text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE lower(regexp_replace(btrim(COALESCE(p_code, '')), '[\s-]+', '_', 'g'))
    WHEN 'assessment'              THEN 'rate_assessment'
    WHEN 'request'                 THEN 'service_request'
    WHEN 'da'                      THEN 'planning_application'
    WHEN 'development_application' THEN 'planning_application'
    WHEN 'planning'                THEN 'planning_application'
    -- Bare words that would read as registers of the whole system rather than
    -- of personnel.
    WHEN 'position'                THEN 'hr_position'
    WHEN 'employee'                THEN 'hr_employee'
    WHEN 'approval'                THEN 'hr_approval'
    ELSE NULLIF(lower(regexp_replace(btrim(COALESCE(p_code, '')), '[\s-]+', '_', 'g')), '')
  END
$$;

COMMENT ON FUNCTION disposal.normalise_register(text) IS
  'Folds the spellings of one records register onto a single code, mirroring REGISTER_ALIASES in records/record-registers.ts. Two folds that disagree is one register on the mapping screen and two in the database, with half a council''s rate notices unclassified behind a screen that looks finished.';

-- --- 2. What business record a stored file belongs to ------------------------
/**
 * (entity_code, type_key, type_label) for one blob row, or no row at all.
 *
 * 0222's three arms answered only the registers that HAVE a record type. Every
 * other place a document can live answered nothing, so its documents could not
 * be mapped by any decision a council was able to record. The arms below are the
 * `owner` spec in apps/api/src/storage/attachment-columns.ts, spelled for the
 * database: for each blob column, which register its rows belong to and — where
 * the register has a type concept — which type.
 *
 * THE ARMS ARE MUTUALLY EXCLUSIVE, BY BLOB TABLE AND THEN BY ENTITY CODE OR BY
 * "the record has no type". That is what makes `LIMIT 1` a degradation guard
 * rather than a tie-break: a UNION ALL has no defined order, so an arrangement
 * where two arms could both match would silently depend on the planner, and the
 * loser would be the SPECIFIC one — a Development Application sentenced as
 * "planning documents in general" with nothing on any screen to show it.
 *
 * A register-level arm returns type_key NULL, which `disposal.class_for_type`
 * deliberately does not answer (its default arm requires a non-null type). That
 * is why `class_for_register` exists and why `class_for_record` COALESCEs the
 * two rather than 0219's function being changed: the screen reads
 * `type_sentence_for` and the pass reads `class_for_type`, and those two must go
 * on agreeing with each other exactly as db/typemappingtest.js asserts.
 */
CREATE OR REPLACE FUNCTION disposal.record_type_of(p_blob_table text, p_row_id uuid)
RETURNS TABLE (entity_code text, type_key text, type_label text)
LANGUAGE sql STABLE AS $$
  -- Service request photographs and documents, by request type.
  SELECT 'service_request_type'::text, rt.code::text, rt.name::text
    FROM property.sr_attachment a
    JOIN property.service_request  s  ON s.id  = a.request_id
    JOIN property.sr_request_type  rt ON rt.id = s.type_id
   WHERE p_blob_table = 'property.sr_attachment' AND a.id = p_row_id
  UNION ALL
  -- …and a request with no type at all still belongs to the service request
  -- REGISTER, so its photographs are mappable rather than invisible.
  SELECT 'service_request', NULL, 'Service request'
    FROM property.sr_attachment a
    JOIN property.service_request s ON s.id = a.request_id
   WHERE p_blob_table = 'property.sr_attachment' AND a.id = p_row_id
     AND s.type_id IS NULL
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
     AND disposal.normalise_register(a.entity_code::text) = 'planning_application'
  UNION ALL
  SELECT 'planning_application', NULL, 'Planning application'
    FROM property.attachment a
    LEFT JOIN property.da_application da ON da.id = a.record_id
   WHERE p_blob_table = 'property.attachment' AND a.id = p_row_id
     AND disposal.normalise_register(a.entity_code::text) = 'planning_application'
     AND (da.id IS NULL OR da.type_id IS NULL)
  UNION ALL
  -- Permits and approvals.
  SELECT 'permit_type', pt.code::text, pt.name::text
    FROM property.attachment a
    JOIN property.permit      pm ON pm.id = a.record_id
    JOIN property.permit_type pt ON pt.id = pm.permit_type_id
   WHERE p_blob_table = 'property.attachment' AND a.id = p_row_id
     AND disposal.normalise_register(a.entity_code::text) = 'permit'
  UNION ALL
  SELECT 'permit', NULL, 'Permit'
    FROM property.attachment a
    LEFT JOIN property.permit pm ON pm.id = a.record_id
   WHERE p_blob_table = 'property.attachment' AND a.id = p_row_id
     AND disposal.normalise_register(a.entity_code::text) = 'permit'
     AND (pm.id IS NULL OR pm.permit_type_id IS NULL)
  UNION ALL
  -- EVERY OTHER REGISTER ON property.attachment, AND THE POINT OF THIS FILE.
  -- Rate notices, property files, parcels, improvements, customer files,
  -- hardship applications, asset documents — one arm, because the register comes
  -- out of the row and the fold is one function. A register nobody has named
  -- anywhere still resolves to ITSELF and is therefore mappable and countable,
  -- rather than resolving to nothing and being sentenced by nobody.
  SELECT disposal.normalise_register(a.entity_code::text), NULL, NULL
    FROM property.attachment a
   WHERE p_blob_table = 'property.attachment' AND a.id = p_row_id
     AND disposal.normalise_register(a.entity_code::text)
         NOT IN ('planning_application', 'permit')
  UNION ALL
  -- Personnel, WHS and timesheet documents: employee, position, whs_incident,
  -- timesheet, approval — folded so 'employee' reads as the personnel register
  -- rather than as a register of the whole system.
  SELECT disposal.normalise_register(h.entity_code::text), NULL, NULL
    FROM property.hr_document h
   WHERE p_blob_table = 'property.hr_document' AND h.id = p_row_id
  UNION ALL
  -- Waste booking photographs, by booking type where there is one.
  SELECT 'waste_booking_type', wt.code::text, wt.name::text
    FROM property.waste_attachment wa
    JOIN property.waste_booking      wb ON wb.id = wa.booking_id
    JOIN property.waste_booking_type wt ON wt.id = wb.type_id
   WHERE p_blob_table = 'property.waste_attachment' AND wa.id = p_row_id
  UNION ALL
  SELECT 'waste_booking', NULL, 'Waste booking'
    FROM property.waste_attachment wa
    JOIN property.waste_booking wb ON wb.id = wa.booking_id
   WHERE p_blob_table = 'property.waste_attachment' AND wa.id = p_row_id
     AND wb.type_id IS NULL
  UNION ALL
  -- Knowledge base attachments.
  SELECT 'knowledge_base', NULL, 'Knowledge base'
    FROM property.kb_attachment k
   WHERE p_blob_table = 'property.kb_attachment' AND k.id = p_row_id
  UNION ALL
  -- Venue hire certificates of currency. The record IS the booking, so the row
  -- id is the booking's own id.
  SELECT 'venue_booking', NULL, 'Venue hire'
    FROM property.venue_booking v
   WHERE p_blob_table = 'property.venue_booking' AND v.id = p_row_id
  LIMIT 1
$$;

COMMENT ON FUNCTION disposal.record_type_of(text, uuid) IS
  'The business record a stored file belongs to — its register always, and its record TYPE where the register has one — resolved live rather than copied onto the file, because an officer re-typing a request must re-sentence its documents and a stored copy of the old type never would.';

-- --- 3. What a REGISTER as a whole is mapped to ------------------------------
/**
 * The `type_key IS NULL` row of disposal.type_sentence for a register.
 *
 * A property file, a rate notice and a personnel file have no record TYPE to
 * hang a mapping off, so the only decision a council can make about them is one
 * decision for the whole register: "everything filed against a rate assessment
 * is 450.30.02". That is stored as the register default of an entity_code that
 * IS the register code, and this is the only thing that reads it.
 *
 * Written as its own function rather than by relaxing 0219's `class_for_type`,
 * whose default arm requires a non-null type on purpose: the mapping SCREEN
 * reads `disposal.type_sentence_for` and the sentencing pass reads
 * `class_for_type`, and db/typemappingtest.js asserts the two agree about which
 * row wins. Changing one of them and not the other — which is impossible to do
 * from here, because 0219's functions are not this file's to redefine safely —
 * would be a screen showing a council a classification its records are not
 * actually sentenced under.
 *
 * The heading and is_active filter is NOT here; it is on the caller, for the
 * reason `class_for_record` states.
 */
CREATE OR REPLACE FUNCTION disposal.class_for_register(p_register text)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(ts.class_id, cl.class_id)
    FROM disposal.type_sentence ts
    LEFT JOIN disposal.classification cl ON cl.id = ts.classification_id
   WHERE ts.entity_code = disposal.normalise_register(p_register)
     AND ts.type_key IS NULL
   LIMIT 1
$$;

COMMENT ON FUNCTION disposal.class_for_register(text) IS
  'What a whole records register is mapped to — the one decision available for a register with no record type (property, customer, rate assessment, personnel, WHS, venue hire, the knowledge base). Stored as the register default of disposal.type_sentence, keyed by the register code itself.';

-- --- 4. THE ONE FUNCTION THAT SAYS WHAT A DOCUMENT IS SENTENCED UNDER --------
/**
 * The whole precedence, in one place: the record's own type, then its register,
 * then the classification map, then nothing.
 *
 * WHY THE HEADING AND is_active FILTER IS INSIDE EACH ARM AND NOT AFTER THE
 * COALESCE. 429 of the 1,472 loaded classifications resolve to a class that is a
 * HEADING — a function or an activity in the authority's tree, carrying no
 * period and authorising nothing (0220 puts a trigger on record_sentence to
 * refuse one). If the filter came after the COALESCE, a mapping pointed at a
 * heading would resolve to a class id, be refused downstream, and the document
 * would come out UNSENTENCED with a perfectly good fallback sitting unused.
 * Filtered inside the arm, the same document falls through to the next rule and
 * is sentenced under something the council did choose. The bad mapping is still
 * visible — the mapping screen refuses to save one, and the overview names it.
 *
 * NOT filtered here: a classification that resolves to NO class at all. It comes
 * out NULL from `class_for_type` / `class_for_register`, which is the same
 * fallback path, for the same reason.
 *
 * Arm 2 is reached two ways and that is deliberate: through `record_type_of`
 * (which now names the register of every blob column) and, failing that, through
 * `p_register` — the register on the document's own record_metadata row. The
 * second is what covers a document whose row answers no arm at all: an
 * entity_code arriving from a cutover manifest that no join recognises still
 * lands in a register, and a register can be mapped. A document that resolved to
 * nothing would be counted as unmapped, which is honest but is not the same as
 * being sentenced by a decision the council already made.
 */
CREATE OR REPLACE FUNCTION disposal.class_for_record(
  p_blob_table text, p_row_id uuid, p_register text, p_document_type text)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    -- 1 and 2. What this council decided about this KIND OF RECORD: the type's
    -- own mapping first, then the mapping on its register.
    (SELECT c.id
       FROM disposal.record_type_of(p_blob_table, p_row_id) rt
       JOIN disposal.class c
         ON c.id = COALESCE(disposal.class_for_type(rt.entity_code, rt.type_key),
                            disposal.class_for_register(rt.entity_code))
      WHERE c.is_active AND NOT c.is_heading),
    -- 2 (again). The register on the document's own description, for a row no
    -- arm of record_type_of recognises.
    (SELECT c.id
       FROM disposal.class c
      WHERE c.id = disposal.class_for_register(p_register)
        AND c.is_active AND NOT c.is_heading),
    -- 3. The classification map: the typed row for this document type, then the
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

COMMENT ON FUNCTION disposal.class_for_record(text, uuid, text, text) IS
  'What one stored file is sentenced under: the mapping on its record''s own type, then the mapping on its register, then the register''s classification map, then nothing — and "nothing" is counted as unmapped rather than guessed at. The single expression of the precedence between disposal.type_sentence and platform.record_class_map.';

-- --- 5. A SENTENCE MADE BY HAND IS NOT UNDONE BY A MAPPING CHANGE ------------
/**
 * A single document on a request genuinely can belong somewhere else — one
 * legal advice on an otherwise ordinary service request, one contract inside a
 * property file. `disposal.record_sentence.sentence_source = 'manual'` is how
 * 0215 records that a PERSON decided rather than the map, "because 'the map did
 * it' and 'a records officer decided' are not the same evidence at audit".
 *
 * Nothing enforced it. Both re-sentencing paths — replacing a superseded
 * authority, and changing what a record type is mapped to — update every
 * sentence in scope through the shared SET clause in disposal.sql.ts, which
 * writes `sentence_source = 'resentenced'`. So a records officer's deliberate
 * decision about one document was overwritten by the next person to change that
 * type's mapping, with no error, no count and nothing on any screen: the override
 * simply stopped existing.
 *
 * In the SCHEMA rather than in one service, for the reason 0220's heading trigger
 * gives: the sentence table is written by four things, and a control that lives
 * in one of them is a control three paths do not have.
 *
 * RETURN NULL skips the row: the manual sentence is left exactly as it is and is
 * not counted as re-sentenced, which is what makes the re-sentence count honest
 * rather than one that includes rows nothing changed.
 *
 * WHAT IT DELIBERATELY DOES NOT DO — REPLACING A SUPERSEDED AUTHORITY.
 *
 * That is the other kind of re-sentence entirely: the INSTRUMENT the manual
 * decision was made under is being retired, and the class it names is going
 * away. Leaving those records behind would pin a council to an authority it is
 * trying to retire and leave a handful of records sentenced under a class
 * nothing can act on. So a manual sentence IS moved when:
 *
 *   • the caller declares the move is an authority replacement, by setting
 *     `disposal.move_manual` for the transaction (ResentenceService does, and
 *     its comment says why it is entitled to). A trigger cannot tell an
 *     authority replacement from a mapping change by looking at the row — both
 *     write the same shared SET clause — so the path that IS entitled says so
 *     rather than the guard guessing; or
 *
 *   • the class the manual sentence names has been switched off, or its
 *     authority is no longer in force. There is then nothing left for the
 *     decision to stand on, whoever is asking.
 *
 * The protection is against a MAPPING CHANGE, not against the law changing.
 */
CREATE OR REPLACE FUNCTION disposal.keep_manual_sentence() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE still_good boolean;
BEGIN
  IF OLD.sentence_source = 'manual' AND NEW.sentence_source = 'resentenced' THEN
    -- `true` = "missing_ok": the setting is absent on every connection that has
    -- not declared itself, which is the ordinary case and must not raise.
    IF COALESCE(current_setting('disposal.move_manual', true), 'off') = 'on' THEN
      RETURN NEW;
    END IF;
    SELECT (c.is_active AND a.status = 'in_force')
      INTO still_good
      FROM disposal.class c
      JOIN disposal.authority a ON a.id = c.authority_id
     WHERE c.id = OLD.class_id;
    IF COALESCE(still_good, false) THEN
      RETURN NULL;   -- the decision stands, and stands visibly
    END IF;
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_sentence_keep_manual ON disposal.record_sentence;
CREATE TRIGGER trg_sentence_keep_manual
  BEFORE UPDATE ON disposal.record_sentence
  FOR EACH ROW EXECUTE FUNCTION disposal.keep_manual_sentence();

COMMENT ON FUNCTION disposal.keep_manual_sentence() IS
  'Keeps a sentence a person made by hand from being overwritten by a mapping change. A manual override is a decision with a name and a date on it; a re-sentence that silently replaced it would leave a council believing a document was filed where somebody put it.';

-- --- 6. The indexes these actually use --------------------------------------
-- "Which documents of this record were sentenced by hand" is asked by the panel
-- on every business record, and the answer is almost always none — a partial
-- index over the handful that were is a few pages rather than a scan of every
-- sentence a council holds.
CREATE INDEX IF NOT EXISTS idx_sentence_manual
    ON disposal.record_sentence (blob_table, row_id)
    WHERE sentence_source = 'manual';

-- The register-level mapping is looked up once per document per sentencing pass.
-- idx_type_sentence_entity (0222) covers the entity_code half; this narrows it to
-- the register defaults, which is the only row class_for_register can want.
CREATE INDEX IF NOT EXISTS idx_type_sentence_register_default
    ON disposal.type_sentence (entity_code) WHERE type_key IS NULL;
