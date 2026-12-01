-- =============================================================================
-- 0245_community_cascade_safety.sql
--
-- DESTROYED IS DESTROYED. The three cascades 0243 did not reach, closed, and
-- the one column the community module was missing to retire a mail-out honestly.
--
-- -----------------------------------------------------------------------------
-- THE FAILURE THIS MIGRATION EXISTS TO PREVENT
-- -----------------------------------------------------------------------------
-- An officer tidies the mail-out list and removes "Rates notice reminder, March".
-- It went to 2,400 stakeholders eight months ago. `community_campaign_recipient`
-- hangs off the campaign with ON DELETE CASCADE, so all 2,400 rows go with it,
-- with no warning and nothing to put back. When a resident then asks "did you
-- write to me, and where did you send it", the council has no answer, because
-- that table was the answer. 0145_community_crm.sql describes `to_address` as a
-- "snapshot of the email/mobile at send time" and it is the only place the
-- address a message actually went to is ever written down.
--
-- The product already knows this record has to survive things. The privacy
-- module's erasure plan will not delete a recipient row even when erasing the
-- person it names: it clears the address and keeps the row, because "the record
-- that a campaign message was sent, on what channel and whether it arrived,
-- survives, that is what a council reports on its engagement". A cascade that
-- destroys the whole row on a tidy-up is doing what a statutory erasure request
-- is refused permission to do.
--
-- The same asymmetry 0243 found is here twice more: everything hanging off
-- `community_organisation` that matters was written SET NULL and survives the
-- delete detached, and then ONE child of it was written CASCADE and does not.
--
-- -----------------------------------------------------------------------------
-- WHAT EACH ONE BECOMES, AND WHY THAT ONE AND NOT ANOTHER
-- -----------------------------------------------------------------------------
--   community_campaign_recipient.campaign_id   CASCADE -> RESTRICT
--       Who was contacted, on what channel, at what address, and whether it
--       arrived. There is no second copy: the contact's communications timeline
--       records that a message went out but not the address it went to, and the
--       campaign's own `sent_count` is a number, not a list of people. RESTRICT
--       rather than SET NULL because a recipient row with no campaign is not a
--       lesser record, it is an unreadable one: without the campaign there is no
--       subject, no body and no date, so the row no longer says what was sent.
--       The service archives a sent campaign instead of deleting it, and this is
--       what makes the database refuse if a future code path forgets.
--
--   community_grant_history.organisation_id    CASCADE -> RESTRICT
--       The sharpest one here, and it was not on anybody's list. Deleting a
--       hall-hiring club destroyed every grant it ever applied for and was
--       awarded: the program, the financial year, the amount, the decision date.
--       That is public money and it is the register a council answers a GIPA
--       request from. Its siblings already survive an organisation delete
--       detached (`community_contact`, `community_event` and
--       `community_event_attendee` are all SET NULL); the grant history was
--       written CASCADE in 0145 and never revisited.
--
--   community_contact_segment.segment_id       CASCADE -> RESTRICT
--       Prevention rather than repair, in 0243's sense. A membership row is not
--       itself a record worth much, but deleting a segment quietly stripped the
--       tag from every contact that carried it, and a tag is how the team finds
--       a group again. The honest act is to untick Active, which the segment
--       editor has offered since the module shipped. RESTRICT makes the delete
--       fail loudly against a segment somebody is using, which is the difference
--       between finding out now and finding out when a mail-out goes to eleven
--       people instead of eleven hundred.
--
-- What is deliberately LEFT as CASCADE: `community_contact_segment.contact_id`
-- and `community_grant_history.contact_id`, which hang off the CONTACT, not off
-- any of the three tables above. Deleting a contact is a different act with its
-- own screen and its own argument, and quietly changing what its Delete button
-- does from here would be a surprise. It is raised in the report accompanying
-- this migration instead.
--
-- -----------------------------------------------------------------------------
-- AND THE COLUMN THE MODULE WAS MISSING
-- -----------------------------------------------------------------------------
-- `community_campaign` had no way to retire a campaign at all: no `is_active`,
-- no `archived_at`, nothing. So the only thing an officer could do with a
-- finished mail-out cluttering the list was delete it, which is exactly the
-- pressure that made the cascade above dangerous. `is_active` is the module's
-- own retirement switch, already carried by `community_organisation`,
-- `community_segment`, `community_contact` and `community_reminder`, so the
-- campaign gets that one rather than a second mechanism that means the same
-- thing by a different name.
--
-- -----------------------------------------------------------------------------
-- SAFE ON A POPULATED DATABASE
-- -----------------------------------------------------------------------------
-- Every constraint here is dropped and re-added over the SAME columns pointing
-- at the SAME table; only the delete action changes. So every existing row
-- already satisfies the new constraint, by construction, and there is no
-- possibility of adding a constraint over data that violates it. They are added
-- NOT VALID and VALIDATEd separately so the scan runs under SHARE UPDATE
-- EXCLUSIVE and staff keep working, the same shape 0243 used.
--
-- The new column takes a constant default, which PostgreSQL records as metadata
-- rather than rewriting the table, and every existing campaign becomes active,
-- which is what it already was.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. community_campaign.is_active: retire a mail-out without destroying it
-- -----------------------------------------------------------------------------
ALTER TABLE property.community_campaign
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;

-- -----------------------------------------------------------------------------
-- 2. community_campaign_recipient: who was contacted, and at what address
-- -----------------------------------------------------------------------------
ALTER TABLE property.community_campaign_recipient
  DROP CONSTRAINT IF EXISTS community_campaign_recipient_campaign_id_fkey;
ALTER TABLE property.community_campaign_recipient
  ADD CONSTRAINT community_campaign_recipient_campaign_id_fkey
  FOREIGN KEY (campaign_id) REFERENCES property.community_campaign(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.community_campaign_recipient
  VALIDATE CONSTRAINT community_campaign_recipient_campaign_id_fkey;

-- -----------------------------------------------------------------------------
-- 3. community_grant_history: what public money this organisation received
-- -----------------------------------------------------------------------------
ALTER TABLE property.community_grant_history
  DROP CONSTRAINT IF EXISTS community_grant_history_organisation_id_fkey;
ALTER TABLE property.community_grant_history
  ADD CONSTRAINT community_grant_history_organisation_id_fkey
  FOREIGN KEY (organisation_id) REFERENCES property.community_organisation(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.community_grant_history
  VALIDATE CONSTRAINT community_grant_history_organisation_id_fkey;

-- -----------------------------------------------------------------------------
-- 4. community_contact_segment: the tag stays on the contact
-- -----------------------------------------------------------------------------
ALTER TABLE property.community_contact_segment
  DROP CONSTRAINT IF EXISTS community_contact_segment_segment_id_fkey;
ALTER TABLE property.community_contact_segment
  ADD CONSTRAINT community_contact_segment_segment_id_fkey
  FOREIGN KEY (segment_id) REFERENCES property.community_segment(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.community_contact_segment
  VALIDATE CONSTRAINT community_contact_segment_segment_id_fkey;
