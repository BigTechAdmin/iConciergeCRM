/* ---------------------------------------------------------------------------
 * WHICH FIELDS ARE NOT ALWAYS SUPPLIED, AND WHEN THEY ARE NOT.
 *
 * Migration 0264 adds the columns. This says which fields they apply to, and it
 * is a DECLARATION rather than something derived: whether a value is always
 * present is a fact about the code that sends the event, and no query can read it
 * off the schema. `messagingtest.js` asserts this list against the call sites, so
 * a field that starts coming out blank fails the build until somebody marks it.
 *
 * Every sentence below is written for the person composing the wording, in the
 * second person, because it is displayed to them beside the field.
 * ------------------------------------------------------------------------- */

UPDATE platform.message_field SET always_present = false, blank_when = v.why
  FROM (VALUES
    ('rates.hardship_decided', 'decisionReason',
     'Blank unless the officer typed a reason for the decision. Refusals often arrive without one, so write a sentence that still reads if it is empty.'),
    ('rates.hardship_decided', 'conditions',
     'Blank unless the officer attached conditions, which most approvals do not.'),
    ('rates.hardship_decided', 'amount',
     'Blank when no money is being remitted, which is every deferral, extension and refusal.'),

    ('rates.arrangement_activated', 'amount',
     'Blank on an arrangement set up against a total rather than a per-payment figure.'),
    ('rates.arrangement_activated', 'frequency',
     'Blank on an arrangement with no fixed schedule.'),
    ('rates.arrangement_activated', 'nextDueDate',
     'Blank until a first payment date is set on the arrangement.'),

    ('rates.payment_receipted', 'balanceAfter',
     'Deliberately withheld when the person who paid is not the ratepayer of record, so that paying somebody else''s rates never discloses what they owe. Leave the receipt readable without it.'),

    ('property_claim.reviewed', 'note',
     'Blank unless staff wrote a note when they reviewed the claim, which an approval usually does not.'),

    ('ar.invoice_sent', 'message',
     'The officer''s own covering note, typed when they send it. Blank on a bulk run.'),
    ('ar.statement_sent', 'message',
     'The officer''s own covering note, typed when they send it. Blank on a bulk run.'),
    ('certificate.sent', 'message',
     'The officer''s own covering note, typed when they send it. Often blank.'),
    ('document.sent', 'message',
     'The officer''s own covering note, typed when they send it. Often blank.'),

    ('service_request.comment_added', 'officerName',
     'Blank when the staff member who wrote the comment has no display name on their account.')
  ) AS v(event_key, field, why)
 WHERE platform.message_field.event_key = v.event_key
   AND platform.message_field.field = v.field;

/* And the assertion the file exists for. Every pair above has to hit a row: a
 * declaration about a field that does not exist is a declaration nobody will ever
 * see, and it is exactly what a renamed field leaves behind. This fails the
 * install rather than the test suite, because a half-applied seed is worse than
 * one that refused. */
DO $$
DECLARE missing text;
BEGIN
  SELECT string_agg(v.event_key || '.' || v.field, ', ') INTO missing
    FROM (VALUES
      ('rates.hardship_decided', 'decisionReason'), ('rates.hardship_decided', 'conditions'),
      ('rates.hardship_decided', 'amount'),
      ('rates.arrangement_activated', 'amount'), ('rates.arrangement_activated', 'frequency'),
      ('rates.arrangement_activated', 'nextDueDate'),
      ('rates.payment_receipted', 'balanceAfter'),
      ('property_claim.reviewed', 'note'),
      ('ar.invoice_sent', 'message'), ('ar.statement_sent', 'message'),
      ('certificate.sent', 'message'), ('document.sent', 'message'),
      ('service_request.comment_added', 'officerName')
    ) AS v(event_key, field)
   WHERE NOT EXISTS (
     SELECT 1 FROM platform.message_field f
      WHERE f.event_key = v.event_key AND f.field = v.field);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'fields declared as not always supplied that do not exist on their event: %', missing;
  END IF;
END $$;
