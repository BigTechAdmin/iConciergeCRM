-- =============================================================================
-- 0124_governance_report_register_class.sql
--
-- A REPORT TO COUNCIL IS A REGISTER, SO IT GETS A DEFAULT CLASSIFICATION ROW.
-- WHAT IT IS FILED AS IS STILL THE COUNCIL'S DECISION.
--
-- ========================= WHY THIS FILE EXISTS ==============================
--
-- Councillors can now open the documents a report is ABOUT from their meeting
-- pack (migration 0274, demonstration files in seed 0123). Those were the first
-- `gov_report` attachments this product has ever created, and `gov_report` was
-- not a records register: it was absent from KNOWN_REGISTERS in
-- apps/api/src/records/record-registers.ts and from REGISTER_MODULES in
-- apps/api/src/disposal/type-registry.ts.
--
-- So a report's documents were described, counted and exported under a register
-- that no mapping screen offered, that `disposal.class_for_register` could not
-- answer for, and that nothing could sentence. A council's tender evaluation, its
-- legal advice and its concept plans were documents no retention authority
-- reached, in a product whose disposal module exists to make exactly that
-- impossible. db/recordfiletest.js is what caught it, reporting
-- `gov_report -> gov_report`: an entity code present in property.attachment that
-- resolves to itself and is not a register is a document on no file anybody can
-- open and no authority can sentence.
--
-- The register is registered in code. Classification is DERIVED from the register
-- and the document type and never typed (0214_record_metadata.sql), so a lookup
-- has to find SOMETHING for every register, which is why every one of them has a
-- `document_type IS NULL` fallback row and why this file adds the missing one.
-- Without it `/api/records/position` reports gov_report under `missingFallback`
-- and a report's documents land unclassified and silently, which is the failure
-- 0095 was written to prevent.
--
-- A NEW FILE rather than an edit to 0095, because a seed already recorded as
-- applied is never read again (see "SEED PROFILES" in db/run.js): editing 0095
-- would fix a fresh install and leave every existing one exactly as wrong as it
-- was. This is reference data a council owns and edits, so it is NOT demo-fenced,
-- and the insert is ON CONFLICT DO NOTHING against the partial index from 0214,
-- so an install that already has a row of its own keeps it untouched.
--
-- ==================== WHAT THIS ROW DOES NOT DO ==============================
--
-- `disposal_class` IS NULL, exactly as it is on all nineteen rows of 0095, and
-- that is the whole point of this section rather than an omission. LGERP ships
-- every published authority LOADED and NO mapping applied, deliberately: a
-- retention decision that arrives in a seed is a decision nobody made, it looks
-- authoritative, it gets copied into an EDRMS, and a council ends up destroying
-- records on a schedule a software vendor invented. This register is not going to
-- be the one exception.
--
-- What CAN be written down honestly is the reasoning, so that the records manager
-- who fills this in is not starting from a blank field. It is in `note`, where
-- the mapping screen shows it, and it is this:
--
-- ---- THE CLASS A REPORT TO COUNCIL CARRIES ---------------------------------
--
-- FA450-07.01 "Council and sub committees of Council" answers it in its own
-- words. Its scope is "Records relating to the meetings of Council and sub
-- committees of Council", and the records it lists include:
--
--       agenda, minutes and business papers
--       advice and briefing papers
--       SUBMISSIONS AND REPORTS
--       recommendations and resolutions
--       correspondence arising from business discussed or resolutions passed
--
-- A report to Council is a report to Council, and its attachments are the advice
-- and the submissions the report is made of. Nothing has to be inferred. The
-- class is "Required as State archives": retain in agency until the date the
-- record becomes inactive, then transfer. Permanent, in the sense a records
-- officer means it.
--
-- ---- WHY IT IS NOT THE CLASS THE OTHER TWO MEETING RECORDS CARRY ------------
--
-- This product already distinguishes the meeting's other records, and the
-- asymmetry between them is the reason this decision needs stating rather than
-- assuming:
--
--   * THE MINUTES ARE PERMANENT. They are the record of what Council decided.
--     apps/api/src/privacy/erasure.plan.ts marks property.gov_meeting
--     "Council and committee meetings" as `statutory_keep` and says "FA450
--     permanent" in as many words. A report and its attachments are part of the
--     same business as the meeting they were listed on, so that entry is the
--     right place to start from, and it is agreed with: the report is not a lesser
--     record than the minute that resolved on it. The report IS the business the
--     minute records.
--
--   * A TRANSCRIPT OF THE CHAMBER EXPIRES ON ITS OWN RETENTION. FA450-07.02
--     "Preparation for meetings and production of minutes" covers "draft minutes,
--     transcripts and audio visual recordings used to prepare minutes" and says
--     retain until the minutes have been confirmed, then destroy. There is a test
--     for that behaviour in this product.
--
-- An attachment to a report is neither of those, and the distinction is what
-- decides it. FA450-07.02 is about material used to PRODUCE the minutes: it is
-- working paper, and it expires because the minutes supersede it. A report is the
-- opposite. It is the business the meeting transacted, tabled before the
-- decision, and the minute is meaningful only by reference to it. Ten years on,
-- "Council resolved to accept the recommendation" answers nothing unless the
-- report that carried the recommendation is still there, with the concept plan,
-- the valuation and the legal advice that the recommendation rested on. So it
-- files with the business papers in 07.01 and not with the transcript in 07.02.
-- FA450-07.03 is not it either: that is questions without notice, webcasts,
-- catering and venue arrangements, and it destroys when reference use ceases.
--
-- The NAP note inside FA450-07.01 is worth reading and does not change this. It
-- says copies of Council meeting papers, including councillors' copies, may be
-- disposed of under the normal administrative practice provisions. That is about
-- the COPIES that are handed out. The attachment stored on the report in the
-- council's own system is the record, not a councillor's copy of it.
--
-- ---- THE ONE THING A COUNCIL MUST ANSWER, AND WHY IT IS NOT ANSWERED HERE ---
--
-- FA450-07.01 carries its own limit: "A sub-committee of Council is comprised of
-- Council members only." A report to Council, or to a committee whose members are
-- all councillors, is squarely inside it. A report to a committee with community
-- members on it is NOT a sub committee of Council by that sentence, and FA450-
-- 07.00's own scope note redirects it: "See General Retention and Disposal
-- Authority Administrative records Committees", which is GA28-01 COMMITTEES, where the
-- class, and therefore the retention, depend on what kind of committee it is.
-- GA28-01.00.08 (advisory or consultative committees with external stakeholder
-- representation) is required as State archives; GA28-01.00.07 (internal
-- committees, operational matters) destroys 5 years after the completed date.
--
-- LGERP holds no fact that answers which of those a given committee is. That is
-- council data, and a council with both kinds of body needs more than the single
-- register-level mapping this register has a route to: it needs the mapping split
-- by committee, which nothing in the product currently offers. A council whose
-- committees are all councillor-only can map this register once, to 450.07.01,
-- and be correct for every report it will ever hold.
--
-- ---- SECURITY MARKING -----------------------------------------------------
--
-- `confidential`, which is descriptive metadata carried into the EDRMS export and
-- the disposal run listing, and is NOT an access control anywhere in this product.
-- It is the conservative reading, which is the rule 0095 states for itself: being
-- wrong in that direction costs somebody an access request and being wrong in the
-- other direction is a privacy breach. A report's real confidentiality is decided
-- live and per report by property.gov_report_attachments_are_public (0274) and
-- property.gov_report_may_read (0275), never by this column, and it changes the
-- day somebody writes into a confidential annexure. A register-wide marking
-- cannot track that, so it errs closed and says so. A council whose reports are
-- almost all public business papers should change it to `council`.
-- =============================================================================

INSERT INTO platform.record_class_map
  (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
VALUES
  ('gov_report', NULL, 'Council and committee meetings', NULL, 'confidential', 'Report {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'Recommended: FA450-07.01 "Council and sub committees of Council", classification 450.07.01, required as State archives. '
   || 'Its own scope lists "submissions and reports" and "advice and briefing papers", which is what a report to Council and its '
   || 'attachments are. Not FA450-07.02, which is the draft minutes and transcripts used to PRODUCE the minutes and destroys once '
   || 'they are confirmed: a report is the business the meeting transacted, and the minute resolving on it means nothing later '
   || 'without it. CHECK FIRST: FA450-07.01 covers Council and sub committees comprised of Council members only. Reports to a '
   || 'committee with community members on it fall under GA28-01 COMMITTEES instead, where the class depends on the kind of '
   || 'committee (GA28-01.00.08 advisory or consultative, State archives; GA28-01.00.07 internal or operational, destroy 5 years '
   || 'after the completed date). Security marking is the conservative reading and is descriptive only: a report''s actual '
   || 'confidentiality is decided per report, live, by the governance module.')
ON CONFLICT (register_code) WHERE document_type IS NULL DO NOTHING;
