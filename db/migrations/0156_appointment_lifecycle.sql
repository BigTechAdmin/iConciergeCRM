-- 0156: richer Customer Appointment lifecycle, matching the Concierge workflow:
--   Pending Confirmation → Confirmed → Checked in → Checked out (plus Cancelled / No show).
-- Adds the lifecycle timestamps, widens the status CHECK, and migrates any legacy
-- 'scheduled'/'completed' rows onto the new lifecycle. Idempotent.

ALTER TABLE property.appointment ADD COLUMN IF NOT EXISTS confirmed_at   timestamptz;
ALTER TABLE property.appointment ADD COLUMN IF NOT EXISTS checked_in_at  timestamptz;
ALTER TABLE property.appointment ADD COLUMN IF NOT EXISTS checked_out_at timestamptz;

-- Drop the old constraint, migrate existing rows, then add the new one so no row
-- is ever caught outside the allowed set mid-migration.
ALTER TABLE property.appointment DROP CONSTRAINT IF EXISTS appointment_status_chk;
UPDATE property.appointment SET status='pending_confirmation' WHERE status='scheduled';
UPDATE property.appointment SET status='checked_out'          WHERE status='completed';
ALTER TABLE property.appointment
  ADD CONSTRAINT appointment_status_chk
  CHECK (status IN ('pending_confirmation','confirmed','checked_in','checked_out','cancelled','no_show'));
ALTER TABLE property.appointment ALTER COLUMN status SET DEFAULT 'pending_confirmation';
