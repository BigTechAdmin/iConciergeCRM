-- =============================================================================
-- 0471: the state packs (the Market Leadership Requirements, ML-10 to ML-15;
-- build 13d).
--
-- The rules that differ by state (the rating Act and basis, the state levy on
-- the notice, the valuation file, the fines agency, the animal law, the records
-- authority and the statement framework) ship in the code, each marked
-- "awaiting practitioner check". This table is where a council records that a
-- practitioner has read one area against the law in force: who, when, and
-- their reference. A check belongs to a state, so a council that changes state
-- starts again with every area awaiting a check.
-- Additive: nothing that exists changes.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.jurisdiction_check (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state        text NOT NULL,
  area         text NOT NULL,
  checked_by   uuid,
  checked_name text NOT NULL,
  checked_role text,
  checked_on   date NOT NULL,
  reference    text,
  note         text,
  recorded_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT jurisdiction_check_uq UNIQUE (state, area),
  CONSTRAINT jurisdiction_check_area_chk CHECK (area IN ('rating','levy','valuation','fines','animals','records','statements')),
  CONSTRAINT jurisdiction_check_state_chk CHECK (state IN ('NSW','VIC','QLD','SA','WA','TAS','NT','ACT'))
);
DROP TRIGGER IF EXISTS trg_audit_jurisdiction_check ON property.jurisdiction_check;
CREATE TRIGGER trg_audit_jurisdiction_check AFTER INSERT OR UPDATE OR DELETE ON property.jurisdiction_check FOR EACH ROW EXECUTE FUNCTION audit.log_change();
