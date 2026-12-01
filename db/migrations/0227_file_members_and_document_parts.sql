-- =============================================================================
-- 0227_file_members_and_document_parts.sql
--
-- THE OTHER DIRECTION OF THE WALK — and the reason a document raised on a part
-- of a file is still SENTENCED as part of that file.
--
-- -----------------------------------------------------------------------------
-- WHAT 0226 LEFT UNFINISHED
-- -----------------------------------------------------------------------------
-- 0226 modelled containment upwards: `records.file_of(entity, id)` takes whatever
-- a document is attached to and walks it up to the FILE it belongs on. That is
-- the right answer to "where does this one document live", and it is the wrong
-- shape for the question a screen actually asks, which is the inverse:
--
--     "give me everything on THIS file"
--
-- Answered with file_of alone, that is: read every attachment in the council,
-- walk each one up, keep the ones that landed here. A development application
-- with three hundred documents on it would be three hundred walks — and, worse,
-- the walk would have to be started from rows nothing had narrowed, so the cost
-- would be a function of how many documents the COUNCIL holds rather than of how
-- many are on this file.
--
-- So the descent is modelled too. `records.file_members(entity, id)` returns the
-- file plus every sub-object under it — one dynamic statement per KIND of part
-- (nine, for a development application), each an indexed lookup on the parent
-- column, and none of them a function of the document count. The document query
-- then joins the attachment tables to that small set exactly once. A DA with
-- three hundred documents costs the same walk as a DA with three.
--
-- -----------------------------------------------------------------------------
-- THE HARDER HALF: A DOCUMENT ON A PART IS SENTENCED AS PART OF THE FILE
-- -----------------------------------------------------------------------------
-- `property.attachment.entity_code` is what a document is attached UNDER, and
-- once parts exist it can say 'da_referral'. Left alone, 0225's
-- `disposal.record_type_of` would have resolved that row through its catch-all
-- arm to a register literally called "da_referral" — a register no council has
-- ever been offered a mapping screen for, and one `disposal.class_for_register`
-- can never answer. Every referral response, every submission, every inspection
-- report on every DA in the council would have come out UNSENTENCED, while the
-- Records tab beside it showed the application's own class in confident English.
--
-- That is worse than the gap it replaces: an officer would be looking at a
-- retention rule that did not govern most of the file.
--
-- So `record_type_of` is replaced here to resolve a stored attachment through
-- `records.file_of` FIRST, and to answer for the file. A DA's referral response
-- is therefore sentenced as a Development Application, by the same mapping, with
-- nobody configuring anything twice. An entity code that is not a part walks zero
-- hops and the behaviour is exactly what 0225 shipped.
--
-- The three registers 0225 named typed arms for (planning, permits, service
-- requests) are unchanged in every other respect; the arms are the same arms,
-- asked about the FILE rather than about the row.
--
-- Additive and idempotent. Every function is CREATE OR REPLACE and every column
-- and index is IF NOT EXISTS — migrations are forward-only and tracked by
-- filename, so editing 0225 or 0226 would leave every database that already has
-- them running the old functions for ever while a fresh install got the new ones.
-- =============================================================================

-- --- 1. What a part is CALLED on the file ------------------------------------
/**
 * A SQL expression naming the individual part, evaluated against the child row
 * aliased `c` — `COALESCE(c.body_name, c.kind)` for a referral, `c.notice_number`
 * for a rates notice.
 *
 * WHY THE FILE VIEW NEEDS MORE THAN `part_label`. `part_label` says what KIND of
 * thing raised the document ("Referral response"). On a DA that went to six
 * agencies, six documents all labelled "Referral response" are six rows an
 * officer cannot tell apart — which is the state the absence of a file was
 * supposed to end. The name says WHICH referral: "Referral response — NSW Rural
 * Fire Service".
 *
 * Nullable, and NULL is a real answer: a part whose row carries nothing a person
 * would recognise is shown by its label alone rather than by an invented string.
 *
 * ---- Why the CHECK, when only a boot-time sync writes this table ------------
 * The expression is interpolated into dynamic SQL by `records.file_members`
 * below, and this table is data. Nothing in the API writes it — the registry in
 * apps/api/src/records/file-parts.ts is the only source — but "nothing writes it
 * today" is not a control, and the value ends up inside `format(%s)`. A
 * semicolon or a comment marker is refused at the point of storage, where it is
 * one line, rather than trusted at the point of execution, where it would be a
 * statement of somebody else's choosing running as the tenant role.
 */
ALTER TABLE records.file_parent
  ADD COLUMN IF NOT EXISTS part_name_expr text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'file_parent_name_expr_chk') THEN
    ALTER TABLE records.file_parent
      ADD CONSTRAINT file_parent_name_expr_chk
      CHECK (part_name_expr IS NULL OR part_name_expr !~ '[;]|--|/\*');
  END IF;
END $$;

COMMENT ON COLUMN records.file_parent.part_name_expr IS
  'A SQL expression over the child row (aliased c) naming this individual part — "Referral response — NSW Rural Fire Service" rather than six rows all reading "Referral response". Interpolated into dynamic SQL, so a semicolon or a comment marker is refused by CHECK at the point of storage rather than trusted at the point of execution.';

-- The descent asks "what kinds of thing hang off THIS entity", once per level.
CREATE INDEX IF NOT EXISTS idx_file_parent_parent
    ON records.file_parent (parent_entity) WHERE is_active;

-- --- 2. Walking a file DOWN to everything on it ------------------------------
/**
 * The file, and every sub-object under it.
 *
 * Returns the file itself at depth 0 (part_label NULL — a document attached to
 * the application row was not raised by anything, it IS the application's), then
 * one row per part. `part_label` is what raised it, in the words the file view
 * prints in its "Raised on" column.
 *
 * ---- The cost, stated plainly ----------------------------------------------
 * One `records.file_parent` lookup per level, and one dynamic statement per KIND
 * of part at that level — nine for a development application, three for a
 * permit — each an index lookup on the child table's parent column (0227 adds
 * the one that was missing, on whs_action). NOTHING here scales with the number
 * of DOCUMENTS: a DA with three hundred of them runs the same ten statements as
 * a DA with three, and the documents are then found by ONE join against the set
 * this returns.
 *
 * ---- Why it is bounded and why it remembers where it has been --------------
 * Two guards, because they catch different faults. The depth bound (8, matching
 * `file_of`) stops a registry that has become a long chain from being walked for
 * ever; the `seen` set stops a CYCLE — a pair of rows each declaring the other
 * its parent, which the one-step CHECK on `file_parent` cannot see — from
 * revisiting the same row and emitting it again. Without the second, a cyclic
 * registry row would not hang the descent (the bound would stop it) but WOULD
 * return the same document eight times on an officer's screen, which is the kind
 * of wrong that gets believed.
 *
 * Eight is far past any real containment depth (application -> referral is one),
 * so reaching the bound means the registry is wrong and the answer stops rather
 * than spins.
 */
CREATE OR REPLACE FUNCTION records.file_members(p_entity text, p_record_id uuid)
RETURNS TABLE (member_entity text, member_record_id uuid, part_label text, part_name text, depth int)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  root_entity      text := disposal.normalise_register(p_entity);
  frontier_entity  text[];
  frontier_id      uuid[];
  next_entity      text[];
  next_id          uuid[];
  seen             text[];
  fp               records.file_parent%ROWTYPE;
  child            record;
  i                int;
  d                int;
BEGIN
  IF root_entity IS NULL OR p_record_id IS NULL THEN RETURN; END IF;

  -- The file itself. Always returned, even for a record with no parts and no
  -- documents: "this file is empty" and "this file could not be resolved" are
  -- different answers and a screen must be able to tell them apart.
  member_entity := root_entity; member_record_id := p_record_id;
  part_label := NULL; part_name := NULL; depth := 0;
  RETURN NEXT;

  frontier_entity := ARRAY[root_entity];
  frontier_id     := ARRAY[p_record_id];
  seen            := ARRAY[root_entity || '|' || p_record_id::text];

  FOR d IN 1..8 LOOP
    next_entity := ARRAY[]::text[];
    next_id     := ARRAY[]::uuid[];

    FOR i IN 1 .. COALESCE(array_length(frontier_entity, 1), 0) LOOP
      FOR fp IN
        SELECT * FROM records.file_parent
         WHERE parent_entity = frontier_entity[i] AND is_active
         ORDER BY child_entity
      LOOP
        -- The name expression is CAST here rather than in each of nineteen
        -- registry entries. A permit condition is numbered with an integer and a
        -- referral is named with text; a registry that had to remember which
        -- would fail at the moment somebody opened a permit's file, in a
        -- statement that reads nothing like the entry that caused it.
        FOR child IN EXECUTE format(
              'SELECT c.id AS id, (%s)::text AS nm FROM %s c WHERE c.%I = $1 ORDER BY c.id',
              COALESCE(NULLIF(fp.part_name_expr, ''), 'NULL::text'),
              fp.child_table, fp.parent_id_col)
            USING frontier_id[i]
        LOOP
          CONTINUE WHEN (fp.child_entity || '|' || child.id::text) = ANY (seen);
          seen := seen || (fp.child_entity || '|' || child.id::text);
          member_entity := fp.child_entity; member_record_id := child.id;
          part_label := fp.part_label; part_name := NULLIF(btrim(COALESCE(child.nm, '')), '');
          depth := d;
          RETURN NEXT;
          next_entity := next_entity || fp.child_entity;
          next_id     := next_id     || child.id;
        END LOOP;
      END LOOP;
    END LOOP;

    EXIT WHEN COALESCE(array_length(next_entity, 1), 0) = 0;
    frontier_entity := next_entity;
    frontier_id     := next_id;
  END LOOP;
END
$$;

COMMENT ON FUNCTION records.file_members(text, uuid) IS
  'A file and everything raised on it — the inverse of records.file_of(), and the query the Documents tab is built on. One indexed lookup per KIND of part, nothing that scales with the number of documents, so a development application with three hundred documents costs the same walk as one with three.';

-- --- 3. Finding a file's documents in one index ------------------------------
/**
 * The join the file view actually makes: `(register of the row, record it is
 * against)` against the member set.
 *
 * 0226 indexed (entity_code, record_id) as stored. That is the right index for
 * "documents attached under exactly this spelling" and the wrong one here,
 * because the member set holds FOLDED codes: a DA's own documents arrive under
 * 'da', 'development_application' and 'planning_application' from three
 * different services and a cutover manifest, and a file that showed only one
 * spelling would be a file with most of its documents missing — silently, and
 * looking exactly like a file that has them all.
 *
 * `disposal.normalise_register` is IMMUTABLE, so the folded form indexes.
 */
CREATE INDEX IF NOT EXISTS idx_attachment_register_record
    ON property.attachment (disposal.normalise_register(entity_code::text), record_id);

-- The one parent column in the registry that had no index. Every other child
-- table already had one (idx_da_referral_app and its nine siblings); this is a
-- WHS incident's corrective actions, and without it the descent from an incident
-- would seq-scan the action table on every open of the file.
CREATE INDEX IF NOT EXISTS idx_whs_action_incident
    ON property.whs_action (incident_id);

-- --- 4. A DOCUMENT ON A PART IS SENTENCED AS PART OF THE FILE ----------------
/**
 * (entity_code, type_key, type_label) for one blob row — resolved through the
 * FILE the row belongs on.
 *
 * The only change from 0225 is the first step: a `property.attachment` row is
 * now resolved through `records.file_of` before anything is asked about it, and
 * every arm then joins the FILE's record rather than the attached row. See the
 * header of this file for what happens without it — every referral response,
 * submission and inspection report in the council comes out unsentenced while
 * the Records tab beside it prints the application's class in confident English.
 *
 * WHY THE OTHER FIVE BLOB TABLES ARE UNTOUCHED. Their `record_id` is not
 * polymorphic: a service request photograph hangs off `request_id`, a waste
 * photograph off `booking_id`. There is no entity code to misread and therefore
 * nothing for a walk to fix. Making them walk anyway would be five more code
 * paths that can only ever return their own row.
 *
 * THE ARMS REMAIN MUTUALLY EXCLUSIVE, BY BLOB TABLE AND THEN BY FILE ENTITY OR
 * BY "the record has no type" — which is what makes `LIMIT 1` a degradation
 * guard rather than a tie-break, exactly as 0225 says. A UNION ALL has no
 * defined order, so two arms that could both match would depend on the planner
 * and the loser would be the SPECIFIC one: a Development Application sentenced
 * as "planning documents in general", with nothing on any screen to show it.
 */
CREATE OR REPLACE FUNCTION disposal.record_type_of(p_blob_table text, p_row_id uuid)
RETURNS TABLE (entity_code text, type_key text, type_label text)
LANGUAGE sql STABLE AS $$
  WITH att AS (
    -- ONE walk, here, rather than one per arm. `file_of` normalises the register
    -- on the way in, so 'da', 'development_application' and 'planning_application'
    -- all arrive as one register and a part arrives as its application.
    SELECT a.id, f.file_entity, f.file_record_id
      FROM property.attachment a
      CROSS JOIN LATERAL records.file_of(a.entity_code::text, a.record_id) f
     WHERE p_blob_table = 'property.attachment' AND a.id = p_row_id
  )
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
  -- Planning / DA files, INCLUDING everything raised on one: the referral
  -- response, the submission, the inspection report, the notification letter.
  SELECT 'application_type', dt.code::text, dt.name::text
    FROM att
    JOIN property.da_application      da ON da.id = att.file_record_id
    JOIN property.da_application_type dt ON dt.id = da.type_id
   WHERE att.file_entity = 'planning_application'
  UNION ALL
  SELECT 'planning_application', NULL, 'Planning application'
    FROM att
    LEFT JOIN property.da_application da ON da.id = att.file_record_id
   WHERE att.file_entity = 'planning_application'
     AND (da.id IS NULL OR da.type_id IS NULL)
  UNION ALL
  -- Permits and approvals, and their conditions, inspections and fees.
  SELECT 'permit_type', pt.code::text, pt.name::text
    FROM att
    JOIN property.permit      pm ON pm.id = att.file_record_id
    JOIN property.permit_type pt ON pt.id = pm.permit_type_id
   WHERE att.file_entity = 'permit'
  UNION ALL
  SELECT 'permit', NULL, 'Permit'
    FROM att
    LEFT JOIN property.permit pm ON pm.id = att.file_record_id
   WHERE att.file_entity = 'permit'
     AND (pm.id IS NULL OR pm.permit_type_id IS NULL)
  UNION ALL
  -- EVERY OTHER REGISTER ON property.attachment. Rate notices, property files,
  -- parcels, improvements, customer files, hardship applications, asset
  -- documents — one arm, because the register comes out of the FILE and the fold
  -- is one function. A register nobody has named anywhere still resolves to
  -- ITSELF and is therefore mappable and countable.
  SELECT att.file_entity, NULL, NULL
    FROM att
   WHERE att.file_entity NOT IN ('planning_application', 'permit')
  UNION ALL
  -- Personnel, WHS and timesheet documents.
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
  -- Venue hire certificates of currency. The record IS the booking.
  SELECT 'venue_booking', NULL, 'Venue hire'
    FROM property.venue_booking v
   WHERE p_blob_table = 'property.venue_booking' AND v.id = p_row_id
  LIMIT 1
$$;

COMMENT ON FUNCTION disposal.record_type_of(text, uuid) IS
  'The business record a stored file belongs to — its register always, its record TYPE where the register has one — resolved through records.file_of() so that a document raised on a referral, a submission or an inspection is sentenced as part of the development application it is on, by the mapping the council already made, rather than falling into a register called "da_referral" that nothing can ever answer for.';
