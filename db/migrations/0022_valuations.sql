-- =============================================================================
-- 0022_valuations.sql
-- Property valuations (Valuer General & council): each row is a valuation event
-- carrying the standard value types at an effective date, with history.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.valuation (
    id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    property_id            uuid NOT NULL REFERENCES property.property(id) ON DELETE CASCADE,
    source                 text,            -- 'Valuer General','Council','Objection','Supplementary'
    valuation_type         text,            -- 'general','supplementary','objection'
    land_value             numeric,
    capital_improved_value numeric,
    site_value             numeric,
    annual_value           numeric,
    rental_value           numeric,
    effective_date         date,
    vg_reference           text,
    is_current             boolean NOT NULL DEFAULT true,
    notes                  text,
    created_at             timestamptz NOT NULL DEFAULT now(),
    created_by             uuid
);
CREATE INDEX IF NOT EXISTS idx_valuation_property ON property.valuation (property_id);
