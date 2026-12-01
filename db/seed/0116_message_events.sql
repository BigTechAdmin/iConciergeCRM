/* =============================================================================
 * The events a resident is told about, and the fields each one offers.
 *
 * Idempotent, reference data. No demonstration fence: a real council needs this
 * catalogue on day one, because it is the list of things it can write its own
 * wording for.
 *
 * ========================= WHY THIS LIST AND NOT A LONGER ONE =================
 *
 * Every event here is WIRED. The send path passes its key and its merge values,
 * so a council that writes a template for it gets that template, and a council
 * that writes nothing gets exactly the wording it gets today.
 *
 * An event in this catalogue that nothing passes would be worse than a missing
 * one: a staff member would write the wording, save it, preview it, and never
 * find out that no resident will ever see it. So the catalogue grows when the
 * wiring does and not before.
 * ===========================================================================*/

/* ---------------------------------------------------------------------------
 * 1. THE EVENTS
 * ------------------------------------------------------------------------- */
INSERT INTO platform.message_event (key, module_code, name, description, category_code, topic_code, sort_order, sample) VALUES

  ('service_request.raised', 'service_requests', 'Service request received',
   'A resident lodges a request, through the app or at the counter. This is the acknowledgement that the council has it.',
   'service_updates', 'service_requests', 10,
   '{"reference":"SR-004218","typeName":"Pothole","status":"Received","location":"9 Poplar Avenue, Elizabeth Hills","dueDate":"7 October 2026"}'),

  ('service_request.status_changed', 'service_requests', 'Service request status changed',
   'The request moves to a new status, for example from Received to Under investigation.',
   'service_updates', 'service_requests', 20,
   '{"reference":"SR-004218","typeName":"Pothole","status":"Under investigation","previousStatus":"Received","officerNote":"A crew will inspect this week.","location":"9 Poplar Avenue, Elizabeth Hills"}'),

  ('service_request.finalised', 'service_requests', 'Service request finalised',
   'The request is closed. Sent once, at the end, and it is the message residents read most carefully.',
   'service_updates', 'service_requests', 30,
   '{"reference":"SR-004218","typeName":"Pothole","status":"Finalised","outcome":"The pothole was repaired on 28 September.","location":"9 Poplar Avenue, Elizabeth Hills"}'),

  ('waste_booking.lodged', 'waste_booking', 'Waste booking lodged',
   'A resident books a collection. Replaces the confirmation email that used to be written into the code.',
   'service_updates', 'waste_collections', 40,
   '{"reference":"WB-001042","typeName":"Bulky waste","collectionDate":"12 October 2026","address":"9 Poplar Avenue, Elizabeth Hills"}'),

  ('waste_booking.confirmed', 'waste_booking', 'Waste collection date confirmed',
   'The council sets or confirms the collection date.',
   'service_updates', 'waste_collections', 50,
   '{"reference":"WB-001042","typeName":"Bulky waste","collectionDate":"12 October 2026","address":"9 Poplar Avenue, Elizabeth Hills"}'),

  ('waste_booking.date_changed', 'waste_booking', 'Waste collection day changed',
   'The collection is moved to a different day.',
   'service_updates', 'waste_collections', 60,
   '{"reference":"WB-001042","typeName":"Bulky waste","collectionDate":"19 October 2026","previousDate":"12 October 2026"}'),

  ('waste_booking.collected', 'waste_booking', 'Waste collected',
   'The crew records the collection as done.',
   'service_updates', 'waste_collections', 70,
   '{"reference":"WB-001042","typeName":"Bulky waste","collectionDate":"12 October 2026"}'),

  ('waste_booking.cancelled', 'waste_booking', 'Waste booking cancelled',
   'The booking is cancelled, by the resident or by the council.',
   'service_updates', 'waste_collections', 80,
   '{"reference":"WB-001042","typeName":"Bulky waste","reason":"Cancelled at the resident''s request"}'),

  ('venue_booking.approved', 'venue', 'Venue booking approved', 'The council approves a hire request.',
   'service_updates', 'venue_bookings', 90,
   '{"reference":"VB-000318","venueName":"Poplar Park Hall","startsAt":"Saturday 17 October, 2:00pm","endsAt":"6:00pm"}'),

  ('venue_booking.declined', 'venue', 'Venue booking declined', 'The council declines a hire request.',
   'service_updates', 'venue_bookings', 100,
   '{"reference":"VB-000318","venueName":"Poplar Park Hall","reason":"The hall is closed for maintenance that weekend."}'),

  ('venue_booking.confirmed', 'venue', 'Venue booking confirmed', 'The hire is confirmed, usually once the fee is paid.',
   'service_updates', 'venue_bookings', 110,
   '{"reference":"VB-000318","venueName":"Poplar Park Hall","startsAt":"Saturday 17 October, 2:00pm"}'),

  ('venue_booking.cancelled', 'venue', 'Venue booking cancelled', 'The hire is cancelled.',
   'service_updates', 'venue_bookings', 120,
   '{"reference":"VB-000318","venueName":"Poplar Park Hall","reason":"Cancelled at the hirer''s request"}'),

  ('venue_booking.completed', 'venue', 'Venue hire completed', 'The hire is finished and closed off.',
   'service_updates', 'venue_bookings', 130,
   '{"reference":"VB-000318","venueName":"Poplar Park Hall"}'),

  ('venue_booking.payment_received', 'venue', 'Venue payment received', 'A payment against a hire is receipted.',
   'service_updates', 'venue_bookings', 140,
   '{"reference":"VB-000318","venueName":"Poplar Park Hall","amount":"$240.00","balance":"$0.00","receipt":"RCT-009114"}'),

  ('appointment.booked', 'appointments', 'Appointment booked', 'A resident books an appointment with the council.',
   'service_updates', 'appointments', 150,
   '{"reference":"AP-000917","serviceName":"Development advice","startsAt":"Tuesday 6 October, 10:30am","location":"Customer service centre"}'),

  ('appointment.changed', 'appointments', 'Appointment time changed', 'The appointment is moved.',
   'service_updates', 'appointments', 160,
   '{"reference":"AP-000917","serviceName":"Development advice","startsAt":"Wednesday 7 October, 2:00pm","previousStartsAt":"Tuesday 6 October, 10:30am"}'),

  ('appointment.confirmed', 'appointments', 'Appointment confirmed', 'The council confirms the appointment.',
   'service_updates', 'appointments', 170,
   '{"reference":"AP-000917","serviceName":"Development advice","startsAt":"Tuesday 6 October, 10:30am"}'),

  ('appointment.cancelled', 'appointments', 'Appointment cancelled', 'The appointment is cancelled.',
   'service_updates', 'appointments', 180,
   '{"reference":"AP-000917","serviceName":"Development advice","reason":"Cancelled at the resident''s request"}'),

  ('permit.status_changed', 'permits', 'Permit application updated',
   'A permit application moves through its lifecycle: lodged, under assessment, granted, refused.',
   'service_updates', 'service_requests', 190,
   '{"reference":"PM-000442","permitType":"Footpath dining","status":"Granted","outcome":"Granted for twelve months from 1 November 2026."}'),

  ('kb.article_sent', 'kb', 'Knowledge base article sent to a resident',
   'A staff member emails a help article to a resident, usually while answering their call.',
   'service_updates', NULL, 200,
   '{"articleTitle":"Putting out a bulky waste collection","officerName":"Nadia Haddad"}')

ON CONFLICT (key) DO UPDATE
   SET module_code   = EXCLUDED.module_code,
       name          = EXCLUDED.name,
       description   = EXCLUDED.description,
       category_code = EXCLUDED.category_code,
       topic_code    = EXCLUDED.topic_code,
       sample        = EXCLUDED.sample,
       sort_order    = EXCLUDED.sort_order;

/* Every topic named above has to be one the resident can actually see and
 * switch off in their notification preferences. A code that is not in the
 * seeded catalogue files the notice with no topic at all, outside any
 * preference - which is the defect permits already carries a comment about. So
 * the seed refuses to load rather than leave that to be found in production. */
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
 * 2. THE FIELDS EVERY EVENT OFFERS
 *
 * event_key NULL means "available everywhere". These are resolved by the
 * renderer for every event without the call site having to supply them.
 * ------------------------------------------------------------------------- */
INSERT INTO platform.message_field (event_key, field, label, example, sort_order) VALUES
  (NULL, 'councilName',  'Council name',       'Demo Regional Council', 10),
  (NULL, 'customerName', 'Who it is going to', 'Gloria Jean',           20),
  (NULL, 'today',        'Today''s date',      '23/09/2026',            30)
ON CONFLICT (field) WHERE event_key IS NULL DO UPDATE
   SET label = EXCLUDED.label, example = EXCLUDED.example, sort_order = EXCLUDED.sort_order;

/* There is deliberately NO portalUrl. A first draft of this list offered one,
 * and nothing in this product knows the address of the resident app: it is
 * served from whatever host the council runs Start-Resident-App.bat on. A
 * picker that offers a field nothing can fill is the exact defect the header of
 * migration 0259 criticises the document templates for, and writing it into the
 * seed would have shipped it deliberately. If a council ever configures that
 * address, the field is added here and resolved in the renderer, together. */

/* Nothing offers a field the renderer cannot fill. `councilName` and `today`
 * are produced by renderWith; `customerName` is supplied by notifyCustomer for
 * every notification and by the KB send for the one message that is not one. */
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(field, ', ') INTO bad
    FROM platform.message_field
   WHERE event_key IS NULL AND field NOT IN ('councilName', 'today', 'customerName');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'global merge fields with nothing to resolve them: %', bad;
  END IF;
END $$;

DELETE FROM platform.message_field
 WHERE event_key IS NULL AND field NOT IN ('councilName', 'today', 'customerName');

/* ---------------------------------------------------------------------------
 * 3. THE FIELDS EACH EVENT OFFERS
 *
 * Derived from the sample above, so the two cannot drift: a field in the sample
 * is a field the picker offers, and a field the picker offers is one the send
 * path supplies. The label is the key made readable, which a council can edit.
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
 * 4. WHO MAY WRITE THE COUNCIL'S WORDING
 *
 * A permission nobody can be granted is a feature nobody can use. The process
 * mapping module shipped one build ago with seven permissions and no entry in
 * the role editor, and the release gate caught it; this is the same class of
 * omission, so the grants are written here rather than left to be discovered.
 *
 * `messaging.send` is deliberately NOT included in any of these. A test goes to
 * a real mailbox through the council's real mail account, so it is a send, and
 * whoever may write the words is not automatically whoever may put the
 * council's name on an email to somebody. It is granted in the role editor.
 * ------------------------------------------------------------------------- */
UPDATE platform.app_role
   SET permissions = permissions || ARRAY['messaging.view','messaging.edit']
 WHERE code IN ('communications_officer','general_manager')
   AND NOT ('messaging.view' = ANY(permissions))
   AND NOT ('messaging.*' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));

/* Read-only for the officers who are asked what a notice says but do not write
 * it. Seeing the wording is how somebody answers "what does the email I was
 * sent mean" without ringing the communications team, and a privacy officer
 * asked what the council tells a resident should be able to read it rather
 * than be told. */
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'messaging.view')
 WHERE code IN ('governance_officer','privacy_officer','records_officer','records_manager')
   AND NOT ('messaging.view' = ANY(permissions))
   AND NOT ('messaging.*' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));
