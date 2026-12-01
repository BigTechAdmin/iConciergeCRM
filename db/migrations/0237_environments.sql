-- =============================================================================
-- 0237_environments.sql
--
-- A TEST ENVIRONMENT AND A PRODUCTION ENVIRONMENT, AND THE DATABASE KNOWING
-- WHICH ONE IT IS.
--
-- -----------------------------------------------------------------------------
-- THE FAILURE THIS SCHEMA EXISTS TO PREVENT
-- -----------------------------------------------------------------------------
-- A test environment is only useful with real data in it — a council rehearses
-- an upgrade, a rates run or a notification campaign against a copy of
-- production. So the test database holds every resident's email address, every
-- mobile number and every push subscription the council has.
--
-- Then somebody exercises the thing they came to test, and four thousand
-- residents receive a test notification.
--
-- The block that stops that is in the API (apps/api/src/common/outbound-guard.ts)
-- and is driven by LGERP_ENVIRONMENT in local-config.ps1. This migration adds
-- the three tables that make the block VISIBLE and give it a second opinion.
--
-- -----------------------------------------------------------------------------
-- 1. platform.environment_stamp — WHICH ENVIRONMENT IS THIS DATABASE?
-- -----------------------------------------------------------------------------
-- The process configuration says what the SERVER thinks it is. This says what
-- the DATABASE is, and the two are checked against each other before anything is
-- sent: outbound is permitted only when BOTH say production.
--
-- That closes the two mismatches neither source can see on its own:
--
--   * A production install accidentally pointed at the test database. The
--     process says production; the stamp says test; nothing is sent.
--   * A test install serving a database restored from production an hour ago,
--     which still carries production's stamp. The process says test; nothing is
--     sent. This is the ordinary state of affairs for the minutes between a
--     restore finishing and Refresh-Test re-stamping it, and it is exactly when
--     somebody is most likely to open the system and press something.
--
-- The stamp is only ever allowed to make the system SAFER: it can turn "send"
-- into "do not send" and never the other way round. It is emphatically NOT the
-- source of truth for the environment — it cannot be, because a test database is
-- a restored copy and a copied flag arrives saying "production".
--
-- HISTORY IS KEPT, NOT OVERWRITTEN. `superseded_at` records when a stamp stopped
-- being the current one, so "this database was production until Tuesday, when it
-- was refreshed into test" is answerable a year later. That is the question
-- asked after an incident, and an UPDATE in place cannot answer it.
--
-- -----------------------------------------------------------------------------
-- 2. platform.outbound_withheld — WHAT THE BLOCK STOPPED, WITH THE NUMBER IN IT
-- -----------------------------------------------------------------------------
-- A silent block teaches a council that the notification feature works when it
-- has never been exercised. So every refusal is written here, and the test run
-- can say "this would have sent 4,000 emails and sent none".
--
-- `recipient` is DELIBERATELY MASKED before it arrives (redactTarget in
-- outbound-guard.ts): enough to recognise a recipient, not enough to contact
-- them. A ledger that proves nothing was sent does not need to be a second copy
-- of the contact register, and a test system is the last place to build one.
--
-- -----------------------------------------------------------------------------
-- 3. platform.environment_refresh — THE OPERATION, AND ONE AT A TIME
-- -----------------------------------------------------------------------------
-- Refreshing test from production is the dangerous operation: it is the moment
-- production contact details land in a system whose entire purpose is to be
-- experimented with. Two of them running at once means one pg_restore's tables
-- being dropped underneath another, so the schema enforces one in flight.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. The stamp
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.environment_stamp (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Lower-case, sanitised, the same normalisation the API applies to
  -- LGERP_ENVIRONMENT: 'production', 'test', 'training', …
  environment    text        NOT NULL,
  stamped_at     timestamptz NOT NULL DEFAULT now(),
  -- Who or what applied it: 'seed', 'refresh-test', 'environment-stamp.js',
  -- or a staff user id. Free text on purpose — the stampers are scripts, not
  -- rows in platform.user, and a foreign key would make the honest answer
  -- unrepresentable.
  stamped_by     text        NOT NULL DEFAULT 'unknown',
  -- Why. "Refreshed from production backup lgerp_production_2026-09-10_0200.dump,
  -- contact details KEPT" is the sentence somebody needs a year later.
  note           text,
  -- NULL means "this is the stamp in force". See the two partial indexes below.
  superseded_at  timestamptz,
  CONSTRAINT environment_stamp_env_chk CHECK (environment ~ '^[a-z0-9][a-z0-9 _-]{0,31}$')
);

-- TWO PARTIAL UNIQUE INDEXES, NOT ONE COMPOSITE UNIQUE.
--
-- `superseded_at IS NULL` is what "current" means here, and NULL is meaningful:
-- a composite UNIQUE (environment, superseded_at) would enforce nothing at all,
-- because in SQL two NULLs are not equal — the very rows that must be unique are
-- the ones such a constraint ignores. So the rule is written twice, each half
-- saying a different true thing:
--
--   * only ONE stamp may be in force at any moment (this is the safety rule the
--     outbound guard reads: an ambiguous answer would have to be resolved by a
--     guess, and the guess that sends is the one that cannot be undone);
--   * and an environment name may appear in force at most once, which makes the
--     first rule's violation impossible to reach by a second route and gives a
--     clearer error when a script tries.
CREATE UNIQUE INDEX IF NOT EXISTS uq_environment_stamp_current
  ON platform.environment_stamp ((true)) WHERE superseded_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_environment_stamp_current_name
  ON platform.environment_stamp (environment) WHERE superseded_at IS NULL;

-- The history read: "what was this database, and when did it change?"
CREATE INDEX IF NOT EXISTS idx_environment_stamp_history
  ON platform.environment_stamp (stamped_at DESC);

-- -----------------------------------------------------------------------------
-- 2. The withheld ledger
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.outbound_withheld (
  id           bigserial PRIMARY KEY,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  -- The environment that refused it, as the API saw it at the time. Recorded
  -- rather than derived, because the whole point of this table is to be readable
  -- after the environment has been re-stamped.
  environment  text        NOT NULL,
  -- 'email', 'sms', 'push', 'push-native', 'payment-gateway' — or whatever a
  -- future sender calls itself. DELIBERATELY NOT A CHECK CONSTRAINT: the guard
  -- blocks channels it has never heard of, and a constraint here would make the
  -- record of that block fail to insert. The ledger must be able to write down
  -- the surprise it just prevented.
  channel      text        NOT NULL,
  -- Masked before it gets here. Never a usable address. See the header.
  recipient    text,
  -- The subject line or notice title, so staff can tell which run it was.
  summary      text,
  reason       text
);

CREATE INDEX IF NOT EXISTS idx_outbound_withheld_recent
  ON platform.outbound_withheld (occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_outbound_withheld_channel
  ON platform.outbound_withheld (channel, occurred_at DESC);

-- -----------------------------------------------------------------------------
-- 3. The refresh log
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.environment_refresh (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at      timestamptz NOT NULL DEFAULT now(),
  -- NULL while it is running. See the partial unique index below.
  finished_at     timestamptz,
  source_label    text NOT NULL,          -- the production database it came from
  backup_file     text,                   -- the dump that was restored
  -- The decision that has a real cost either way, recorded so nobody has to
  -- remember it: 'kept' or 'scrambled'. See refresh-test-windows.ps1.
  contact_handling text,
  outcome         text,                   -- 'ok' | 'failed' | free text
  detail          text,
  CONSTRAINT environment_refresh_contact_chk
    CHECK (contact_handling IS NULL OR contact_handling IN ('kept', 'scrambled'))
);

-- The SECOND partial unique index, and a different reason from the first.
--
-- `finished_at IS NULL` means "still running". Two refreshes at once means one
-- pg_restore dropping the tables another is writing into, and the result is a
-- test database that is neither of the two things it was copied from. A
-- composite UNIQUE could not express this: the column that distinguishes a
-- running refresh from a finished one is NULL exactly when the constraint needs
-- to bite.
CREATE UNIQUE INDEX IF NOT EXISTS uq_environment_refresh_in_flight
  ON platform.environment_refresh ((true)) WHERE finished_at IS NULL;

-- -----------------------------------------------------------------------------
-- 4. A delivery that was WITHHELD is not a delivery that FAILED
-- -----------------------------------------------------------------------------
-- property.notification_delivery.status was ('queued','delivered','failed',
-- 'skipped'). A notice the test environment refused to send is none of those:
--
--   * 'failed' is a red mark against a council that did nothing wrong, and it is
--     RETRYABLE — the job queue would back off and try again, four times, and
--     dead-letter something that was never going to send. A queue full of
--     dead-lettered notices is how staff learn to stop reading the queue.
--   * 'skipped' means "we had no way to reach them" (no mobile number, no
--     device). This resident is perfectly reachable. Recording it as skipped
--     loses the one fact worth keeping.
--
-- 'withheld' says what happened: we could have reached them, and deliberately
-- did not, because this is not the real system. It is terminal — see
-- deliverOne() in notifications.service.ts.
ALTER TABLE property.notification_delivery DROP CONSTRAINT IF EXISTS notification_delivery_status_chk;
ALTER TABLE property.notification_delivery
  ADD CONSTRAINT notification_delivery_status_chk
  CHECK (status IN ('queued', 'delivered', 'failed', 'skipped', 'withheld'));
