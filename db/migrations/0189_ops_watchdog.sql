-- =============================================================================
-- 0189_ops_watchdog.sql
--
-- The three tables that let LGERP say, out loud, that it is broken.
--
-- WHY
-- Every one of these failures was completely silent until now: the job queue
-- dead-lettering (so notices are never sent), email misconfigured (so every
-- notification fails), the disk filling, and — the expensive one — last night's
-- backup not running. Nothing recorded any of it, so the first person to find
-- out was a resident on the telephone, and in the backup case nobody found out
-- for two months.
--
-- Everything here is ADDITIVE and IDEMPOTENT. Nothing in the running system
-- reads these tables unless the watchdog is enabled, so applying this migration
-- on its own changes no behaviour at all.
--
--   1. platform.backup_run     — "did last night's backup work?", answerable.
--   2. platform.ops_check_state — one row per health check: current state, when
--                                 it changed, and when we last emailed about it.
--                                 THIS is what makes the cool-down survive a
--                                 restart, which is the difference between one
--                                 alert and one alert every minute forever.
--   3. platform.ops_event      — the alert log. Deliberately written whether or
--                                 not the email could be sent, because the thing
--                                 that is broken is quite often email itself.
--   4. platform.ops_alert_status — one row; the last attempt to send an alert
--                                 and how it went, so the System Health screen
--                                 can say "alerts are not reaching anyone".
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Backup runs
--
-- Written by backup-windows.ps1 after a dump has succeeded and been verified as
-- non-empty — never before, so a row here always means a file that existed and
-- had bytes in it. The API only ever reads it.
--
-- A row is small and a council takes one backup a night, so there is no
-- retention sweep on this table: 20 years of nightly backups is 7,300 rows, and
-- the history of when backups stopped and started is exactly the thing you want
-- when you are asking how long you have been unprotected.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.backup_run (
  id          bigserial PRIMARY KEY,
  finished_at timestamptz NOT NULL DEFAULT now(),
  status      text        NOT NULL DEFAULT 'success',   -- 'success' | 'failed'
  file_name   text,
  size_bytes  bigint,
  host        text,
  note        text
);
CREATE INDEX IF NOT EXISTS ix_backup_run_finished ON platform.backup_run (finished_at DESC);

-- ---------------------------------------------------------------------------
-- 2. Health check state
--
-- One row per check, keyed by a stable code ('database', 'backup', 'email', …).
--
-- `since` is when the CURRENT state began, which is what turns an alert from
-- "something is wrong" into "the queue has been stuck since 02:14". `fail_count`
-- is consecutive failures, so a single blip does not page anybody. `last_alert_at`
-- is the cool-down anchor and is written BEFORE the email is attempted — if the
-- process dies mid-send we lose one alert, which is far better than sending the
-- same alert every tick forever.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.ops_check_state (
  check_key     text PRIMARY KEY,
  label         text,
  ok            boolean     NOT NULL DEFAULT true,
  detail        text,
  since         timestamptz NOT NULL DEFAULT now(),
  last_run_at   timestamptz,
  last_ok_at    timestamptz,
  last_fail_at  timestamptz,
  fail_count    integer     NOT NULL DEFAULT 0,
  last_alert_at timestamptz,
  alert_count   integer     NOT NULL DEFAULT 0,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 3. Alert events
--
-- The visible record. `delivered` false with `delivery_error` set is the case
-- that matters most: it is how "email is broken" reaches a human, because the
-- alert about email cannot be emailed. The System Health screen reads this.
-- Pruned by the maintenance sweep (OPS_EVENT_RETENTION_DAYS, default 180).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.ops_event (
  id             bigserial PRIMARY KEY,
  at             timestamptz NOT NULL DEFAULT now(),
  check_key      text NOT NULL,
  kind           text NOT NULL,             -- 'alert' | 'recovered'
  detail         text,
  delivered      boolean NOT NULL DEFAULT false,
  delivery_error text
);
CREATE INDEX IF NOT EXISTS ix_ops_event_at ON platform.ops_event (at DESC);

-- ---------------------------------------------------------------------------
-- 4. Alert delivery status (single row)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.ops_alert_status (
  id              integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  last_attempt_at timestamptz,
  last_success_at timestamptz,
  last_error      text,
  recipients      text
);
INSERT INTO platform.ops_alert_status (id) VALUES (1) ON CONFLICT DO NOTHING;
