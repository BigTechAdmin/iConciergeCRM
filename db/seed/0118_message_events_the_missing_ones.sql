/* =============================================================================
 * THE NOTICES THAT WERE BEING SENT AND COULD NOT BE EDITED.
 *
 * Idempotent, reference data, no demonstration fence - the same as 0116, which
 * this extends.
 *
 * ===================== WHY THIS IS NOT PART OF 0116 ==========================
 *
 * A seed is recorded as applied by FILENAME and is never read again, so adding
 * these to 0116 would give them to a fresh install and to nobody else. Every
 * council already running LGERP would keep a catalogue two thirds the length of
 * the screen that claims to list every notice they send. 0108, 0109, 0111 and
 * 0114 extend earlier catalogues the same way and for the same reason.
 *
 * ======================== WHAT WAS ACTUALLY WRONG =============================
 *
 * 0116 said, correctly, that the catalogue grows when the wiring grows and not
 * before. What it did not say is that the wiring was already ahead of it.
 * Thirteen emails were reaching residents with their subject and their wording
 * written into the code - a rates receipt, a hardship decision, an overdue
 * account demand - where no council could change a word. The screen called
 * itself "every notice your council sends a resident" while listing twenty of
 * thirty-three.
 *
 * Every entry below is a real send site, named in the comment beside it. The
 * rule is unchanged and is why this list is exactly this long.
 *
 * One of them is different from the other twelve and is the reason this was
 * noticed at all: `service_request.comment_added` had no send site. A public
 * comment was written to the request, shown to the resident in the app, and
 * they were never told it was there. That one is a missing NOTIFICATION, and
 * the send path is added in the same delivery as this seed.
 * ===========================================================================*/

INSERT INTO platform.message_event (key, module_code, name, description, category_code, topic_code, sort_order, sample) VALUES
  /* servicerequests/sr.service.ts - addComment.
     The one on this list that was not merely uncatalogued: a public comment was
     written to the request, shown in the app, and the resident was told
     NOTHING. They found out by opening the app, or they did not. */
  ('service_request.comment_added', 'service_requests', 'Comment added to a service request',
   'An officer adds a public comment to a resident''s request. Until now the comment appeared in the app and the resident was never told it was there.',
   'service_updates', 'service_requests', 25,
   '{"reference":"SR-004218","typeName":"Pothole","status":"Under investigation","comment":"The crew inspected this morning and the repair is booked for Thursday.","officerName":"Nadia Haddad","location":"9 Poplar Avenue, Elizabeth Hills"}'),

  /* venue/venue.service.ts - notifyBookingCreated. */
  ('venue_booking.lodged', 'venue_bookings', 'Venue booking lodged',
   'A hirer books or requests a council venue. This is the confirmation that the council has it.',
   'service_updates', 'venue_bookings', 95,
   '{"reference":"VH0005","venue":"Elizabeth Hills Community Hall","eventName":"Playgroup","startAt":"9 November 2026, 9.00am","endAt":"9 November 2026, 11.00am","status":"Requested"}'),

  /* rates/rates.service.ts - the four money ones. `rates` is a seeded topic, so
     a ratepayer can switch these off without switching off service updates. */
  ('rates.payment_receipted', 'rates', 'Rates payment receipted',
   'A rates payment is receipted, at the counter or in the app. This is the receipt.',
   'service_updates', 'rates', 210,
   '{"receiptNumber":"RC-010482","assessmentNumber":"A-10045","amount":"$412.60","balanceAfter":"$1,237.80"}'),

  ('rates.arrangement_activated', 'rates', 'Payment arrangement started',
   'A rates officer verifies a direct debit or a payment arrangement, so it begins.',
   'service_updates', 'rates', 220,
   '{"arrangement":"Direct debit","assessmentNumber":"A-10045","amount":"$103.15","frequency":"Fortnightly","nextDueDate":"12 October 2026"}'),

  ('rates.arrangement_cancelled', 'rates', 'Payment arrangement cancelled',
   'A direct debit or payment arrangement is cancelled, by the ratepayer or by the council.',
   'service_updates', 'rates', 230,
   '{"arrangement":"Direct debit","assessmentNumber":"A-10045"}'),

  /* A decision on hardship is the most carefully read email a rates office
     sends, and its wording was in the code. */
  ('rates.hardship_decided', 'rates', 'Hardship application decided',
   'A rates hardship application is approved or declined.',
   'service_updates', 'rates', 240,
   '{"status":"Approved","amount":"$1,240.00","decisionReason":"Approved on the evidence of income provided.","conditions":"Fortnightly payments of $95 until June 2027."}'),

  /* customers/customers.service.ts - reviewClaim. */
  ('property_claim.reviewed', 'properties', 'Property claim approved or rejected',
   'Staff verify or reject a resident''s request to have a property linked to their app account.',
   'service_updates', 'rates', 250,
   '{"status":"Approved","address":"9 Poplar Avenue, Elizabeth Hills","note":"Verified against the rates record."}'),

  /* ar/ar.service.ts - the three debtor ones. No topic: a debtor being sent
     their own invoice is not a subscription they opted into, and filing it
     under a switchable topic would let somebody turn off the demand for money
     they owe. */
  ('ar.invoice_sent', 'ar', 'Invoice sent to a debtor',
   'An officer emails a debtor their tax invoice.',
   'service_updates', NULL, 260,
   '{"invoiceNumber":"INV-002311","debtorNumber":"D-00418","message":"Please find your invoice attached."}'),

  ('ar.statement_sent', 'ar', 'Statement of account sent',
   'An officer emails a debtor their statement of account.',
   'service_updates', NULL, 270,
   '{"debtorNumber":"D-00418","message":"Your statement for September is attached."}'),

  ('ar.dunning_notice', 'ar', 'Overdue account notice',
   'The dunning run emails a demand for an overdue account. The wording of these matters more than any other on this list, because it is the council asking for money.',
   'service_updates', NULL, 280,
   '{"stage":"Second notice","debtorNumber":"D-00418","overdue":"$1,842.50","oldestDays":"63","runDate":"1 October 2026"}'),

  /* certificates/certificates.service.ts and documents/documents.service.ts. */
  ('certificate.sent', 'certificates', 'Certificate sent',
   'An officer emails an issued certificate to the applicant or their conveyancer.',
   'service_updates', NULL, 290,
   '{"certificateType":"Planning certificate (s10.7)","certificateNumber":"PC-004418","message":"Your certificate is attached."}'),

  ('document.sent', 'documents', 'Document sent',
   'An officer emails a generated document to a resident or their representative.',
   'service_updates', NULL, 300,
   '{"documentTitle":"Notice of determination","message":"Please find the notice attached."}')
ON CONFLICT (key) DO UPDATE
   SET module_code   = EXCLUDED.module_code,
       name          = EXCLUDED.name,
       description   = EXCLUDED.description,
       category_code = EXCLUDED.category_code,
       topic_code    = EXCLUDED.topic_code,
       sample        = EXCLUDED.sample,
       sort_order    = EXCLUDED.sort_order;

/* The same guard 0116 carries, re-run over the whole table: a topic a resident
 * cannot see and switch off files the notice outside any preference. */
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(DISTINCT e.topic_code, ', ') INTO bad
    FROM platform.message_event e
   WHERE e.topic_code IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM property.notification_topic t WHERE t.code = e.topic_code);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'message_event names notification topics that are not seeded: %', bad;
  END IF;
END $$;

/* ---------------------------------------------------------------------------
 * THE FIELDS EACH OF THESE OFFERS
 *
 * The same derivation 0116 does, run again over the whole table. It has to be
 * repeated here for the same reason the events are: 0116 is recorded as applied
 * and is never read again, so on an existing council its lateral join over
 * `sample` would never see these thirteen rows and the field picker would offer
 * nothing for any of them.
 *
 * Whole-table rather than only the new keys, deliberately: it is idempotent,
 * it is a handful of rows, and a derivation scoped to "the ones I just added"
 * is a derivation that silently stops covering anything added another way.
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
