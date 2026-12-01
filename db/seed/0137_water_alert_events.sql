-- =============================================================================
-- 0137_water_alert_events.sql
--
-- THE THREE THINGS WATER BILLING CAN TELL A HOUSEHOLD ABOUT ITS OWN WATER USE.
--
-- ========================= WHY THIS FILE EXISTS ==============================
--
-- Migration 0300 adds water billing, and with it the first alerts in this
-- product that are raised from a MEASUREMENT rather than from a date: a reading
-- over the allocation, a reading well above the account's own history, and
-- continuous flow that looks like a leak (requirement F499). The sweep is
-- apps/api/src/water/water.service.ts (raiseAlertsForReading), the register of
-- what was raised is property.water_alert, and a notice cannot be sent without
-- an event in this catalogue, because that is what lets the council write its
-- own wording.
--
-- A NEW FILE rather than an edit to 0116, 0118, 0119, 0122, 0134 or 0136,
-- because a seed already recorded as applied is never read again (see "SEED
-- PROFILES" in db/run.js): editing an applied seed fixes a fresh install and
-- leaves every existing one exactly as wrong as it was.
--
-- ===================== WHY THEY ARRIVE SWITCHED OFF =========================
--
-- They do, and not in this file: `property.water_settings.alerts_enabled`
-- defaults to false, and `raiseAlertsForReading` reads it before anything else.
-- The reason is the one the due-date reminders settled on in 0136 and the
-- community reminders before them: installing a release must never start
-- sending mail to residents. A council switches alerts on in Water Billing
-- once its high-use factor and its leak threshold are the council's own figures
-- rather than the defaults, because the first alert a household ever receives
-- should not be an argument about the threshold.
--
-- ===================== WHY THERE IS NO SHIPPED WORDING ======================
--
-- No `message_template` row, on the same terms as every other event in this
-- catalogue: the words a council sends its residents are the council's, and
-- `MessageTemplateService.render` returns null when there is no active
-- template, which is the documented fallback contract. The service's own
-- sentence goes out instead, and it is written to be sent as it stands: it says
-- the period, the kilolitres, what the figure is being compared with, and what
-- the household should do about it.
--
-- ================ WHY A LEAK ALERT IS WORDED THE WAY IT IS ==================
--
-- Because the commonest cause is on the resident's side of the meter and is
-- theirs to repair, and the second commonest is a meter the council should
-- check. A notice that only reports a number reads as the start of a bill
-- dispute. The shipped sentences name the likely cause, say whose repair it
-- usually is, and invite the household to ask for help finding it — which is
-- also the cheapest thing for the council, because water through a leaking
-- service is water it has already treated and pumped.
--
-- `category_code` is `service_updates` for all three, which is the category a
-- resident's existing preferences already cover: an alert is about something
-- the resident already has with the council and it is not marketing. None of
-- them is in ALWAYS_DELIVERED. A household that has switched service updates
-- off has decided not to be told, and this is exactly the kind of message that
-- decision is about — the demands for money are the dunning notices, which are
-- a different event and are already on that list.
-- =============================================================================

INSERT INTO platform.message_event (key, module_code, name, description, category_code, topic_code, sort_order, sample) VALUES

  /* water/water.service.ts — raised when a reading's consumption exceeds the
     account's share of the year's allocation, pro-rated to the days the reading
     covers. Never raised on a bulk scheme, which has no allocation at all. */
  ('water.over_allocation', 'water', 'Water use is over the allocation',
   'Sent to the account holder when a meter reading shows the property has used more water than the allocation included in its access charge for that period, so the excess will be charged on the next bill. Sent once for each reading: a corrected reading is a new figure and is alerted on again.',
   'service_updates', NULL, 330,
   '{"accountNumber":"W100042","consumption":"96 kL","periodDays":"91","threshold":"62.5 kL"}'),

  /* water/water.service.ts — raised when daily use is more than the council's
     factor times this account's OWN average daily use. Its own history, not the
     council average: a large household in a dry month is not an exception. */
  ('water.high_consumption', 'water', 'Water use is much higher than usual',
   'Sent to the account holder when a reading shows daily water use well above what this property has used before, by the factor the council sets in Water Billing. It is compared with the property''s own history rather than with a council average, so a household that always uses a lot is not told it is unusual every quarter.',
   'service_updates', NULL, 331,
   '{"accountNumber":"W100042","consumption":"310 kL","periodDays":"90","threshold":"148 kL"}'),

  /* water/water.service.ts — continuous flow at or above the council's
     suspicious rate, every day of a period of at least a week. */
  ('water.possible_leak', 'water', 'The meter suggests a leak',
   'Sent to the account holder when the meter has recorded water flowing continuously for the whole of a reading period at a rate the council treats as suspicious. That pattern usually means a leak rather than use, and the longer it runs the larger the bill, so this is the one water notice worth sending quickly.',
   'service_updates', NULL, 332,
   '{"accountNumber":"W100042","consumption":"184 kL","periodDays":"92","threshold":"1 kL"}')

ON CONFLICT (key) DO NOTHING;

/* ---------------------------------------------------------------------------
 * THE FIELDS THE WORDING MAY MERGE.
 *
 * The same derivation 0116, 0118, 0122, 0134 and 0136 each repeat, and for the
 * reason 0134 gives: those files are recorded as applied and are never read
 * again, so on an existing council their lateral join over `sample` would never
 * see these rows and the field picker would offer nothing for them.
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
 * AND WHAT "THRESHOLD" IS CALLED, WHICH IS NOT THE SAME THING ON ALL THREE.
 *
 * The field name is shared because the code computes one comparison figure, and
 * what that figure IS differs: an allocation on the first, this property's own
 * usual use on the second, a flow rate on the third. A field picker that
 * offered "Threshold" three times would invite one sentence written for all
 * three, and it would be wrong on two of them — "you have gone over your limit"
 * is true of an allocation and false of an average, where nothing is capped.
 *
 * `blank_when` is deliberately NOT used for this. That column answers a
 * different question (when does this field come out empty, and these never do),
 * and borrowing it to carry a definition would put a sentence about meaning
 * where the next reader expects a sentence about absence.
 * ------------------------------------------------------------------------- */
UPDATE platform.message_field SET label = v.label
  FROM (VALUES
    ('water.over_allocation', 'threshold', 'Allocation for this period'),
    ('water.high_consumption', 'threshold', 'This property''s usual use'),
    ('water.possible_leak',   'threshold', 'Continuous-flow rate watched for'),
    ('water.over_allocation', 'periodDays', 'Days the reading covers'),
    ('water.high_consumption', 'periodDays', 'Days the reading covers'),
    ('water.possible_leak',   'periodDays', 'Days the flow continued')
  ) AS v(event_key, field, label)
 WHERE platform.message_field.event_key = v.event_key
   AND platform.message_field.field = v.field;
