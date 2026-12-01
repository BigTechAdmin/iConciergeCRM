-- =============================================================================
-- 0243_cascade_safety.sql
--
-- DESTROYED IS DESTROYED — the cascades that break that rule, closed.
--
-- -----------------------------------------------------------------------------
-- THE FAILURE THIS MIGRATION EXISTS TO PREVENT
-- -----------------------------------------------------------------------------
-- A council merges a duplicate property record for 9 Poplar Avenue. The record
-- has no service request and no development application, so nothing refuses, and
-- `DELETE FROM property.property` runs. Two s.10.7 planning certificates issued
-- to a conveyancer in 2024 go with it, with their point-in-time snapshots, and
-- the council can no longer answer "what did you tell the purchaser".
--
-- The product already knows this is wrong and says so in two places. The privacy
-- module's SWEEP_EXEMPT refuses even to REDACT a certificate — "a s.10.7 / s.603
-- certificate is a statutory representation made to a named person; within the
-- limitation period, who was told what is its whole evidentiary value" — and
-- every other child of `property.property` that matters was already written to
-- survive: `service_request`, `da_application`, `venue_booking`, `waste_booking`
-- and `parcel_transaction_output` are NO ACTION and BLOCK the delete, and
-- `rate_assessment` is SET NULL so the ledger outlives the property record.
--
-- The certificate, the generated document and the dangerous dog declaration were
-- written as CASCADE in 0029, 0030 and 0173 and never revisited. That asymmetry
-- is the whole defect: the intent existed and three tables missed it.
--
-- -----------------------------------------------------------------------------
-- WHAT EACH ONE BECOMES, AND WHY THAT ONE AND NOT ANOTHER
-- -----------------------------------------------------------------------------
--   property.certificate    CASCADE -> RESTRICT
--   property.document       CASCADE -> RESTRICT
--       Both are statements the council MADE, to a named person, on a date. A
--       delete that silently takes them is the one outcome that cannot be
--       undone, so the delete is what gives way. RESTRICT rather than SET NULL
--       because a certificate detached from its land is not a lesser record, it
--       is an unreadable one: the whole document is about that parcel.
--
--   property.dangerous_dog  CASCADE -> SET NULL
--       Different answer for a different record. The declaration under the
--       Companion Animals Act 1998 is about the DOG, not about the land, and it
--       follows the animal when it moves. Blocking a property-record merge on a
--       declaration would be wrong in the other direction — the merge is a data
--       quality fix and the declaration was never the reason to stop it. So the
--       declaration survives, with its property link cleared. `property_id` is
--       NOT NULL today and must be relaxed for that to be possible at all, which
--       is done below; a SET NULL onto a NOT NULL column is an error raised at
--       DELETE time, i.e. in front of the officer, months from now.
--
-- -----------------------------------------------------------------------------
-- AND THE SAME SHAPE, FOUND WHILE LOOKING: PREVENTION, NOT REPAIR
-- -----------------------------------------------------------------------------
-- Nothing in the product deletes a `property.gov_meeting` or a `disposal.run`
-- today. That is exactly why these are worth closing now — the first code that
-- needs to (a meeting created in error, a disposal run abandoned) will be
-- written by somebody reading the schema, and the schema currently says these
-- records are disposable. They are not:
--
--   property.gov_minutes, gov_resolution, agenda_item,
--   gov_meeting_attendance, gov_interest_declaration  CASCADE -> RESTRICT
--       Every one of them is in SWEEP_EXEMPT as a permanent statutory record:
--       the minutes and the resolutions the Local Government Act 1993 s.375
--       requires a council to keep and confirm, the business they were taken on,
--       the attendance a quorum and a s.234 vacancy are judged against, and the
--       declared interests that make a division lawful. Retained permanently as
--       State archives under the local government disposal authority.
--
--   property.gov_vote  CASCADE(resolution) -> RESTRICT
--       Named with the rest, though it does not hang off the meeting: a vote
--       belongs to a RESOLUTION. It is how each councillor voted, which s.375A
--       requires to be recorded and made public for a planning matter. The other
--       route to it — `gov_vote_councillor_id_fkey` — is left alone and is
--       covered in the report accompanying this migration.
--
--   disposal.item  CASCADE -> RESTRICT
--       The sharpest one. A disposal run's items are the evidence that records
--       were lawfully destroyed: what it was, under which authority and class,
--       who authorised it and when. After the destruction the row is the ONLY
--       thing left. Deleting a run to tidy up would destroy the proof that the
--       destruction was lawful — a retention system quietly deleting its own
--       destruction register.
--
-- What is deliberately LEFT as CASCADE from `gov_meeting`: `gov_transcript` and
-- its segments (a working reference, not the record — it is swept and has its
-- own retention in MaintenanceService), and `gov_late_exception`,
-- `gov_publication` and `gov_records_capture`, which become unreachable anyway
-- once the five above refuse: a meeting that has minutes cannot be deleted at
-- all, so there is no delete left for them to ride on.
--
-- -----------------------------------------------------------------------------
-- SAFE ON A POPULATED DATABASE
-- -----------------------------------------------------------------------------
-- Every constraint here is dropped and re-added over the SAME columns pointing
-- at the SAME table; only the delete action changes. So every existing row
-- already satisfies the new constraint, by construction, and there is no
-- possibility of adding a constraint over data that violates it.
--
-- They are added NOT VALID and then VALIDATEd as a separate step, which is the
-- difference between a scan under ACCESS EXCLUSIVE (the whole table locked
-- against readers while it runs) and a scan under SHARE UPDATE EXCLUSIVE (staff
-- keep working). On a six-figure `property.document` that is the difference
-- between an upgrade window and an outage.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. property.certificate — the statutory representation
-- -----------------------------------------------------------------------------
ALTER TABLE property.certificate DROP CONSTRAINT IF EXISTS certificate_property_id_fkey;
ALTER TABLE property.certificate
  ADD CONSTRAINT certificate_property_id_fkey
  FOREIGN KEY (property_id) REFERENCES property.property(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.certificate VALIDATE CONSTRAINT certificate_property_id_fkey;

-- -----------------------------------------------------------------------------
-- 2. property.document — the letters and notices filed against the land
-- -----------------------------------------------------------------------------
ALTER TABLE property.document DROP CONSTRAINT IF EXISTS document_property_id_fkey;
ALTER TABLE property.document
  ADD CONSTRAINT document_property_id_fkey
  FOREIGN KEY (property_id) REFERENCES property.property(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.document VALIDATE CONSTRAINT document_property_id_fkey;

-- -----------------------------------------------------------------------------
-- 3. property.dangerous_dog — the declaration outlives the property record
-- -----------------------------------------------------------------------------
-- The column has to be nullable BEFORE the SET NULL exists, or the first delete
-- that relies on it fails with a not-null violation instead of doing the thing
-- the constraint was written to do. Nothing in the API creates a declaration
-- without a property; `AnimalsService` already reads it with a LEFT JOIN to
-- `property.property`, so a detached declaration lists and opens correctly.
ALTER TABLE property.dangerous_dog ALTER COLUMN property_id DROP NOT NULL;
ALTER TABLE property.dangerous_dog DROP CONSTRAINT IF EXISTS dangerous_dog_property_id_fkey;
ALTER TABLE property.dangerous_dog
  ADD CONSTRAINT dangerous_dog_property_id_fkey
  FOREIGN KEY (property_id) REFERENCES property.property(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE property.dangerous_dog VALIDATE CONSTRAINT dangerous_dog_property_id_fkey;

-- -----------------------------------------------------------------------------
-- 4. The governance record of a council meeting (LGA 1993 s.375)
-- -----------------------------------------------------------------------------
ALTER TABLE property.gov_minutes DROP CONSTRAINT IF EXISTS gov_minutes_meeting_id_fkey;
ALTER TABLE property.gov_minutes
  ADD CONSTRAINT gov_minutes_meeting_id_fkey
  FOREIGN KEY (meeting_id) REFERENCES property.gov_meeting(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.gov_minutes VALIDATE CONSTRAINT gov_minutes_meeting_id_fkey;

ALTER TABLE property.gov_resolution DROP CONSTRAINT IF EXISTS gov_resolution_meeting_id_fkey;
ALTER TABLE property.gov_resolution
  ADD CONSTRAINT gov_resolution_meeting_id_fkey
  FOREIGN KEY (meeting_id) REFERENCES property.gov_meeting(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.gov_resolution VALIDATE CONSTRAINT gov_resolution_meeting_id_fkey;

ALTER TABLE property.agenda_item DROP CONSTRAINT IF EXISTS agenda_item_meeting_id_fkey;
ALTER TABLE property.agenda_item
  ADD CONSTRAINT agenda_item_meeting_id_fkey
  FOREIGN KEY (meeting_id) REFERENCES property.gov_meeting(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.agenda_item VALIDATE CONSTRAINT agenda_item_meeting_id_fkey;

ALTER TABLE property.gov_meeting_attendance DROP CONSTRAINT IF EXISTS gov_meeting_attendance_meeting_id_fkey;
ALTER TABLE property.gov_meeting_attendance
  ADD CONSTRAINT gov_meeting_attendance_meeting_id_fkey
  FOREIGN KEY (meeting_id) REFERENCES property.gov_meeting(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.gov_meeting_attendance VALIDATE CONSTRAINT gov_meeting_attendance_meeting_id_fkey;

ALTER TABLE property.gov_interest_declaration DROP CONSTRAINT IF EXISTS gov_interest_declaration_meeting_id_fkey;
ALTER TABLE property.gov_interest_declaration
  ADD CONSTRAINT gov_interest_declaration_meeting_id_fkey
  FOREIGN KEY (meeting_id) REFERENCES property.gov_meeting(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.gov_interest_declaration VALIDATE CONSTRAINT gov_interest_declaration_meeting_id_fkey;

-- The division itself, which hangs off the resolution rather than the meeting.
ALTER TABLE property.gov_vote DROP CONSTRAINT IF EXISTS gov_vote_resolution_id_fkey;
ALTER TABLE property.gov_vote
  ADD CONSTRAINT gov_vote_resolution_id_fkey
  FOREIGN KEY (resolution_id) REFERENCES property.gov_resolution(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.gov_vote VALIDATE CONSTRAINT gov_vote_resolution_id_fkey;

-- -----------------------------------------------------------------------------
-- 5. disposal.item — the evidence that a destruction was lawful
-- -----------------------------------------------------------------------------
ALTER TABLE disposal.item DROP CONSTRAINT IF EXISTS item_run_id_fkey;
ALTER TABLE disposal.item
  ADD CONSTRAINT item_run_id_fkey
  FOREIGN KEY (run_id) REFERENCES disposal.run(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE disposal.item VALIDATE CONSTRAINT item_run_id_fkey;
