-- =============================================================================
-- 0109_sr_shared_subject_words.sql
--   The third member of the family 0093 and 0094 belong to, and the one that
--   produced the worst answer this catalogue has ever given:
--
--       a dog attacked my child   ->  Dead Animal Removal
--
--   0093 took the bare FAULT adjectives out of the catalogue ("Broken" was a
--   synonym of Bin - Repair or Replace, so "broken streetlight" was a bin job).
--   0094 took out the bare PLACE words ("Park" made a graffiti report a park
--   maintenance job). This file takes out the bare SUBJECT words: the noun
--   naming WHAT the request is about, shared by several types that differ only
--   in what is wrong with it.
--
--   "Dog" was a bare synonym of Dog Barking, of Dog Attack / Menacing and of
--   Stray / Roaming Animal, and it sat inside Dead Animal Removal's "Dead dog",
--   which the engine split into loose words. Four types, one word, and it is a
--   word that cannot possibly choose between them: it says the request is about
--   a dog and nothing more. So "a dog attacked my child" left three lodgeable
--   types finishing exactly level on that single word, and which one a resident
--   was shown came down to the order the rows arrived in. The word that DID say
--   what happened, "attacked", belonged to the one type in the group a resident
--   cannot lodge online, and the referral could not fire because the winner had
--   a problem word too. Its problem word was just the same one.
--
--   Every type below is now recognised by ITS OWN words: barking by "barking",
--   an attack by "attack", "bite" and "menacing", a stray by "stray", "roaming"
--   and "wandering". The engine half of the fix is in sr-vocab.ts (a multi-word
--   synonym now matches as a phrase, so "Dead dog" no longer hands out "dog";
--   verbs are stemmed, so "attacked" reaches "Attack") and in
--   portal.service.ts (two types level on the same word have not been told
--   apart by it). This is the catalogue half, and as with 0093 it is the more
--   important one: no amount of engine care rescues a catalogue that offers one
--   shared noun as four types' identity.
--
--   DOG ATTACK / MENACING STAYS OFF THE WEB FORM, deliberately, and this is the
--   opposite call to the one 0108 made for bees. Bees was the odd one out among
--   the non-lodgeable types: an ordinary maintenance job on council land. A dog
--   attack is not. It sits exactly where it belongs, beside asbestos, unlawful
--   use of premises and illegal building work: a regulatory matter the council
--   opens with a statement, investigates under the Companion Animals Act, and
--   may prosecute. It is also the one matter in the catalogue that may still be
--   happening while the resident is typing, and a queued web form is the wrong
--   channel for that. What was wrong was never that a resident could not lodge
--   it; it was that the app would not SAY SO, and instead offered to collect a
--   dead animal. It now names the service and tells the resident to phone
--   straight away. A council that would rather take dog attacks online turns
--   this one on in the catalogue screen, exactly as with every other type.
--
--   The remaining rows are the same class of bare word found while sweeping for
--   it, each one a noun or a state that says WHOSE or HOW BAD rather than WHAT,
--   and each one able to decide a request on its own:
--
--     • "Neighbour" (Noise Pollution - residential) named a person, not a
--       problem: "my neighbours dog bit me" was a residential noise complaint.
--     • "Water" (Waterways Pollution) captured every sentence containing the
--       word, including a resident reporting water pooling over a blocked pit.
--     • "Weeds" belonged to Biosecurity/ Noxious Weeds, which a resident may NOT
--       lodge, while Overgrown Vegetation on Council Land, which they may, had
--       it only inside a phrase. An ordinary mowing request was being referred
--       away from a form the resident was entitled to use. The bare word moves
--       to the lodgeable type; the biosecurity type keeps "noxious", "priority
--       weed", "declared weed" and its species names, which is what a declared
--       weed report actually says.
--     • "Hazard" and "Dumping" (Asbestos Complaint) named a risk and another
--       type's whole identity. Asbestos is recognised by "asbestos" and "fibro".
--       ("hazard" also joins GENERIC_TERMS in sr-vocab.ts, beside "dangerous"
--        and "unsafe", so no future catalogue can lean on it either.)
--
--   Applied as a seed rather than a migration because it edits SEEDED reference
--   rows, which migrations run too early to see. Every statement is stated
--   ABSOLUTELY rather than as an edit, so an install that has already been
--   seeded is corrected and a re-run is a no-op.
-- =============================================================================

UPDATE property.sr_request_type SET synonyms = v.syn
  FROM (VALUES
    -- Barking is what this type is. "Noise" was competing with the two noise
    -- pollution types for every noise complaint in the catalogue, and
    -- "Nuisance" named nothing at all.
    ('DOG_BARKING',   'Barking, Barking dog, Dog barking, Howling, Dog howling, Noisy dog, Whining dog'),
    -- The words a person uses when a dog has hurt someone or gone for them.
    -- "Bit" is paired ("Dog bit") rather than left bare, because a bare "bit" is
    -- the commonest three-letter word in English for a small amount of
    -- something; as a phrase it is safe and it is what people write.
    ('DOG_ATTACK',    'Dog attack, Dog attacked, Attack, Attacked, Attacking, Bite, Bitten, Dog bite, Dog bit, Bitten by a dog, Mauled, Savaged, Menacing, Menacing dog, Aggressive dog, Vicious dog, Dog rushed, Dangerous dog'),
    -- A stray is recognised by being loose, not by being a dog. "Loose dog" is
    -- deliberately absent: a menacing dog is usually loose as well, and the word
    -- pulled "there is a menacing dog on the loose" away from the attack type.
    ('STRAY_ANIMAL',  'Stray, Stray dog, Stray cat, Roaming, Roaming dog, Roaming cat, Wandering dog, Dog wandering, Lost dog, Dog off lead, Unrestrained dog'),
    -- Residential noise is recognised by the noise, never by who is making it.
    ('NOISE_RES',     'Noise, Noisy, Loud, Loud noise, Loud music, Party, Loud party, Air conditioner noise, Pool pump, Amplified music'),
    -- Pollution of a waterway, said the ways a resident says it.
    ('WATER_POLL',    'Water pollution, Polluted water, Creek, Creek polluted, Pollution, Spill, Oil spill, Chemical spill, Discharge, Sewage in the creek'),
    -- A declared weed is a biosecurity matter and says so; ordinary weeds are a
    -- mowing job and belong to the type below, which a resident may lodge.
    ('NOXIOUS_WEEDS', 'Noxious weeds, Noxious, Biosecurity, Priority weed, Declared weed, Blackberry, Lantana, Serrated tussock'),
    ('OVERGROWN',     'Overgrown, Overgrown vegetation, Long grass, Grass, Grass needs cutting, Mowing, Slashing, Vegetation, Weeds, Nature strip, Obstructing sight line'),
    ('ASBESTOS',      'Asbestos, Asbestos dumped, Asbestos sheeting, Fibro, Bonded asbestos, Friable asbestos'),
    -- Not a shared subject word: a consequence of reading synonyms as phrases,
    -- and it has to be fixed here rather than there. "Car park surface" now asks
    -- for all three words, and a resident who writes the closed compound ("the
    -- carpark surface is breaking up") had given two of them, so the phrase went
    -- unmatched and the request fell to the general road-surface type. The
    -- catalogue simply has to offer both spellings, which is what a synonym list
    -- is for.
    ('CARPARK_MAINT', 'Carpark, Car park, Carpark surface, Car park surface, Carpark line marking, Car park line marking, Parking area, Parking bay')
  ) AS v(code, syn)
 WHERE property.sr_request_type.code = v.code
   AND property.sr_request_type.synonyms IS DISTINCT FROM v.syn;
