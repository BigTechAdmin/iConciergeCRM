-- =============================================================================
-- 0152_referral_demo.sql — the two MAPPINGS the demo council makes, and the one
-- it deliberately does not show.
--
-- =============================================================================
-- WHY THIS IS A SEPARATE FILE FROM THE REGISTER
-- =============================================================================
-- 0151 seeds the REGISTER: fifteen organisations that exist in NSW, with the
-- numbers that reach them. That is safe to ship to every council because a row
-- there is invisible to every resident.
--
-- A MAPPING is different in kind. It is this council saying "a fallen power line
-- HERE is Ausgrid", and that is a statement only somebody who knows the area can
-- make. Shipping mappings to every install would mean a council in Armidale
-- telling residents to ring Sydney Water, which is worse than telling them
-- nothing because it sounds authoritative.
--
-- So the mappings live in a DEMO seed, beside the demo properties and the demo
-- customers, and a real council's own mappings are made on the screen. The
-- register arrives populated; the decisions do not.
--
-- =============================================================================
-- MAPPING ONE: THE POWER LINE, AND WHY IT IS THE RIGHT DEMONSTRATION
-- =============================================================================
-- "Power Line or Electrical Hazard" is a counter-only type: the council does not
-- take it in the app, because the council does not own a powerline. Until now a
-- resident who typed "there is a fallen power line in my street" was told the
-- council does not take that online and to phone the council — which is the one
-- answer that cannot help, because the council is going to tell them to phone
-- their distributor.
--
-- It is mapped to ALL THREE NSW electricity distributors, with a condition on
-- each, and that is the point rather than an oversight. A council is in exactly
-- one distribution area, so two of the three are wrong for any given council —
-- and this product cannot know which, because it has no boundary data and is not
-- going to acquire any. What it CAN do is show the resident all three with the
-- areas written out and let them read which is theirs, which is exactly what the
-- customer service officer does on the phone today.
--
-- A real council switches the other two off in the register, and then the
-- resident sees one. The demo leaves all three on so the "which one is mine"
-- journey is demonstrable, which is the harder half of the feature.
--
-- It is also a HAZARD type, so the answer carries "call 000 first if anyone is
-- in immediate danger" — and that sentence has to survive having three
-- authorities rather than one, which is why this mapping exists in the tests as
-- well as in the demo.
--
-- =============================================================================
-- MAPPING TWO: THE ONE THAT IS NOT SHOWN, WHICH PROVES THE DISTINCTION
-- =============================================================================
-- "Waterways Pollution" is mapped to the EPA and is deliberately NOT opted into
-- the resident browse list.
--
-- That is not an omission, it is the distinction the whole design rests on: THE
-- MAPPING IS THE KNOWLEDGE AND THE SWITCH IS ONLY PRESENTATION. A resident who
-- DESCRIBES an oil spill in the creek is told the EPA looks after it, because
-- the AI reads the mapping. A resident scrolling the list does not find
-- "Waterways Pollution", because the council has not put it there — and most
-- councils will not, since the council handles the small end of pollution itself
-- and only the serious end is the EPA's.
--
-- =============================================================================
-- FENCED AS DEMONSTRATION DATA, WHICH IS THE POINT OF THE FILE
-- =============================================================================
-- Everything below sits inside @demo-begin/@demo-end, so `node db/run.js seed
-- --clean` — the profile a real council installs with — drops it and the council
-- arrives with the register populated and NOTHING MAPPED. That is the correct
-- state for them: three distributors offered to a council that is in one of
-- them, seeded by us, would be this product telling residents something it does
-- not know.
--
-- The fences are at statement boundaries and there is no dollar-quoted block in
-- here, so stripDemo() can cut it cleanly. See the header of db/run.js.
--
-- Idempotent: ON CONFLICT DO NOTHING on the mappings, and the show flag is set
-- only for the one type, so a council that has changed either keeps its change.
-- =============================================================================

-- @demo-begin

-- --- The fallen power line: three distributors, one condition each -----------
INSERT INTO property.sr_type_referral (type_id, authority_id, applies_when, seq)
SELECT t.id, a.id, v.applies_when, v.seq
  FROM (VALUES
    ('AUSGRID',
     'if the street is in Sydney, on the Central Coast or in the Hunter',
     1),
    ('ENDEAVOUR',
     'if the street is in Sydney''s greater west, the Blue Mountains, the Illawarra or the Southern Highlands',
     2),
    ('ESSENTIAL',
     'if the street is anywhere else in regional or rural New South Wales',
     3)
  ) AS v(code, applies_when, seq)
  JOIN property.external_authority a ON a.code = v.code
 CROSS JOIN LATERAL (SELECT id FROM property.sr_request_type WHERE code = 'POWER_LINE') t
ON CONFLICT (type_id, authority_id) DO NOTHING;

/* SHOWN IN THE RESIDENT APP. This is the opt-in, and it is one type rather than
 * every non-public type for a reason worth repeating here: the non-public half
 * of this catalogue also holds Asbestos Complaint, Illegal Building Work, Dog
 * Attack and Illegal Business — the council's confidential intake categories.
 * Publishing the whole non-public list would enumerate them to anybody who can
 * make an account, so a type is opted in one at a time, deliberately. */
UPDATE property.sr_request_type
   SET show_as_referral = true
 WHERE code = 'POWER_LINE'
   AND show_as_referral = false;

-- --- Waterways pollution: mapped, and deliberately NOT shown ----------------
INSERT INTO property.sr_type_referral (type_id, authority_id, applies_when, seq)
SELECT t.id, a.id,
       'for a serious spill, a licensed premises, or large-scale dumping. The council handles small-scale litter and dumping itself.',
       1
  FROM property.external_authority a
 CROSS JOIN LATERAL (SELECT id FROM property.sr_request_type WHERE code = 'WATER_POLL') t
 WHERE a.code = 'EPA'
ON CONFLICT (type_id, authority_id) DO NOTHING;

-- @demo-end
