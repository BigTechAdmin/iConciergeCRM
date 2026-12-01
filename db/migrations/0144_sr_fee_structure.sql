-- =============================================================================
-- 0144_sr_fee_structure.sql — let a Service Request type price via a fee structure.
--
-- A request type already carries a single flat `fee_amount`. This lets it instead
-- point at a composable fee STRUCTURE (e.g. Special Event Bins), so lodging that
-- request collects the structure's drivers (bins, collections) as intake fields
-- and the fee is priced through the one engine — no per-module fee code.
-- =============================================================================

ALTER TABLE property.sr_request_type
  ADD COLUMN IF NOT EXISTS fee_structure_id uuid REFERENCES property.fee_structure(id) ON DELETE SET NULL;
