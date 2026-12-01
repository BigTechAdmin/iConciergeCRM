-- =============================================================================
-- 0229_register_authority_affinity.sql
--
-- WHICH DISPOSAL AUTHORITY IS EVEN RELEVANT TO THIS KIND OF RECORD.
--
-- -----------------------------------------------------------------------------
-- THE FAILURE THIS EXISTS TO PREVENT: ABANDONED VEHICLES INTO FLEET MANAGEMENT
-- -----------------------------------------------------------------------------
-- A customer-service supervisor configures a Service Request Type called
-- "Abandoned Vehicles", opens the classification picker, and the picker helpfully
-- puts the type's own name in the search box. Before this migration the answer
-- was, in this exact order, every one of them offered with a "Use this" button:
--
--     028.08.02.01  Acquisition of vehicles and vehicle accessories
--     028.08.01.01  Incidents involving vehicles maintained or used by the org
--     028.08.04.02  Use of vehicles not involving financial arrangements
--     028.08.07.01  Disposal of vehicles
--     … nine more, all of them GA 28 › FLEET MANAGEMENT
--
-- Every one of those is the council's OWN FLEET — the utes and the trucks it
-- owns, insures and services. An abandoned vehicle on a street is core local
-- government business: regulation, enforcement, impounding. It belongs somewhere
-- under FA450, and FA450 did not appear in the list at all.
--
-- A records officer would catch that in a second. The person actually
-- configuring a request type is a customer-service supervisor, and they would
-- not: the rows look authoritative, they carry real retention sentences, and
-- there is nothing on the screen that says "GA 28 is the authority for the
-- council's own administrative records and this is not one of those". So every
-- abandoned-vehicle report a council ever takes is filed under fleet management,
-- for ever, and nothing anywhere ever complains.
--
-- The search was not broken. It found every entry whose text says "vehicle", and
-- GA 28 has 1,016 classification entries to FA450's 122, so a word search over
-- the whole scheme is a search that is nine parts administrative records by
-- weight before anybody types anything. What was missing is the fact a records
-- officer carries in their head and the database did not carry at all:
--
--     FA450 is the LOCAL GOVERNMENT functional authority — the council's core
--     business, which is what a service request, a DA, a permit and a waste
--     booking are.
--     GA 28 is the GENERAL authority for ADMINISTRATIVE records — personnel,
--     finance, fleet, IT — which is what a personnel file and a timesheet are.
--
-- -----------------------------------------------------------------------------
-- WHAT THIS IS, AND WHAT IT DELIBERATELY IS NOT
-- -----------------------------------------------------------------------------
-- It is a RANKING, per records register, expressed as data: which authorities
-- are LIKELY to hold this register's records and which are UNLIKELY to.
--
-- It is NOT "the answer for this register". A single hard-coded classification
-- per register would be exactly the confident wrongness this file exists to
-- stop, one layer further down and harder to see. Nothing here excludes an
-- authority, nothing here chooses a class, and an unlikely authority's classes
-- are still returned, still selectable, still labelled with the authority they
-- came from — they are simply ranked below the ones that are relevant, and the
-- browse opens on the authority that is.
--
-- It is also NOT a guess made in code. `disposal.authority_affinity()` reads
-- rows a council can see and change, seeded from what the authorities themselves
-- say they are for (db/seed/0099_register_authority_affinity.sql), because "why
-- is this ranked first" has to have an answer a records manager can read.
--
-- -----------------------------------------------------------------------------
-- TWO PARTIAL UNIQUE INDEXES, NOT ONE COMPOSITE UNIQUE
-- -----------------------------------------------------------------------------
-- `register_code IS NULL` means "the baseline for every register" — the row that
-- says FA450 is the local government authority no matter which register is
-- asking. A register-specific row overrides it, which is how the personnel
-- registers say the opposite.
--
-- In PostgreSQL NULL does not collide with itself, so `UNIQUE (register_code,
-- authority_number)` would accept any number of baseline rows for FA450 and
-- `authority_affinity()` would return whichever one came back first. So there
-- are two partial unique indexes — one over (register, authority) for the
-- specific rows, one over (authority) alone for the baseline — exactly as
-- migration 0219 does for the type mapping's own default row, and for the same
-- reason.
--
-- -----------------------------------------------------------------------------
-- WHY THE AUTHORITY IS NAMED BY NUMBER AND NOT BY ID
-- -----------------------------------------------------------------------------
-- An authority is re-loaded from its published export by the authority loader,
-- and a council may not have loaded all of them yet. A foreign key to
-- disposal.authority(id) would make this table's seed depend on the order those
-- rows happen to exist in, and would silently drop the affinity for an authority
-- reloaded under a new id. 'FA450' is the authority's identity in the published
-- instrument, it survives a re-load and a cutover, and a row naming an authority
-- this council has not loaded is harmless: it matches nothing and ranks nothing.
-- =============================================================================

CREATE TABLE IF NOT EXISTS disposal.register_authority_affinity (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  /* The records register (apps/api/src/records/record-registers.ts), or NULL for
   * the baseline that applies to every register. Stored already folded through
   * disposal.normalise_register so 'assessment' and 'rate_assessment' cannot
   * become two rows with one of them filled in. */
  register_code    text,

  /* 'FA450', 'GA28'. Matched case-insensitively against disposal.authority.number
   * — see the header: the NUMBER is the authority's identity, the id is not. */
  authority_number text NOT NULL,

  /* 'likely'   — rank this authority's classes first for this register
   * 'neutral'  — no opinion; the ordinary search ranking decides
   * 'unlikely' — rank below everything else, and never open the browse here
   *
   * 'neutral' is a real stored value rather than merely the absence of a row,
   * because a register-specific row has to be able to CANCEL a baseline opinion
   * as well as reverse it. Council assets are the case: FA450 covers the roads
   * and the buildings, GA 28 covers the fleet, and the honest answer for that
   * register is that neither dominates. */
  affinity         text NOT NULL DEFAULT 'neutral'
                   CHECK (affinity IN ('likely', 'neutral', 'unlikely')),

  /* WHY, in words a records manager can read on the screen. Not optional: an
   * unexplained ranking is indistinguishable from a bug, and the first thing a
   * records specialist will ask about a re-ordered list is who decided. */
  reason           text NOT NULL,

  /* Shipped by LGERP, or written by this council. A council that edits a shipped
   * row keeps its edit through an upgrade — the seed only writes rows it has not
   * been told to leave alone. */
  is_shipped       boolean NOT NULL DEFAULT false,
  council_edited   boolean NOT NULL DEFAULT false,

  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE disposal.register_authority_affinity IS
  'Which disposal authorities are likely and unlikely to hold a records register''s records. '
  'Ranks the classification picker and chooses which authority the browse opens on. '
  'Exists because "Abandoned Vehicles" on a service request type used to return twelve '
  'GA 28 FLEET MANAGEMENT classes — the council''s own utes — and no FA450 class at all.';

/* THE TWO PARTIAL UNIQUE INDEXES. See the header. One register-specific row per
 * (register, authority); one baseline row per authority. A single composite
 * UNIQUE would police the first and let the second multiply, because NULL does
 * not collide with itself. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_raa_register_authority
  ON disposal.register_authority_affinity (register_code, upper(authority_number))
  WHERE register_code IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_raa_baseline_authority
  ON disposal.register_authority_affinity (upper(authority_number))
  WHERE register_code IS NULL;

CREATE INDEX IF NOT EXISTS idx_raa_authority
  ON disposal.register_authority_affinity (upper(authority_number));

/* ---------------------------------------------------------------------------
 * THE RESOLUTION, IN ONE PLACE.
 *
 * Specific row, then baseline row, then 'neutral'. Written as a function rather
 * than as a join every caller repeats, because the picker's search, the picker's
 * browse and the "which authority does this open on" answer must not be three
 * opinions about the same precedence — a browse that opens on FA450 while the
 * search ranks GA 28 first is worse than either alone.
 *
 * STABLE, not IMMUTABLE: it reads a table a council can edit.
 * ------------------------------------------------------------------------- */
CREATE OR REPLACE FUNCTION disposal.authority_affinity_row(p_register text, p_authority uuid)
RETURNS TABLE (affinity text, reason text)
LANGUAGE sql STABLE AS $$
  SELECT aff.affinity, aff.reason
    FROM disposal.register_authority_affinity aff
    JOIN disposal.authority a ON upper(a.number) = upper(aff.authority_number)
   WHERE a.id = p_authority
     AND ( (aff.register_code IS NOT NULL
            AND aff.register_code = disposal.normalise_register(p_register))
        OR aff.register_code IS NULL )
   -- The register's own row beats the baseline. Ordered rather than UNIONed so
   -- the precedence is one expression: two queries with a COALESCE between them
   -- is two places for the order to be written and one of them to be wrong.
   ORDER BY (aff.register_code IS NULL)
   LIMIT 1;
$$;

COMMENT ON FUNCTION disposal.authority_affinity_row(text, uuid) IS
  'The affinity row that governs this (register, authority), with the reason — '
  'the register''s own row if it has one, otherwise the baseline row, otherwise nothing.';

CREATE OR REPLACE FUNCTION disposal.authority_affinity(p_register text, p_authority uuid)
RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT r.affinity FROM disposal.authority_affinity_row(p_register, p_authority) r),
                  'neutral');
$$;

COMMENT ON FUNCTION disposal.authority_affinity(text, uuid) IS
  'likely / neutral / unlikely — how relevant this authority is to this records register. '
  'The register''s own row wins over the baseline row; no row at all is neutral.';

/* The sort key, so ORDER BY does not have to spell the CASE out in four places
 * and get one of them backwards. 0 sorts first, which is 'likely'. */
CREATE OR REPLACE FUNCTION disposal.affinity_band(p_affinity text)
RETURNS int
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_affinity WHEN 'likely' THEN 0 WHEN 'unlikely' THEN 2 ELSE 1 END;
$$;

COMMENT ON FUNCTION disposal.affinity_band(text) IS
  'The sort band for an affinity: 0 likely, 1 neutral, 2 unlikely. Lower sorts first.';

/* `updated_at` is set by whoever writes the row — the same convention every
 * other table in the disposal schema uses (there is no shared touch trigger, and
 * adding one here alone would be a second convention for one table). */
