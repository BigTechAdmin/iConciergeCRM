-- =============================================================================
-- 0094_sr_catalogue_place_words.sql
--   The mirror of 0093. That seed took the bare FAULT adjectives out of the
--   catalogue after "broken streetlight" classified as Bin - Repair or Replace.
--   This one takes out the bare PLACE words that were doing the same job from
--   the other side:
--
--       graffiti on the toilet block      -> Park / Reserve Maintenance
--       graffiti on the skate park wall   -> Park / Reserve Maintenance
--       graffiti in the car park          -> Carpark Maintenance
--       someone has tagged the bus shelter-> Bus Shelter Maintenance
--
--   The word naming the PLACE outscored the word naming the PROBLEM, so a
--   graffiti report — which in NSW carries a statutory removal timeframe, and is
--   one of the highest-volume requests a council gets — was routed to general
--   park maintenance and the graffiti crew never saw it.
--
--   The engine now states the rule once (a type matched only on place words
--   yields to a type matched on a problem word; sr-vocab.ts). This file fixes
--   the catalogue's own half of it, in three ways:
--
--   1. Synonyms that contributed ONLY a location word to a type whose subject is
--      not that location. "Park bin" and "Street bin" gave Public Place Bin the
--      words "park" and "street" at full synonym weight and added nothing —
--      "bin" already matches those phrases. "Road sign" and "Road marking" made
--      Street Sign / Line-marking score on every sentence containing "road": a
--      plain pothole report scored it 4. "Road kill" did the same for Dead
--      Animal Removal. Each is replaced by a form that keeps the recall and
--      drops the place word.
--
--   2. Place types that could only be recognised BY their place word. Park /
--      Reserve Maintenance had no word for the thing a resident actually names
--      ("the park bench is broken"), and Bus Shelter Maintenance had no word for
--      the parts of a shelter. Under the new rule a type matched only on a place
--      word still wins when nothing else matched — but it should win on its own
--      nouns when the resident gives them, not by tying with the graffiti type.
--
--   3. Three types a resident plainly reports themselves — a damaged bus
--      shelter, a carpark, a bikeway — were seeded is_public = false, so the
--      resident app had NOWHERE to lodge them. "The bus shelter roof is leaking"
--      returned no type at all. Same reasoning as 0093: a council that would
--      rather take these at the counter turns them off in the catalogue screen.
--
--   Applied as a seed rather than a migration because it edits SEEDED reference
--   rows, which migrations run too early to see. Every statement is stated
--   ABSOLUTELY rather than as an edit, so an install that has already been
--   seeded is corrected and a re-run is a no-op.
-- =============================================================================

-- --- 1 + 2. Synonym lists, stated absolutely ---------------------------------
UPDATE property.sr_request_type SET synonyms = v.syn
  FROM (VALUES
    -- The place words "park" and "street" are gone. "Litter bin", "Public bin"
    -- and the "Bin overflowing" pairings carry every phrasing they carried.
    -- ("Bin not emptied" is deliberately not among them: an unemptied bin is a
    --  missed collection, and it belongs to Missed Bin Collection alone.)
    -- The bare adjective "Overflowing" goes with them, for the reason 0093
    -- removed "Broken": one type owning a bare fault word is what lets a
    -- sentence about anything else land on it.
    ('PUBLIC_BIN',    'Litter bin, Public bin, Overflowing bin, Bin overflowing, Bin full, Rubbish bin overflowing, Bin needs emptying'),
    -- "Road sign" and "Street sign" were scoring this type on every sentence
    -- that mentioned a road or a street. Bare "Sign" recognises them all.
    ('SIGN_LINE',     'Sign, Signpost, Sign post, Stop sign, Give way sign, Speed sign, Sign obscured, Line marking, Linemarking, Faded line marking, Centre line'),
    -- "Road kill" gave this type the word "road"; the closed compound does not.
    ('DEAD_ANIMAL',   'Dead animal, Dead dog, Dead cat, Dead kangaroo, Dead possum, Roadkill, Carcass, Animal carcass, Deceased animal'),
    -- A park is recognised by its own furniture, not only by the word "park":
    -- "the park bench is broken" is now this type on the strength of "bench".
    ('PARK_MAINT',    'Park, Reserve, Sportsground, Oval, Park furniture, Park bench, Bench, Park seat, Picnic table, BBQ, Barbecue, Park toilet, Bubbler, Drinking fountain, Shade sail'),
    -- Likewise the parts of a shelter, so "the bus shelter roof is leaking" is
    -- this type on the strength of "roof" rather than only of "shelter".
    -- (No bare "glass": broken glass turns up on bikeways, in parks and on
    --  footpaths, and a shelter is already recognised by its own two words.)
    ('BUS_SHELTER',   'Bus shelter, Bus stop, Bus seat, Shelter, Shelter roof, Shelter panel, Timetable case'),
    -- Graffiti is reported everywhere and by many names. Nothing here is a
    -- place, so none of it can be outranked by one.
    ('GRAFFITI',      'Graffiti, Graffitti, Tagging, Tagged, Tags, Tag, Spray paint, Spray painted, Sprayed, Scrawled, Vandalism, Defaced'),
    -- "Obstructing footpath" handed this type the whole identity of Footpath
    -- Maintenance at full synonym weight, so "broken footpath" was a dead heat
    -- between a vegetation type and the footpath type. The description still
    -- says what it obstructs; the synonyms no longer claim another type's noun.
    -- Bare "Overhanging" goes for the same reason — it is Tree Maintenance's.
    ('OVERGROWN',     'Overgrown, Overgrown vegetation, Long grass, Grass, Grass needs cutting, Mowing, Slashing, Vegetation, Nature strip, Weeds on nature strip, Obstructing sight line')
  ) AS v(code, syn)
 WHERE property.sr_request_type.code = v.code
   AND property.sr_request_type.synonyms IS DISTINCT FROM v.syn;

-- --- 3. Types a resident reports but could not lodge --------------------------
UPDATE property.sr_request_type
   SET is_public = true
 WHERE code IN ('BUS_SHELTER', 'CARPARK_MAINT', 'BIKEWAY')
   AND kind = 'service'
   AND is_public IS DISTINCT FROM true;
