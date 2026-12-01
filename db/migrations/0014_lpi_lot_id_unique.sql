-- =============================================================================
-- 0014_lpi_lot_id_unique.sql
-- The LPI Lot ID is an EXTERNAL key supplied by NSW LPI (not system-generated);
-- it must be unique across parcels so imported data always resolves to exactly
-- one parcel. The system's own parcel_number stays sequence-generated + unique.
-- Also allow import rows to be marked 'created' (new parcel from an unmatched
-- Lot ID).
-- =============================================================================

-- Enforce one ACTIVE parcel per LPI Lot ID (NULLs allowed; superseded/historical
-- parcels are excluded, matching how the importer matches active parcels only).
DROP INDEX IF EXISTS property.idx_parcel_lpi;
DROP INDEX IF EXISTS property.uq_parcel_lpi_lot_id;
CREATE UNIQUE INDEX IF NOT EXISTS uq_parcel_lpi_lot_id
    ON property.parcel (lpi_lot_id) WHERE lpi_lot_id IS NOT NULL AND status = 'active';
-- keep a plain index for lookups on any status
CREATE INDEX IF NOT EXISTS idx_parcel_lpi ON property.parcel (lpi_lot_id) WHERE lpi_lot_id IS NOT NULL;

-- Row outcome can now be 'created'.
ALTER TABLE imports.import_row DROP CONSTRAINT IF EXISTS import_row_status_check;
ALTER TABLE imports.import_row ADD CONSTRAINT import_row_status_check
    CHECK (status IN ('pending','matched','unmatched','error','applied','created','skipped'));
