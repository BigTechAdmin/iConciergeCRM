-- ============================================================================
-- EVERY SERVICE REQUEST TYPE NOW STATES WHETHER A RESIDENT MAY LODGE IT.
--
-- Seed 0029 created the thirty-type catalogue without mentioning is_public, so
-- the column default (false) decided it for all thirty. That has since needed
-- FOUR retrofit seeds, each one finding the same thing again:
--
--   0034  14 codes made lodgeable
--   0093  10 more, plus the types the catalogue was missing
--   0094  BUS_SHELTER, CARPARK_MAINT, BIKEWAY - "were seeded is_public = false,
--         so the resident app had NOWHERE to lodge them"
--   0108  BEES_COUNCIL, the same discovery a fourth time
--
-- Four rounds of the same bug is a pattern, not bad luck, and the pattern is
-- that an OMITTED column reads exactly like a decision nobody has questioned.
-- Each of those four was found by a resident who could not report something,
-- which is the most expensive way to find it.
--
-- So this seed states the answer for all thirty codes explicitly, and
-- srtest.js now fails if a type carries neither a lodgeable flag nor a stated
-- reason to be counter-only. The point is not the flags, which were mostly
-- right by now. The point is that a fifth retrofit seed should not be possible.
--
-- ONE IS CHANGED:
--
--   BIN_NEW      "Bin - Additional or New", while BIN_REPAIR is lodgeable. A
--                resident asking for an extra bin is the plainest self-service
--                request in the product, and it carries a fee the app can take.
--
-- TWO MORE WERE CHANGED AND THEN CHANGED BACK, which is worth recording,
-- because the reasoning that produced them was wrong in an instructive way.
--
-- STORMWATER and NOISE_COM were made lodgeable on the same argument as BIN_NEW:
-- each has a sibling a resident CAN lodge (DRAIN_BLOCK, NOISE_RES), so sending
-- one to the app and the other to the counter looked like an inconsistency no
-- resident could guess. The gate disagreed, and it was right both times:
--
--   "there is flooding in my street"  db/nlutest.js already asserted, in words,
--     that "a blocked drain is lodgeable; the general stormwater assessment is
--     not, and must not capture this". The two are not siblings at all. A
--     blocked drain is a thing a resident can see and report; a general
--     stormwater run-off assessment is an engineering investigation of where
--     water goes across properties, and making it lodgeable let it swallow the
--     ordinary blocked-drain report.
--   "loud music from the premises next door"  went from residential noise to
--     industrial/commercial noise, which is a misroute: "next door" is a
--     neighbour, and the complaint would have landed with the commercial noise
--     officer. NOISE_RES being the resident's door is the whole point.
--
-- So the apparent inconsistency was a decision somebody had already taken and
-- written a test for, and the lesson is the one this seed exists for: an
-- omitted flag and a considered flag look identical from the outside, and
-- stating the decision is what tells them apart. They are stated below now.
--
-- TEN STAY COUNTER-ONLY, and now say why. These are regulatory complaints that
-- start an investigation and can end in a penalty notice or a prosecution,
-- where who complained is part of the evidence and the council wants the
-- intake taken by an officer. A resident is NOT left at a dead end: the AI
-- intake's referral (portal.service.ts §2b) names the type it matched and says
-- it is taken another way rather than silently handing back the next-best
-- lodgeable type, which is what it was built for after a bee swarm came back
-- as Overgrown Vegetation.
--
-- DOG_ATTACK is the one worth arguing about and is deliberately counter-only:
-- it needs a ranger dispatched now, and an app queue is the wrong channel for
-- an animal that is still loose. A council that disagrees changes it in the
-- request type editor, which is the right place for it to be a council's
-- decision rather than ours.
-- ============================================================================

UPDATE property.sr_request_type t SET is_public = v.lodgeable
FROM (VALUES
  -- ---- Lodgeable in the resident app --------------------------------------
  ('BIN_NEW',        true),   -- CHANGED: BIN_REPAIR is lodgeable; so is this
  ('ABANDONED_VEH',  true),
  ('ILLEGAL_PARK',   true),
  ('DOG_BARKING',    true),
  ('STRAY_ANIMAL',   true),
  ('BEES_COUNCIL',   true),
  ('NOISE_RES',      true),
  ('DEAD_ANIMAL',    true),
  ('VERMIN',         true),
  ('ILLEGAL_DUMP',   true),
  ('GRAFFITI',       true),
  ('OVERGROWN',      true),
  ('TREE_MAINT',     true),
  ('POTHOLE',        true),
  ('FOOTPATH',       true),
  ('KERB_GUTTER',    true),
  ('DRAIN_BLOCK',    true),
  ('STREET_LIGHT',   true),
  ('SIGN_LINE',      true),
  ('FENCE_RAIL',     true),
  ('BUS_SHELTER',    true),
  ('CARPARK_MAINT',  true),
  ('BIKEWAY',        true),
  ('PARK_MAINT',     true),
  ('PLAYGROUND',     true),
  ('MISSED_BIN',     true),
  ('BIN_REPAIR',     true),
  ('PUBLIC_BIN',     true),
  ('SEB_HIRE',       true),
  ('GENERAL_ENQ',    true),
  -- ---- Counter-only, on purpose ------------------------------------------
  -- Regulatory complaints: an investigation, a possible penalty notice or
  -- prosecution, and a complainant whose identity is part of the evidence.
  ('ASBESTOS',       false),
  ('ILLEGAL_BUILD',  false),
  ('ILLEGAL_USE',    false),
  ('TREE_ILLEGAL',   false),
  ('NOXIOUS_WEEDS',  false),
  ('WATER_POLL',     false),
  ('AIR_POLL_COM',   false),
  ('AIR_POLL_RES',   false),
  -- An investigation rather than a report. A general stormwater run-off
  -- assessment is an engineering question about where water goes across
  -- properties; DRAIN_BLOCK is the door for the thing a resident can see.
  -- db/nlutest.js asserts that "there is flooding in my street" must reach the
  -- blocked drain and not this.
  ('STORMWATER',     false),
  -- NOISE_RES is the resident's door for noise. Routing a neighbour's loud
  -- music to the commercial noise officer is a misroute, which is what making
  -- this lodgeable caused.
  ('NOISE_COM',      false),
  -- Needs a person dispatched now, not a queue.
  ('DOG_ATTACK',     false),
  ('POWER_LINE',     false)
) AS v(code, lodgeable)
WHERE t.code = v.code AND t.kind = 'service' AND t.is_public IS DISTINCT FROM v.lodgeable;
