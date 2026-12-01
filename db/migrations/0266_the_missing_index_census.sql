/* ---------------------------------------------------------------------------
 * THE MISSING INDEX CENSUS.
 *
 * A sweep over the read paths in apps/api/src against a database the size of a
 * large NSW council - 40,000 properties, 45,000 customers, 250,000 service
 * requests, 400,000 rate charges, 420,000 general ledger entries, 300,000 queued
 * jobs, 60,000 attachments - looking for a filter or a join on a column with no
 * index behind it, at a volume where that matters.
 *
 * WHAT THE SWEEP FOUND, AND WHAT IT DID NOT.
 *
 * It found less than expected, which is worth saying plainly: 952 indexes were
 * already in place across 356 tables, and the module registers, the customer
 * view, the job queue claim, the audit log, the attachments list, the
 * notification inbox, the service request detail and the general ledger reports
 * were all already served by one. Three things were not, and only those three
 * are in this file. An index is not free - it is paid for on every insert,
 * update and delete of the table it sits on, and in disk and in shared buffers
 * forever - so an index with no measurement behind it does not belong here.
 *
 * The foreign keys with no index on the referencing column were enumerated too
 * (PostgreSQL does not create one for you, and an unindexed FK is a slow DELETE
 * of the parent and, sometimes, a slow join). There are several hundred of them
 * and almost all are on catalogue tables of a few dozen rows, where an index
 * would cost more than the scan it replaces. Two were on tables that grow with
 * the council, and only one of those turned out to be measurably slow.
 *
 * ========================== 1. THE RATINGS SCREEN ==========================
 *
 * The resident-satisfaction screen (SrService.ratings) runs FIVE aggregates over
 * the whole service request register, each of them filtered
 * `rating IS NOT NULL AND deleted_at IS NULL`. Rated requests are a small
 * minority - a resident rates roughly one request in twenty - but nothing said
 * so to the planner, so each of the five was a parallel sequential scan of the
 * 250,000-row register.
 *
 * Measured on 250,000 requests of which 7,507 are rated:
 *
 *     the list of the most recent 500 ratings          49.9 ms
 *     the average / count                              48.8 ms
 *     the star distribution                            48.7 ms
 *     the average by request type                      48.8 ms
 *     the six-month trend                              48.3 ms
 *                                                    ---------
 *     one opening of the screen                       244.5 ms
 *
 * and each of those five read about 205 MB of heap, so opening the screen moved
 * a gigabyte through shared buffers and evicted whatever else was in them. That
 * is the part that hurts under concurrency: the screen is not opened often, but
 * while it is open it is pushing the service request register - the thing every
 * other officer is working in - out of cache.
 *
 * A partial index over just the rated rows, carrying the three columns the five
 * queries read:
 *
 *     the list of the most recent 500 ratings           1.3 ms  (index scan, stops at 500)
 *     the average / count                               1.2 ms  (index-only scan, 7,507 entries)
 *     the star distribution                             1.2 ms  (index-only)
 *     the average by request type                       2.5 ms  (index-only + 53-row type table)
 *     the six-month trend                               0.5 ms  (index-only)
 *                                                    ---------
 *     one opening of the screen                         6.7 ms
 *
 * 244 ms to 7 ms, and the 205 MB of heap per query becomes about 50 pages.
 *
 * The write cost is the reason this one is easy to justify: the index covers
 * only rows where `rating IS NOT NULL`, and a rating is written ONCE, by a
 * resident, after the request is finalised. Ordinary lodgement, allocation and
 * closure of a request never touch it at all.
 *
 * ================ 2. DEVELOPMENT APPLICATIONS ON A PROPERTY ================
 *
 * `da_application_property` links an application to the lots it covers, and it
 * had a unique index on (application_id, property_id) - so looking up an
 * application's sites was fast and looking up a PROPERTY's applications was a
 * sequential scan, because property_id is the second column. That is the lookup
 * the Property 360 view makes (PlanningService.listByProperty), and it is also
 * the unindexed foreign key behind the delete-safety check in
 * PropertiesService.remove.
 *
 * Measured on 20,000 development applications and 20,000 site links:
 *
 *     applications on one property, before   9.7 ms  (two sequential scans)
 *     applications on one property, after    3.1 ms  (one sequential scan)
 *
 * Be honest about what that did and did not fix. The site-link scan is gone.
 * The scan of `da_application` itself remains, because the query is
 * `a.property_id = $1 OR a.id IN (SELECT ... )` and PostgreSQL cannot index
 * through an OR whose second arm is a hashed subplan - it has to materialise the
 * subplan and test every application row against both arms. Fixing that half is
 * a query rewrite (two indexed reads unioned), not an index, and it belongs with
 * whoever next works on the planning module. A third of the time and the removal
 * of a scan that grows with the DA register is still worth the index on its own.
 *
 * ================= 3. AN INDEX THAT WAS BUILT TWICE ========================
 *
 * Not an addition: a removal. `idx_attachment_owner` was created by 0003 on
 * (entity_code, record_id); 0226, adding the record-files work, created
 * `idx_attachment_entity_record` on (entity_code, record_id). Byte for byte the
 * same index under two names, both maintained on every write, both occupying
 * shared buffers.
 *
 * Measured, 30,000 attachment rows inserted, mean of two runs:
 *
 *     with both indexes        709 ms
 *     with one                 473 ms      -33%
 *
 * plus 3.8 MB of index per 80,000 attachments. Uploading a file is the slowest
 * ordinary thing a council does in this product and a third of that table's
 * index maintenance was being spent twice.
 *
 * The LATER one is dropped and 0003's original kept, and only if 0003's is
 * actually present - a DROP that leaves a table with no index at all because an
 * assumption was wrong is exactly the accident this file is trying to avoid.
 *
 * ====================== WHAT WAS MEASURED AND REJECTED ======================
 *
 * `da_application.owner_customer_id` - unindexed, and read by the Customer 360
 * view. Building it changed nothing: the query is three ORed arms and the third
 * is an EXISTS against da_party, so the planner scans `da_application` once
 * either way. Forcing the index plan with enable_seqscan=off was no faster
 * (27-32 ms against 19-42 ms). An index the planner will not choose is pure
 * write cost, so it is not here.
 *
 * `service_request.category_id`, `org_unit_id`, `vendor_id`, `workflow_id`,
 * `action_group_id` - unindexed foreign keys on a 250,000-row table, which looks
 * alarming until you read the queries: every one of them is joined FROM the
 * service request TO a catalogue table of a few dozen rows, which is a lookup on
 * the catalogue's primary key. Nothing filters the register by them.
 *
 * `gl_journal.financial_year_id` - the general ledger reports all filter by it.
 * It already has an index (idx_gl_journal_year); the trial balance over 420,000
 * entries and 60,000 journals runs in 83 ms and is a hash join by choice.
 *
 * The audit log, the job queue claim, the attachments list, the notification
 * inbox, the service request children, the rate assessment view and the property
 * ownership panel were all EXPLAIN ANALYZEd at the sizes above and all of them
 * were already on an index.
 * ------------------------------------------------------------------------- */

/* ---- 1. The ratings screen ------------------------------------------------
 * The predicate is exactly the one all five queries carry, so the planner can
 * match it. rating_at leads because the list query orders by it and stops at
 * 500; rating and type_id follow so the four aggregates are index-only and never
 * touch the heap at all. DESC to match `ORDER BY rating_at DESC` (and therefore
 * NULLS FIRST, which is also what that query means). */
CREATE INDEX IF NOT EXISTS idx_sr_rated
  ON property.service_request (rating_at DESC, rating, type_id)
  WHERE rating IS NOT NULL AND deleted_at IS NULL;

COMMENT ON INDEX property.idx_sr_rated IS
  'The resident-satisfaction screen, which reads only rated requests (about one '
  'in twenty) and used to scan the whole register five times to find them.';

/* ---- 2. Development applications on a property ---------------------------- */
CREATE INDEX IF NOT EXISTS idx_da_app_property_property
  ON property.da_application_property (property_id);

COMMENT ON INDEX property.idx_da_app_property_property IS
  'The Property 360 view''s development applications panel, and the foreign key '
  'the property delete-safety check counts through.';

/* ---- 3. The index that was built twice ------------------------------------
 * Guarded: the duplicate is dropped only when 0003''s original is confirmed
 * present, so a database that somehow lacks it keeps the one it has. */
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_indexes
              WHERE schemaname = 'property' AND indexname = 'idx_attachment_owner')
     AND EXISTS (SELECT 1 FROM pg_indexes
                  WHERE schemaname = 'property' AND indexname = 'idx_attachment_entity_record')
  THEN
    EXECUTE 'DROP INDEX property.idx_attachment_entity_record';
    RAISE NOTICE 'Dropped idx_attachment_entity_record: an exact duplicate of idx_attachment_owner (0003).';
  END IF;
END $$;
