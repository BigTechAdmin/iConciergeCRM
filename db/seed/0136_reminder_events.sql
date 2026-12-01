-- =============================================================================
-- 0136_reminder_events.sql
--
-- THE THREE THINGS THE COUNCIL CAN NOW TELL A RESIDENT **BEFORE** A DATE.
--
-- ========================= WHY THIS FILE EXISTS ==============================
--
-- Until this delivery nothing in this product fired before a date. Nineteen
-- places compute "due" or "overdue" and all of them only display it, so the
-- product's answer to "tell me before this falls due" was: open the screen and
-- look. Migration 0299 adds the watch list and the register of what was sent;
-- apps/api/src/reminders/due-reminders.service.ts is the sweep. These are the
-- three resident-facing ones, and a reminder cannot be sent without an event in
-- this catalogue, because that is what lets the council write its own wording.
--
-- Every one of them ships DISABLED (property.due_watch.is_enabled defaults to
-- false). An event in the catalogue is the council's ABILITY to send it, not a
-- decision to; the decision is a tick in Administration → Reminders.
--
-- A NEW FILE rather than an edit to 0116, 0118, 0119, 0122 or 0134, because a
-- seed already recorded as applied is never read again (see "SEED PROFILES" in
-- db/run.js): editing an applied seed fixes a fresh install and leaves every
-- existing one exactly as wrong as it was.
--
-- ===================== WHY THERE IS NO SHIPPED WORDING =======================
--
-- No `message_template` row, on the same terms as every other event in this
-- catalogue: the words a council sends its residents are the council's, and
-- `MessageTemplateService.render` returns null when there is no active template,
-- which is the documented fallback contract — the service's own plain sentence
-- goes out instead, and it says the reference, the date and the amount. A
-- council that writes wording replaces that sentence and nothing else changes.
--
-- The plain sentences, for whoever is deciding whether to write their own:
--
--   permit.expiring       "Your <type> <number> expires on <date>. If you still
--                          need it, contact the council to renew it before that
--                          date."
--   ar.invoice_due        "Invoice <number> is due on <date>, and <amount> is
--                          outstanding. This is a reminder only — if you have
--                          already paid, thank you and you can ignore it."
--   rates.instalment_due  "<Instalment n> on assessment <number> is due on
--                          <date>, and the amount is <amount>. Paying by the due
--                          date avoids interest."
--
-- ==================== WHY THESE THREE AND NOT THE OTHERS ====================
--
-- They are the three dates in this product where the RESIDENT is the person who
-- has to act, and where the council not telling them has a cost the resident
-- pays: a permit that lapses, an invoice that goes to recovery, an instalment
-- that attracts interest. The other six watches the sweep carries — a contract
-- ending, a tender closing, asset work, a WHS action, an action from a Council
-- resolution — are the council's own work, and they go to an officer's email
-- address rather than into a resident's app, so they need no catalogue entry and
-- have none.
--
-- `category_code` is `service_updates` for all three, which is the category a
-- resident's existing preferences already cover. A reminder is a service update:
-- it is about something the resident already has with the council, and it is not
-- marketing. None of them is in ALWAYS_DELIVERED — a resident who has switched
-- service updates off has decided not to be reminded, and a reminder is exactly
-- the kind of message that decision is about. The demands for money that ignore
-- the preference are the DUNNING notices, which are a different event and are
-- already on that list with the reasoning beside them.
-- =============================================================================

INSERT INTO platform.message_event (key, module_code, name, description, category_code, topic_code, sort_order, sample) VALUES

  /* reminders/due-reminders.service.ts — the permit.expiring watch. Sent once per
     permit per expiry date per lead time, on the lead time the council sets
     (default 21 days). The register of what was sent is property.due_reminder. */
  ('permit.expiring', 'permits', 'A permit is about to expire',
   'Sent to the permit holder a set number of days before their permit expires, so they can renew it rather than finding out by being asked to produce it. Sent once for each expiry date: extending a permit is a new date and is reminded about again.',
   'service_updates', NULL, 320,
   '{"reference":"PRM000142","detail":"Footpath Dining Permit","dueDate":"30 November 2026","amount":"","daysAhead":"21"}'),

  /* reminders/due-reminders.service.ts — the ar.invoice_due watch (default 7
     days). A reminder before the date is the cheapest debt recovery there is;
     the dunning notices are what happens after it. */
  ('ar.invoice_due', 'ar', 'A sundry invoice is about to fall due',
   'Sent to the debtor a set number of days before a sundry invoice falls due, while it is still current. Nothing is sent once it is overdue: the dunning run is what handles that, and the two must not both be telling the same person about the same invoice.',
   'service_updates', NULL, 321,
   '{"reference":"INV000318","detail":"Ground hire and lighting, winter season","dueDate":"1 December 2026","amount":"$1,760.00","daysAhead":"7"}'),

  /* reminders/due-reminders.service.ts — the rates.instalment_due watch (default
     10 days). Today the first thing a ratepayer hears about an instalment date is
     a notice that interest has been charged. */
  ('rates.instalment_due', 'rates', 'A rates instalment is about to fall due',
   'Sent to the ratepayer of record a set number of days before a rates instalment falls due. It goes to the ratepayer the assessment names, which is the same person the rate notice goes to, and it is sent whether or not that person is the one who has been paying.',
   'service_updates', NULL, 322,
   '{"reference":"10000247","detail":"Instalment 2","dueDate":"30 November 2026","amount":"$571.00","daysAhead":"10"}')

ON CONFLICT (key) DO NOTHING;

/* ---------------------------------------------------------------------------
 * THE FIELDS THE WORDING MAY MERGE.
 *
 * The same derivation 0116, 0118, 0122 and 0134 each repeat, and for the reason
 * 0134 gives: those files are recorded as applied and are never read again, so
 * on an existing council their lateral join over `sample` would never see these
 * rows and the field picker would offer nothing for them.
 * ------------------------------------------------------------------------- */
INSERT INTO platform.message_field (event_key, field, label, example, sort_order)
SELECT e.key,
       f.key,
       initcap(regexp_replace(regexp_replace(f.key, '([a-z])([A-Z])', '\1 \2', 'g'), '_', ' ', 'g')),
       f.value #>> '{}',
       100 + (row_number() OVER (PARTITION BY e.key ORDER BY f.key))::int
  FROM platform.message_event e
  CROSS JOIN LATERAL jsonb_each(e.sample) AS f(key, value)
ON CONFLICT (event_key, field) WHERE event_key IS NOT NULL DO UPDATE
   SET example = EXCLUDED.example;

/* ---------------------------------------------------------------------------
 * AND THE ONE FIELD THAT IS NOT ALWAYS THERE.
 *
 * Declared rather than derived, exactly as 0120 declares the others: whether a
 * value is always supplied is a fact about the code that sends the event, and no
 * query can read it off the schema. db/messagingtest.js asserts this list against
 * the call sites, so a field that starts coming out blank fails the build until
 * somebody marks it.
 *
 * Written in the second person, because it is shown to the person composing the
 * wording, beside the field.
 * ------------------------------------------------------------------------- */
UPDATE platform.message_field SET always_present = false, blank_when = v.why
  FROM (VALUES
    ('permit.expiring', 'amount',
     'Always blank on this one. A permit has a fee, which was paid when it was issued, and nothing is owed on the expiry — so do not write a sentence that reads as a bill.'),
    ('ar.invoice_due', 'amount',
     'The outstanding balance. Blank only if the invoice is settled between the sweep finding it and the notice going out, which is rare and is worth writing around.'),
    ('rates.instalment_due', 'amount',
     'The instalment amount. Blank where the instalment carries no figure, which happens on an assessment whose levy has been reversed but whose instalments have not been rebuilt.')
  ) AS v(event_key, field, why)
 WHERE platform.message_field.event_key = v.event_key
   AND platform.message_field.field = v.field;
