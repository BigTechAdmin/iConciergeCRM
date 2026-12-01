-- =============================================================================
-- 0166 — Timesheet per-day comment and absence flag.
-- Each day can carry a free-text comment and be marked as "not in" (absent),
-- so staff can note why a day has no hours (leave, sick, RDO, public holiday).
-- (timesheet_entry.note already exists for the comment.) Idempotent.
-- =============================================================================

ALTER TABLE property.timesheet_entry ADD COLUMN IF NOT EXISTS is_absent boolean NOT NULL DEFAULT false;
