-- =============================================================================
-- 0277_the_retention_class_follows_the_committee.sql
--
-- A REPORT TO COUNCIL IS SENTENCED BY THE BODY IT WAS TABLED AT, BECAUSE THAT IS
-- WHAT THE AUTHORITY SAYS IT TURNS ON.
--
-- ========================= THE QUESTION THAT WAS PUT =========================
--
-- Councillors gained the ability to open a report's attachments from their pack
-- (migration 0274), which made `gov_report` attachments exist for the first time
-- and exposed that a report to Council sat in a register nothing could sentence.
-- That was registered (records/record-registers.ts, disposal/type-registry.ts)
-- and given a fallback class-map row with the disposal class deliberately empty
-- (seed 0124), and ONE question was put to the product owner. Her answer, in her
-- words:
--
--     "The retention class for a report to council: FA450-07.01 is right if
--      every body in your committee register is councillor-only, and reports
--      fall to GA28-01 if some have community members, which would need the
--      mapping split by committee."
--
-- Both halves are right, and the product could express neither. This migration
-- is what makes both expressible.
--
-- ==================== THE AUTHORITIES, IN THEIR OWN WORDS ====================
--
-- FA450-07.01 "Council and sub committees of Council". Scope: "Records relating
-- to the meetings of Council and sub committees of Council", and the records it
-- lists include "agenda, minutes and business papers", "advice and briefing
-- papers", "submissions and reports", "recommendations and resolutions".
-- Disposition: "Required as State archives" (Retain Style 1, archived at the
-- date the record becomes inactive). Its limit is the sentence the owner's
-- answer rests on, and it is inside the class's own note:
--
--        "A sub-committee of Council is comprised of Council members only."
--
-- FA450-07.00 COUNCIL MEETINGS, the activity above it, redirects everything
-- else: "See General Retention and Disposal Authority Administrative records
-- Committees for records relating to the management of internal, external or
-- inter-agency committees, task forces, working groups or parties, etc". That is
-- GA28-01 COMMITTEES, whose own scope note draws the same line from the other
-- side: "Sub-committees are considered to be committees established by the
-- governing body and involving members of the governing body."
--
-- GA28-01's sub-classes, with the dispositions the published export carries, and
-- these are the reason ONE extra boolean would not have been enough. They do not
-- differ by WHO sits on the body. They differ by WHAT KIND OF BODY IT IS:
--
--   GA28-01.00.03  Inter-agency or external committees — the organisation
--                  provides the secretariat AND the committee was established
--                  for strategic planning or policy development.
--                  RETAIN AS STATE ARCHIVES.
--   GA28-01.00.04  Inter-agency or external committees (secretariat not
--                  provided) — or provided, but the committee considers
--                  operational or non-core matters.
--                  "Retain minimum of 5 years after action completed, then
--                  destroy." User Defined: Completed Date.
--   GA28-01.00.05  Internal committees (significant issues) — strategic
--                  planning or policy development on core functions.
--                  RETAIN AS STATE ARCHIVES.
--   GA28-01.00.06  Internal committees (staff working conditions) — work health
--                  and safety, workplace relations.
--                  "Retain minimum of 10 years after action completed, then
--                  destroy." User Defined: Completed Date.
--   GA28-01.00.07  Internal committees (operational matters).
--                  "Retain minimum of 5 years after action completed, then
--                  destroy." User Defined: Completed Date.
--   GA28-01.00.08  Advisory or consultative committees — "committees consisting
--                  of external stakeholder representation, which advise on or
--                  oversee the operations of, or delivery of services in, an
--                  organisation". RETAIN AS STATE ARCHIVES.
--
-- (GA28-01.00.01 and .02 are international and inter-government committees where
-- the organisation provides the State or national representative; .09 is
-- catering, venue bookings and meeting notifications. None of the three is a
-- body a council's own committee register holds reports for, so none of them is
-- offered below. A council that genuinely has one maps it by hand, on the
-- document, the way every other one-off is handled.)
--
-- THE PREVIOUS PASS'S REASONING WAS CHECKED AND IS AGREED WITH. A report files
-- with the business papers in FA450-07.01 and not with the transcript in
-- FA450-07.02, because 07.02 covers "draft minutes, transcripts and audio visual
-- recordings USED TO PREPARE MINUTES" and destroys once the minutes are
-- confirmed: it expires precisely BECAUSE the minutes supersede it. A report is
-- the opposite. It is the business the meeting transacted, tabled before the
-- decision, and "Council resolved to accept the recommendation" answers nothing
-- ten years later without the report the recommendation rested on. FA450-07.03
-- is not it either: questions without notice, webcasts, catering and venue
-- arrangements, destroyed when reference use ceases.
--
-- ================= WHY COMPOSITION IS NOT ONE BOOLEAN =======================
--
-- `property.committee` recorded a code, a name, a `kind`, terms of reference, an
-- ex officio flag and an active flag, and nothing whatever about who sits on it
-- beyond the COUNCILLORS appointed to it — `property.committee_member` points at
-- property.councillor and is deliberately silent about everybody else, because
-- only a councillor can be entitled to the council's own closed session papers
-- through it (migration 0269). So the register could not answer the one question
-- FA450-07.01 asks.
--
-- IS `kind` ALREADY HALF THE ANSWER? No, and this was worked through rather than
-- assumed. `kind` is ('committee','s355','advisory') and 0269 describes it as
-- "what sort of body is this, which is what decides whose instrument constitutes
-- it and what it may decide". That is the CONSTITUTIONAL axis: the instrument.
-- It correlates with both new columns and determines neither:
--
--   * s355 — a section 355 committee operating a facility or a function on the
--     council's behalf. 0269 itself says it "often has community members who are
--     not councillors", and that is the normal case. But "often" is not "always":
--     a council can and does constitute a s.355 committee of councillors only,
--     and defaulting one to "has community members" would sentence its reports
--     under GA28 when FA450-07.01 governs them.
--   * advisory — recommends and does not decide. Usually external stakeholders,
--     which lands it at GA28-01.00.08. But an advisory committee comprised of
--     councillors only IS a sub-committee of Council by FA450-07.01's own note
--     and by GA28-01's redirect, so it is State archives under FA450 and not
--     under GA28 at all.
--   * committee — a committee of Council constituted by resolution, which may
--     hold delegated functions. Genuinely either, and the most common row.
--
-- So `kind` carries the decision for NO row on its own. It is a different axis,
-- it is a useful PROMPT (the drawer suggests from it, and an officer confirms),
-- and it is not the fact. Deriving composition from it would be a guess wearing
-- the clothes of a record, on the column that decides whether a council's
-- business papers are destroyed or transferred to the State archives.
--
-- TWO COLUMNS, because the authority asks two questions:
--
--   `composition`     councillors only, or not. This is the FA450-07.01 test,
--                     in the authority's own terms, and nothing else answers it.
--   `body_character`  where it is NOT councillors only, which GA28-01 sub-class
--                     the body is. Six values, one per sub-class a council
--                     committee can fall in, and they are facts about the body
--                     (who its non-councillor members are, whether the council
--                     provides its secretariat, whether it considers core
--                     business, staff working conditions, or operational
--                     matters) rather than class numbers. The class numbers are
--                     the council's MAPPING, on the Records Mapping screen,
--                     which is where a retention decision belongs.
--
-- `composition_basis` is the third column and it is not decoration: a records
-- officer WILL be asked to prove this, and "the terms of reference clause 4
-- provides for two community representatives" is the answer. Recorded with who
-- said it and when, like every other decision in the disposal module.
--
-- ============== WHY 'unrecorded' IS THE DEFAULT AND SENTENCES NOTHING =========
--
-- Both columns default to 'unrecorded', and an unrecorded composition resolves to
-- NO body class at all, which means `disposal.class_for_record` answers NULL and
-- the document is COUNTED as unmapped rather than sentenced. That is the
-- conservative default in the only sense that matters here, and it is chosen over
-- the two alternatives deliberately:
--
--   * DEFAULTING TO 'councillors_only' would file every existing committee's
--     reports at FA450-07.01, "required as State archives", including the s.355
--     hall committees and the community advisory bodies whose reports GA28-01
--     destroys after five or ten years. A council would carry, and eventually
--     transfer, a corpus the State archives never asked for, on the strength of a
--     migration default. It would also read as a decision on every screen.
--
--   * DEFAULTING TO 'includes_non_councillors' and a GA28 character would be
--     worse in the direction that cannot be undone: a destruction sentence on a
--     business paper that is required as a State archive. A disposal is
--     irreversible, and this product's whole disposal module exists to stop
--     exactly that.
--
--   * RESOLVING TO NOTHING keeps the report's documents described, counted,
--     exported and NOT sentenced, which is the state every other unmapped
--     register is already in on the day a council installs, and which the
--     mapping overview, `/api/records/position` and the cutover checklist all
--     already report as work to do. No sentence row means the document cannot
--     appear in a disposal run at all — the run's candidate set is
--     `FROM disposal.record_sentence` (disposal/run/disposal-run.sql.ts), so an
--     unanswered committee cannot destroy anything. It is the one default that is
--     wrong in no direction.
--
-- The cost of that choice is honest and is stated on the screen rather than
-- hidden: until a committee's composition is recorded, its reports are not
-- sentenced. A council is told which committees those are, on the committee
-- register and on the committee record.
--
-- =========================== WHAT IS NOT SHIPPED =============================
--
-- No mapping. `disposal.type_sentence` ships EMPTY and db/typemappingtest.js
-- asserts that it does, for the reason seed 0095 states about itself: a retention
-- decision that arrives in a seed is a decision nobody made, it looks
-- authoritative, it gets copied into an EDRMS, and a council ends up destroying
-- records on a schedule a software vendor invented. What ships is the mechanism,
-- the vocabulary, and the authority's own words beside each body class so that
-- the records manager filling it in is not starting from a blank field. Seed 0125
-- carries the recommendation in the class map's note, where the mapping screen
-- shows it.
--
-- Forward-only and additive. Nothing is dropped, every function is CREATE OR
-- REPLACE, every column is ADD COLUMN IF NOT EXISTS, and the one UPDATE at the
-- bottom moves a mapping row a council may already hold onto the route that can
-- now express it.
-- =============================================================================

-- ---- 1. The body classes, as a vocabulary the schema itself constrains -------
/**
 * The bodies a report to Council can be made to, for retention purposes.
 *
 * WHY A TABLE IN A MIGRATION RATHER THAN A SEED. `property.governance_ruleset`
 * and `property.governance_closure_ground` are reference data in seed 0091
 * because they are the COUNCIL'S: the notice periods a jurisdiction sets, the
 * wording a council's resolution to close has to use. This is not that. It is
 * LGERP's own enumeration of the shapes FA450-07.01 and GA28-01 between them
 * recognise, it is mirrored by the CHECK constraints below and by
 * `gov_report_body_type` in apps/api/src/disposal/type-registry.ts, and
 * `disposal.record_type_of` joins it for every gov_report document it resolves.
 * A council that ran migrate and not seed would otherwise have a function
 * resolving codes with no rows behind them.
 *
 * It is not council-configurable and there is no screen that edits it. What a
 * council decides is the MAPPING — which authority class each of these files at —
 * and that is `disposal.type_sentence`, keyed on these codes, set on the Records
 * Mapping screen, and shipped empty.
 *
 * `authority_note` is the published authority's own words for the class this body
 * class points at, quoted so a records officer can check the mapping against the
 * instrument without leaving the screen. It is a QUOTATION AND A
 * RECOMMENDATION, not a mapping: nothing in this product sentences anything on
 * the strength of it.
 */
CREATE TABLE IF NOT EXISTS property.gov_body_class (
  code           text PRIMARY KEY,
  label          text NOT NULL,
  /** The composition this body class requires, or NULL for the whole council,
   *  which has no committee and therefore no composition to record. */
  composition    text,
  /** The `body_character` this body class requires, or NULL where composition
   *  alone decides it (the whole council, and a councillor-only sub committee). */
  body_character text,
  /** One line for the records officer: what this body is, in the authority's
   *  terms rather than in ours. */
  description    text NOT NULL,
  /** The class the published authority points at, and its disposition, quoted.
   *  A recommendation with a citation, never a mapping. */
  authority_note text NOT NULL,
  sort_order     int NOT NULL DEFAULT 0,
  is_active      boolean NOT NULL DEFAULT true
);

COMMENT ON TABLE property.gov_body_class IS
  'The bodies a report to Council can be tabled at, as the retention authorities distinguish them: the whole council, a sub committee comprised of Council members only (FA450-07.01), and the six GA28-01 COMMITTEES shapes a council committee with non-councillor members can fall in. LGERP''s own vocabulary, mirrored by the CHECK constraints on property.committee and by gov_report_body_type in disposal/type-registry.ts. What a council DECIDES is the mapping from these codes to authority classes, which is disposal.type_sentence and ships empty. migration 0277.';
COMMENT ON COLUMN property.gov_body_class.authority_note IS
  'The published class this body class points at, with its disposition, quoted from the authority. A recommendation a records officer can check against the instrument, never a mapping: nothing is sentenced on the strength of this column.';

INSERT INTO property.gov_body_class
  (code, label, composition, body_character, description, authority_note, sort_order)
VALUES
  ('whole_council',
   'The whole council',
   NULL, NULL,
   'An ordinary or extraordinary meeting of the council itself, or a councillor workshop or briefing: a meeting with no committee against it, where every serving councillor is entitled to the closed session.',
   'FA450-07.01 "Council and sub committees of Council" covers "Records relating to the meetings of Council", and the records it lists include "submissions and reports" and "advice and briefing papers". Required as State archives.',
   10),
  ('sub_committee',
   'A sub committee of Council — councillors only',
   'councillors_only', NULL,
   'A committee every member of which is a councillor. FA450-07.01 is the class for these and nothing else needs to be recorded about the body: its character does not change the answer.',
   'FA450-07.01 "Council and sub committees of Council". Its own note sets the limit this turns on: "A sub-committee of Council is comprised of Council members only." Required as State archives.',
   20),
  ('advisory_consultative',
   'Advisory or consultative committee — community or stakeholder members',
   'includes_non_councillors', 'advisory_consultative',
   'A committee with community members or other external stakeholders on it, which advises on or oversees the council''s operations or its delivery of services. The ordinary shape of a council advisory committee and of a section 355 committee running a facility.',
   'GA28-01.00.08 "Advisory or consultative committees" — "committees consisting of external stakeholder representation, which advise on or oversee the operations of, or delivery of services in, an organisation". RETAIN AS STATE ARCHIVES.',
   30),
  ('inter_agency_secretariat',
   'Inter-agency or external committee — the council provides the secretariat, and it is strategic',
   'includes_non_councillors', 'inter_agency_secretariat',
   'A committee shared with other agencies where the council provides the secretariat AND the committee exists for strategic planning or policy development on matters going to the council''s core functions.',
   'GA28-01.00.03 "Inter-agency or external committees" — where the organisation provides the secretariat and the committee was established for strategic planning or policy development. RETAIN AS STATE ARCHIVES.',
   40),
  ('inter_agency_other',
   'Inter-agency or external committee — someone else''s secretariat, or operational matters',
   'includes_non_councillors', 'inter_agency_other',
   'A committee shared with other agencies where the council does NOT provide the secretariat, or where it does but the committee considers operational matters or matters outside the council''s core functions.',
   'GA28-01.00.04 "Inter-agency or external committees (secretariat not provided)". "Retain minimum of 5 years after action completed, then destroy." User Defined: Completed Date.',
   50),
  ('internal_strategic',
   'Internal committee — significant issues on core functions',
   'includes_non_councillors', 'internal_strategic',
   'A committee of the council''s own people (so not councillors only) established for strategic planning or policy development, considering significant issues affecting the council''s core functions.',
   'GA28-01.00.05 "Internal committees (significant issues)". RETAIN AS STATE ARCHIVES.',
   60),
  ('internal_conditions',
   'Internal committee — staff working conditions',
   'includes_non_councillors', 'internal_conditions',
   'A committee forming part of consultative arrangements with staff about working conditions: a work health and safety committee, a workplace relations committee.',
   'GA28-01.00.06 "Internal committees (staff working conditions)". "Retain minimum of 10 years after action completed, then destroy." User Defined: Completed Date.',
   70),
  ('internal_operational',
   'Internal committee — operational or administrative matters',
   'includes_non_councillors', 'internal_operational',
   'A committee of the council''s own people considering operational matters and the administrative or general operational support functions of the council. Excludes staff working conditions, which is the class above.',
   'GA28-01.00.07 "Internal committees (operational matters)". "Retain minimum of 5 years after action completed, then destroy." User Defined: Completed Date. The authority''s own note warns that some operational committees warrant State archives where they decide on core functions, and says that belongs in the council''s own functional authority.',
   80)
ON CONFLICT (code) DO UPDATE SET
  label = EXCLUDED.label, composition = EXCLUDED.composition,
  body_character = EXCLUDED.body_character, description = EXCLUDED.description,
  authority_note = EXCLUDED.authority_note, sort_order = EXCLUDED.sort_order;

-- ---- 2. The committee carries its composition -------------------------------
/**
 * The two facts the retention class turns on, on the record that holds them.
 *
 * On `property.committee` and not on a table of its own, because a committee's
 * composition is a property OF THE COMMITTEE, not of one meeting and not of one
 * report. It is the same fact for every report the body has ever taken and every
 * report it ever will, which is why the class can follow it rather than being
 * chosen per report — the same reasoning that puts a record type's mapping on the
 * type rather than on each record.
 *
 * NOT DERIVED FROM `property.committee_member`, and this is worth stating because
 * it looks derivable. That table holds the COUNCILLORS appointed to a committee
 * and is deliberately silent about everybody else (migration 0269: only a
 * councillor can be entitled to the council's closed session papers through it).
 * So "every member is a councillor" cannot be read off it: a committee with three
 * councillors and four community members looks identical to a committee with
 * three councillors and nobody else. Deriving it would answer 'councillors only'
 * for every community committee in the register, which is the single worst answer
 * available here.
 */
ALTER TABLE property.committee
  ADD COLUMN IF NOT EXISTS composition             text NOT NULL DEFAULT 'unrecorded',
  ADD COLUMN IF NOT EXISTS body_character          text NOT NULL DEFAULT 'unrecorded',
  ADD COLUMN IF NOT EXISTS composition_basis       text,
  ADD COLUMN IF NOT EXISTS composition_recorded_at timestamptz,
  ADD COLUMN IF NOT EXISTS composition_recorded_by uuid REFERENCES platform.app_user(id) ON DELETE SET NULL;

/* ADD CONSTRAINT has no IF NOT EXISTS, and a migration is forward-only but is
   also run against databases at every version, so each is guarded on the
   catalogue the way migration 0204 guards its foreign key. */
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'committee_composition_chk') THEN
    ALTER TABLE property.committee ADD CONSTRAINT committee_composition_chk
      CHECK (composition IN ('unrecorded', 'councillors_only', 'includes_non_councillors'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'committee_body_character_chk') THEN
    ALTER TABLE property.committee ADD CONSTRAINT committee_body_character_chk
      CHECK (body_character IN ('unrecorded', 'advisory_consultative',
                                'inter_agency_secretariat', 'inter_agency_other',
                                'internal_strategic', 'internal_conditions',
                                'internal_operational'));
  END IF;
END $$;

COMMENT ON COLUMN property.committee.composition IS
  'Is every member of this body a councillor. THE fact FA450-07.01 turns on: "A sub-committee of Council is comprised of Council members only." ''unrecorded'' is the default and resolves to no retention class at all, so an unanswered committee''s reports are counted as unmapped and cannot be destroyed — never guessed at from `kind`, from the membership register, or from anything else. ''includes_non_councillors'' covers community members, council staff and another agency''s representatives alike, because what FA450 asks is whether anybody who is not a councillor sits on it.';
COMMENT ON COLUMN property.committee.body_character IS
  'Where this body is NOT councillors only, which GA28-01 COMMITTEES shape it is — advisory or consultative, inter-agency with or without the council''s secretariat, internal on significant issues, internal on staff working conditions, internal on operational matters. GA28-01''s sub-classes differ by what KIND of body it is rather than by who sits on it, and their dispositions range from required as State archives to destroy 5 years after the completed date, so this cannot be inferred from the composition. Irrelevant, and ignored, when composition is ''councillors_only''.';
COMMENT ON COLUMN property.committee.composition_basis IS
  'How the council satisfied itself of the composition — the resolution that constituted the body, or the clause of the terms of reference providing for community members. A records officer will be asked to prove this at audit, and "somebody ticked a box" is not evidence.';
COMMENT ON COLUMN property.committee.composition_recorded_by IS
  'Who recorded the composition, beside when. A retention class follows from it, so it is a decision with a name and a date on it like every other decision in the disposal module.';

-- ---- 3. The body class of a committee ---------------------------------------
/**
 * Which body class this committee is, or NULL where the council has not said.
 *
 * NULL p_committee_id is 'whole_council' and that is the model rather than a
 * convenience. `property.gov_meeting.committee_id` is nullable and migration 0269
 * says why: "NULL means the whole council, which is why the entitlement function
 * grants on NULL rather than refusing on it". The same NULL means the same thing
 * here. A meeting of the whole council needs no composition recorded, because the
 * council is comprised of councillors by definition, so FA450-07.01 reaches it
 * with nothing for anybody to fill in.
 *
 * THE THREE WAYS IT ANSWERS NULL, all of which mean "not answered yet" and none
 * of which is an error:
 *
 *   * composition = 'unrecorded' — nobody has said whether the body is
 *     councillors only.
 *   * composition = 'includes_non_councillors' with body_character 'unrecorded' —
 *     the first question is answered and the second is not, and GA28-01's
 *     sub-classes differ far too widely (State archives against destroy after 5
 *     years) for the first answer alone to pick one.
 *   * a code with no row in property.gov_body_class, which cannot happen while
 *     the CHECK constraints and that table agree, and answers NULL rather than
 *     raising if they ever do not.
 *
 * STABLE and LANGUAGE sql so the planner can inline it into record_type_of,
 * which calls it once per gov_report document in a sentencing pass.
 */
CREATE OR REPLACE FUNCTION property.gov_body_class_of(p_committee_id uuid)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_committee_id IS NULL THEN 'whole_council' ELSE (
    SELECT b.code
      FROM property.committee k
      JOIN property.gov_body_class b
        ON b.is_active
       AND b.composition = k.composition
       AND (b.body_character IS NULL OR b.body_character = k.body_character)
     WHERE k.id = p_committee_id
     LIMIT 1) END
$$;

COMMENT ON FUNCTION property.gov_body_class_of(uuid) IS
  'The retention body class of a committee, or NULL where the council has not recorded enough to say: ''whole_council'' for a NULL committee (a meeting of the council itself, exactly as property.gov_may_read_pack reads that NULL), ''sub_committee'' where every member is a councillor, and one of the six GA28-01 shapes where they are not. NULL means unanswered, and an unanswered body sentences nothing. migration 0277.';

/**
 * The body class a REPORT is sentenced by: the body of the meeting it was tabled
 * at.
 *
 * The join to the meeting is what makes a report with no meeting answer NULL
 * rather than 'whole_council', and that distinction is the whole reason this is a
 * separate function instead of a COALESCE at the call site. A report in draft has
 * `meeting_id` NULL and nobody yet knows which body it will go to — it may be
 * listed on an ordinary meeting, or on a community advisory committee whose
 * reports are destroyed after five years. Reading that NULL as "the whole
 * council" would sentence a draft under FA450-07.01 on no evidence at all, and
 * would then be silently corrected, or not, when the report was actually listed.
 * So an unlisted report resolves to nothing, its documents are counted as
 * unmapped, and the next sentencing pass after it is listed picks it up.
 *
 * The report itself is not read beyond its meeting: nothing here touches its
 * title, its sections, its confidentiality or its author, so this function is
 * not a route to a confidential report's content and cannot become one.
 * `property.gov_report_may_read` (migration 0275) remains the only gate on
 * reading a report, and every screen that shows a document's class asks it.
 */
CREATE OR REPLACE FUNCTION property.gov_report_body_class(p_report_id uuid)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT property.gov_body_class_of(m.committee_id)
    FROM property.gov_report r
    JOIN property.gov_meeting m ON m.id = r.meeting_id
   WHERE r.id = p_report_id
   LIMIT 1
$$;

COMMENT ON FUNCTION property.gov_report_body_class(uuid) IS
  'The retention body class of the body a report was tabled at, which is what its documents are sentenced by. NULL for a report not yet listed on a meeting (nobody knows which body it will go to) and for a committee whose composition has not been recorded. Reads nothing about the report but its meeting, so it is not a path to a confidential report''s content. migration 0277.';

-- ---- 4. A report's documents resolve to their body class --------------------
/**
 * `disposal.record_type_of`, with `gov_report` given a TYPE rather than being
 * left as a bare register.
 *
 * WHY THE MECHANISM IS EXTENDED RATHER THAN BYPASSED. A register-level mapping
 * (`disposal.class_for_register`, migration 0225) is ONE decision for a whole
 * register and cannot express "this committee's reports are State archives and
 * that one's are destroyed after five years": there is one `type_key IS NULL` row
 * per entity code and nowhere for a second answer to live. The product already
 * has the shape that fits — a TYPED register, where a council maps each type and
 * the entity default catches the ones nobody has got to — and a report's body
 * class is exactly a record type in the sense `disposal.type_sentence` means: a
 * kind of business record a council decides about once, after which every report
 * to that kind of body inherits for ever with nobody choosing anything.
 *
 * So `gov_report` becomes a typed register with entity code
 * `gov_report_body_type`, and the mapping SCREEN needs no new route: it enumerates
 * whatever `listSql` returns, for every typed register, and
 * apps/api/src/disposal/type-registry.ts now returns the body classes. Nothing in
 * type-mapping.service.ts, the overview, the bulk assignment, the shortening
 * check or the re-sentence path is special-cased for this register.
 *
 * WHAT CHANGED IN THE BODY, so the next person can diff it against 0227 and see
 * exactly two things:
 *
 *   1. A new arm, ABOVE the catch-all, resolving a gov_report attachment to
 *      ('gov_report_body_type', <body class>, <its label>) — and only where the
 *      body class is determinate. An unanswered composition returns NO ROW from
 *      this arm.
 *   2. 'gov_report' added to the catch-all arm's exclusion list, so an
 *      unanswered report does not fall through to a bare `gov_report` register
 *      mapping instead. It must resolve to nothing, or "unanswered" would
 *      quietly inherit whatever the register default happened to be — which is
 *      the silent sentencing this whole change exists to prevent. Section 6
 *      moves any register-level row a council already holds onto the typed
 *      route, so nothing a council decided is lost by that exclusion.
 *
 * THE ARMS REMAIN MUTUALLY EXCLUSIVE, which is what makes the LIMIT 1 a
 * degradation guard rather than a tie-break: a UNION ALL has no defined order, so
 * two arms that could both match would silently depend on the planner and the
 * loser would be the SPECIFIC one. The gov_report arm and the catch-all are
 * disjoint by the exclusion in 2; every other pair is disjoint exactly as it was.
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
  -- A REPORT TO COUNCIL, BY THE BODY IT WAS TABLED AT. The class follows the
  -- committee, because FA450-07.01 reaches a sub committee "comprised of Council
  -- members only" and GA28-01 COMMITTEES reaches the rest. No row where the body
  -- class is not determinate, which is an unrecorded composition, an unrecorded
  -- character on a body that is not councillors only, or a report not yet listed
  -- on a meeting: those documents resolve to nothing and are counted as unmapped
  -- rather than sentenced under a decision nobody made.
  SELECT 'gov_report_body_type', b.code::text, b.label::text
    FROM att
    JOIN property.gov_body_class b
      ON b.code = property.gov_report_body_class(att.file_record_id)
   WHERE att.file_entity = 'gov_report'
  UNION ALL
  -- EVERY OTHER REGISTER ON property.attachment. Rate notices, property files,
  -- parcels, improvements, customer files, hardship applications, asset
  -- documents — one arm, because the register comes out of the FILE and the fold
  -- is one function. A register nobody has named anywhere still resolves to
  -- ITSELF and is therefore mappable and countable.
  SELECT att.file_entity, NULL, NULL
    FROM att
   WHERE att.file_entity NOT IN ('planning_application', 'permit', 'gov_report')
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
  'The business record a stored file belongs to — its register always, its record TYPE where the register has one — resolved through records.file_of() so a document raised on a referral, a submission or an inspection is sentenced as part of the application it is on. A report to Council resolves to the BODY it was tabled at (gov_report_body_type), because FA450-07.01 reaches a sub committee comprised of Council members only and GA28-01 reaches everything else; a body whose composition has not been recorded resolves to NOTHING and is counted as unmapped rather than sentenced.';

-- ---- 5. WHAT IT COSTS, AND WHY NO INDEX IS ADDED ----------------------------
/* `gov_report_body_class` is asked once per gov_report document in a sentencing
   pass, once per row of the mapping overview's document counts, and once per
   committee on the committee register. Every probe it makes is already indexed
   and nothing is added here, which was checked rather than assumed:

     property.gov_report      by primary key
     property.gov_meeting     by primary key (from gov_report.meeting_id)
     property.committee       by primary key (from gov_meeting.committee_id)
     property.gov_body_class  by primary key, on eight rows

   The reverse direction — "how many reports were tabled at meetings of this
   committee", which the committee record asks — is served by
   idx_gov_meeting_committee (migration 0269, partial on committee_id IS NOT NULL)
   and idx_gov_report_meeting (migration 0204). A second index on
   gov_report.meeting_id would be the same index with a WHERE clause on it, paid
   for on every report written and used by nothing the first one does not
   already serve. */

-- ---- 6. A register-level decision a council already made is carried over ----
/**
 * `gov_report` stops being a REGISTER-level mapping route and becomes a TYPED
 * one, so a council that already mapped the register keeps its decision on the
 * route that can now express it.
 *
 * WHY THIS MATTERS RATHER THAN BEING TIDINESS. `disposal.type_sentence` rows are
 * keyed on (entity_code, type_key), and `apps/api/src/disposal/type-registry.ts`
 * builds the register-level entries by EXCLUDING registers a typed entry already
 * covers. So from this migration onward there is no `gov_report` entry on the
 * mapping screen at all, and a row with entity_code 'gov_report' would be a
 * decision that still governed documents (through `class_for_register`, which
 * reads the row by entity code) while appearing on no screen and being counted in
 * no total. Invisible and live is the worst of both.
 *
 * The move is exactly meaning-preserving. 'gov_report' with type_key NULL means
 * "every document filed against a report, whatever it is"; 'gov_report_body_type'
 * with type_key NULL is the ENTITY DEFAULT of the typed register, which means
 * "every report whose body class nobody has mapped" — the same documents, until
 * the council maps a body class, at which point the more specific decision wins,
 * which is what they will have wanted. `disposal.class_for_type` reads the
 * default arm for any non-null type key, and `class_for_register` reads the same
 * row, so both paths find it.
 *
 * ON CONFLICT DO NOTHING on the destination: a council that has somehow already
 * got a typed default keeps it, and the old row is deleted either way so the two
 * cannot both be live. Guarded on there being something to move, so this is a
 * no-op on the overwhelming majority of installs (nothing ships a mapping).
 */
DO $$
DECLARE moved int := 0;
BEGIN
  IF EXISTS (SELECT 1 FROM disposal.type_sentence WHERE entity_code = 'gov_report') THEN
    INSERT INTO disposal.type_sentence
      (entity_code, type_key, type_label, classification_id, class_id,
       edrms_record_type, edrms_container, note, set_by, set_at)
    SELECT 'gov_report_body_type', NULL,
           'Every report whose body has not been mapped',
           ts.classification_id, ts.class_id, ts.edrms_record_type, ts.edrms_container,
           COALESCE(NULLIF(btrim(ts.note), '') || ' ', '')
             || '(Carried over by migration 0277 from the register-level mapping of gov_report, which is now mapped by the body a report was tabled at. The scope is unchanged: this governs every report whose body class has not been mapped separately.)',
           ts.set_by, ts.set_at
      FROM disposal.type_sentence ts
     WHERE ts.entity_code = 'gov_report' AND ts.type_key IS NULL
    ON CONFLICT DO NOTHING;
    DELETE FROM disposal.type_sentence WHERE entity_code = 'gov_report';
    GET DIAGNOSTICS moved = ROW_COUNT;
    RAISE NOTICE 'migration 0277: moved % gov_report mapping row(s) onto gov_report_body_type.', moved;
  END IF;
END $$;
