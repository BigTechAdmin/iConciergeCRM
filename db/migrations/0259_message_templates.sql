/* =============================================================================
 * MESSAGE TEMPLATES - the council's own wording for every notice it sends.
 *
 * Idempotent, and run twice against a migrated database to prove it.
 *
 * ============================== WHAT WAS WRONG ===============================
 *
 * Thirteen places in this product send an email. EIGHT of them have the subject
 * written into TypeScript, and FIVE have the whole body written there, including
 * the waste booking confirmation, which tells every resident of every council to
 * "have the items out by the kerb the night before" whether or not that is what
 * their council does. Behind those sit about twenty-five notification texts,
 * also literals, spread across nine services. A council that wants to change a
 * sentence has to ask BTC, and BTC has to ship a build.
 *
 * ================== WHY NOT property.document_template ========================
 *
 * Migration 0228 argued, at length and correctly, against a second template
 * library. Its reasoning is about the council's LETTERS: one screen, one audit
 * trigger, one place the officer who is asked "why does our notification letter
 * say that" already knows to look. That reasoning still holds and this migration
 * does not weaken it.
 *
 * An event message is a different artefact from a letter, in three ways that are
 * columns and not opinions:
 *
 *   it has a SUBJECT. A letter has no subject line; an email cannot be sent
 *   without one, and it is the part most worth a council's attention.
 *
 *   it has a SHORT FORM. The same event reaches a resident as an email, a text
 *   and a push notification at the same time. A phone lock screen cannot hold a
 *   letter, so one row has to carry both the long wording and the short.
 *
 *   it is composed of BLOCKS, not free HTML. A letter is a body a council owns
 *   outright. A notice has to render in Outlook, in dark mode, on a phone in
 *   daylight, and it is generated thousands of times a year without anybody
 *   looking at it. So a staff member fills in a heading and paragraphs and a
 *   details table, and the product lays it out. They never see markup.
 *
 * Forcing both shapes into one table would leave half its columns null for each
 * kind and one screen asking a records officer to ignore the fields that are not
 * theirs. This project shipped exactly that mistake one build ago: `empty_text`
 * served as both a form placeholder and a list cell, and a customer with no
 * email address would have rendered "name@example.com" in the EMAIL column of a
 * register. Migration 0258 split it.
 *
 * So: two tables, ONE SCREEN. Administration -> Templates holds the letters and
 * the messages side by side, which is what 0228 was actually protecting.
 *
 * ========================= THE PART THAT IS NOT OPTIONAL ======================
 *
 * A template is a FALLBACK, never a requirement. Every send site keeps the
 * wording it has today, and a template only replaces it where a council has
 * written one. A council that configures nothing must keep getting exactly the
 * emails it gets now, because the alternative is that an upgrade silently stops
 * a rates reminder going out.
 * ===========================================================================*/

/* ---------------------------------------------------------------------------
 * 1. THE EVENT CATALOGUE
 *
 * One row per thing that happens which a resident is told about. This is also
 * the first place in the product where the notification CATEGORY and TOPIC for
 * an event are data rather than a string literal at the call site: permits had
 * already had to borrow `service_requests` because no permits topic was seeded,
 * and nothing about that was visible to anybody.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS platform.message_event (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  /** The stable key the code addresses a template by, e.g.
   *  'service_request.finalised'. Named, not numbered, and never renamed: a
   *  council may rename the template all it likes and the send path still
   *  finds it. This is the lesson 0228 wrote down. */
  key           text UNIQUE NOT NULL,
  module_code   text NOT NULL,
  name          text NOT NULL,
  /** What actually causes it, in the words a staff member would use. Shown on
   *  the editor, because "service_request.status_changed" tells nobody when
   *  their resident will receive this. */
  description   text,
  /** Where it sits in the resident's own notification preferences. */
  category_code text NOT NULL DEFAULT 'service_updates',
  topic_code    text,
  /** Sample values for the preview, so a staff member sees a realistic notice
   *  rather than a page of {{placeholders}}. */
  sample        jsonb NOT NULL DEFAULT '{}'::jsonb,
  sort_order    integer NOT NULL DEFAULT 100,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_message_event_module ON platform.message_event(module_code, sort_order);

/* ---------------------------------------------------------------------------
 * 2. THE MERGE FIELD CATALOGUE
 *
 * Which fields an event offers, declared HERE rather than in code.
 *
 * The existing document templates get this wrong in a way worth not repeating:
 * the field list the screen offers is a hardcoded array in DocumentTemplates.tsx
 * and the values are produced by a hardcoded function in documents.service.ts.
 * Two lists, maintained separately, free to drift, and when they do the screen
 * offers a field that resolves to nothing.
 *
 * A NULL event_key means the field is available on every event: councilName,
 * today, customerName and so on.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS platform.message_field (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key   text REFERENCES platform.message_event(key) ON DELETE CASCADE,
  field       text NOT NULL,
  label       text NOT NULL,
  /** What it looks like, for the picker and the preview. */
  example     text,
  sort_order  integer NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_message_field_event
  ON platform.message_field(event_key, field) WHERE event_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_message_field_global
  ON platform.message_field(field) WHERE event_key IS NULL;

/* ---------------------------------------------------------------------------
 * 3. THE TEMPLATES
 *
 * `blocks` is an ordered array of small objects, each one a thing a staff
 * member filled in:
 *
 *   {"type":"paragraph","text":"Hi {{customerName}}, we have your report."}
 *   {"type":"heading","text":"What happens next"}
 *   {"type":"list","items":["We inspect within 24 hours","..."]}
 *   {"type":"details","rows":[{"label":"Reference","value":"{{reference}}"}]}
 *   {"type":"note","text":"Please do not reply to this message."}
 *
 * Stored as jsonb rather than HTML on purpose. HTML in a column is HTML somebody
 * eventually pastes a <script> into, or a mail-client-breaking <div> into, and
 * it cannot be re-laid-out when the house style changes. Blocks render THROUGH
 * common/email-template.ts, which is already the one audited, brand-aware,
 * Outlook-safe wrapper every module shares.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS platform.message_template (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key   text NOT NULL REFERENCES platform.message_event(key) ON DELETE CASCADE,
  name        text NOT NULL,
  /** The email subject. Merge fields allowed. */
  subject     text NOT NULL,
  /** The email body. */
  blocks      jsonb NOT NULL DEFAULT '[]'::jsonb,
  /** One line for a text message and a phone lock screen. Merge fields allowed.
   *  Left empty, the notice's own title and body are used, which is what
   *  happens today. */
  short_text  text,
  is_active   boolean NOT NULL DEFAULT true,
  notes       text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
/* One ACTIVE template per event, for the reason 0228 gives: two active wordings
 * is a coin toss over which one went out, discovered years later by somebody
 * holding two emails. Partial, so a superseded wording stays in the library,
 * switched off, because a notice sent in 2027 was generated from it. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_message_template_active
  ON platform.message_template(event_key) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_message_template_event ON platform.message_template(event_key);

/* ---------------------------------------------------------------------------
 * 4. THE NOTICE REMEMBERS WHAT IT WAS ABOUT
 *
 * The fan-out writes a notification_message and the channels are delivered
 * later, by the job queue. So the email worker needs to know which event this
 * was and what to merge into the wording, and it needs it at SEND time rather
 * than compose time.
 *
 * merge is the values, captured when the thing happened. Captured rather than
 * looked up again on purpose: a status that has since changed again must not
 * rewrite the email that told somebody about the earlier one, which is the same
 * rule a run of a process keeps by pointing at its own version.
 * ------------------------------------------------------------------------- */
ALTER TABLE property.notification_message
  ADD COLUMN IF NOT EXISTS event_key text,
  ADD COLUMN IF NOT EXISTS merge jsonb NOT NULL DEFAULT '{}'::jsonb,
  /** Small text attachments that belong to the notice itself rather than to its
   *  wording - today exactly one thing, the .ics calendar invite on a confirmed
   *  appointment.
   *
   *  It is here because of what it replaced. Appointments confirmed an
   *  appointment by sending the resident TWO emails: one composed in the
   *  appointments service and sent directly, carrying the invite, and one
   *  through this fan-out seconds later. The direct one never asked whether the
   *  resident wanted appointment notifications, because it was the one send site
   *  that did not go through the consent check. Deleting it would have taken the
   *  calendar invite with it, which is the useful part, so the invite travels
   *  with the notice instead and the direct send is gone.
   *
   *  Deliberately NOT a general attachment pipeline: a document a resident is
   *  meant to keep belongs on the record, where it is retained and disposed of
   *  under the council's own schedule, not inlined in a queue row. */
  ADD COLUMN IF NOT EXISTS attachments jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX IF NOT EXISTS idx_notification_message_event
  ON property.notification_message(event_key) WHERE event_key IS NOT NULL;

/* ---------------------------------------------------------------------------
 * 5. TIMESTAMPS AND AUDIT
 *
 * The template table is audited for the same reason document_template is: the
 * question asked about a notice years later is "what did it say then, and who
 * changed it".
 * ------------------------------------------------------------------------- */
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['message_event', 'message_template']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_' || t || '_ts') THEN
      EXECUTE format(
        'CREATE TRIGGER trg_%s_ts BEFORE INSERT OR UPDATE ON platform.%I '
        || 'FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t, t);
    END IF;
  END LOOP;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_audit_message_template') THEN
    EXECUTE 'CREATE TRIGGER trg_audit_message_template AFTER INSERT OR UPDATE OR DELETE '
         || 'ON platform.message_template FOR EACH ROW EXECUTE FUNCTION audit.log_change()';
  END IF;
END $$;
