-- =============================================================================
-- 0231_breach_notice_service.sql
--
-- WHO THE NOTICE WAS SERVED ON — the fact a breach did not record, and without
-- which a served-notice document is a forgery with a letterhead.
--
-- WHAT WAS MISSING, STATED PLAINLY
-- -----------------------------------------------------------------------------
-- 0226–0228 gave a development application a FILE and made the council's
-- correspondence a document on it: the notification letter, the determination,
-- the request for further information — each generated per RECIPIENT, stamped
-- with who it went to and when, and linked from the timeline.
--
-- Enforcement got nothing, and the reason was honest rather than accidental.
-- `property.da_breach` (0081) records a breach — its type, its description, the
-- officer, and a bare `notice_served_date` — and records NOTHING about service:
--
--     • no party. Not a name, not a role, not a link to anybody.
--     • no address. Service is at a PLACE, and which place is the whole
--       question when an owner lives interstate and an occupier lives on site.
--     • no time. "Served on 4 March" is not evidence when the order gave
--       seven days from service and the argument is about the day it started.
--     • no method. Personal service, post, and affixing a notice to the land
--       have different statutory consequences and different proof.
--     • no server. Somebody stood there and did it; a notice nobody served is a
--       notice nobody can swear to.
--
-- So the correspondence work generated no document for a breach, and said so.
-- A served-notice document that cannot name who it was served on is WORSE than
-- the gap: it prints on a council letterhead, it goes on the file, it looks like
-- evidence, and the first person to rely on it discovers it proves nothing.
--
-- WHY TWO TABLES AND NOT FIVE COLUMNS ON THE BREACH
-- -----------------------------------------------------------------------------
-- Because a notice is normally served on MORE THAN ONE PARTY. The owner and the
-- occupier of the same land are different people with different interests, and
-- an order about unauthorised work is routinely served on both — plus the
-- builder, plus a mortgagee in possession. A single `served_on` column on
-- `da_breach` would have forced the officer to pick one and lose the rest, which
-- is a lie the schema told rather than the officer.
--
-- And a breach normally produces more than one NOTICE over its life: a notice of
-- intention to give an order, then the order itself, then a penalty notice.
-- Each has its own issue date, its own requirement and its own service. So:
--
--     da_breach  ──<  da_breach_notice  ──<  da_breach_service
--     (the fault)     (the paper issued)     (one served party, once)
--
-- `da_breach_notice` is also a PART of the file (records/file-parts.ts), so the
-- documents generated for it appear on the development application's file
-- labelled "Notice served — <reference>", and — because 0227 resolves a part
-- through `records.file_of` before asking what it is — they are sentenced under
-- the DEVELOPMENT APPLICATION's own class, exactly like the notification letters
-- and the referral responses beside them. Nothing new is mapped and nothing new
-- is sentenced by nobody.
--
-- WHY `served_on_name` IS NOT NULL AND IS A SNAPSHOT
-- -----------------------------------------------------------------------------
-- The refusal to generate an unevidenced document lives in the service layer,
-- where it can explain itself. The ONE fact that must never be missing is
-- enforced here instead, because it is the one whose absence produces the
-- dangerous artefact: a document with a blank recipient. A row cannot exist
-- without a name.
--
-- It is a snapshot rather than a join to `da_party`. A party can be renamed,
-- re-linked to a different customer, or deleted; what was served was served on
-- the name as it stood on the day, and that is what the document says. `party_id`
-- stays as the link an officer follows, and it is not required — a notice is very
-- often served on an occupier who is on no record at all. There is deliberately
-- no second link to the resident register beside it: `da_party` already carries
-- one, and two copies of one link is two things to keep in step and two places a
-- resident's record has to be found.
--
-- TWO PARTIAL UNIQUE INDEXES, NOT ONE COMPOSITE UNIQUE
-- -----------------------------------------------------------------------------
-- The same party must not be recorded as served twice on one notice: two rows
-- means two documents, and two documents naming the same person on two dates is
-- the ambiguity a defence is built out of. But a served party is identified two
-- different ways — by the DA party they are, or, when they are on no record, by
-- their name alone.
--
-- `UNIQUE (notice_id, party_id, served_on_name)` would have been useless for the
-- second: in PostgreSQL NULL does not collide with itself, so every unlinked
-- occupier would be a distinct row no matter how many times they were entered.
-- Two partial indexes state the two rules separately and both actually bite:
--
--   • one row per LINKED party per notice        (party_id IS NOT NULL)
--   • one row per NAME per notice where unlinked (party_id IS NULL)
--
-- WHY THE DATE AND THE TIME ARE SEPARATE COLUMNS
-- -----------------------------------------------------------------------------
-- A single timestamptz cannot say "I know the day and not the hour" — it can
-- only say midnight, which is a time the officer did not observe. An order's
-- clock runs from service, so an invented 00:00 is a fabricated advantage. Two
-- nullable columns let an officer record what they actually know, and let the
-- generator refuse a document that would be missing either.
--
-- WHAT IS DELIBERATELY NOT HERE
-- -----------------------------------------------------------------------------
-- No table for the generated documents. They are `property.attachment` rows like
-- every other document (see 0228): sealed by the same sweep, relocatable to the
-- same share, described by the same capture and sentenced by the same pass.
--
-- Additive and idempotent.
-- =============================================================================

-- --- 1. The notice --------------------------------------------------------
/**
 * One piece of paper issued about a breach.
 *
 * `notice_type` is the kind of instrument, because the consequences differ: a
 * notice of intention invites representations, an order compels work, a penalty
 * notice imposes a fine. It is checked rather than free text — an unrecognised
 * kind on an enforcement document is a document whose legal effect nobody can
 * state.
 */
CREATE TABLE IF NOT EXISTS property.da_breach_notice (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  breach_id      uuid NOT NULL REFERENCES property.da_breach(id) ON DELETE CASCADE,
  /** intention | order | penalty | stop_work | notice */
  notice_type    text NOT NULL DEFAULT 'notice',
  /** The council's own number for it, as written on the paper. Optional: a
   *  council that does not number its notices should not be blocked from
   *  recording one, and the file name carries the application number anyway. */
  reference      text,
  issued_date    date NOT NULL DEFAULT current_date,
  /** WHAT THE NOTICE REQUIRES. The operative words. Without it the document is a
   *  letterhead and a date. */
  requirement    text,
  comply_by      date,
  issued_by      uuid REFERENCES platform.app_user(id),
  /** The officer's name as it goes on the paper — a snapshot, for the same
   *  reason `served_on_name` is one. */
  issued_by_name text,
  notes          text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT da_breach_notice_type_chk
    CHECK (notice_type IN ('intention', 'order', 'penalty', 'stop_work', 'notice')),
  -- A compliance date before the notice was issued is a period that never
  -- existed. Caught here because it reaches a document that a person relies on.
  CONSTRAINT da_breach_notice_comply_chk
    CHECK (comply_by IS NULL OR comply_by >= issued_date)
);
CREATE INDEX IF NOT EXISTS idx_da_breach_notice_breach
    ON property.da_breach_notice (breach_id);

/**
 * One reference per breach, when there is a reference at all.
 *
 * PARTIAL because a council that does not number its notices records NULL, and
 * NULL does not collide with itself: a plain UNIQUE would have constrained
 * nothing here and looked like it did. Case-folded because "ORD-2026-14" and
 * "ord-2026-14" are one notice to everybody except a byte comparison, and two
 * rows for one notice is two documents for one act of service.
 */
CREATE UNIQUE INDEX IF NOT EXISTS uq_da_breach_notice_reference
    ON property.da_breach_notice (breach_id, lower(reference))
 WHERE reference IS NOT NULL;

-- --- 2. Who it was served on, where, when and how --------------------------
/**
 * ONE ROW PER PARTY SERVED, PER NOTICE.
 *
 * Every column that makes this evidence is nullable EXCEPT the name, because an
 * officer records what they know when they know it and completing the record
 * later is normal. What is not normal — and what this schema makes impossible —
 * is a service record with nobody in it. The generator refuses the rest (see
 * PlanningService.issueBreachNotice): incomplete service produces a REFUSAL that
 * names the missing facts and no document at all.
 */
CREATE TABLE IF NOT EXISTS property.da_breach_service (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notice_id      uuid NOT NULL REFERENCES property.da_breach_notice(id) ON DELETE CASCADE,
  /** The DA party this is, where they are one. Nullable and ON DELETE SET NULL:
   *  an occupier is very often on no record, and removing a party years later
   *  must not delete the evidence that they were served.
   *
   *  THERE IS DELIBERATELY NO `customer_id` HERE. `da_party` already carries the
   *  link to the resident register and is already classified in the erasure plan;
   *  a second copy of that link on this table would be a second thing to keep in
   *  step and a second place a resident's record has to be found. Who was served
   *  is `served_on_name` — a snapshot, which is the point — and which resident
   *  that was, where they are one, is one join away through `party_id`. */
  party_id       uuid REFERENCES property.da_party(id) ON DELETE SET NULL,
  /** The name as it went on the notice. NOT NULL — see the header. */
  served_on_name text NOT NULL,
  /** person | organisation. An owners corporation and a person are served
   *  differently and a document that calls a company "Dear" reads as one a
   *  council did not check. */
  served_on_kind text NOT NULL DEFAULT 'person',
  /** owner | occupier | builder | certifier | agent | other — WHICH capacity.
   *  The owner and the occupier of one lot are two parties and the difference
   *  is the reason this table has more than one row. */
  served_on_role text,
  /** WHERE it was served. Not the property address by default: an owner is
   *  frequently served at a postal address in another state. */
  service_address text,
  served_date    date,
  served_time    time,
  /** personal | post | affixed | email | agent — HOW. Checked, because the
   *  method decides what has to be proved. */
  method         text,
  served_by_name text,
  /** The generated document, when one has been generated. NULL until then, and
   *  NULL for ever where service was never completed — which is the honest state
   *  and the one the Compliance screen shows. */
  attachment_id  uuid REFERENCES property.attachment(id) ON DELETE SET NULL,
  notes          text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT da_breach_service_name_chk   CHECK (btrim(served_on_name) <> ''),
  CONSTRAINT da_breach_service_kind_chk   CHECK (served_on_kind IN ('person', 'organisation')),
  CONSTRAINT da_breach_service_method_chk
    CHECK (method IS NULL OR method IN ('personal', 'post', 'affixed', 'email', 'agent'))
);
CREATE INDEX IF NOT EXISTS idx_da_breach_service_notice
    ON property.da_breach_service (notice_id);
CREATE INDEX IF NOT EXISTS idx_da_breach_service_attachment
    ON property.da_breach_service (attachment_id) WHERE attachment_id IS NOT NULL;

/**
 * THE SAME PARTY IS NOT SERVED TWICE ON ONE NOTICE — stated twice, because a
 * served party is identified two ways and NULL does not collide with itself.
 *
 * See the header for why this is not one composite UNIQUE. The short version:
 * `UNIQUE (notice_id, party_id, served_on_name)` would allow an unlimited number
 * of rows for the same unlinked occupier, and each of those rows is a separate
 * document naming that person.
 */
CREATE UNIQUE INDEX IF NOT EXISTS uq_da_breach_service_party
    ON property.da_breach_service (notice_id, party_id)
 WHERE party_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_da_breach_service_name
    ON property.da_breach_service (notice_id, lower(btrim(served_on_name)))
 WHERE party_id IS NULL;

-- --- 3. Timestamps ---------------------------------------------------------
-- Same treatment as every other planning sub-object (0081): `updated_at` is
-- maintained by the row trigger rather than by whichever service happened to
-- remember, because "when was this service record last touched" is a question
-- asked about enforcement paper more often than about anything else here.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['da_breach_notice', 'da_breach_service'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s '
                   'FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
END $$;

-- --- 4. The wording the served notice is generated from --------------------
/**
 * ONE MORE CORRESPONDENCE KIND, in the council's own template library (0228).
 *
 * Not a second mechanism. The notification letter, the determination and the
 * request for further information are all rows in `property.document_template`
 * keyed by `correspondence_kind`, editable on Administration → Document
 * Templates and audited there; a served notice is generated by the same
 * CorrespondenceService from the same library, so a council that rewords its
 * enforcement notice does it where it rewords everything else.
 *
 * What the template deliberately does NOT carry is the proof of service: who,
 * where, when, how and by whom are stamped on the document by the generator,
 * above the council's wording, and cannot be edited away. A council may rewrite
 * every word below the line; it cannot produce a served-notice document from
 * LGERP with a blank recipient.
 *
 * ON CONFLICT matches the partial unique index from 0228 — re-running the
 * migration must not duplicate a wording a council has since edited.
 */
INSERT INTO property.document_template (name, category, correspondence_kind, body) VALUES
  ('Planning — notice served (enforcement)', 'Correspondence', 'da_breach_notice',
   -- {{message}} IS the requirement, and is where it is printed. The generator
   -- passes the notice's operative words as the message precisely so the shipped
   -- guard applies to enforcement paper too: a council that edits {{message}}
   -- out of this template gets the requirement appended under its own heading
   -- rather than a branded letter that never says what it demands. A separate
   -- {{requirement}} field beside it would print the same paragraph twice.
   E'{{councilName}}\n{{today}}\n\n{{recipientName}}\n{{serviceAddress}}\n\nRE: {{noticeTypeLabel}} — APPLICATION {{applicationNumber}} — {{propertyAddress}}\n{{noticeReference}}\n\nCouncil has identified the following breach in relation to the above land:\n\n{{breachDescription}}\n\nWHAT THIS NOTICE REQUIRES\n\n{{message}}\n\n{{complyByLine}}\n\nThis notice is served on you as {{recipientRole}}. If you wish to discuss this matter, contact Council and quote application {{applicationNumber}}.\n\n{{officerName}}\n{{councilName}}')
ON CONFLICT (correspondence_kind) WHERE correspondence_kind IS NOT NULL AND is_active DO NOTHING;

COMMENT ON TABLE property.da_breach_notice IS
  'A notice issued about a breach — the instrument, its requirement and when it was issued. A breach normally produces more than one over its life (intention, then order, then penalty), each served separately, which is why this is a table and not four columns on da_breach. Also a PART of the development application''s file, so its documents are sentenced under the application''s own class.';
COMMENT ON TABLE property.da_breach_service IS
  'One party served with one notice: who, at what address, on what date, at what time, by what method, by whom. A notice is normally served on the owner AND the occupier, so this is a table — a single recipient column on the notice would have forced an officer to record one and lose the other. served_on_name is NOT NULL because the failure this exists to prevent is a served-notice document with a blank recipient, which looks like evidence and is not.';
COMMENT ON COLUMN property.da_breach_service.served_on_name IS
  'The name as it went on the notice — a snapshot, not a join. A party can be renamed or unlinked; what was served was served on the name as it stood that day, and that is what the document says.';
COMMENT ON COLUMN property.da_breach_service.served_time IS
  'The time of day service was effected, separately from the date, because a single timestamp cannot say "I know the day and not the hour" — it can only say midnight, a time nobody observed. An order''s compliance period runs from service, so an invented 00:00 is a fabricated advantage.';
COMMENT ON COLUMN property.da_breach_service.attachment_id IS
  'The served-notice document generated for THIS party. NULL where service is incomplete — the generator refuses to produce a document it cannot evidence, and the honest empty state is what the Compliance screen shows.';
