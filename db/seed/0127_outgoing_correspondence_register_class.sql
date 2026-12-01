-- =============================================================================
-- 0127_outgoing_correspondence_register_class.sql
--
-- WHAT THE COUNCIL ACTUALLY SENT A RESIDENT IS A REGISTER, SO IT GETS A DEFAULT
-- CLASSIFICATION ROW. WHAT IT IS FILED AS IS STILL THE COUNCIL'S DECISION.
--
-- ========================= WHY THIS FILE EXISTS ==============================
--
-- Migration 0276 built the sent-message archive so a council can answer "what did
-- you send me" exactly rather than from a four-thousand-character paraphrase, and
-- it keeps the bytes of whatever travelled with each message. Every one of those
-- attachments is generated at send time from live data and is stored NOWHERE
-- ELSE: a statement of account showing the balance as it stood in March, a tax
-- invoice, a dunning notice, a certificate, a calendar invite. They cannot be
-- reproduced later, because the figures they were built from have moved on.
--
-- They were bounded by a horizon and covered by the erasure plan, and sentenced
-- by NOTHING. That is the state `gov_report` was in one delivery ago and it is
-- the same defect: documents stored under a register no mapping screen offered,
-- that `disposal.class_for_register` could not answer for, and that no retention
-- authority reached — in a product whose disposal module exists to make exactly
-- that impossible.
--
-- The register is registered in code (apps/api/src/records/record-registers.ts)
-- and resolved in SQL by migration 0279. Classification is DERIVED from the
-- register and the document type and never typed (0214_record_metadata.sql), so a
-- lookup has to find SOMETHING for every register, which is why every one of them
-- has a `document_type IS NULL` fallback row and why this file adds the missing
-- one. Without it `/api/records/position` reports outgoing_correspondence under
-- `missingFallback` and a council's outgoing correspondence lands unclassified and
-- silently, which is the failure 0095 was written to prevent.
--
-- A NEW FILE rather than an edit to 0095 or 0124, because a seed already recorded
-- as applied is never read again (see "SEED PROFILES" in db/run.js): editing an
-- applied seed fixes a fresh install and leaves every existing one exactly as
-- wrong as it was. This is reference data a council owns and edits, so it is NOT
-- demo-fenced, and the insert is ON CONFLICT DO NOTHING against the partial index
-- from 0214, so an install that already has a row of its own keeps it untouched.
--
-- ==================== WHAT THIS ROW DOES NOT DO ==============================
--
-- `disposal_class` IS NULL, exactly as on all twenty rows of 0095, 0124 and 0125,
-- and that is the point of this section rather than an omission. A retention
-- decision that arrives in a seed is a decision nobody made, it looks
-- authoritative, it gets copied into an EDRMS, and a council ends up destroying
-- records on a schedule a software vendor invented. This register is not going to
-- be the exception, and it is the register where being the exception would do the
-- most damage: it is EVERY module's outgoing correspondence in one table.
--
-- What CAN be shipped honestly is the reasoning and the authority's own words.
-- Every class number below was read off the published exports in db/authorities/
-- and the generated catalogue in db/seed/0098 rather than remembered, and each is
-- given with its classification number so it can be typed straight into the
-- picker.
--
-- ============ THE HARD PART: CORRESPONDENCE IS CLASSED WITH ITS MATTER =======
--
-- There is no class in the NSW authorities called "outgoing correspondence", and
-- that is not a gap in the authorities. Correspondence is sentenced with the
-- BUSINESS IT IS ABOUT, and both authorities this product ships say so in their
-- own words:
--
--   GA28-02.08.00 ENQUIRIES, scope note: "See the organisation's functional
--   retention and disposal authority for records relating to the provision of
--   formal advice regarding specific functions and activities of the
--   organisation."
--
--   FA450-04.03 "Routine records", note: "Records of submissions and reports on
--   outcomes of community consultation relating to a specific topic should be
--   sentenced according to the relevant function/activity."
--
-- So a rates reminder is a rates record, a decision letter on a hardship
-- application is a rates record, a service-request update is a service-request
-- record, and a notice about a report to Council belongs with the business paper.
-- Read that way, the classes a council will actually need are the FUNCTIONAL
-- ones, and the nearest one to the commonest thing in this archive is:
--
--   FA450-20.07 "Facilitative records" (classification 450.20.07), whose scope is
--   "Facilitative records relating to rate collection, payment and system
--   updates" and whose own list of included records begins "advices of change of
--   address for delivery of rate notices / elections to receive rate notices
--   electronically / REMINDERS OF PAYMENTS DUE". Its disposition, verbatim:
--   "Retain until administrative or reference use ceases, then destroy. User
--   defined: Last reference date."
--
-- and for the residue that is genuinely routine enquiry handling rather than
-- advice on a function:
--
--   GA28-02.08.01 "Requests for routine information" (classification
--   028.02.08.01), scope "Records relating to requests for and the handling of
--   enquiries regarding routine information about the organisation and its
--   services, e.g. hours of opening, availability of or access to services etc."
--   Disposition, verbatim: "Retain until administrative or reference use ceases,
--   then destroy. User Defined: Last Reference Date."
--
-- BOTH OF THOSE ARE THE SAME DISPOSITION, and that is worth stating because it is
-- what makes SENT_MESSAGE_RETENTION_DAYS defensible as an interim bound and not a
-- sentence: "until administrative or reference use ceases" is a judgement a
-- council makes, and seven years is one council's answer to it, not the
-- authority's.
--
-- ---- AND THE CASE THAT BREAKS THE "IT IS ONLY A COPY" ARGUMENT -------------
--
-- The tempting shortcut is to say this archive is a second copy — that the record
-- is the timeline entry on the matter's own file, and a copy may go under normal
-- administrative practice. FOR MOST ROWS THAT IS TRUE AND IT IS NOT TRUE FOR ALL
-- OF THEM, so it must not be shipped as if it were. The decision letter on a
-- hardship application is the example that settles it: `decideHardship` stores the
-- decision and its reason as COLUMNS on the application row, and the letter the
-- resident actually received exists only here. For that message the archive is not
-- a duplicate of a record held elsewhere — it IS the correspondence, and it has to
-- be classed with the matter and kept for as long as the matter is. A blanket
-- "destroy when reference use ceases" applied to the whole register would destroy
-- it.
--
-- ---- WHY THE REGISTER IS NOT TYPED BY THE MATTER ---------------------------
--
-- Migration 0277 already built the shape that would fit: a TYPED register, where
-- the type is the thing the class follows (there, the body a report was tabled
-- at). The equivalent here is the matter each message was about. IT CANNOT BE
-- DERIVED FROM WHAT THIS ARCHIVE RECORDS, and that was checked rather than
-- assumed:
--
--   • `property.communication.entity_code` is ALWAYS 'customer' for an archived
--     email. CommunicationsService.logOutboundEmail writes one row per customer
--     whose address matches the recipient and names no other register. The
--     timeline says who it went to, never what it was about.
--
--   • `sent_message.event_key` is a COURTESY, and its own author says so:
--     apps/api/src/communications/rendered-provenance.ts records that it is
--     resolved from a ten-minute in-process cache and "legitimately misses" for
--     any wording that did not come from a message template ("most emails today")
--     and for every message rendered in one process and sent from another after a
--     queue hop — which is the whole consent-checked fan-out, the path that sends
--     the rates notices. It is documented as never being the reason a body is not
--     kept, which is exactly the standing of a field that must not decide a
--     retention.
--
-- A derivation that is right for some rows and silently wrong for the rest is the
-- failure 0277 refused when it made an unrecorded committee composition resolve to
-- NOTHING rather than inherit a default. The same standard says: one register, one
-- mapping, and the reasoning on the screen. The day a message records its matter
-- structurally — an entity_code and record_id on `sent_message`, the way every
-- other polymorphic link in this product is spelled — this becomes a typed
-- register and the note below is what tells a records manager that.
--
-- ---- WHAT THE ROW ACTUALLY COVERS ------------------------------------------
--
-- The ATTACHMENTS. The words of the message live in
-- `property.sent_message_part.content`, which is a `text` column and not a stored
-- file (0276 explains why: so a post-erasure sweep can search it), so they are
-- governed by the archive's own retention and by the erasure plan rather than by
-- this row. The council's crest, attached inline to every notice so the letterhead
-- renders, is excluded from the register entirely — it is part of the MESSAGE, not
-- a document, and describing it would put one record_metadata row per recipient
-- per send in front of a records officer.
--
-- ---- SECURITY MARKING -----------------------------------------------------
--
-- `confidential`, which is descriptive metadata carried into the EDRMS export and
-- the disposal run listing, and is NOT an access control anywhere in this product.
-- This is correspondence WITH a named resident about their own matter, and the
-- archive is deliberately not de-identified — it has to be the message as sent.
-- It is also the conservative reading, which is the rule 0095 states for itself:
-- being wrong in that direction costs somebody an access request, and being wrong
-- in the other direction is a privacy breach. A council whose outgoing
-- correspondence is almost all public-facing notices can change it to `council`.
-- =============================================================================

INSERT INTO platform.record_class_map
  (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
VALUES
  ('outgoing_correspondence', NULL, 'Outgoing correspondence', NULL, 'confidential', 'Message {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'This register is the FILES SENT OUT WITH EMAILS TO RESIDENTS, kept by the sent-message archive so the council '
   || 'can say exactly what it sent: statements of account, tax invoices, dunning notices, certificates and calendar '
   || 'invites, every one of them generated at send time and held nowhere else. The words of each message are kept '
   || 'with it but are not in this register; the council crest attached to every notice is deliberately excluded. '
   || 'READ THIS BEFORE MAPPING IT: the NSW authorities have no class called "outgoing correspondence", because '
   || 'correspondence is sentenced WITH THE BUSINESS IT IS ABOUT. GA28-02.08.00 ENQUIRIES says so in its own scope '
   || '("See the organisation''s functional retention and disposal authority for records relating to the provision of '
   || 'formal advice regarding specific functions and activities of the organisation") and FA450-04.03 repeats it '
   || '("relating to a specific topic should be sentenced according to the relevant function/activity"). So a rates '
   || 'reminder is a rates record and a hardship decision letter is a rates record, not "correspondence". '
   || 'THE NEAREST FUNCTIONAL CLASS, and the right starting point for most of what is in here, is FA450-20.07 '
   || '"Facilitative records" (classification 450.20.07), whose own scope lists "advices of change of address for '
   || 'delivery of rate notices", "elections to receive rate notices electronically" and "reminders of payments due": '
   || 'retain until administrative or reference use ceases, then destroy (user defined: Last reference date). For the '
   || 'residue that is routine enquiry handling rather than advice on a function, GA28-02.08.01 "Requests for routine '
   || 'information" (028.02.08.01) carries the same disposition. '
   || 'CHECK THIS FIRST, because one mapping covers the whole register: at least one kind of message in here is NOT a '
   || 'copy of something held elsewhere. The decision letter on a rates hardship application exists only in this '
   || 'archive — the application row keeps the decision and its reason as fields, not as a letter — so for that '
   || 'message the archive IS the correspondence and has to be kept as long as the matter is. Mapping the whole '
   || 'register to "destroy when reference use ceases" would destroy it. '
   || 'WHY THE REGISTER IS NOT SPLIT BY WHAT EACH MESSAGE WAS ABOUT: it cannot be, from what the archive records. The '
   || 'timeline entry always names the CUSTOMER and never the matter, and the event key on a message is a '
   || 'best-effort note that is absent for most emails and for the whole queued fan-out by design. A split that was '
   || 'right for some messages and silently wrong for the rest is worse than one honest decision. '
   || 'UNTIL YOU MAP IT, what bounds this archive is SENT_MESSAGE_RETENTION_DAYS (default 2,557 days, about seven '
   || 'years), which disposes of the message and its files and leaves a stub saying it was disposed of. That is a '
   || 'DEFAULT and not a sentence: set it from the council''s own decision on this row. '
   || 'Security marking is the conservative reading and is descriptive only: it is correspondence with a named '
   || 'resident about their own matter.')
ON CONFLICT (register_code) WHERE document_type IS NULL DO NOTHING;
