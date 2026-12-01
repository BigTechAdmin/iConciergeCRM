-- =============================================================================
-- 0252_simulated_sms_delivery.sql
--
-- A TEXT MESSAGE THAT WAS SIMULATED IS NOT A TEXT MESSAGE THAT WAS DELIVERED.
--
-- -----------------------------------------------------------------------------
-- WHAT WAS WRONG
-- -----------------------------------------------------------------------------
-- `sendSms` in notifications.service.ts is a simulator, in every install of this
-- product. It writes the text to the resident's communications timeline and
-- nothing leaves the machine, and its own comment has said so honestly for a
-- long time. What it returned, though, was success, and `deliverOne` then wrote
-- `status='delivered'` over the top of it.
--
-- The recipients screen reads that column. It renders a green "Delivered" pill
-- per resident and a headline count under the heading "Text message", and the
-- comment above that summary says the first question it answers is "did the
-- texts go out?". It answered yes. Nothing had gone out, ever, for anybody.
--
-- This is the same defect as migration 0237's 'withheld' and it takes the same
-- shape of answer: the status vocabulary has to be able to say what happened.
--
--   * 'delivered' means it reached them.
--   * 'withheld'  means we could have reached them and deliberately did not,
--                 because this is the test environment.
--   * 'skipped'   means we had no way to reach them: no mobile, no device.
--   * 'simulated' means the council pressed Send, the resident was perfectly
--                 reachable, the message was recorded against them, and no
--                 phone rang, because this product has no SMS gateway.
--
-- 'simulated' is terminal, like 'withheld'. Retrying cannot change the answer:
-- the gateway does not exist, so four retries per resident would turn one
-- broadcast into four times as many dead-lettered jobs and teach staff to stop
-- reading the queue.
--
-- -----------------------------------------------------------------------------
-- WHY EXISTING ROWS ARE LEFT ALONE
-- -----------------------------------------------------------------------------
-- Every historical SMS row says 'delivered' and every one of them is wrong, so
-- the temptation is to rewrite them all. They are not rewritten, for one reason:
-- this migration cannot tell an SMS row written by the simulator from one
-- written by a live gateway a council may have wired in against a build of this
-- product we do not have. Rewriting a true row to say 'simulated' would be the
-- same class of error in the other direction, and it would be undetectable.
--
-- What the screens do instead is say it in the one place that is certainly
-- true: SMS is simulated in this build, stated wherever a notice is sent and
-- wherever its delivery is reported, for historical rows as well as new ones.
-- From this build on, new rows carry the honest status of their own.
--
-- -----------------------------------------------------------------------------
-- SAFE ON A POPULATED DATABASE
-- -----------------------------------------------------------------------------
-- notification_delivery is not a small table. It gains a row per recipient per
-- broadcast, so a council upgrading after a couple of years of rates notices and
-- overdue reminders has one row for every notice it has ever sent to anybody.
--
-- The check is added NOT VALID and VALIDATEd as a separate step, the shape 0243,
-- 0247, 0248 and 0249 all use: the difference between a scan under ACCESS
-- EXCLUSIVE (the whole table locked against readers while it runs, so the
-- resident portal's inbox and the recipients screen both stall) and a scan under
-- SHARE UPDATE EXCLUSIVE (staff and residents keep working). The new vocabulary
-- is a strict superset of the old one, so every existing row already satisfies it
-- by construction and validation cannot fail.
--
-- The separation earns its keep when this file is applied by hand with `psql -f`
-- against a restored copy, which is how an operator rehearses an upgrade: each
-- statement commits on its own, so the exclusive lock is released before the scan
-- begins. Applied through `db/run.js` the whole file is one transaction and the
-- lock is held to commit regardless, which is a reason to prefer the rehearsal
-- shape, not a reason to write the file the other way.
--
-- Idempotent.
-- =============================================================================

ALTER TABLE property.notification_delivery DROP CONSTRAINT IF EXISTS notification_delivery_status_chk;
ALTER TABLE property.notification_delivery
  ADD CONSTRAINT notification_delivery_status_chk
  CHECK (status IN ('queued', 'delivered', 'simulated', 'failed', 'skipped', 'withheld')) NOT VALID;
ALTER TABLE property.notification_delivery
  VALIDATE CONSTRAINT notification_delivery_status_chk;

COMMENT ON COLUMN property.notification_delivery.status IS
  'queued | delivered (it reached them) | simulated (recorded against them, but this build has no SMS gateway so no phone rang) | withheld (a test environment refused to send) | failed | skipped (no address or number to send to). Only ''delivered'' means the resident was actually contacted.';
