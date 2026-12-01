-- =============================================================================
-- 0154_parking_demo.sql — parking areas for the demonstration council, drawn to
-- the SHAPE that published NSW resident parking schemes actually have.
--
-- =============================================================================
-- WHY THE SHAPE AND NOT SOMEBODY ELSE'S STREETS
-- =============================================================================
-- Several NSW councils publish their resident parking zones and the streets in
-- each, and it would have been easy to seed one of those lists. It would also
-- have been useless and slightly dishonest: the demonstration council in this
-- product is in Armidale, and a zone named after a street four hundred
-- kilometres away would be reference data about somebody else's council sitting
-- in a register an evaluator is meant to read.
--
-- What is worth copying is the SHAPE, because the shape is what breaks a parking
-- permit module, and the published lists contain all four of the hard cases. So
-- the demonstration areas below reproduce each one deliberately, on the
-- demonstration council's own streets:
--
--   1. A PLAIN WHOLE-STREET AREA. The ordinary case, which has to be answered
--      with no questions asked: a resident applies and is told their area.
--   2. A STREET IN TWO AREAS. Published zone lists routinely name the same
--      whole street in two, three or five zones at once. The module must report
--      the ambiguity and make somebody choose, rather than taking the first row
--      and issuing a permit for the wrong zone that the resident finds out
--      about from a fine.
--   3. AN AREA THAT IS PART OF A STREET, BY NUMBER. Resolvable with no human in
--      the loop, and the case that proves a range is actually applied rather
--      than ignored.
--   4. AN AREA THAT IS PART OF A STREET, IN WORDS. Published zones are commonly
--      defined as one street "between" two cross streets. A council that holds
--      its boundary as words and not numbers is the normal state of affairs,
--      and the module has to say "a person has to choose" instead of pretending
--      to have read a cross-street off a house number.
--
-- And one policy case, which is the fifth hard thing:
--
--   5. AN AREA WHERE THE ENTITLEMENT IS DIFFERENT. A scheme is typically
--      uniform except in a handful of named streets, where a property is
--      eligible for one permit and only if it has no off-street parking. That
--      single exception is why property.parking_entitlement exists, and seeding
--      an equivalent is what proves it works.
--
-- Fenced as demonstration data in full, so `node db/run.js seed --clean` leaves
-- a real council with the catalogue from seed 0153 and NO AREAS, which is the
-- correct state: nothing can be applied for until the council draws its own.
-- =============================================================================

-- @demo-begin

-- ---------------------------------------------------------------------------
-- The areas
-- ---------------------------------------------------------------------------
INSERT INTO property.parking_area (code, name, sign_text, description, notes, seq)
VALUES
  ('DEMO_CENTRAL', 'Central Armidale', 'Permit Holders Excepted',
   'The streets around the central business district, where the two-hour limits apply between 8.30am and 5.30pm Monday to Friday.',
   'The ordinary case: whole streets, one area, no ambiguity.', 10),
  ('DEMO_HOSPITAL', 'Hospital precinct', 'Authorised Resident Vehicles Excepted',
   'The streets near the hospital, where all-day parking by staff and visitors leaves residents with nowhere to put a car.',
   'Shares Rusden Street with Central Armidale, which is deliberate: the sign in the street decides, and the module must ask rather than guess.', 20),
  ('DEMO_UNIVERSITY', 'University end of Kentucky Street', 'Permit Holders Excepted',
   'The university end of Kentucky Street only, from number 100 to number 198.',
   'A part-street area defined by house numbers, so an address in it resolves exactly with nobody deciding anything.', 30),
  ('DEMO_SHOWGROUND', 'Showground side of Beardy Street', 'Permit Holders Excepted',
   'Beardy Street between the creek and the showground entrance.',
   'A part-street area the council holds as WORDS rather than numbers, which is the normal state of affairs and the case the module must refuse to guess at.', 40),
  ('DEMO_RIVERSIDE', 'Riverside', 'Authorised Resident Vehicles Excepted',
   'Poplar Avenue, where the street is too narrow for two-sided parking and the properties were built with off-street spaces.',
   'The entitlement exception: one permit, and only where the property has no off-street parking.', 50)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 1 and 2. Whole streets, including one street in two areas
-- ---------------------------------------------------------------------------
/* Kentucky Street and Rusden Street are both wholly in Central Armidale.
   Rusden Street is ALSO wholly in the Hospital precinct, which makes an address
   in Rusden Street genuinely ambiguous: both areas claim the whole street, the
   module has no basis to choose, and it says so. A resident reads the sign
   outside their own house and picks, which is what the council's customer
   service officer tells them to do on the phone today. */
INSERT INTO property.parking_area_street (area_id, street_id, house_from, house_to, segment_note)
SELECT a.id, s.id, NULL, NULL, NULL
  FROM (VALUES
    ('DEMO_CENTRAL', 'Kentucky', 'Armidale'),
    ('DEMO_CENTRAL', 'Rusden', 'Armidale'),
    ('DEMO_HOSPITAL', 'Rusden', 'Armidale'),
    ('DEMO_RIVERSIDE', 'Poplar', 'Elizabeth Hills')
  ) AS v(area_code, street_name, suburb)
  JOIN property.parking_area a ON a.code = v.area_code
  JOIN property.street s ON s.name = v.street_name AND s.suburb_name = v.suburb
ON CONFLICT (area_id, street_id, house_from, house_to, segment_note) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3. Part of a street, by house number
-- ---------------------------------------------------------------------------
/* 100 to 198 of Kentucky Street. Note that Kentucky Street is ALSO wholly in
   Central Armidale above, which is the interesting part: a property at number
   120 matches both, and the module prefers the NUMBER RANGE because a council
   that took the trouble to give numbers was being more specific. A property at
   number 12 matches only the whole-street row and resolves to Central Armidale.
   Both of those are answers, with nobody choosing anything, and that is the
   behaviour this pair of rows exists to demonstrate. */
INSERT INTO property.parking_area_street (area_id, street_id, house_from, house_to, segment_note)
SELECT a.id, s.id, '100', '198', NULL
  FROM property.parking_area a, property.street s
 WHERE a.code = 'DEMO_UNIVERSITY' AND s.name = 'Kentucky' AND s.suburb_name = 'Armidale'
ON CONFLICT (area_id, street_id, house_from, house_to, segment_note) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 4. Part of a street, in words
-- ---------------------------------------------------------------------------
/* The council knows where this area stops and it knows it as a pair of
   landmarks, not as a pair of numbers. So the mapping carries the words, the
   register screen flags it as needing review, and an address in Beardy Street
   resolves to NOTHING automatically: a person has to choose, and they are shown
   the council's own sentence to choose by.

   This is the row that would be most tempting to leave out of a demonstration,
   and it is the most important one in the file. A module that only ever met
   clean data would look finished. */
INSERT INTO property.parking_area_street (area_id, street_id, house_from, house_to, segment_note)
SELECT a.id, s.id, NULL, NULL, 'Between the creek bridge and the showground entrance, on both sides.'
  FROM property.parking_area a, property.street s
 WHERE a.code = 'DEMO_SHOWGROUND' AND s.name = 'Beardy' AND s.suburb_name = 'Armidale'
ON CONFLICT (area_id, street_id, house_from, house_to, segment_note) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 5. The area where the entitlement is different
-- ---------------------------------------------------------------------------
/* The shape published NSW schemes use for their own exception streets: a
   maximum of one permit, and only where the property has no off-street parking
   at all, so a property with one or more spaces is not eligible.

   The REASON is the load-bearing field. The module refuses the application with
   this sentence, so a resident at a property with a garage is told why rather
   than being told "not eligible", and the officer who takes the phone call has
   the same words in front of them. */
INSERT INTO property.parking_entitlement (permit_type_id, area_id, max_per_household, offstreet_rule, reason)
SELECT t.id, a.id, 1, 'refuse',
       'Poplar Avenue is too narrow for parking on both sides, and the properties in it were built with off-street spaces. One permit is issued per property, and only where the property has no off-street parking at all. A space you have leased or let somebody else use still counts as yours.'
  FROM property.permit_type t, property.parking_area a
 WHERE t.code = 'RESIDENT_PARK' AND a.code = 'DEMO_RIVERSIDE'
ON CONFLICT (permit_type_id, area_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- The demonstration fees, so an evaluator sees the tiering work
-- ---------------------------------------------------------------------------
/* Reference seed 0153 ships the four tiers at zero on purpose, because a fee
   nobody adopted must not be collected. A DEMONSTRATION council can have
   numbers, and these are the shape a published NSW table has: a second permit
   costing nearly three times the first is the policy rather than an accident,
   and an evaluator who applies twice should see it happen. */
UPDATE property.parking_fee pf
   SET amount = v.amount
  FROM (VALUES
    ('RESIDENT_PARK', 1, false, 81.00),
    ('RESIDENT_PARK', 2, false, 219.00),
    ('RESIDENT_PARK', 1, true, 35.00),
    ('RESIDENT_PARK', 2, true, 40.85),
    ('VISITOR_PARK', 1, false, 98.00),
    ('VISITOR_PARK', 1, true, 49.00),
    ('CARER_PARK', 1, false, 81.00),
    ('CARER_PARK', 1, true, 35.00)
  ) AS v(code, seq, conc, amount)
  JOIN property.permit_type t ON t.code = v.code
 WHERE pf.permit_type_id = t.id AND pf.from_seq = v.seq AND pf.concession = v.conc
   AND COALESCE(pf.amount, 0) = 0;

/* ---- THE VISITOR BOOK SIZES ------------------------------------------
   A fee row carrying `book_passes` IS a book option: this many days, this
   price. The demonstration council sells the three sizes NSW schemes commonly
   sell, because three sizes is what makes the difference between a book and
   a resident permit visible: a book is priced by how many days are in it,
   and a resident permit by which of the household's permits it is. */
INSERT INTO property.parking_fee (permit_type_id, from_seq, concession, amount, label, book_passes)
SELECT t.id, 1, false, v.amount, v.label, v.passes
  FROM (VALUES
    (5,  21.00, 'Five visitor parking days'),
    (10, 41.00, 'Ten visitor parking days'),
    (25, 98.00, 'Twenty-five visitor parking days')
  ) AS v(passes, amount, label)
  JOIN property.permit_type t ON t.code = 'VISITOR_PARK'
ON CONFLICT (permit_type_id, book_passes, concession) WHERE book_passes IS NOT NULL DO NOTHING;

/* And the yearly ceiling the books are counted against, which is on the
   PROPERTY and across every book it buys. */
UPDATE property.parking_type pt
   SET max_passes_per_year = 25
  FROM property.permit_type t
 WHERE t.id = pt.permit_type_id AND t.code = 'VISITOR_PARK'
   AND pt.max_passes_per_year IS NULL;

/* ---- WHICH AREAS THESE TYPES ARE ISSUED FOR --------------------------
   NOTHING, deliberately, and that is not an omission.

   `property.parking_type_area` restricts a permit type to named areas, and NO
   ROWS MEANS EVERY AREA. A council that runs ONE scheme — which is nearly all
   of them — wants every permit it configures offered everywhere it has drawn an
   area, without maintaining a join table to get there, and a council that draws
   a new area next year wants its permits issued in it without remembering this
   screen. So the demonstration install pins nothing, and the restriction is
   there for the council that genuinely needs it: two schemes from an
   amalgamation, or a type that exists in one precinct only. It is set per type
   on the parking rules screen. */

-- @demo-end
