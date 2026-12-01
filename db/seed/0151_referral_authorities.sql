-- =============================================================================
-- 0151_referral_authorities.sql — the authorities a NSW council actually deals
-- with, as reference data.
--
-- =============================================================================
-- WHY THIS IS SEEDED AT ALL, AND WHY IT IS SAFE TO SEED
-- =============================================================================
-- A council opening an empty screen headed "other authorities" has to type
-- fourteen organisations, their phone numbers and their after-hours numbers out
-- of a laminated sheet behind the counter, and will not. So the register arrives
-- populated with the organisations that exist.
--
-- Seeding it is safe because A ROW HERE IS NOT VISIBLE TO ANY RESIDENT. Nothing
-- reaches the app until the council POINTS ONE OF ITS OWN REQUEST TYPES at an
-- authority (property.sr_type_referral), which is a deliberate act by somebody
-- who knows their own area. The register is a list of possibilities; the mapping
-- is the decision.
--
-- =============================================================================
-- THE COUNCIL MUST STILL TURN OFF THE ONES THAT ARE NOT THEIRS
-- =============================================================================
-- These cover the state. Water is the clearest case: Sydney Water serves
-- greater Sydney, Hunter Water the Hunter, and most of regional NSW is served by
-- the council itself through a council-owned water utility — which is why water
-- billing is a module in this product. A council in the New England has no
-- dealings with Sydney Water at all.
--
-- Electricity is the same shape with three distributors by region, and there is
-- no overlap: a council is in exactly one of them.
--
-- So `is_active` is the council's own answer to "does this one serve us", and
-- the setting-up screen says so. They are seeded ACTIVE because an inactive
-- register looks broken and because, again, nothing is shown to a resident until
-- a type is mapped.
--
-- =============================================================================
-- THE NUMBERS ARE THE PUBLISHED FAULT LINES
-- =============================================================================
-- Every number below is an organisation's own published fault or emergency line,
-- of the kind printed on a bill and on the side of a van. They are reference
-- data and they change; the register is editable for exactly that reason, and
-- the delivery note tells a council to check them against the current bills
-- before pointing a request type at one. A wrong number on a burst main at two in
-- the morning is the worst failure this feature can have, which is why it is
-- said out loud rather than assumed.
--
-- Idempotent: ON CONFLICT DO NOTHING, so a council that has corrected a number
-- never has its correction overwritten by a re-seed.
-- =============================================================================

INSERT INTO property.external_authority
  (code, name, responsibility, phone, after_hours_phone, website, report_url, notes, seq)
VALUES
  -- ---- Water and sewer ----------------------------------------------------
  ('SYDNEYWATER', 'Sydney Water',
   'Water mains, sewer mains, water meters and sewer overflows in greater Sydney, the Illawarra and the Blue Mountains.',
   '13 20 92', '13 20 90', 'https://www.sydneywater.com.au', 'https://www.sydneywater.com.au/help-and-contact/report-a-problem.html',
   'Serves greater Sydney, the Illawarra and the Blue Mountains only. Switch this off if the council is outside that area.', 10),
  ('HUNTERWATER', 'Hunter Water',
   'Water mains, sewer mains and water meters across the lower Hunter.',
   '1300 657 657', '1300 657 000', 'https://www.hunterwater.com.au', NULL,
   'Serves Newcastle, Lake Macquarie, Maitland, Cessnock, Port Stephens and Dungog. Switch off elsewhere.', 11),
  ('WATERNSW', 'WaterNSW',
   'Rivers, dams, bores and water licensing. Not the drinking water network.',
   '1300 662 077', NULL, 'https://www.waternsw.com.au', NULL, NULL, 12),

  -- ---- Electricity distributors ------------------------------------------
  -- A council is in exactly one of these three. There is no overlap, so two of
  -- them should be switched off on every install.
  ('AUSGRID', 'Ausgrid',
   'Powerlines, power poles and streetlights on the network in Sydney, the Central Coast and the Hunter.',
   '13 13 65', '13 13 88', 'https://www.ausgrid.com.au', 'https://www.ausgrid.com.au/Outages/Report-a-hazard',
   'Distribution area: Sydney, Central Coast, Hunter. 13 13 88 is the emergency and loss-of-supply line.', 20),
  ('ENDEAVOUR', 'Endeavour Energy',
   'Powerlines, power poles and streetlights on the network across Sydney''s greater west, the Blue Mountains, the Illawarra and the Southern Highlands.',
   '131 081', '131 003', 'https://www.endeavourenergy.com.au', NULL,
   '131 003 is the emergency and loss-of-supply line.', 21),
  ('ESSENTIAL', 'Essential Energy',
   'Powerlines, power poles and streetlights on the network across regional and rural NSW.',
   '13 23 91', '13 20 80', 'https://www.essentialenergy.com.au', NULL,
   'Covers 95 per cent of the state by area, which is most regional councils. 13 20 80 is the emergency line.', 22),
  ('TRANSGRID', 'Transgrid',
   'The high-voltage transmission network: the very large towers between towns, not the poles in the street.',
   '1800 027 253', NULL, 'https://www.transgrid.com.au', NULL,
   'Rarely the right answer for a resident report. Kept so an officer can refer the one that is.', 23),

  -- ---- Roads --------------------------------------------------------------
  ('TFNSW', 'Transport for NSW',
   'State roads, highways, motorways and their traffic lights, signs and streetlights. Not local streets.',
   '132 701', '132 701', 'https://www.transport.nsw.gov.au', 'https://roads-waterways.transport.nsw.gov.au/about/contact-us/report-road-problem.html',
   'Which roads are State roads is published in the Roads Act schedules. The council''s own asset register is the practical answer.', 30),

  -- ---- Telecommunications -------------------------------------------------
  ('NBNCO', 'NBN Co',
   'NBN pits, pit lids and the cables and cabinets in the street.',
   '1800 687 626', NULL, 'https://www.nbnco.com.au', 'https://www.nbnco.com.au/support/report-damage-or-safety-concern',
   'A damaged pit lid on a footpath is one of the most common reports a council receives that is not its own.', 40),
  ('TELSTRA', 'Telstra',
   'Telstra pits, pit lids, cables and payphones.',
   '13 22 03', '13 22 03', 'https://www.telstra.com.au', 'https://www.telstra.com.au/support/category/account-payment/report-faults',
   NULL, 41),

  -- ---- Rail ---------------------------------------------------------------
  ('SYDNEYTRAINS', 'Sydney Trains',
   'Railway stations, rail corridors, level crossings and rail land.',
   '131 500', '1800 657 865', 'https://www.transportnsw.info', NULL,
   '1800 657 865 is the rail emergency and security line.', 50),
  ('ARTC', 'Australian Rail Track Corporation',
   'The interstate and Hunter Valley rail network and its corridors.',
   '1300 550 402', '1800 017 306', 'https://www.artc.com.au', NULL, NULL, 51),

  -- ---- Other --------------------------------------------------------------
  ('NSWPOLICE', 'NSW Police',
   'Crime, antisocial behaviour, and anything in progress. Always 000 in an emergency.',
   '131 444', '000', 'https://www.police.nsw.gov.au', NULL,
   'Kept in the register so an officer can record where a report went, not so a resident is sent here instead of ringing 000.', 60),
  ('EPA', 'NSW Environment Protection Authority',
   'Serious pollution, licensed premises and large-scale illegal dumping.',
   '131 555', '131 555', 'https://www.epa.nsw.gov.au', 'https://www.epa.nsw.gov.au/your-environment/pollution/report-pollution',
   'The council handles most litter and small-scale dumping itself. The EPA is for the serious end.', 61),
  ('RMS_TROLLEY', 'Supermarket trolley collection',
   'Abandoned shopping trolleys, which are the retailer''s property and the retailer''s responsibility to collect.',
   NULL, NULL, NULL, NULL,
   'Each chain runs its own collection line. Put the numbers the council actually uses in this record, or make one authority per retailer.', 70)
ON CONFLICT (code) DO NOTHING;

/* ---------------------------------------------------------------------------
 * NO TYPE MAPPINGS ARE SEEDED, except the two in the demo seed beside this.
 *
 * The register above is a list of organisations that exist. A MAPPING is this
 * council saying "a water main leak here is Sydney Water", and that is a
 * statement only somebody who knows the area can make. Seeding mappings would
 * mean a council in Armidale telling residents to ring Sydney Water, which is
 * worse than telling them nothing, because it sounds authoritative.
 * ------------------------------------------------------------------------- */
