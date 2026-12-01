-- =============================================================================
-- 0101_reserves.sql
--
-- Restricted reserves register. NSW councils hold externally restricted reserves
-- (developer contributions, unspent grants, water/sewer/DWM fund surpluses) and
-- internally restricted reserves (plant replacement, employee leave, etc.). Each
-- reserve tracks opening balance, transfers to and from, and closing — a
-- subsidiary of the GL restricted-reserve control accounts (3200 external / 3300
-- internal) that a council reconciles for the GPFS reserves note. Idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.reserve (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text UNIQUE NOT NULL,
  name            text NOT NULL,
  reserve_type    text NOT NULL DEFAULT 'external',   -- external | internal
  purpose         text,
  fund            text NOT NULL DEFAULT 'general',     -- general | water | sewer | dwm
  gl_account_code text,                                -- 3200 (external) / 3300 (internal)
  opening_balance numeric NOT NULL DEFAULT 0,
  status          text NOT NULL DEFAULT 'active',      -- active | closed
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reserve_type_chk CHECK (reserve_type IN ('external','internal')),
  CONSTRAINT reserve_fund_chk CHECK (fund IN ('general','water','sewer','dwm')),
  CONSTRAINT reserve_status_chk CHECK (status IN ('active','closed'))
);

CREATE TABLE IF NOT EXISTS property.reserve_movement (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reserve_id        uuid NOT NULL REFERENCES property.reserve(id) ON DELETE CASCADE,
  financial_year_id uuid REFERENCES property.financial_year(id),
  movement_type     text NOT NULL,                    -- transfer_to | transfer_from
  amount            numeric NOT NULL DEFAULT 0,
  movement_date     date NOT NULL DEFAULT current_date,
  reason            text,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reserve_movement_type_chk CHECK (movement_type IN ('transfer_to','transfer_from'))
);
CREATE INDEX IF NOT EXISTS idx_reserve_movement ON property.reserve_movement (reserve_id, movement_date);

DROP TRIGGER IF EXISTS trg_reserve_ts ON property.reserve;
CREATE TRIGGER trg_reserve_ts BEFORE INSERT OR UPDATE ON property.reserve FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
