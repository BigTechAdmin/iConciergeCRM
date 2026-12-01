/* ---------------------------------------------------------------------------
 * ONE VENUE EVENT SPOKE ITS OWN DIALECT.
 *
 * `venue_booking.lodged` arrived in 0118 offering `venue`, `startAt` and
 * `endAt`. Its six siblings, seeded in 0116, offer `venueName`, `startsAt` and
 * `endsAt` - and all seven are filled in by the same function, which supplies
 * the sibling spelling.
 *
 * So the one event a council writes FIRST, because it is the confirmation the
 * hirer gets when they book, offered three fields under names nothing else uses.
 * A council that wrote that wording and then copied it onto the approval, the
 * cancellation or the payment receipt would have got blanks in the copy, with
 * nothing on the screen to explain why: both spellings look equally reasonable,
 * and the field picker would have shown each of them on its own event. One event
 * with a private vocabulary is worse than an event with no fields at all,
 * because the first one looks like it is working.
 *
 * `module_code` is corrected in the same pass for the same reason: it said
 * 'venue_bookings' where every sibling says 'venue', so the register grouped it
 * under a module that does not exist.
 *
 * A NEW FILE rather than an edit to 0118, because a seed is recorded as applied
 * and is never read again. A council already on the previous build has 0118
 * behind it; only a file it has not seen will reach it.
 * ------------------------------------------------------------------------- */

UPDATE platform.message_event
   SET module_code = 'venue',
       sample = '{"reference":"VH0005","venueName":"Elizabeth Hills Community Hall","eventName":"Playgroup","startsAt":"9 November 2026, 9.00am","endsAt":"9 November 2026, 11.00am","status":"Requested"}'::jsonb
 WHERE key = 'venue_booking.lodged';

/* The three fields under their old names are removed rather than left beside the
 * new ones. Left in place they would still be offered by the picker, still merge
 * to nothing, and be indistinguishable from the ones that work. */
DELETE FROM platform.message_field
 WHERE event_key = 'venue_booking.lodged'
   AND field IN ('venue', 'startAt', 'endAt');

/* The same whole-table derivation 0116 and 0118 run, for the same reason: it is
 * idempotent, and scoping it to the one key I just changed is how the next
 * change made another way silently stops being covered. */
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

/* And the assertion the whole file exists for: every event inside one topic
 * offers the same name for the same thing. A council reads these as a family and
 * copies wording between them, so a field that means "which venue" has to be
 * spelled one way across all of them. This fails the install rather than the
 * test suite, because a seed that half-applied is worse than one that refused. */
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(DISTINCT e.key, ', ') INTO bad
    FROM platform.message_event e
   WHERE e.key LIKE 'venue_booking.%'
     AND NOT (e.sample ? 'venueName');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'venue events that do not offer venueName, so wording cannot be copied between them: %', bad;
  END IF;
END $$;
