-- =============================================================================
-- 0096_disposal_authorities.sql
--
-- THE TRIGGER VOCABULARY, TAKEN FROM THE AUTHORITIES RATHER THAN FROM US.
--
-- ===================== WHAT THIS FILE USED TO SAY, AND WHY ===================
--
-- This file used to open with "THERE ARE DELIBERATELY ZERO DISPOSAL CLASSES IN
-- THIS FILE, and adding one is the single worst change that can be made to this
-- product", and it was right to. A retention period typed in from memory that
-- comes out one year short is an unlawful destruction the system actively
-- assured somebody was fine, and destroyed is destroyed.
--
-- What changed is not the reasoning. It is that the classes are no longer typed
-- in from memory. The ten published NSW State Archives authorities a council
-- runs are now TRANSCRIBED VERBATIM from the exports State Archives issue —
-- staged in db/authorities/, parsed by ONE parser
-- (apps/api/src/disposal/authority-file.ts), turned into seed 0098 by a
-- generator anybody can re-run, and checked row by row against the source files
-- by db/authorityloadtest.js. 1,491 classes, 1,087 trigger legs, 1,472
-- classification entries, and a test that fails if a single one is dropped,
-- rounded, or read with the wrong boolean dialect.
--
-- That is a better transcription process than a council typing it, and it is a
-- better one than "the council cannot dispose of anything until they type it",
-- which is what the old file chose. The safety property is unchanged and now has
-- teeth: nothing is invented, and everything can be checked against the
-- published instrument character for character.
--
-- ========================= WHAT SHIPS, AND FROM WHERE ========================
--
--   THIS FILE   the trigger vocabulary — the events a retention period runs
--               from, in the authorities' own words.
--   SEED 0098   the ten authorities, their 1,491 classes, every trigger leg and
--               the 1,472 classification entries. GENERATED — do not hand-edit;
--               run `node db/gen-authority-seed.js` instead.
--
-- ================= WHY THE VOCABULARY IS NOT OURS ANY MORE ==================
--
-- This file previously invented twelve triggers from first principles:
-- `property_sold`, `asset_disposed`, `employment_ended`, `person_25`,
-- `admin_use_ceases` and so on. They are plausible, they read well, and no
-- published authority says any of them.
--
-- What the ten real authorities say is 20 USER-DEFINED DATE NAMES and 11 SYSTEM
-- FIELDS, and the counts below are the counts in the actual files. A records
-- officer sentencing a record has the published authority open beside them; the
-- words on our screen have to be the words on their page, or every class has to
-- be translated in somebody's head before it can be checked — and a translation
-- nobody wrote down is exactly where a 25-year period becomes a 7-year one.
--
-- Four of the old twelve survive, and migration 0220 explains why in full:
-- `created`, `registered` and `action_completed` are named literally inside
-- disposal.auto_trigger_date() and are the three events LGERP can date without
-- asking anybody; `never` is the marker for a class from which no period runs.
-- The other eight are deleted by 0220 on any install that has them — unless
-- something is still sentenced against one, in which case it is relabelled
-- rather than removed, because a code deleted out from under a live sentence
-- leaves a class reading "7 years" with no end to the sentence.
--
-- `label` is written to be read AFTER a period — "7 years after the Completed
-- Date" — because that is the sentence the screen has to produce, and a label
-- that only works in a dropdown produces "7 years Completed Date".
--
-- `auto_source` names the register event that supplies the date WITHOUT ASKING
-- ANYBODY, and it is filled in only where one is actually wired. It is left NULL
-- everywhere else on purpose: an auto_source naming a source nothing reads is
-- worse than an empty column, because a records officer would believe those
-- dates were arriving on their own and stop entering them.
--
-- Reference data, not demonstration data: no @demo fence, so a clean install
-- gets all of it. Idempotent — the insert is ON CONFLICT DO NOTHING.
-- =============================================================================

-- --- 1. The 20 user-defined date names the authorities actually use ---------
-- The count after each is how many of the 1,087 trigger legs across FA450,
-- GA28, FA367, GA37, GA40, FA402, FA404, GDA08, FA428 and GDA17 run from it.
INSERT INTO disposal.trigger_kind (code, label, description, auto_source, is_builtin) VALUES
  ('Completed Date', 'after the Completed Date',
   'The action the record documents is finished — the request closed, the matter dealt with, the works done. By far the most common trigger in the ten authorities: 493 of the 1,087 trigger legs run from it.',
   'service_request.finalised_date', true),

  ('Expiry Date', 'after the Expiry Date',
   'A licence, lease, permit, registration, agreement or insurance policy has expired. 94 trigger legs. Frequently paired with a second trigger, where the authority keeps the record for the longer of the two.',
   NULL, true),

  ('Last Reference Date', 'after the Last Reference Date',
   'The last time the record was referred to. Used where a file is added to over years and never formally closed: the clock starts again every time somebody uses it. 90 trigger legs.',
   NULL, true),

  ('Disposal Date', 'after the Disposal Date',
   'The asset, plant, vehicle, building, land or item of stock the record documents has been sold, demolished, written off or otherwise disposed of. 35 trigger legs.',
   NULL, true),

  ('End of Financial Year', 'after the End of Financial Year',
   'The end of the financial year the record belongs to, rather than the date on the record itself. What financial and audit classes run from. 12 trigger legs.',
   NULL, true),

  ('Termination Date', 'after the Termination Date',
   'An employment, engagement, placement, tenancy or care arrangement ended. 9 trigger legs — and on the care classes it is the SHORTER of two triggers, the other running from a date of birth.',
   NULL, true),

  ('Date of Birth', 'after the Date of Birth',
   'Records about a person, kept a fixed number of years from the day they were born rather than from anything about the file. 9 trigger legs, at 25 or 75 years. This is the trigger that makes multi-trigger classes matter: collapsing FA450-05.03 to its other leg would destroy a record about a child up to eighteen years early.',
   NULL, true),

  ('Incident Date', 'after the Incident Date',
   'The date of the incident, accident, injury or event the record documents. 4 trigger legs.',
   NULL, true),

  ('Authorisation Ceases', 'after the authorisation ceases',
   'A delegation, authorisation, warrant or appointment stopped having effect. 3 trigger legs.',
   NULL, true),

  ('Donation Date', 'after the Donation Date',
   'A donation, bequest or gift was made. 2 trigger legs, on collection and cultural-institution classes.',
   NULL, true),

  ('Date of Death', 'after the Date of Death',
   'The person the record is about has died. 2 trigger legs.',
   NULL, true),

  ('End of FBT Year', 'after the End of FBT Year',
   'The end of the fringe benefits tax year, which runs to 31 March and is NOT the financial year. 2 trigger legs. A class sentenced against the wrong one of the two is out by three months.',
   NULL, true),

  ('Record Returned', 'after the record was returned',
   'A record lent, transferred or issued out has come back. 2 trigger legs.',
   NULL, true),

  ('Reallocation Date', 'after the Reallocation Date',
   'An asset, resource, space or responsibility was reallocated. 2 trigger legs.',
   NULL, true),

  ('Audit Completed', 'after the audit was completed',
   'The audit the record documents was completed. 2 trigger legs.',
   NULL, true),

  ('Assessment Date', 'after the Assessment Date',
   'An assessment, valuation or evaluation was made. 1 trigger leg.',
   NULL, true),

  ('Transfer of Ownership', 'after the Transfer of Ownership',
   'Ownership of the property, asset or undertaking the record is about passed to somebody else. 1 trigger leg.',
   NULL, true),

  ('Commencement Date', 'after the Commencement Date',
   'The arrangement, engagement or period the record documents began. 1 trigger leg, and the only trigger in the ten authorities measured in a single month (GA28-14.04.05).',
   NULL, true),

  ('Cancellation Date', 'after the Cancellation Date',
   'The registration, booking, order or arrangement was cancelled. 1 trigger leg.',
   NULL, true),

  ('Date Ceased', 'after the Date Ceased',
   'The activity, service or arrangement the record documents ceased. 1 trigger leg.',
   NULL, true),

-- --- 2. The 11 system fields the authorities run from -----------------------
-- These are dates the RECORDS SYSTEM holds rather than dates a person supplies.
-- They keep the authority's own spelling — DateInactive, not `inactive_date` —
-- so a class can be read back against the published authority without anybody
-- translating it, which is what makes an audit possible.
  ('DateInactive', 'after the record becomes inactive',
   'Administrative or reference use has ceased and the record is no longer being added to. 157 trigger legs, second only to Completed Date, and the trigger nearly every "required as State archives" class runs from.',
   NULL, true),

  ('DateSuperseded', 'after the record is superseded',
   'A policy, plan, standard, procedure, register or agreement has been replaced by a later version. The clock starts when the replacement takes effect, not when the old one was written. 103 trigger legs.',
   NULL, true),

  ('DateLastAction', 'after the last action on the file',
   'The most recent action recorded on the file. Distinct from the last time it was referred to. 19 trigger legs.',
   NULL, true),

  ('DateClosed', 'after the file is closed',
   'The file has been formally closed. Distinct from the last action on it — a file can sit untouched for years and still be open. 18 trigger legs.',
   NULL, true),

  ('ContentDateModified', 'after the content was last modified',
   'The date the document itself was last changed, as distinct from anything the register records about it. 12 trigger legs, including both GDA17 patient-record classes.',
   NULL, true),

  ('DateCreated', 'after the record was created',
   'The date the record was created. The weakest trigger in the vocabulary and the only one that never needs a person: use it where the authority genuinely runs from creation, not as a substitute for a trigger nobody has entered yet. 5 trigger legs.',
   'record.document_date', true),

  ('DateArchived', 'after the record was archived',
   'The record was moved into archival custody. 2 trigger legs.',
   NULL, true),

  ('DateFinalized', 'after the record was finalised',
   'The record was finalised in the records system. 2 trigger legs, one of them measured in months (GA28-08.12.01, six months). Where the record is a service request attachment, finalising the request is the same event, which is why this one is wired.',
   'service_request.finalised_date', true),

  ('ContentDateCreated', 'after the content was created',
   'The date on the document itself, as distinct from the date the register received it. 2 trigger legs, both of them GDA17 patient-record classes where it is one leg of three.',
   'record.document_date', true),

  ('ContentDateFinalized', 'after the content was finalised',
   'The date the document itself was finalised. 1 trigger leg.',
   NULL, true),

-- --- 3. The four LGERP codes that are not retention rules -------------------
-- `created`, `registered` and `action_completed` are named LITERALLY inside
-- disposal.auto_trigger_date() (migration 0216, extended by 0220). They are the
-- three register events LGERP can date without asking anybody, and they are kept
-- for councils whose records are already sentenced against them. `never` is not
-- a date at all: it is what a class from which no period ever runs carries, and
-- the phrase builder handles it rather than the wording being bent. `multiple`
-- is the summary marker migration 0218 writes.
  ('created', 'after the record was created',
   'LGERP''s own code for the date on the document, kept because records sentenced before the published authorities were loaded use it. New sentencing uses the authority''s own DateCreated.',
   'record.document_date', true),

  ('registered', 'after the record was registered with the council',
   'When the council took the record onto its register. Always known, because registration is what created the description. LGERP''s own code — no published authority names this event.',
   'record.registered_at', true),

  ('action_completed', 'after action completed',
   'LGERP''s own code for the event the authorities call the Completed Date, kept because records sentenced before the published authorities were loaded use it.',
   'service_request.finalised_date', true),

  ('multiple', 'from more than one trigger, whichever is the longer',
   'Not a trigger. It is what disposal.sync_class_summary() writes on a class that has SEVERAL triggers, so that anything reading the single-trigger summary columns gets no answer rather than a confident, short, wrong one. The triggers themselves are in disposal.class_trigger, and disposal.due_on_multi() folds them.',
   NULL, true),

  ('never', 'never — the record is retained permanently',
   'There is no trigger, because no period ever runs. Carried by headings — the 443 function and activity entries in the ten authorities — and by classes whose action is to retain permanently.',
   NULL, true)
ON CONFLICT (code) DO NOTHING;

-- --- 4. No authority headers, and no classes, in THIS file ------------------
-- Both used to be here. The ten real authorities and every one of their classes
-- now ship in seed 0098, generated from the published exports in db/authorities/
-- by db/gen-authority-seed.js. If you are about to add an INSERT into
-- disposal.class or disposal.authority HERE, you are typing a legal instrument
-- from memory: put the published export in db/authorities/ and re-run the
-- generator instead. db/authorityloadtest.js checks every shipped class against
-- its source file and fails if the two ever disagree.
