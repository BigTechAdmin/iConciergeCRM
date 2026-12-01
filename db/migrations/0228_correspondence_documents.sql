-- =============================================================================
-- 0228_correspondence_documents.sql
--
-- THE LETTER, AS SENT — A TEMPLATE PER KIND OF CORRESPONDENCE.
--
-- WHAT WAS MISSING
-- -----------------------------------------------------------------------------
-- 0226 gave property.communication an `attachment_id`: the link from a timeline
-- entry to the document generated for it. It could not be filled in, because
-- nothing generated a document. `PlanningService.notifyParties` wrote a subject
-- and a body as TEXT and a status-history breadcrumb, and that was the whole
-- record of a neighbour notification — the part of a development application
-- most likely to be tested in the Land and Environment Court, and the one part a
-- council could not produce.
--
-- This is the other half: the wording each kind of correspondence is generated
-- from, so that what goes on the file is a letter a council recognises rather
-- than a paragraph this product invented.
--
-- WHY THE EXISTING TEMPLATE LIBRARY AND NOT A SECOND ONE
-- -----------------------------------------------------------------------------
-- property.document_template (0030) already IS the council's letter library:
-- text or HTML with {{merge_fields}}, editable on Administration → Document
-- Templates, audited, and already understood by the officers who will be asked
-- "why does our notification letter say that". A second table would have been a
-- second screen, a second audit trigger and a second place for a council's own
-- wording to live — and the letter that never got updated would be the one that
-- went out.
--
-- What the library could not do is be ADDRESSED. A row is found by name, and a
-- name is exactly what a council renames. `correspondence_kind` is the stable
-- key the code looks a template up by: rename it, restyle it, rewrite it, and
-- the notification path still finds it.
--
-- ONE ACTIVE TEMPLATE PER KIND — AND WHY THE INDEX IS PARTIAL
-- -----------------------------------------------------------------------------
-- Two active templates for one kind is a coin toss over which wording went out,
-- discovered years later by somebody holding two letters. So it is refused in
-- the schema.
--
-- It is a PARTIAL unique index, not a UNIQUE constraint, twice over:
--
--   • `correspondence_kind IS NOT NULL` — the three starter templates from 0030
--     and every letter a council writes for itself carry no kind at all, and in
--     PostgreSQL NULL does not collide with itself. A plain UNIQUE would
--     therefore have constrained nothing and looked like it did.
--   • `is_active` — a superseded wording must stay in the library, switched off,
--     because the letter a council sent in 2027 was generated from it and
--     somebody will one day ask what it said.
--
-- WHAT IS DELIBERATELY NOT HERE
-- -----------------------------------------------------------------------------
-- No table for the generated documents. They are property.attachment rows like
-- any other document: encrypted by the same sweep, relocatable to the same
-- share, described as records by the same capture and sentenced by the same
-- pass. A second store for "documents we made ourselves" would be a second set
-- of everything, and the first thing it would miss is disposal.
--
-- Additive and idempotent.
-- =============================================================================

-- --- 1. The stable key a kind of correspondence is found by ------------------
ALTER TABLE property.document_template
  ADD COLUMN IF NOT EXISTS correspondence_kind text;

/**
 * One ACTIVE template per kind. See the header for why both halves of the
 * predicate are load-bearing: NULL is the ordinary letter library, and a retired
 * wording is evidence of what an older letter said.
 */
CREATE UNIQUE INDEX IF NOT EXISTS uq_document_template_correspondence_kind
    ON property.document_template (correspondence_kind)
 WHERE correspondence_kind IS NOT NULL AND is_active;

-- The lookup the generator performs once per send.
CREATE INDEX IF NOT EXISTS idx_document_template_correspondence
    ON property.document_template (correspondence_kind)
 WHERE correspondence_kind IS NOT NULL;

-- --- 2. The wording, per kind ------------------------------------------------
/**
 * PLAIN TEXT WITH MERGE FIELDS, exactly like the starter templates in 0030.
 *
 * The generator escapes every merged VALUE, so an officer who types a '<' into a
 * notification message gets a '<' on the letter rather than a broken document —
 * and cannot get a script onto one. The template itself is council-authored and
 * may be HTML if a council wants their letterhead; the generator honours that
 * the same way the documents screen does.
 *
 * The fields these use are the ones the generator always supplies. An unknown
 * field is left standing as {{field}} rather than blanked, because a mis-typed
 * merge field visible on a letter gets fixed and a silently empty one does not.
 *
 * NOTE ON WHAT IS NOT IN THE TEMPLATE. The council, the application number, the
 * recipient, the date sent and the channel are stamped on the document by the
 * generator, ABOVE this wording, and cannot be edited away — they are the
 * evidence. A council editing its letter can no more remove them than it can
 * remove the postmark. Same for the message as sent: if a council's wording does
 * not carry {{message}}, the generator adds it rather than issuing a letter that
 * is not evidence of what was said.
 */
INSERT INTO property.document_template (name, category, correspondence_kind, body) VALUES
  ('Planning — notification of a party', 'Correspondence', 'da_notification',
   E'{{councilName}}\n{{today}}\n\n{{recipientName}}\n\nDear {{recipientName}}\n\nRE: APPLICATION {{applicationNumber}} — {{propertyAddress}}\nProposal: {{proposal}}\n\n{{message}}\n\nIf you wish to discuss this matter, please contact Council and quote application {{applicationNumber}}.\n\nYours faithfully\n\n{{officerName}}\n{{councilName}}'),
  ('Planning — notice of determination', 'Correspondence', 'da_determination',
   E'{{councilName}}\n\nNOTICE OF DETERMINATION\n{{today}}\n\n{{recipientName}}\n\nRE: APPLICATION {{applicationNumber}} — {{propertyAddress}}\nProposal: {{proposal}}\n\nCouncil has determined the above application: {{determinationOutcome}}.\n\n{{message}}\n\nA copy of the determination and any conditions of consent is available from Council on request. A right of review or appeal may apply under the Environmental Planning and Assessment Act 1979.\n\n{{officerName}}\n{{councilName}}'),
  ('Planning — request for further information', 'Correspondence', 'da_info_request',
   E'{{councilName}}\n{{today}}\n\n{{recipientName}}\n\nDear {{recipientName}}\n\nRE: APPLICATION {{applicationNumber}} — {{propertyAddress}}\nProposal: {{proposal}}\n\nFurther information is required before Council can continue assessing this application.\n\n{{message}}\n\nThe assessment period is paused from the date of this letter until the information is received.\n\n{{officerName}}\n{{councilName}}'),
  ('Planning — referral to a public authority', 'Correspondence', 'da_referral',
   E'{{councilName}}\n{{today}}\n\n{{recipientName}}\n\nRE: REFERRAL — APPLICATION {{applicationNumber}} — {{propertyAddress}}\nProposal: {{proposal}}\n\nThe above application is referred to you for comment.\n\n{{message}}\n\nA response is requested by {{referralDue}}. Please quote application {{applicationNumber}} in your response.\n\n{{officerName}}\n{{councilName}}')
ON CONFLICT (correspondence_kind) WHERE correspondence_kind IS NOT NULL AND is_active DO NOTHING;

COMMENT ON COLUMN property.document_template.correspondence_kind IS
  'The stable key a kind of generated correspondence is found by — a council renames, restyles and rewrites the template and the notification path still finds it. NULL for the ordinary letter library, which is addressed by name because a person picks it. One ACTIVE row per kind: two would be a coin toss over which wording went out, discovered by somebody holding two letters.';
