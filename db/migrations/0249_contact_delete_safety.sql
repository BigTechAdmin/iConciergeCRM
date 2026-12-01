-- =============================================================================
-- 0249_contact_delete_safety.sql
--
-- DESTROYED IS DESTROYED. The fourth case in the family 0243 and 0245 opened,
-- and the first one that was reachable from a screen.
--
-- -----------------------------------------------------------------------------
-- WHY THIS ONE IS WORSE THAN THE THREE BEFORE IT
-- -----------------------------------------------------------------------------
-- 0245 closed three cascades that nothing on any screen could reach: a campaign,
-- a segment and an organisation whose delete endpoints existed but had no
-- button. This one has a button. The contacts register offers Delete twice, in
-- the row actions of the grid and in the footer of the contact drawer, to every
-- officer with community edit rights, and it went straight to an unguarded
-- DELETE. So everything below has been one confirmation box away from happening
-- since the module shipped.
--
-- -----------------------------------------------------------------------------
-- WHAT DELETING ONE CONTACT USED TO DESTROY
-- -----------------------------------------------------------------------------
--   community_grant_history.contact_id        CASCADE -> RESTRICT
--       The record of public money paid to a named person: the grant, the
--       program, the financial year, the amount, the decision date. Exactly what
--       0245 rescued on the organisation side of the same table and could not
--       reach from here. A grant is awarded to a person as often as to a club
--       (an artist, a sportsperson, a community leader), and it is the register a
--       council answers a GIPA request from. RESTRICT, not SET NULL: a grant row
--       with neither a contact nor an organisation names no recipient, and a
--       grant that names nobody is not a lesser record, it is an unusable one.
--
--   community_event_attendee.contact_id       CASCADE -> RESTRICT
--       Not on anybody's list, including the report that raised this defect.
--       Deleting a contact silently removed every seat they ever held at a
--       council event, which changes the attendance of meetings already held and
--       already reported. The privacy module has been on record about this row
--       for longer than this migration has existed: its erasure plan refuses to
--       delete an attendee even when erasing the person it names, because
--       "forty-one people attended the Youth Services Forum" is an engagement
--       statistic a council reports, and "an erasure quietly changing the
--       attendance of a meeting held two years ago is an erasure rewriting
--       history rather than de-identifying it". A tidy-up button was doing what
--       a statutory erasure request is refused permission to do.
--       SET NULL is not available here even if it were wanted: the table carries
--       CHECK (num_nonnulls(contact_id, customer_id, person_name) = 1), so
--       nulling contact_id leaves a seat with no occupant at all and the row
--       fails its own check constraint. RESTRICT is the only honest action.
--
--   community_campaign_recipient.contact_id   SET NULL -> RESTRICT
--       This one already "survived", and surviving was the problem. The row kept
--       `to_address`, the address the message actually went to, captured at send
--       time, and lost the only link back to the person it belongs to. The
--       erasure plan finds these rows THROUGH the contact
--       (contact_id IN (SELECT id FROM community_contact WHERE lower(email) = ...))
--       so that it can clear the address while keeping the row. Detach the row
--       first and that subquery matches nothing, for ever: the person's email
--       address stays written down in the send log, and the one code path in the
--       product with the authority to remove it can no longer see it. A delete
--       that puts personal information permanently beyond the reach of an
--       erasure request is not a safe delete, whatever it leaves standing.
--
-- What is deliberately LEFT as CASCADE: community_contact_segment.contact_id. A
-- membership row says "this person is on this list" and it says nothing at all
-- once the person is gone, so there is no record here that outlives the contact.
-- It is also NOT NULL and half of the primary key, so SET NULL is impossible and
-- RESTRICT would mean any contact who was ever tagged could never be removed,
-- which would take away the one case the delete is honestly for: the duplicate
-- somebody created this morning, which an import will have tagged. The segment
-- SIDE of the same table went to RESTRICT in 0245 for the opposite reason, and
-- the two are not in tension: the tag survives the segment, and dies with the
-- person.
--
-- -----------------------------------------------------------------------------
-- THE INDEX, WHICH IS PART OF THE CONSTRAINT AND NOT A TUNING EXTRA
-- -----------------------------------------------------------------------------
-- A RESTRICT foreign key is enforced by looking for children whenever a parent
-- row is deleted. community_campaign_recipient is indexed on campaign_id only,
-- so without an index on contact_id every contact delete, and every refusal,
-- would sequentially scan the whole send log, which is the largest table in the
-- module and grows with every mail-out. The register's own "what refers to this
-- person" count reads the same index. Partial, because a recipient row whose
-- contact_id is NULL (every ad-hoc address ever mailed) can never be the child
-- of a delete and does not belong in it.
--
-- -----------------------------------------------------------------------------
-- SAFE ON A POPULATED DATABASE
-- -----------------------------------------------------------------------------
-- Every constraint here is dropped and re-added over the SAME column pointing at
-- the SAME table, changing only the delete action, so every existing row already
-- satisfies the new constraint by construction and no constraint is being added
-- over data that violates it. Checked against the live database before writing
-- this: no orphaned grant, attendee, recipient or membership row exists. They are
-- added NOT VALID and VALIDATEd separately so the scan runs under SHARE UPDATE
-- EXCLUSIVE and staff keep working, the shape 0243 and 0245 both used.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. community_grant_history: public money paid to a named person
-- -----------------------------------------------------------------------------
ALTER TABLE property.community_grant_history
  DROP CONSTRAINT IF EXISTS community_grant_history_contact_id_fkey;
ALTER TABLE property.community_grant_history
  ADD CONSTRAINT community_grant_history_contact_id_fkey
  FOREIGN KEY (contact_id) REFERENCES property.community_contact(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.community_grant_history
  VALIDATE CONSTRAINT community_grant_history_contact_id_fkey;

-- -----------------------------------------------------------------------------
-- 2. community_event_attendee: the seat stays, as the erasure plan already says
-- -----------------------------------------------------------------------------
ALTER TABLE property.community_event_attendee
  DROP CONSTRAINT IF EXISTS community_event_attendee_contact_id_fkey;
ALTER TABLE property.community_event_attendee
  ADD CONSTRAINT community_event_attendee_contact_id_fkey
  FOREIGN KEY (contact_id) REFERENCES property.community_contact(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.community_event_attendee
  VALIDATE CONSTRAINT community_event_attendee_contact_id_fkey;

-- -----------------------------------------------------------------------------
-- 3. community_campaign_recipient: keep the send log reachable by the erasure path
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_comm_campaign_rcpt_contact
  ON property.community_campaign_recipient (contact_id)
  WHERE contact_id IS NOT NULL;

ALTER TABLE property.community_campaign_recipient
  DROP CONSTRAINT IF EXISTS community_campaign_recipient_contact_id_fkey;
ALTER TABLE property.community_campaign_recipient
  ADD CONSTRAINT community_campaign_recipient_contact_id_fkey
  FOREIGN KEY (contact_id) REFERENCES property.community_contact(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.community_campaign_recipient
  VALIDATE CONSTRAINT community_campaign_recipient_contact_id_fkey;
