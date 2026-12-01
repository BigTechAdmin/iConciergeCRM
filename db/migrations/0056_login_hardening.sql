-- 0056_login_hardening.sql  —  Failed-login lockout.
--
-- Adds per-account tracking so repeated wrong passwords lock the account for a
-- cooling-off period (defence against password guessing). The application resets
-- the counter on a successful sign-in and clears the lock once it expires.

ALTER TABLE platform.app_user
  ADD COLUMN IF NOT EXISTS failed_login_count int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until timestamptz;
