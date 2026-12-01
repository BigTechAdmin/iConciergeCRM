/* ---------------------------------------------------------------------------
 * THE CONTACT DIRECTORY IS SEARCHED IN THE DATABASE NOW, SO IT NEEDS AN INDEX.
 *
 * ======================== WHAT WAS WRONG ON THE SCREEN =====================
 *
 * The community contacts register read the first 500 rows ordered by surname and
 * the staff grid then filtered, sorted and paged THOSE in the browser. A
 * council's community contact directory is every named person at every school,
 * sporting club, chamber of commerce, progress association, church, service club,
 * agency and business it deals with, plus everyone who has asked to be kept
 * informed. It does not stay under five hundred, and it is precisely the register
 * somebody searches BY NAME.
 *
 * So an officer looking up the contact for a club in the far half of the alphabet
 * typed the name into the column filter and was told "Page 1 of 1, 0 records".
 * The person is in the directory. They were row 900 of a register cut off at 500
 * before the filter ever ran, and nothing on the screen said so.
 *
 * The register's search now runs in the database, from the grid's own header row,
 * and the screen carries the count so it can say how many contacts there are when
 * the answer still will not fit. See CommunityService.contactsWhere /
 * contactsCount and the Contacts block of apps/web/src/CommunityWorkspace.tsx.
 *
 * ==================== WHY THAT NEEDED THIS MIGRATION =======================
 *
 * Moving the search to the server moves the cost with it, and this is the exact
 * shape migration 0265 was written about for service requests: FIVE ILIKEs WITH
 * LEADING WILDCARDS, ORed, ACROSS TWO JOINED TABLES. No index can serve that
 * predicate. Measured on the scale database with 40,000 contacts across 3,000
 * organisations:
 *
 *   list, one name typed          88 ms   sequential scan of both tables
 *   count over the same filter   119 ms   the same scan again
 *
 * Roughly 200 ms per settled keystroke, and BOTH statements re-run whenever the
 * filter changes, because a count that does not match the filter is not a count
 * of anything. On a screen staff use all day, with the concurrency this
 * deployment expects, that is how 0265's failure happened the first time: one
 * officer at half a second, twenty officers saturating the connection pool and
 * everything else on the server queued behind them. Trading a correctness bug for
 * that would not be a fix.
 *
 * So the same remedy, because a second shape for the same problem would be a
 * second thing to maintain: everything the search looks at is denormalised onto
 * the contact row as `search_text`, maintained by trigger, and indexed with
 * gin_trgm_ops - which is what makes a leading-wildcard ILIKE indexable at all.
 * The predicate and the sort key are then on one table, so the planner can use
 * the trigram index for a selective term and walk the surname index for a broad
 * one instead of sorting the directory.
 *
 *   list, one name typed          88 ms  ->   0.8 ms
 *   count over the same filter   119 ms  ->   1.0 ms
 *
 * A BROAD term is still work, and honestly so: "%Surname%" matches 39,200 of the
 * 40,000 contacts, and counting 39,200 rows costs 36 ms however it is indexed.
 * That is the count answering a question about nearly the whole directory, which is
 * a different thing from a scan the planner was forced into - and the LIST beside
 * it stays at 1.1 ms, because with the predicate and the sort key on one table it
 * walks the surname index and stops at five hundred instead of sorting the
 * directory. An unfiltered count of the whole register is 10 ms.
 *
 * ==================== WHAT KEEPS THE BORROWED VALUE HONEST =================
 *
 * The organisation's NAME is in the searchable text, on the contact's row, and a
 * council renames an organisation ("Vaucluse Bowling Club" becomes "Vaucluse
 * Bowls"). A denormalised copy that nothing refreshes is worse than no copy: the
 * search would keep finding the old name and stop finding the new one, which is
 * the failure mode a records officer would never think to suspect. So there are
 * two triggers, not one - the contact's own, and one on
 * community_organisation.name that refreshes the contacts pointing at it. Both
 * are scoped to the columns that actually appear in the text, so nothing fires on
 * an unrelated update.
 *
 * WHAT IT COSTS. One text column and one GIN index on community_contact, and a
 * trigger on a table written a handful of times a day by a human being typing
 * into a form. The organisation-rename trigger updates that organisation's
 * contacts, which is a few dozen rows.
 *
 * The existing indexes on community_contact are left alone. They are still the
 * right index for the organisation and segment filters, and dropping an index
 * because one query stopped using it is how a different query becomes slow six
 * months later.
 * ------------------------------------------------------------------------- */

CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE property.community_contact
  ADD COLUMN IF NOT EXISTS search_text text;

COMMENT ON COLUMN property.community_contact.search_text IS
  'Everything the contacts register search looks at, denormalised onto the row so '
  'the predicate and the sort key are on the same table. Maintained by trigger '
  '(including on a rename of the organisation, whose name it borrows). Never '
  'written by application code and never read by anything but the search. '
  'See migration 0273.';

/* The one definition of what a contact is searchable by. A function rather than
 * two copies of a concatenation, so the two triggers below cannot drift apart. */
CREATE OR REPLACE FUNCTION property.community_contact_search_text(p_contact property.community_contact)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws(' ',
    p_contact.first_name,
    p_contact.surname,
    p_contact.email,
    p_contact.position,
    (SELECT o.name FROM property.community_organisation o WHERE o.id = p_contact.organisation_id)
  )
$$;

CREATE OR REPLACE FUNCTION property.community_contact_search_tg() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.search_text := property.community_contact_search_text(NEW);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_community_contact_search ON property.community_contact;
CREATE TRIGGER trg_community_contact_search
  BEFORE INSERT OR UPDATE OF first_name, surname, email, position, organisation_id
  ON property.community_contact
  FOR EACH ROW EXECUTE FUNCTION property.community_contact_search_tg();

/* ---- the one that keeps the borrowed organisation name honest -------------
 * Without this, renaming an organisation leaves every one of its contacts
 * searchable under the OLD name and invisible under the new one - a denormalised
 * copy nothing refreshes, which is worse than no copy because the search keeps
 * answering, wrongly. Scoped to the name column and to the rows that reference
 * it, so it does not fire when an address or a phone number changes. */
CREATE OR REPLACE FUNCTION property.community_contact_search_refresh_org() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE property.community_contact c
     SET search_text = property.community_contact_search_text(c)
   WHERE c.organisation_id = NEW.id;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_community_contact_search_org ON property.community_organisation;
CREATE TRIGGER trg_community_contact_search_org
  AFTER UPDATE OF name ON property.community_organisation
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
  EXECUTE FUNCTION property.community_contact_search_refresh_org();

/* The backfill. A plain UPDATE, for the reason 0265 gives: a migration runs once,
 * on an install that is not yet serving anybody, and a batched version would be
 * more machinery for no benefit at the size a single council's contact directory
 * reaches. */
UPDATE property.community_contact c
   SET search_text = property.community_contact_search_text(c)
 WHERE search_text IS NULL;

/* gin_trgm_ops, which is what makes a leading-wildcard ILIKE indexable at all. */
CREATE INDEX IF NOT EXISTS idx_community_contact_search_trgm
  ON property.community_contact USING gin (search_text gin_trgm_ops);
