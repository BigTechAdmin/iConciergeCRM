-- =============================================================================
-- 0117_venue_exclusions.sql — shared-use availability between venues. A booking
-- for one space can tie up others at the same time. Master↔sub-space exclusion
-- is automatic (booking the whole venue blocks its parts and vice-versa); this
-- table holds any *additional* mutual exclusions councils configure (e.g. two
-- adjoining rooms that share a divider, or a combined space vs its halves).
-- Symmetric — a pair is stored in both directions. Idempotent.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.venue_exclusion (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id          uuid NOT NULL REFERENCES property.venue(id) ON DELETE CASCADE,
  excludes_venue_id uuid NOT NULL REFERENCES property.venue(id) ON DELETE CASCADE,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (venue_id, excludes_venue_id),
  CONSTRAINT venue_exclusion_not_self CHECK (venue_id <> excludes_venue_id)
);
CREATE INDEX IF NOT EXISTS idx_venue_excl_v ON property.venue_exclusion (venue_id);
CREATE INDEX IF NOT EXISTS idx_venue_excl_e ON property.venue_exclusion (excludes_venue_id);
