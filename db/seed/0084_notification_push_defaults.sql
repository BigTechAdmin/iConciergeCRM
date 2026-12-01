-- =============================================================================
-- 0084_notification_push_defaults.sql — push in the shipped catalogue's defaults.
--
-- Migrations run BEFORE seeds, so on a FRESH install migration 0190's UPDATE
-- runs against a notification_category table with nothing in it yet and quietly
-- does nothing. Seed 0080 exists for exactly that reason (it says so in its own
-- header, and seed 0076 before it), and this file is the same trap for the same
-- table one channel later.
--
-- Seed 0080's INSERT is `ON CONFLICT (code) DO NOTHING`, so it will not add push
-- to a catalogue it already created; this runs afterwards and sets it.
--
-- WHY SERVICE UPDATES AND NOTHING ELSE
-- -----------------------------------------------------------------------------
-- Push is the most interruptive of the four channels — it lands on a locked
-- screen without being asked for — so the default has to be the narrowest
-- reading of what a resident agreed to when they switched push on at all.
--
--   * My Service updates: yes. These are the resident's own business with the
--     council, and "tell me when something happens to my report" is the reason
--     anybody turns push on. It already defaults to email for the same reason.
--   * Events & alerts, General: no. A phone that buzzes for every road closure
--     in the LGA gets the app deleted, and the resident loses the updates about
--     their own requests along with it. Both are one switch away on the
--     Notification Settings screen for anyone who wants them.
--
-- Nothing here subscribes anybody to anything: with no device subscribed, the
-- push channel has nowhere to go and every send is recorded as `skipped`.
--
-- Idempotent, and narrowed to the value seed 0080 ships so a council that has
-- already chosen its own channels is never overwritten.
-- =============================================================================
UPDATE property.notification_category
   SET default_channels = ARRAY['inapp','email','push']::text[]
 WHERE code = 'service_updates'
   AND default_channels = ARRAY['inapp','email']::text[];
