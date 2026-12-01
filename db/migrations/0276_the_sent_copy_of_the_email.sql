-- =============================================================================
-- 0276_the_sent_copy_of_the_email.sql
--
-- THE COUNCIL KEPT A DESCRIPTION OF THE EMAIL AND NOT THE EMAIL.
--
-- `property.communication` has recorded, since 0028, that an email went out and
-- roughly what it said. `CommunicationsService.logOutboundEmail` writes the
-- subject line and then the PLAIN-TEXT alternative part, truncated at 4,000
-- characters, or — where the sender passed no text part at all, which is most of
-- them — the sentence "Email "<subject>" sent to <address>." The HTML the
-- resident actually opened, the letterhead around it, the sender it came from,
-- the address it was addressed to, the attachments that travelled with it and
-- the moment it left were all discarded the instant nodemailer returned.
--
-- On the telephone the question is never "what did the template say". It is
-- "what did you send me", and a council has to be able to answer it exactly: the
-- resident is reading the message on their screen while the officer reads a
-- four-thousand-character paraphrase of it. Worse, the wording of a notice is
-- editable (message templates, 0259) and the letterhead is editable (0260), so
-- re-rendering the template TODAY does not reproduce what was sent in March — it
-- reproduces what would be sent now. There is no way back to the original.
--
-- -----------------------------------------------------------------------------
-- WHAT THIS ADDS, AND WHY IT IS THREE TABLES RATHER THAN THREE COLUMNS
-- -----------------------------------------------------------------------------
--
--   property.sent_message            one row per message a transport was handed
--   property.sent_message_part       the body bytes, CONTENT-ADDRESSED
--   property.sent_message_attachment what travelled with it
--
-- The parts are a separate table because they are SHARED, and that is a volume
-- decision rather than tidiness. A council-wide notice is a fan-out of tens of
-- thousands of messages through one renderer. Measured against these exact
-- tables, on this machine, with a realistic rates notice (2,800 bytes of HTML
-- and a 200-byte plain-text part, the council's crest, a four-row detail table
-- and a full letterhead), 40,000 recipients, sizes after VACUUM FULL:
--
--   EVERY BODY DIFFERENT (the council's wording merges {{customerName}})
--       120.1 MB of body bytes handed to the transport
--        93.2 MB  sent_message_part  (80,000 rows: one HTML, one text each)
--        15.1 MB  sent_message       (40,000 rows, two indexes)
--       108.3 MB  for the send — 2,707 bytes per message
--
--   EVERY BODY IDENTICAL (a broadcast with no merge field in it)
--       120.1 MB of body bytes handed to the transport
--         0.06 MB sent_message_part  (TWO rows, for the whole send)
--        15.1 MB  sent_message
--        15.1 MB  for the send — 377 bytes per message
--
-- Content addressing costs one SHA-256 per message (measured at 0.014 ms for a
-- 3 kB body) and is worth 93 MB on the second case. It also stores the council's
-- crest ONCE for the whole council rather than once per notice, which on a
-- 40,000 send is the difference between a few kilobytes and a few hundred
-- megabytes of identical PNG.
--
-- TIME: three statements per message (two parts, one message), measured at 2.7 ms
-- of database work per message end to end. A send that reaches 40,000 residents
-- is already 40,000 SMTP round trips at 50-200 ms each, so the archive is under
-- 3% of it and it is on the worker, not on anybody's HTTP request.
--
-- -----------------------------------------------------------------------------
-- WHY THE BODY IS `text` AND NOT A DEFLATED `bytea`
-- -----------------------------------------------------------------------------
-- Because the erasure has to be able to SEARCH it.
--
-- `PrivacyService.finalSweep` is the step that makes an erasure certificate worth
-- anything: after the plan has run it scans every text, citext, varchar and
-- jsonb column in every table of the business schemas for the resident's own
-- identifiers, inside the same transaction, because afterwards the identifiers
-- no longer exist and nobody — including that code — can ever search for them
-- again. A bytea is not in `TEXTY`, so a compressed body would be invisible to
-- it: the sweep would report "nothing remains" over the top of a table holding
-- the resident's name, address and circumstances in full. That is exactly the
-- defect the `process` schema already cost this product once (see the note on
-- CENSUS_SCHEMAS in apps/api/src/privacy/erasure.plan.ts) and it is not worth
-- repeating for disk.
--
-- node:zlib was measured rather than assumed, on the same 40,000 distinct bodies:
--
--   as text, TOASTed by PostgreSQL       67.2 MB   (searchable)
--   as bytea, node:zlib deflateRaw lvl 6 48.5 MB   (not searchable)
--
-- 18.7 MB, or 28%, on a send that already costs 40,000 SMTP round trips — and
-- level 9 produced byte-for-byte the same size as level 6 (992 bytes for a
-- 3,209-byte body), so there was nothing further to buy either. Storing identical
-- bodies once is worth 93 MB on the case that actually hurts, five times as much
-- as compression, and it does not blind the one check that proves an erasure
-- happened. So: dedupe yes, zlib no.
--
-- ATTACHMENTS are `bytea`, because an attachment is arbitrary bytes by
-- definition and a text column cannot hold a PNG. They are therefore invisible
-- to the text sweep for the same reason `property.attachment.data` is, and they
-- are reached the same way it is: structurally, by a named entry in the erasure
-- plan, not by hoping a sweep finds them.
--
-- -----------------------------------------------------------------------------
-- WHY THE BYTES ARE KEPT AND NOT A REFERENCE TO WHATEVER MADE THEM
-- -----------------------------------------------------------------------------
-- Every attachment this product sends today is GENERATED AT SEND TIME from live
-- data and is stored nowhere else: a statement of account, a tax invoice, a
-- dunning notice, a certificate, a generated document, a calendar invite. None
-- of them can be reproduced later, because the figures they were built from have
-- moved on — a statement attached to a reminder in March shows the balance as it
-- stood in March. A remittance advice that the resident still has and the council
-- no longer does is a real failure mode, and a "reference" to a document that is
-- regenerated on demand is that failure mode with a URL in front of it.
--
-- The bytes are kept, content-addressed like the bodies, under a ceiling
-- (SENT_MESSAGE_ATTACHMENT_MAX_BYTES, default 2,000,000 per message). Over the
-- ceiling the MANIFEST is kept — the filename, the content type, the byte length
-- and the SHA-256 — and `omitted_reason` says so, because a screen that shows
-- three attachments when four were sent is worse than one that shows three and a
-- line saying what the fourth was.
--
-- -----------------------------------------------------------------------------
-- WHAT `fidelity` IS FOR, AND WHY IT IS NOT 'mime'
-- -----------------------------------------------------------------------------
-- What this archive holds is the SUBJECT, SENDER, RECIPIENTS AND BODY PARTS
-- EXACTLY AS THE TRANSPORT WAS HANDED THEM. It is not the MIME envelope that
-- went down the wire: nodemailer (and Microsoft Graph) assemble the headers, the
-- multipart boundaries and the quoted-printable encoding themselves, inside the
-- transport, and never hand them back.
--
-- So the column exists to make the staff screen HONEST rather than to leave room
-- for a future value. 'parts' is the only value today and the screen says, in a
-- sentence, that this is the message as it was handed to the mail server and not
-- the raw file the mail server built. A council answering a complaint has to know
-- whether it is looking at the message or at a reconstruction, and the difference
-- between those two answers is a line of text on a screen, not a footnote in a
-- migration.
--
-- -----------------------------------------------------------------------------
-- RETENTION — A DEFAULT, STATED, NOT A SENTENCE
-- -----------------------------------------------------------------------------
-- `sent_message.disposed_at` exists so that this table cannot become the one
-- thing in the product kept for ever by accident. The sweep runs on the existing
-- maintenance tick (SENT_MESSAGE_RETENTION_DAYS, default 2,557 days ≈ 7 years,
-- the same horizon AUDIT_RETENTION_DAYS uses and for the same stated reason) and
-- it DISPOSES rather than deletes: the subject line, the recipient address, the
-- sender, the link to the body and the attachment bytes all go, and what is left
-- is a stub carrying the channel, the provider, the outcome, when it was sent and
-- when it was disposed of. That stub holds nothing about a person, and it is what
-- lets the screen say "the sent copy was disposed of on 14 March 2034 under the
-- archive retention" instead of "there is no sent copy", which would be
-- indistinguishable from a message this build never archived. The body itself is
-- then reclaimed by the same sweep once no live message points at it, which is
-- the only moment it is safe to reclaim: one body is shared by every message that
-- sent those words.
--
-- Seven years is a DEFAULT and not a records decision. The council's own
-- disposal authority is what should set it, and the right long-term answer is to
-- sentence this archive through the disposal module like every other document
-- this product holds. See the note in apps/api/src/communications/
-- sent-message.service.ts for exactly what that would take.
--
-- Forward-only and idempotent, like every migration here.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. THE BODY PARTS. Content-addressed, shared, disposable.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sent_message_part (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  /* The SHA-256 of the ORIGINAL bytes. The identity of the part, and what makes
     two identical bodies one row. */
  sha256        bytea NOT NULL,
  content_type  text  NOT NULL,
  /* octet_length of the original bytes, kept as a number because the content
     column can be disposed of and a screen still has to be able to say how big
     the message was. */
  byte_length   int   NOT NULL,
  /* The body, exactly as handed to the transport.
     NOT NULL, and that is a deliberate simplification of the retention: a part
     either exists with its bytes in it or does not exist at all. An earlier shape
     had a `disposed_at` here and a nullable body, so that a part could be a
     tombstone — but a body is shared by every message that sent those words, and a
     tombstone would have had to answer for all of them at once. The message row
     is where disposal is recorded, because that is the thing an officer opens;
     the body is simply reclaimed once no live message points at it. */
  content       text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  /* The LAST time these exact words were sent. The retention horizon runs from
     here rather than from first_seen_at: a standard notice a council has been
     sending for nine years is not nine years old. */
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sent_message_part_len_chk CHECK (byte_length >= 0)
);

/* The dedupe key. (sha256, content_type) rather than sha256 alone: the same byte
   string can legitimately be both the HTML part of one message and the plain-text
   part of another, and a screen that read back "text/html" for a plain-text part
   would render tags. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_sent_message_part_sha
  ON property.sent_message_part (sha256, content_type);

/* The retention sweep's own access path: oldest last_seen_at first, so a bounded
   batch per tick always picks up the oldest work. */
CREATE INDEX IF NOT EXISTS idx_sent_message_part_retention
  ON property.sent_message_part (last_seen_at);

COMMENT ON TABLE property.sent_message_part IS
  'The body of a sent message, content-addressed so identical bodies in a fan-out are stored once. text rather than a compressed bytea so PrivacyService.finalSweep can search it: see 0276.';

-- -----------------------------------------------------------------------------
-- 2. THE MESSAGE.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sent_message (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  /* 'email' today. The column exists because the SMS simulator writes to the
     same timeline and will one day have a real gateway and a real sent copy. */
  channel       text NOT NULL DEFAULT 'email',
  /* 'smtp' | 'graph' — which door it actually went out of. An officer chasing a
     message through the council's own mail logs needs to know which logs. */
  provider      text NOT NULL,
  /* What happened when the transport was handed this message. 'sent' means the
     transport accepted it; 'failed' means it did not, and `error` says why.
     QUEUED is deliberately not a value here — a queued message has not been
     rendered or handed to anything yet, and the job queue is where it lives.
     WITHHELD is deliberately not a value here either: a message a non-production
     environment refused to send has its own durable record in
     platform.outbound_withheld, with the reason, and it is not correspondence the
     resident received. */
  outcome       text NOT NULL,
  error         text,
  subject       text,
  from_name     text,
  from_email    text,
  /* THE RECIPIENTS EXACTLY AS ADDRESSED, comma-separated, as the transport got
     them. Not a customer id and not a re-derived address: what matters when
     somebody says they were never told is the string the mail server was given. */
  to_address    text,
  /* The transport's own Message-ID where it gave one back (SMTP does; Graph does
     not). This is the single value that lets an officer find the same message in
     the council's mail server logs, which is where a bounce actually lands. */
  message_id    text,
  /* ON DELETE SET NULL, and it is load-bearing rather than a default.
     A body is destroyed in two circumstances: the retention sweep reclaims it
     once no live message needs it, and a resident erasure destroys it. In the
     erasure the body has to be able to go FIRST, before the messages pointing at
     it — see the entry in apps/api/src/privacy/erasure.plan.ts for why that
     ordering is what keeps the preview and the execution from disagreeing. A
     RESTRICT would have made that impossible and a CASCADE would have let
     deleting one body silently destroy message records. SET NULL leaves the
     message in exactly the state disposal leaves it in: a record that something
     was sent, with the words no longer held. */
  html_part_id  uuid REFERENCES property.sent_message_part(id) ON DELETE SET NULL,
  text_part_id  uuid REFERENCES property.sent_message_part(id) ON DELETE SET NULL,
  /* WHICH WORDING PRODUCED IT. `template_updated_at` is the version: message
     templates are edited in place, so the id alone does not say which words were
     merged. Not a foreign key — the archive outlives a template a council
     deletes, and that is the whole point of keeping it. */
  event_key     text,
  template_id   uuid,
  template_name text,
  template_updated_at timestamptz,
  fidelity      text NOT NULL DEFAULT 'parts',
  attempted_at  timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  disposed_at   timestamptz,
  CONSTRAINT sent_message_outcome_chk  CHECK (outcome IN ('sent','failed')),
  CONSTRAINT sent_message_fidelity_chk CHECK (fidelity IN ('parts')),
  CONSTRAINT sent_message_channel_chk  CHECK (channel IN ('email'))
);

/* "What did we send to this address?" — the question an officer on the telephone
   asks when the caller is not a customer record, which is most of the debtors
   that are companies, trusts and estates. lower(), because an email address is
   case-insensitive in practice and citext would have made the column a different
   type from every other address column in this product. */
CREATE INDEX IF NOT EXISTS idx_sent_message_to
  ON property.sent_message (lower(to_address), attempted_at DESC);

CREATE INDEX IF NOT EXISTS idx_sent_message_retention
  ON property.sent_message (attempted_at)
  WHERE disposed_at IS NULL;

COMMENT ON COLUMN property.sent_message.fidelity IS
  'What the stored copy IS. ''parts'' = the subject, sender, recipients and body parts exactly as the transport was handed them; the MIME envelope was assembled inside the transport and is not kept. The staff screen says this in a sentence.';

-- -----------------------------------------------------------------------------
-- 3. WHAT TRAVELLED WITH IT.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.sent_message_attachment (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sent_message_id uuid NOT NULL REFERENCES property.sent_message(id) ON DELETE CASCADE,
  ordinal         int  NOT NULL,
  filename        text,
  content_type    text,
  byte_length     int  NOT NULL,
  sha256          bytea,
  /* The Content-ID, where the attachment is part of the MESSAGE rather than a
     file the reader was meant to save — today the council's crest in the
     letterhead. The staff screen shows these separately, because "the council's
     logo" listed as an attachment on every notice is noise. */
  cid             text,
  /* The bytes. NULL when the ceiling kept only the manifest, and NULL once the
     retention sweep has disposed of them; `omitted_reason` distinguishes the two
     and is what the screen prints. */
  content         bytea,
  omitted_reason  text,
  CONSTRAINT sent_message_attachment_len_chk CHECK (byte_length >= 0)
);

CREATE INDEX IF NOT EXISTS idx_sent_message_attachment_msg
  ON property.sent_message_attachment (sent_message_id, ordinal);

-- -----------------------------------------------------------------------------
-- 4. THE TIMELINE ENTRY POINTS AT IT.
-- -----------------------------------------------------------------------------
-- The officer's way in. `property.communication` is already the resident's
-- correspondence history, already permissioned per entity by
-- communications.controller.ts, and already the thing somebody opens when they
-- are asked what was sent — so the sent copy hangs off it rather than being a
-- register of its own that nobody would find.
--
-- A FOREIGN KEY, unlike `notification_delivery_id` beside it, and the difference
-- is worth stating because 0255 argued the other way for that column. There, a
-- cascade from notification housekeeping must never reach into a resident's
-- correspondence history, so there is no key. Here the arrow points the other
-- way: the sent copy IS the content of this timeline entry, it exists only
-- because this entry does, and ON DELETE SET NULL is what keeps the timeline
-- honest if the archive is ever disposed of underneath it. An erasure deletes
-- both, and deliberately deletes the archive FIRST — see the entry in
-- erasure.plan.ts, which has to run before the communication rows it navigates
-- through are gone.
ALTER TABLE property.communication
  ADD COLUMN IF NOT EXISTS sent_message_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'communication_sent_message_fk') THEN
    ALTER TABLE property.communication
      ADD CONSTRAINT communication_sent_message_fk
      FOREIGN KEY (sent_message_id) REFERENCES property.sent_message(id) ON DELETE SET NULL;
  END IF;
END $$;

/* Partial: almost every row in this table has no sent copy and never will — a
   phone call, a letter, a note, an SMS, and every email sent by a build older
   than this one. */
CREATE INDEX IF NOT EXISTS idx_communication_sent_message
  ON property.communication (sent_message_id)
  WHERE sent_message_id IS NOT NULL;

COMMENT ON COLUMN property.communication.sent_message_id IS
  'The archived copy of the message this timeline entry is about, where there is one. NULL for a communication logged by a person, for an SMS, and for every email sent before migration 0276.';

-- -----------------------------------------------------------------------------
-- 5. AUDIT.
-- -----------------------------------------------------------------------------
-- `property.communication` has been audited since 0028 and an officer deleting a
-- timeline entry is an audited act. The archive itself is deliberately NOT
-- audited, and that is the opposite of an oversight: audit.log_change stores a
-- full jsonb copy of the before and after of every row it watches, so auditing
-- these tables would store a SECOND copy of every email body the council sends,
-- in a table whose own retention is seven years, for no question anybody asks.
-- Nothing in the product updates a sent_message row except the retention sweep,
-- and the sweep's work is visible in `disposed_at`.
-- -----------------------------------------------------------------------------
