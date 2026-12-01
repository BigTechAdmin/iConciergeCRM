-- =============================================================================
-- 0125_governance_report_class_follows_the_committee.sql
--
-- THE ONE QUESTION SEED 0124 PUT HAS BEEN ANSWERED, SO THE NOTE THAT PUT IT MUST
-- STOP TELLING A RECORDS MANAGER THE PRODUCT CANNOT DO THIS.
--
-- ========================= WHY THIS FILE EXISTS ==============================
--
-- Seed 0124 added the `gov_report` fallback row to platform.record_class_map with
-- `disposal_class` deliberately empty, and put the recommendation in `note`, where
-- the mapping screen shows it. That note ended with a "CHECK FIRST" paragraph
-- saying FA450-07.01 covers Council and sub committees comprised of Council
-- members only, that reports to a committee with community members fall to
-- GA28-01 instead, and — in the file header — that the mapping would have to be
-- "split by committee, which nothing in the product currently offers".
--
-- That was true when it was written and is now false. migration 0277 gives
-- `property.committee` its composition, makes `gov_report` a TYPED register
-- (`gov_report_body_type`) whose types are the bodies a report can be tabled at,
-- and resolves a report's class from the committee of the meeting it was listed
-- on. A note on the screen a records manager reads, telling them the product
-- cannot do the thing it now does, is worse than no note: it is the vendor's own
-- text arguing them out of using the feature.
--
-- A NEW FILE AND NOT AN EDIT TO 0124, because a seed already recorded as applied
-- is never read again (see "SEED PROFILES" in db/run.js). Editing 0124 would fix a
-- fresh install and leave every council that has already applied it reading the
-- superseded sentence for ever, which is precisely the reasoning 0124 itself gives
-- for not having edited 0095.
--
-- THE THREE STATES A DATABASE CAN BE IN, all of which have to end up right and
-- none of which may end up with two rows:
--
--   never had the row       the INSERT creates it, with the new note.
--   has 0124's row          the INSERT does nothing and the UPDATE corrects it.
--   has a note the council  the INSERT does nothing and the UPDATE does not match,
--   rewrote                 because the guard tests the text LGERP shipped.
--
-- Reference data a council owns and edits, so it is NOT demo-fenced: a clean
-- install gets all of it, and `seed --clean` keeps it.
--
-- ==================== WHAT IS STILL NOT DECIDED HERE =========================
--
-- `disposal_class` is STILL NULL and stays NULL, exactly as on all twenty rows of
-- 0095 and 0124. Nothing in this file maps anything, and `disposal.type_sentence`
-- ships empty (db/typemappingtest.js asserts it). The reason has not changed and
-- is not going to: a retention decision that arrives in a seed is a decision
-- nobody made, it looks authoritative, it gets copied into an EDRMS, and a council
-- ends up destroying records on a schedule a software vendor invented.
--
-- What CAN be shipped honestly is the reasoning, the authority's own words, and
-- the sentences that tell a records manager what to do next. Every class number
-- below was read off the published exports in db/authorities/ rather than
-- remembered, and each is given with its classification number so it can be typed
-- straight into the picker.
--
-- ONE WORDING, NOT TWO. The note is written once, into a variable, and used by
-- both statements. Two copies of a paragraph this long is two copies that drift,
-- and the one that drifts is the one on the upgrade path, which is the one nobody
-- looks at on a fresh install.
-- =============================================================================

DO $$
DECLARE
  shipped_note text :=
     'Placeholder, and the disposal class is deliberately empty like every other register. '
  || 'A REPORT IS NOW SENTENCED BY THE BODY IT WAS TABLED AT rather than by this register-level row. '
  || 'Administration -> Records Mapping -> "Bodies a report is made to" is where each of those bodies is mapped, once. '
  || 'FA450-07.01 "Council and sub committees of Council" (classification 450.07.01, required as State archives) is the '
  || 'class for a meeting of the whole council and for a sub committee every member of which is a councillor: its own '
  || 'scope lists "submissions and reports" and "advice and briefing papers", and its own note sets the limit this '
  || 'turns on, "A sub-committee of Council is comprised of Council members only." '
  || 'A body with community members, council staff or another agency''s representatives on it is not a sub committee of '
  || 'Council by that note, and FA450-07.00''s scope note redirects it to GA28-01 COMMITTEES, where the class depends on '
  || 'what kind of body it is: GA28-01.00.08 advisory or consultative (028.01.00.08, required as State archives); '
  || 'GA28-01.00.03 inter-agency where the council provides the secretariat and the body is strategic (028.01.00.03, '
  || 'required as State archives); GA28-01.00.04 inter-agency otherwise (028.01.00.04, destroy 5 years after the '
  || 'completed date); GA28-01.00.05 internal on significant issues (028.01.00.05, required as State archives); '
  || 'GA28-01.00.06 internal on staff working conditions (028.01.00.06, destroy 10 years after the completed date); '
  || 'GA28-01.00.07 internal on operational matters (028.01.00.07, destroy 5 years after the completed date). '
  || 'Not FA450-07.02, which is the draft minutes and transcripts used to PRODUCE the minutes and destroys once they are '
  || 'confirmed: a report is the business the meeting transacted, and the minute resolving on it means nothing later '
  || 'without the report the recommendation rested on. Not FA450-07.03 either, which is questions without notice, '
  || 'webcasts, catering and venue arrangements. '
  || 'RECORD THE COMPOSITION FIRST. Until a committee says whether every member of it is a councillor, its reports are '
  || 'not sentenced at all: counted as unmapped, never destroyed, and never claimed as State archives. Governance -> '
  || 'Committees is where that is recorded, with the resolution or the terms of reference clause it rests on, and the '
  || 'committee record shows the class that follows from it. '
  || 'Security marking is the conservative reading and is descriptive only: a report''s actual confidentiality is '
  || 'decided per report, live, by the governance module.';
BEGIN
  -- The row, for an install that does not have one. Same shape and the same
  -- conflict target as 0124, so an install that already has a row of its own
  -- keeps it entirely untouched.
  INSERT INTO platform.record_class_map
    (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
  VALUES
    ('gov_report', NULL, 'Council and committee meetings', NULL, 'confidential', 'Report {ref}', shipped_note)
  ON CONFLICT (register_code) WHERE document_type IS NULL DO NOTHING;

  /* And for the install that has 0124's row, the correction.
   *
   * GUARDED ON THE NOTE STILL BEING THE ONE LGERP SHIPPED, because
   * platform.record_class_map has no `council_edited` column to test and the text
   * itself is therefore the test. It is tested twice: the opening words 0124 wrote,
   * and the "CHECK FIRST" paragraph that is the part now superseded. A records
   * manager who has rewritten this note owns it — this table carries the council's
   * own wording, their marking and their container pattern — and overwriting their
   * note with the vendor's would be the same defect as overwriting their disposal
   * class.
   *
   * `disposal_class IS NULL` is part of the guard as well. A council that has
   * filled this row in has made the decision, and the note beside it is then their
   * working and not ours to replace. */
  UPDATE platform.record_class_map
     SET note = shipped_note, updated_at = now()
   WHERE register_code = 'gov_report'
     AND document_type IS NULL
     AND disposal_class IS NULL
     AND note LIKE 'Placeholder, and the disposal class is deliberately empty%'
     AND note LIKE '%CHECK FIRST: FA450-07.01 covers Council and sub committees%';
END $$;
