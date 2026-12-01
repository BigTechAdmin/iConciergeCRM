/* ---------------------------------------------------------------------------
 * WHO DID WE TELL — ONE INDEX SO THE ANSWER CAN BE COUNTED RATHER THAN SAMPLED.
 *
 * WHAT WAS WRONG ON THE SCREEN. The staff deliveries drawer (Notifications ->
 * a sent notice -> Recipients) returned the first 1,000 rows of
 * property.notification_delivery for that message and then did everything else
 * in the browser: it split them by channel and printed, per channel, how many
 * were delivered, how many were queued, how many failed and how many residents
 * the council held no contact details for. Every one of those figures was
 * rows.filter(...).length over that page.
 *
 * A council-wide notice is ONE ROW PER RESIDENT PER CHANNEL. On a 45,000-customer
 * council a single "boil water" notice sent in the app and by email is 90,000
 * delivery rows, so the screen a council opens the moment a notice turns out to
 * have been wrong - the screen that answers "how many people did we actually text
 * this to?" - reported the composition of the first thousand rows as the
 * composition of the send. Eight hundred delivered and three failed, out of
 * ninety thousand. Wrong, and wrong in the direction that stops somebody picking
 * up the phone.
 *
 * The figures are now counted in the database, in one GROUP BY over the whole
 * send, and the list itself is paged with the filters and the free-text search
 * running in SQL. See NotificationsService.recipients / recipientsTally.
 *
 * ============================ WHY THIS INDEX ==============================
 *
 * The existing indexes on notification_delivery are the resident's inbox
 * (customer_id, created_at DESC), the unread badge, the queued-work index and the
 * uniqueness constraint (message_id, customer_id, channel). The last one leads on
 * message_id, so it can find one notice's deliveries - but the tally needs
 * `status` and `read_at` as well, and neither is in it, so every count had to
 * visit the heap. With 90,000 of 490,000 rows matching, the planner correctly gave
 * up on the index and read the whole table:
 *
 *   before  parallel sequential scan of notification_delivery, 34 ms
 *   after   index-only scan, 0 heap fetches,                    16 ms
 *
 * Measured with EXPLAIN (ANALYZE, BUFFERS) on the 40,000-property /
 * 45,000-customer / 250,000-service-request scale database, against a synthetic
 * council-wide send of 90,000 deliveries in a 490,000-row table.
 *
 * Half the time for a count taken once when the drawer opens is not on its own
 * worth an index, and this file would not exist for that alone. What earns it is
 * the shape rather than the ratio: the sequential scan grows with EVERY
 * notification the council has ever sent, while the index scan grows only with
 * the size of the notice being looked at. A council three years in has millions of
 * delivery rows and still opens one notice at a time. The same index also serves
 * the channel and status filters on the paged list, which are the two controls an
 * officer uses to find the residents a send actually failed for.
 *
 * `read_at` rides along in INCLUDE rather than in the key: it is only ever read
 * out, never searched on, and keeping it out of the key keeps the index the same
 * shape for the filters above.
 *
 * WHAT IT COSTS. One more index maintained on inserts into notification_delivery,
 * which happen in batches at send time and once per read receipt afterwards. The
 * table already carries four; this is the first that can answer a question about a
 * whole notice without touching the heap.
 * ------------------------------------------------------------------------- */

CREATE INDEX IF NOT EXISTS idx_notification_delivery_tally
  ON property.notification_delivery (message_id, channel, status)
  INCLUDE (read_at);

COMMENT ON INDEX property.idx_notification_delivery_tally IS
  'The per-channel delivery tallies and the channel/status filters on the staff '
  'deliveries drawer. Those figures used to be counted in the browser over the '
  'first 1,000 rows of a send that can be 90,000 rows long, so a council-wide '
  'notice reported the composition of its first page as the composition of the '
  'send. Counted in one GROUP BY here instead: index-only scan, 16 ms against a '
  '34 ms sequential scan of the whole table, and it stops growing with the '
  'council''s whole notification history. See migration 0272.';
