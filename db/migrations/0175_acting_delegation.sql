-- =============================================================================
-- 0175 — Acting staff member (delegation) on the employee profile.
--   A staff member can nominate another to act in their place for a date range
--   (Manage My Profile → Acting Details), e.g. while on leave.
-- Idempotent.
-- =============================================================================
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS acting_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS acting_from date;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS acting_to   date;
