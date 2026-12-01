-- =============================================================================
-- 0093_sr_catalogue_gaps_and_synonyms.sql
--   The resident AI intake is only ever as good as the catalogue it matches
--   against. Two faults in that catalogue, neither of them in any code:
--
--   1. "broken streetlight" classified as **Bin - Repair or Replace**, because
--      that type's synonyms literally contained the bare word `Broken` and
--      there was **no street-lighting request type at all**. A generic
--      adjective used by exactly ONE type is the worst possible synonym: IDF
--      gives a rare term the highest weight, and the on-device engine requires
--      a strong (name or synonym) hit — so `Broken` alone both qualified the
--      type and outscored everything else. It would have captured broken
--      footpaths, broken fences and broken playground equipment just as
--      happily.
--
--      The synonyms below therefore carry no bare adjective or bare verb. Every
--      one names the THING ("wheelie bin", "streetlight", "bollard") or a
--      distinctive pairing ("bin damaged", "light out"). The engine has a
--      matching guard — GENERIC_TERMS in portal.service.ts — so a generic word
--      can still add to a score but can never on its own make a type eligible.
--      Belt and braces: the list is fixed here, and the mechanism that let one
--      word dominate is closed there.
--
--   2. Things a NSW council obviously does, with nowhere to lodge them: street
--      lighting, public place bins, playground equipment, street signs and
--      line-marking, kerb and gutter, blocked drains, overgrown council land,
--      dead animals and fencing/guardrails. Ten types, all of them the sort of
--      request a resident makes in the flagship module.
--
--   Applied as a seed rather than a migration because it edits and extends
--   SEEDED reference rows, which migrations run too early to see. Idempotent:
--   inserts are keyed on code, the synonym corrections are stated absolutely.
-- =============================================================================

-- --- 1. The missing request types --------------------------------------------
INSERT INTO property.sr_request_type
  (code, category_id, name, public_description, synonyms, sla_minutes, response_minutes,
   action_group_id, org_unit_id, is_possible_hazard, is_possible_claim, sort_order)
SELECT v.code, c.id, v.name, v.descr, v.syn, v.days*24*60, v.resp*60, ag.id, ag.org_unit_id, v.hazard, v.claim, v.so
FROM (VALUES
  -- Street lighting. In NSW the poles are usually the electricity distributor's
  -- and the council reports the fault and pays for the light, so this is a
  -- referral type — but a resident still lodges it here, and until now could not.
  ('STREET_LIGHT',  'ROADS',     'Street Lighting Fault',
   'Report a street light that is out, flickering, damaged or on during the day. We pass the fault to the electricity distributor and track it until it is fixed.',
   'Streetlight, Street light, Streetlamp, Street lamp, Lamp post, Lighting, Light out, Light flickering, Globe, Luminaire, Pole light, Dark street', 10, 24, 'WORKS', false, false, 155),

  ('PUBLIC_BIN',    'WASTE',     'Public Place Bin - Overflowing or Damaged',
   'Report a public litter bin in a street, park or reserve that is overflowing, damaged or missing.',
   'Overflowing bin, Overflowing, Litter bin, Public bin, Street bin, Park bin, Bin overflowing, Bin full, Rubbish bin overflowing', 3, 8, 'WASTE', false, false, 245),

  ('PLAYGROUND',    'PARKS',     'Playground Equipment Fault',
   'Report damaged or unsafe playground equipment, soft-fall or park furniture.',
   'Playground, Play equipment, Swing, Slide, Climbing frame, Soft fall, Softfall, See saw, Monkey bars', 5, 8, 'WORKS', true, true, 285),

  ('SIGN_LINE',     'ROADS',     'Street Sign / Line-marking Maintenance',
   'Report a missing, damaged or obscured street sign, or faded line-marking.',
   'Street sign, Road sign, Signpost, Sign post, Stop sign, Give way sign, Line marking, Linemarking, Road marking, Speed sign', 15, 48, 'WORKS', true, false, 175),

  ('KERB_GUTTER',   'ROADS',     'Kerb & Gutter Damage',
   'Report damaged or collapsed kerb and gutter.',
   'Kerb, Curb, Gutter, Kerb and gutter, Kerbing, Kerb crossing, Gutter collapsed', 20, 48, 'WORKS', true, true, 165),

  ('DRAIN_BLOCK',   'DRAINAGE',  'Blocked Drain or Stormwater Pit',
   'Report a blocked stormwater drain, pit or grate.',
   'Blocked drain, Drain blocked, Stormwater pit, Pit, Grate, Gully, Drain, Culvert, Water pooling, Ponding', 5, 8, 'WORKS', true, false, 145),

  ('OVERGROWN',     'TREES',     'Overgrown Vegetation on Council Land',
   'Report long grass, overgrown vegetation or a plant obstructing a footpath, sign or sight line on council land.',
   'Overgrown, Long grass, Grass, Mowing, Slashing, Vegetation, Overhanging, Obstructing footpath, Weeds on nature strip', 14, 48, 'ENV', false, false, 265),

  ('DEAD_ANIMAL',   'ANIMALS',   'Dead Animal Removal',
   'Report a dead animal on a road, footpath or council land.',
   'Dead animal, Dead dog, Dead cat, Dead kangaroo, Roadkill, Road kill, Carcass, Deceased animal', 1, 4, 'WORKS', true, false, 55),

  ('FENCE_RAIL',    'PARKS',     'Council Fence, Guardrail or Bollard Damage',
   'Report a damaged council fence, handrail, guardrail or bollard.',
   'Fence, Fencing, Guardrail, Guard rail, Handrail, Hand rail, Balustrade, Bollard, Barrier, Post and rail', 10, 24, 'WORKS', true, true, 288),

  ('VERMIN',        'ENVHEALTH', 'Vermin or Pest Complaint',
   'Report rats, mice, cockroaches or other pests on council land or at a premises.',
   'Vermin, Rats, Rat, Mice, Mouse, Rodents, Cockroaches, Cockroach, Pests, Infestation', 7, 24, 'HEALTH', false, false, 115)
) AS v(code, cat_code, name, descr, syn, days, resp, ag_code, hazard, claim, so)
JOIN property.sr_category c ON c.code = v.cat_code
JOIN property.sr_action_group ag ON ag.code = v.ag_code
ON CONFLICT (code) DO NOTHING;

-- Standard workflow + responsible email, exactly as 0029 does for its own rows.
UPDATE property.sr_request_type t
   SET workflow_id = (SELECT id FROM property.sr_workflow WHERE code='standard'),
       responsible_email = COALESCE(t.responsible_email, (SELECT email FROM property.sr_action_group ag WHERE ag.id = t.action_group_id))
 WHERE t.workflow_id IS NULL;

-- Every one of these is something a resident reports themselves, so all ten are
-- offered in the app. A council that would rather take them at the counter turns
-- them off in the catalogue screen.
UPDATE property.sr_request_type
   SET is_public = true
 WHERE code IN ('STREET_LIGHT','PUBLIC_BIN','PLAYGROUND','SIGN_LINE','KERB_GUTTER',
                'DRAIN_BLOCK','OVERGROWN','DEAD_ANIMAL','FENCE_RAIL','VERMIN');

-- --- 2. Synonyms that were doing the wrong job -------------------------------
-- Stated absolutely rather than as an edit, so an install that has already been
-- seeded is corrected and a re-run is a no-op. Each replaces a bare adjective or
-- a word now claimed by a new, more specific type.
UPDATE property.sr_request_type SET synonyms = v.syn
  FROM (VALUES
    -- 'Broken' — the whole bug. Also 'Missing' and 'Repair', which are just as
    -- generic and would have been next. The thing itself is what identifies it.
    ('BIN_REPAIR',    'Bin, Wheelie bin, Rubbish bin, Recycling bin, Green bin, Red lid, Yellow lid, Bin damaged, Bin cracked, Bin stolen, Replacement bin, New lid, Wheels'),
    -- 'Repair' and 'Surface' were shared with Footpath; 'Road' stays because the
    -- expansion table maps "pothole" onto it and it is genuinely this type's word.
    ('POTHOLE',       'Pothole, Pot hole, Road surface, Roadway, Bitumen, Asphalt, Crumbling road, Uneven road, Road damage, Road'),
    -- 'Trip' and 'Repair' out; the surface and its names in.
    ('FOOTPATH',      'Footpath, Foot path, Path, Pavement, Sidewalk, Walkway, Paver, Pavers, Concrete slab, Trip hazard, Uneven footpath'),
    -- 'Missing' out (it was competing with Bin - Repair for the same word).
    ('MISSED_BIN',    'Missed bin, Missed collection, Bin not collected, Not emptied, Unemptied, Skipped, Collection missed, Garbage not collected'),
    -- 'Abandoned' and 'Car' are the identifying words; 'Vehicle' alone is too
    -- broad next to Illegal Parking, so it is paired.
    ('ABANDONED_VEH', 'Abandoned car, Abandoned vehicle, Dumped car, Dumped vehicle, Derelict car, Unregistered car, Wreck, Abandoned, Car, Vehicle'),
    ('ILLEGAL_PARK',  'Illegal parking, Parked illegally, Blocking driveway, Double parked, No standing, Parking fine, Parking, Parked'),
    -- 'Branch' and 'Overhang' stay (they name the thing); 'Prune' is the action
    -- but is specific to trees, so it is safe.
    ('TREE_MAINT',    'Tree, Branch, Fallen branch, Fallen tree, Tree branch, Overhanging branch, Overhang, Prune, Pruning, Limb, Dead tree, Tree down'),
    ('GRAFFITI',      'Graffiti, Tagging, Tagged, Tag, Spray paint, Spray painted, Vandalism, Defaced'),
    -- 'Playground' and 'Grass' now belong to the new, specific types.
    ('PARK_MAINT',    'Park, Reserve, Sportsground, Oval, Park furniture, Park seat, Picnic table, BBQ, Barbecue, Park toilet'),
    ('ILLEGAL_DUMP',  'Illegal dumping, Dumped rubbish, Dumping, Fly tipping, Flytipping, Dumped mattress, Dumped furniture, Rubbish dumped'),
    ('STORMWATER',    'Stormwater, Storm water, Runoff, Run off, Overland flow, Flooding, Flood, Water flowing, Drainage'),
    ('BIN_NEW',       'Extra bin, Additional bin, New bin, Second bin, Larger bin, Bigger bin, Upsize bin, Downsize bin, Bin request'),
    ('BUS_SHELTER',   'Bus shelter, Bus stop, Bus seat, Shelter'),
    ('BIKEWAY',       'Bikeway, Bike path, Cycleway, Cycle path, Shared path, Bike lane'),
    ('CARPARK_MAINT', 'Carpark, Car park, Parking area, Parking bay, Car park line marking, Car park surface'),
    ('NOXIOUS_WEEDS', 'Noxious weeds, Weeds, Biosecurity, Priority weed, Blackberry, Lantana, Serrated tussock')
  ) AS v(code, syn)
 WHERE property.sr_request_type.code = v.code
   AND property.sr_request_type.synonyms IS DISTINCT FROM v.syn;
