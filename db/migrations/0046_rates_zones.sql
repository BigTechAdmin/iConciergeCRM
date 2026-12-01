-- =============================================================================
-- 0046_rates_zones.sql  —  Differential rating by zone / locality.
--
-- NSW councils rate differentially not only by category (Residential, Business,
-- Farmland, Mining) but by locality / sub-category — e.g. Residential-Town vs
-- Residential-Rural, Business-CBD vs Business-Industrial. This adds a rating
-- ZONE dimension that combines with the category to select the rate:
--   * rating_zone            — a locality / differential zone (Town, Rural, CBD…).
--   * rate_assessment.rating_zone_id — the assessment's zone.
--   * rate_config.rating_zone_id     — a zone-specific rate rule; a rule with a
--     NULL zone is the category default. At levy time the zone-specific rule is
--     used when it exists, otherwise the category default.
-- The rate_config uniqueness now includes the zone (NULLS NOT DISTINCT so there
-- is at most one category-default row per year × category × charge).
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.rating_zone (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text UNIQUE NOT NULL,
  name          text NOT NULL,
  jurisdiction  text NOT NULL DEFAULT 'NSW',
  description   text,
  is_active     boolean NOT NULL DEFAULT true,
  sort_order    int NOT NULL DEFAULT 100,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE property.rate_assessment
  ADD COLUMN IF NOT EXISTS rating_zone_id uuid REFERENCES property.rating_zone(id);
CREATE INDEX IF NOT EXISTS idx_rate_assessment_zone ON property.rate_assessment (rating_zone_id);

ALTER TABLE property.rate_config
  ADD COLUMN IF NOT EXISTS rating_zone_id uuid REFERENCES property.rating_zone(id);

-- Rework the uniqueness to include the zone. NULLS NOT DISTINCT (PG15+) keeps a
-- single category-default (zone NULL) row per year × category × charge.
ALTER TABLE property.rate_config DROP CONSTRAINT IF EXISTS uq_rate_config;
DROP INDEX IF EXISTS property.uq_rate_config;
CREATE UNIQUE INDEX IF NOT EXISTS uq_rate_config
  ON property.rate_config (financial_year_id, rating_category_id, rate_charge_id, rating_zone_id) NULLS NOT DISTINCT;

CREATE TRIGGER trg_ratingzone_ts BEFORE INSERT OR UPDATE ON property.rating_zone FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

DROP TRIGGER IF EXISTS trg_audit_rating_zone ON property.rating_zone;
CREATE TRIGGER trg_audit_rating_zone AFTER INSERT OR UPDATE OR DELETE
  ON property.rating_zone FOR EACH ROW EXECUTE FUNCTION audit.log_change();
