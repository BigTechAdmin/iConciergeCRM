-- ============================================================================
-- The two demo contacts who decline a channel, for an install that already has
-- the community register.
--
-- Seed 0060 now states consent for all ten sample contacts, but a seed recorded
-- as applied is never re-read, so a council already running this would keep the
-- ten all-consenting rows the old column default produced. This brings those
-- two rows into line so the audience preview's skip reasons are reachable in a
-- demo on an upgraded database as well as a fresh one.
--
-- Narrow on purpose. It matches on the exact fictitious name AND the demo
-- source string, so it cannot touch a contact a council entered or imported
-- itself, and it is inside the demo fence so `seed --clean` strips it entirely
-- for a real council. It does not touch the other eight, and migration 0282
-- deliberately does not rewrite anybody's stored consent.
-- ============================================================================

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)

UPDATE property.community_contact SET consent_sms = false
 WHERE first_name = 'Thomas' AND surname = 'Whitfield'
   AND source = 'Community Database import';

UPDATE property.community_contact SET consent_email = false, consent_sms = false
 WHERE first_name = 'Geoffrey' AND surname = 'Sullivan'
   AND source = 'Community Database import';

-- @demo-end
