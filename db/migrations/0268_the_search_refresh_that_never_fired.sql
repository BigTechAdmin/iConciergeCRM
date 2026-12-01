/* ---------------------------------------------------------------------------
 * THE SEARCH REFRESH THAT NEVER FIRED.
 *
 * 0265 denormalised everything the service request register searches onto
 * property.service_request.search_text and maintained it with four triggers.
 * That part was right: it took the register search from 513 ms to 3 ms, and the
 * measurements in 0265 still hold. But two of the four triggers can never fire
 * on any path this application uses, so from the moment 0265 shipped the
 * register stopped finding a renamed ratepayer or a corrected address.
 *
 * ---- WHAT WAS WRONG -------------------------------------------------------
 *
 *     trg_sr_search_customer   AFTER UPDATE OF full_name         ON customer
 *     trg_sr_search_property   AFTER UPDATE OF formatted_address ON property
 *
 * PostgreSQL fires UPDATE OF <column> on the statement TARGET COLUMN LIST, not
 * on the value changing. It is a syntactic test against the SET clause. And
 * NEITHER of those two columns is ever named in a SET clause, because both are
 * DERIVED by a BEFORE trigger from their parts:
 *
 *   full_name          by property.customer_full_name (0025) from title, first
 *                      name, other names, last name or business name;
 *   formatted_address  by property.maintain_property_address (0021) from the
 *                      unit, level, house number, street and locality parts.
 *
 * Every write path names only the parts. customers.update sends the supplied
 * fields to EntityWriterService.update, which builds its SET list from the
 * fields the form actually submitted; AddressService.save writes a fixed list of
 * eighteen address PARTS and never the formatted address. So the derived column
 * changes, the WHEN guard would have passed, and the trigger is never even
 * considered because the column list test failed first.
 *
 * Reproduced on the scale database (40,000 properties, 250,000 requests,
 * 45,000 customers) inside a rolled back transaction:
 *
 *   UPDATE property.customer SET last_name = 'Winterbottom'  -> full_name
 *   recomputed to the new surname, and search_text on that customer's six
 *   service requests came back BYTE IDENTICAL. Searching the register for
 *   'Winterbottom' returned 0 rows.
 *
 *   UPDATE property.property SET house_number_from = '9997'  -> formatted_address
 *   recomputed to '9997 Street 10, Suburb 1', search_text unchanged, searching
 *   the register for '9997' returned 0 rows. Adding formatted_address to the
 *   same SET list returned 6 rows, which isolates the mechanism exactly.
 *
 * ---- WHY IT MATTERS MORE THAN A SLOW SEARCH -------------------------------
 *
 * An officer searches the Service Requests register for a ratepayer by her
 * married name, or by the street number the council has just corrected, and is
 * told nothing matches, while the request sits in the register with that exact
 * name on it. Before 0265 the search read cu.full_name and p.formatted_address
 * live, so it always found them: this is a REGRESSION against the previously
 * delivered build, not a missing feature. sr.service.ts listWhere is shared with
 * the resident portal, so a resident looking for their own request at their own
 * corrected address does not find it either. And there is no self healing path:
 * nothing recomputes search_text on read, so once a row is stale it stays stale
 * until somebody happens to edit the request itself.
 *
 * ---- THE FIX, AND WHAT IT COSTS ON THE WRITE PATH -------------------------
 *
 * Drop the OF <column> clause and keep the WHEN guard. PostgreSQL evaluates a
 * row level WHEN condition before queueing the after trigger event, so the
 * trigger is CONSIDERED on every update of the row but the body runs only when
 * the value really moved. That is the whole difference: the column list test
 * asks "was this column mentioned", the WHEN guard asks "did this value change",
 * and only the second one is the question we meant.
 *
 * Measured on the scale database, single row updates because that is what the
 * application does (one customer saved from one form), 2,000 iterations each,
 * warmed, timed inside plpgsql so the loop overhead is the statement:
 *
 *                                                  as shipped      with the fix
 *   customer update that does NOT change the name    0.2025 ms       0.2033 ms
 *   property update that does NOT move the address   0.1555 ms       0.1507 ms
 *
 * So the guard costs nothing measurable, which is what it should cost: one
 * boolean comparison against a value already in memory. The two figures differ
 * by less than the run to run variance, and the property figure came out lower
 * with the fix, which is the honest way of saying the same thing.
 *
 * What DOES now cost something is a real rename, because it now does the work it
 * was always supposed to do. 300 single customer renames, each of a customer who
 * has service requests (5.5 requests each on this database):
 *
 *   rename a customer                                0.367 ms        2.533 ms
 *
 * 2.2 ms to keep the register able to find her. It is an indexed update of a
 * handful of rows on service_request, which carries no row level audit trigger,
 * so the cost is the rows themselves. At the extreme, 5,000 customers renamed in
 * ONE statement went from 819 ms to 11,497 ms, refreshing 27,500 request rows;
 * nobody renames five thousand ratepayers at once, and if a data fix ever does,
 * 11 s for a correct register is the right trade.
 *
 * ---- WHY THE OTHER TWO TRIGGERS ARE LEFT ALONE ----------------------------
 *
 * trg_sr_search_type is AFTER UPDATE OF name ON sr_request_type, and that one
 * genuinely fires: the type editor writes SET name=$2 explicitly on every save,
 * so the column IS in the target list, and the WHEN guard then stops the body
 * when the name did not change. Nothing derives that column.
 *
 * trg_sr_search_text is BEFORE INSERT OR UPDATE OF six columns ON
 * service_request itself, and OF is CORRECT there and worth keeping. All six are
 * plain stored columns of the row being written, so a statement that changes one
 * cannot avoid naming it, and the register is the hot table: firing the
 * recompute on every status change would run three correlated subqueries per
 * request update for nothing.
 *
 * The rule the two broken triggers broke, written down so nobody reintroduces
 * it: UPDATE OF is safe only for a column the application WRITES. For a column
 * some other trigger DERIVES, it is unreachable code.
 *
 * ---- THE BACKFILL, AND WHY IT IS NOT A BLANKET ONE ------------------------
 *
 * Any install that has already run 0265 has been losing renames and address
 * corrections ever since, so the rows have to be repaired here. Only the rows
 * that are actually wrong are rewritten. Measured on the scale database after
 * renaming 500 customers the way an officer does:
 *
 *   recompute EVERY row               28,746 ms, 250,000 rows rewritten
 *   recompute only the stale rows      3,108 ms,   2,765 rows rewritten
 *
 * The nine times is not the reason, though. service_request carries
 * platform.bump_row_version and platform.set_row_timestamps as BEFORE UPDATE
 * triggers that fire always, and row_version is the OPTIMISTIC CONCURRENCY token
 * sr.service.ts checks on save: it refuses a write whose rowVersion no longer
 * matches. A blanket rewrite would bump row_version on all 250,000 requests and
 * set updated_at to the moment of the migration, so every officer with a request
 * open would be told somebody else had changed it underneath them, every
 * "recently updated" list would show the whole register, and every offline
 * client would re-sync everything. A migration must not fake a quarter of a
 * million edits to fix a cache.
 *
 * On a database where nothing has been renamed since 0265 ran, the statement
 * below rewrites zero rows and costs the 2.8 s of the scan. On a fresh install
 * it runs before any request exists and costs nothing. sr_search_text is STABLE
 * and appears twice, which the planner handles better than materialising the
 * register into a CTE to compute it once (3.1 s against 3.7 s, both measured).
 * ------------------------------------------------------------------------- */

-- ===========================================================================
-- 1. THE TWO TRIGGERS, REACHABLE
-- ===========================================================================
/* Same functions, same WHEN guards, same scope. The only change is that the
 * statement no longer has to mention a column no statement can mention. */

DROP TRIGGER IF EXISTS trg_sr_search_customer ON property.customer;
CREATE TRIGGER trg_sr_search_customer
  AFTER UPDATE ON property.customer
  FOR EACH ROW WHEN (OLD.full_name IS DISTINCT FROM NEW.full_name)
  EXECUTE FUNCTION property.sr_search_refresh_customer();

DROP TRIGGER IF EXISTS trg_sr_search_property ON property.property;
CREATE TRIGGER trg_sr_search_property
  AFTER UPDATE ON property.property
  FOR EACH ROW WHEN (OLD.formatted_address IS DISTINCT FROM NEW.formatted_address)
  EXECUTE FUNCTION property.sr_search_refresh_property();

COMMENT ON FUNCTION property.sr_search_refresh_customer() IS
  'Refreshes service_request.search_text for one customer''s requests. Its '
  'trigger deliberately has no UPDATE OF clause: customer.full_name is derived '
  'by a BEFORE trigger and is never named in a SET list, so UPDATE OF full_name '
  'made this unreachable between 0265 and 0268. The WHEN guard is what keeps it '
  'cheap - see 0268 for the measurements.';

COMMENT ON FUNCTION property.sr_search_refresh_property() IS
  'Refreshes service_request.search_text for one property''s requests. Its '
  'trigger deliberately has no UPDATE OF clause: property.formatted_address is '
  'derived by a BEFORE trigger from the address parts and is never named in a '
  'SET list, so UPDATE OF formatted_address made this unreachable between 0265 '
  'and 0268. The WHEN guard is what keeps it cheap - see 0268.';

-- ===========================================================================
-- 2. REPAIR WHAT WENT STALE
-- ===========================================================================
/* Only the rows whose stored text disagrees with what the function produces
 * now. See the header for why a blanket recompute would be a worse bug than the
 * one it fixed. */

UPDATE property.service_request sr
   SET search_text = property.sr_search_text(sr)
 WHERE sr.search_text IS DISTINCT FROM property.sr_search_text(sr);
