-- =============================================================================
-- 0242_null_distinct_uniqueness.sql
--
-- TWO UNIQUE CONSTRAINTS THAT NEVER FIRED, BECAUSE THE COLUMN THEY HANG ON IS
-- USUALLY NULL.
--
-- A plain UNIQUE constraint treats NULLs as distinct from each other. Two rows
-- that agree on every other column are therefore accepted without complaint as
-- long as the nullable column is NULL in both — and in both of the constraints
-- below, NULL is not the rare case. It is the NORMAL case.
--
--   * property.gl_budget (account_id, financial_year_id, period_no)
--     `period_no IS NULL` IS the annual budget. Every budget row a council
--     enters through the budget screen has it. `setBudget` upserts with
--     `ON CONFLICT (account_id, financial_year_id, period_no) DO UPDATE`, and
--     the arbiter can never match an annual row, so the DO UPDATE never fires:
--     every save of the same account's annual budget INSERTS ANOTHER ROW. No
--     concurrency is needed — two sequential saves are enough.
--
--     What that costs, once there are two rows: `assertWithinBudget` reads the
--     budget as a scalar subquery, which raises 21000 "more than one row
--     returned by a subquery used as an expression", so NO purchase order
--     touching that account can be approved again until somebody deletes a row
--     by hand. `budgetVsActual` and `listBudgets` LEFT JOIN on
--     `b.period_no IS NULL`, so the account appears twice and its actuals are
--     counted twice in the report that goes to the council.
--
--   * property.street (name, street_type_id, suburb_id)
--     `street_type_id IS NULL` is a street with no type — "The Esplanade", and
--     every street in an extract that has no Street Type column at all, which
--     the importer maps to NULL. The importer's `ON CONFLICT … DO NOTHING`
--     therefore never fires for one, its "That street already exists" branch is
--     unreachable, and re-uploading the same street file — the ordinary
--     response to a partly-failed import — silently creates a COMPLETE SECOND
--     SET of typeless streets and reports every one of them as created.
--     Duplicate streets then fragment address matching for every property
--     import and street lookup afterwards.
--
-- The repair in both cases is NULLS NOT DISTINCT (PG15+), which makes two NULLs
-- count as equal for uniqueness. This project already relies on exactly that
-- construct, for exactly this reason, on `uq_rate_config` in 0046 — where the
-- category-default rate rule is the one with a NULL zone, and there must be at
-- most one of them per year × category × charge. This migration is the same
-- shape for the same reason and is deliberately not a second invention.
--
-- -----------------------------------------------------------------------------
-- WHY THE DUPLICATES HAVE TO GO FIRST, AND HOW THE SURVIVOR IS CHOSEN
-- -----------------------------------------------------------------------------
-- A unique index cannot be built over data that already violates it, and a
-- council upgrading to this build may well have duplicates — that is the whole
-- point of the defect. So each constraint is preceded by a deduplication pass,
-- and the row that survives is chosen deterministically, not arbitrarily:
--
--   * gl_budget keeps the NEWEST row of each group (updated_at, then created_at,
--     then id, all descending). Every duplicate here was produced by a repeated
--     save of the same figure, so the newest row is the amount the officer last
--     entered and believes is adopted; keeping an older one would quietly revert
--     their last budget entry. `original_amount` is nullable and only
--     `saveBudgets` writes it, so the survivor takes the most recent non-NULL
--     original from its own group rather than losing the adopted figure that the
--     QBRS computes the revised budget from.
--
--   * street keeps the OLDEST row of each group (created_at, then id, ascending).
--     A duplicate street is a second copy of a street that already existed, and
--     addresses have been attaching themselves to the original for as long as it
--     has been there. `property.street_id` is the only foreign key to this table;
--     every property pointing at a loser is repointed at the survivor BEFORE the
--     loser is deleted, so no address loses its street. The rows are otherwise
--     identical by definition — they agree on name, type and suburb, which is
--     everything a street is.
--
-- Neither pass is unbounded: both group and delete within one table, gl_budget
-- holds a handful of rows per account per year, and the street pass touches only
-- properties whose street is a duplicate. Building the two indexes takes a brief
-- ACCESS EXCLUSIVE lock on each table, which on a council-sized street register
-- (six figures at the very top end) is seconds, not minutes. CONCURRENTLY is not
-- available: the runner applies each migration inside one transaction, which is
-- what makes the dedupe and the constraint that depends on it atomic.
--
-- Idempotent: DROP … IF EXISTS / CREATE … IF NOT EXISTS throughout, and the
-- dedupe passes find nothing to do on a database that is already clean.
--
-- NOT changed here: street names remain matched case-sensitively. See the note
-- at the foot of this file.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. GL BUDGET — one budget row per account × year × period
-- -----------------------------------------------------------------------------
WITH ranked AS (
  SELECT id, account_id, financial_year_id, period_no,
         row_number() OVER (PARTITION BY account_id, financial_year_id, period_no
                            ORDER BY updated_at DESC, created_at DESC, id DESC) AS rn,
         /* The adopted (original) budget the QBRS computes the revised figure
          * from. It lives only on rows written by the bulk budget screen, so the
          * surviving row — which may have come from a single-account save that
          * never sets it — inherits the most recent one its group had. */
         first_value(original_amount) OVER (PARTITION BY account_id, financial_year_id, period_no
                                            ORDER BY (original_amount IS NULL), updated_at DESC, created_at DESC, id DESC) AS keep_original
    FROM property.gl_budget
)
UPDATE property.gl_budget b
   SET original_amount = r.keep_original
  FROM ranked r
 WHERE b.id = r.id AND r.rn = 1 AND b.original_amount IS NULL AND r.keep_original IS NOT NULL;

WITH ranked AS (
  SELECT id,
         row_number() OVER (PARTITION BY account_id, financial_year_id, period_no
                            ORDER BY updated_at DESC, created_at DESC, id DESC) AS rn
    FROM property.gl_budget
)
DELETE FROM property.gl_budget b USING ranked r WHERE b.id = r.id AND r.rn > 1;

ALTER TABLE property.gl_budget DROP CONSTRAINT IF EXISTS uq_gl_budget;
DROP INDEX IF EXISTS property.uq_gl_budget;
CREATE UNIQUE INDEX IF NOT EXISTS uq_gl_budget
  ON property.gl_budget (account_id, financial_year_id, period_no) NULLS NOT DISTINCT;

COMMENT ON INDEX property.uq_gl_budget IS
  'One budget row per account × financial year × period. NULLS NOT DISTINCT because the ANNUAL budget is the row with period_no = NULL: under plain UNIQUE semantics two annual rows for the same account were distinct, so setBudget''s ON CONFLICT never matched and every save inserted another row — which then broke purchase-order approval (a scalar subquery returning two rows) and double-counted the account in budget-vs-actual.';

-- -----------------------------------------------------------------------------
-- 2. STREET — one street per name × type × suburb, TYPELESS STREETS INCLUDED
-- -----------------------------------------------------------------------------
/* Repoint first: a property whose street is about to be deleted must be moved to
 * the survivor, or the delete below fails on the foreign key (and, if it did not,
 * the address would lose its street). Only properties attached to a duplicate are
 * touched. */
WITH ranked AS (
  SELECT id, name, street_type_id, suburb_id,
         first_value(id) OVER (PARTITION BY name, street_type_id, suburb_id
                               ORDER BY created_at, id) AS keep_id
    FROM property.street
)
UPDATE property.property p
   SET street_id = r.keep_id
  FROM ranked r
 WHERE p.street_id = r.id AND r.id <> r.keep_id;

WITH ranked AS (
  SELECT id,
         row_number() OVER (PARTITION BY name, street_type_id, suburb_id
                            ORDER BY created_at, id) AS rn
    FROM property.street
)
DELETE FROM property.street s USING ranked r WHERE s.id = r.id AND r.rn > 1;

ALTER TABLE property.street DROP CONSTRAINT IF EXISTS street_name_street_type_id_suburb_id_key;
ALTER TABLE property.street DROP CONSTRAINT IF EXISTS uq_street_name_type_suburb;
DROP INDEX IF EXISTS property.uq_street_name_type_suburb;
CREATE UNIQUE INDEX IF NOT EXISTS uq_street_name_type_suburb
  ON property.street (name, street_type_id, suburb_id) NULLS NOT DISTINCT;

COMMENT ON INDEX property.uq_street_name_type_suburb IS
  'One street per name × street type × suburb. NULLS NOT DISTINCT because a street with no type (The Esplanade, and every street in an extract with no Street Type column) carries street_type_id = NULL: under plain UNIQUE semantics those rows were all distinct from one another, so the importer''s ON CONFLICT never fired and re-uploading a street file created a second complete set of typeless streets, fragmenting address matching for every import afterwards.';

-- -----------------------------------------------------------------------------
-- 3. WHAT THIS DELIBERATELY DOES NOT DO: fold street names by case
-- -----------------------------------------------------------------------------
/* The street index stays on `name` as stored, not on `lower(name)`, so 'Beardy'
 * and 'BEARDY' remain two streets. That is a data-quality problem and a real one,
 * but it is not this one, and folding it here would make an UPGRADE silently
 * merge two rows a council has been maintaining separately and repoint live
 * addresses between them — an irreversible change to the address register,
 * arriving as a side effect of a migration nobody asked to run. Merging
 * case-variant streets belongs to a data-cleansing exercise a council chooses,
 * with the survivor's spelling chosen by a person.
 *
 * The migration/loaders street pre-check matches on lower(name) while this index
 * matches on name. That is now safe in the direction that matters: the pre-check
 * can only ever match MORE rows than the index, so it can spot a case-variant
 * duplicate the index would let through, and it can never wave through a row the
 * index would have caught. What it could not do before this migration was rely on
 * the ON CONFLICT behind it to catch anything at all. */
