/* ---------------------------------------------------------------------------
 * THE SEARCH STAFF USE ALL DAY, MADE INDEXABLE.
 *
 * Searching the service request register matched five things with ILIKE and
 * ORed them together ACROSS FOUR TABLES: the reference and the description on
 * the request, the customer's name, the request type's name, and the property's
 * address. PostgreSQL cannot use an index through an OR that spans tables - it
 * has to materialise the whole seven-table join and test every row - so the two
 * trigram indexes added for this screen in 0179 were dead weight on the one
 * screen they were added for.
 *
 * Measured on 250,000 requests, 45,000 customers and 40,000 properties:
 *
 *     one officer, searching a reference number       513 ms
 *     the same term against the reference alone         5 ms
 *     ten officers searching at once                  4.0 s each
 *     twenty                                          7.9 s each
 *
 * Twenty staff typing in the search box saturated the connection pool and
 * everything else on the server queued behind them. It is the most common thing
 * anybody does in this product all day and it was the slowest thing in it.
 *
 * ============================== THE FIX ====================================
 *
 * One column on the request carrying everything the search looks at, maintained
 * by trigger, with a trigram index over it. That turns a cross-table OR into a
 * single-table predicate, and a single-table predicate gives the planner a
 * choice it never had:
 *
 *   a SELECTIVE term ("SR00012345")  uses the trigram index         2.9 ms
 *   a BROAD term ("pothole", matching a third of the register) walks the
 *     received_date index backwards and stops at the page size      5.7 ms
 *
 * The second one is the important half. A denormalised column alone would have
 * made the selective case fast and left the broad case sorting a quarter of a
 * million rows to take the first five hundred. Because the predicate is now on
 * the same table as the sort key, the planner can walk the date index in order
 * and stop, which is O(page size) rather than O(register).
 *
 * ========================= WHY A TRIGGER, NOT A VIEW =======================
 *
 * A generated column cannot do it: three of the five values live on other
 * tables. A materialised view would be stale between refreshes, and a register
 * that cannot find a request somebody lodged four minutes ago is worse than a
 * slow one. So the column is maintained at write time, which is where the cost
 * belongs: a request is written once and searched hundreds of times.
 *
 * The cross-table half is maintained by three narrow triggers, on the columns
 * that actually appear in the text. A customer renaming themselves touches only
 * their own requests, which is an indexed update of a handful of rows. A request
 * type being renamed touches every request of that type, which can be tens of
 * thousands - but renaming a type is a rare administrative act, it is a single
 * indexed statement, and the alternative is a register that silently stops
 * finding those requests by their type name.
 * ------------------------------------------------------------------------- */

ALTER TABLE property.service_request
  ADD COLUMN IF NOT EXISTS search_text text;

COMMENT ON COLUMN property.service_request.search_text IS
  'Everything the register search looks at, denormalised onto the row so the '
  'predicate and the sort key are on the same table. Maintained by trigger. '
  'Never written by application code and never read by anything but the search.';

/* The one definition of what a request is searchable by. A function rather than
 * five copies of a concatenation, so the triggers below cannot drift apart. */
CREATE OR REPLACE FUNCTION property.sr_search_text(p_request property.service_request)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws(' ',
    p_request.reference_number,
    p_request.description,
    p_request.location_text,
    (SELECT c.full_name FROM property.customer c WHERE c.id = p_request.customer_id),
    (SELECT t.name FROM property.sr_request_type t WHERE t.id = p_request.type_id),
    (SELECT p.formatted_address FROM property.property p WHERE p.id = p_request.property_id)
  )
$$;

CREATE OR REPLACE FUNCTION property.sr_search_text_tg() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.search_text := property.sr_search_text(NEW);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_sr_search_text ON property.service_request;
CREATE TRIGGER trg_sr_search_text
  BEFORE INSERT OR UPDATE OF reference_number, description, location_text, customer_id, type_id, property_id
  ON property.service_request
  FOR EACH ROW EXECUTE FUNCTION property.sr_search_text_tg();

/* ---- and the three that keep the borrowed values honest -------------------
 * Each is scoped to the column that appears in the text and to the rows that
 * reference it, so nothing fires on an unrelated update. */

CREATE OR REPLACE FUNCTION property.sr_search_refresh_customer() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE property.service_request sr
     SET search_text = property.sr_search_text(sr)
   WHERE sr.customer_id = NEW.id;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_sr_search_customer ON property.customer;
CREATE TRIGGER trg_sr_search_customer
  AFTER UPDATE OF full_name ON property.customer
  FOR EACH ROW WHEN (OLD.full_name IS DISTINCT FROM NEW.full_name)
  EXECUTE FUNCTION property.sr_search_refresh_customer();

CREATE OR REPLACE FUNCTION property.sr_search_refresh_type() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE property.service_request sr
     SET search_text = property.sr_search_text(sr)
   WHERE sr.type_id = NEW.id;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_sr_search_type ON property.sr_request_type;
CREATE TRIGGER trg_sr_search_type
  AFTER UPDATE OF name ON property.sr_request_type
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
  EXECUTE FUNCTION property.sr_search_refresh_type();

CREATE OR REPLACE FUNCTION property.sr_search_refresh_property() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE property.service_request sr
     SET search_text = property.sr_search_text(sr)
   WHERE sr.property_id = NEW.id;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_sr_search_property ON property.property;
CREATE TRIGGER trg_sr_search_property
  AFTER UPDATE OF formatted_address ON property.property
  FOR EACH ROW WHEN (OLD.formatted_address IS DISTINCT FROM NEW.formatted_address)
  EXECUTE FUNCTION property.sr_search_refresh_property();

/* The backfill. Written as a plain UPDATE because a migration runs once, on an
 * install that is not yet serving anybody, and a batched version would be more
 * machinery for no benefit at the sizes a single council reaches. */
UPDATE property.service_request sr SET search_text = property.sr_search_text(sr)
 WHERE search_text IS NULL;

/* gin_trgm_ops, which is what makes a leading-wildcard ILIKE indexable at all.
 * The planner chooses between this and idx_sr_received depending on how
 * selective the term is, which is the whole point of putting the predicate and
 * the sort key on one table. */
CREATE INDEX IF NOT EXISTS idx_sr_search_trgm
  ON property.service_request USING gin (search_text gin_trgm_ops);

/* The two indexes 0179 added for this screen are left in place. They are still
 * the right index for a reference-only or description-only lookup, which other
 * code paths do, and dropping an index because one query stopped using it is how
 * a different query becomes slow six months later. */
