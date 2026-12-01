/* =============================================================================
 * THE KERBSIDE SERVICE - reference data, and a demonstration round.
 *
 * Idempotent.
 *
 * The BIN TYPES and the SERVICE TYPES are outside the demonstration fence: they
 * are the Australian standard three-bin arrangement (AS 4123.7) that almost
 * every NSW council runs, and a real council installing this should find them
 * already there to edit rather than a blank screen and a manual.
 *
 * The ZONES and the property assignment are INSIDE the fence. A real council's
 * rounds are its own, and inventing "Tuesday north" on a live install would put
 * a wrong bin day in front of a real resident, which is the one thing this
 * module must never do.
 * ===========================================================================*/

/* ---------------------------------------------------------------------------
 * 1. THE BINS
 *
 * Lid colours from AS 4123.7, the standard NSW councils have been harmonising
 * to since the 2017 waste strategy. A council that runs a purple-lid glass bin
 * adds one; a council whose FOGO lid is lime rather than forest green edits the
 * hex. Neither should have to start from nothing.
 * ------------------------------------------------------------------------- */
INSERT INTO property.waste_bin_type (code, name, short_name, lid_colour, lid_colour_name, goes_in, keep_out, sort_order) VALUES
  ('GENERAL', 'Red lid general waste', 'General waste', '#d32f2f', 'Red',
   'Anything that cannot be recycled or composted: soft plastics, nappies, polystyrene, broken crockery.',
   'No hot ashes, no liquids, no building waste, and nothing that belongs in the other two bins.', 10),

  ('RECYCLING', 'Yellow lid recycling', 'Recycling', '#f9c000', 'Yellow',
   'Rigid plastic bottles and containers, paper and cardboard, glass bottles and jars, steel and aluminium cans. Loose, not bagged.',
   'No soft plastics, no bagged recycling, no nappies, no garden waste, no clothing, no e-waste.', 20),

  ('FOGO', 'Green lid food and garden organics', 'FOGO', '#4c9a2a', 'Green',
   'All food scraps including meat, bones, dairy and citrus, plus grass clippings, leaves, prunings and small branches.',
   'No plastic of any kind, including bags labelled compostable unless the council has said otherwise. No pet waste.', 30),

  ('GARDEN', 'Green lid garden organics', 'Garden waste', '#7cb342', 'Light green',
   'Grass clippings, leaves, prunings and small branches.',
   'No food scraps on a garden-only service, no soil, no plastic pots.', 40)
ON CONFLICT (code) DO UPDATE
   SET name = EXCLUDED.name, short_name = EXCLUDED.short_name,
       lid_colour = EXCLUDED.lid_colour, lid_colour_name = EXCLUDED.lid_colour_name,
       goes_in = EXCLUDED.goes_in, keep_out = EXCLUDED.keep_out, sort_order = EXCLUDED.sort_order;

/* ---------------------------------------------------------------------------
 * 2. THE SERVICES
 *
 * The four arrangements that between them cover almost every NSW household.
 * ------------------------------------------------------------------------- */
INSERT INTO property.waste_service_type (code, name, description, sort_order) VALUES
  ('RES_3BIN', '3-bin residential (FOGO)',
   'The standard household service: general waste fortnightly, recycling fortnightly on the opposite week, and food and garden organics every week.', 10),
  ('RES_3BIN_GARDEN', '3-bin residential (garden only)',
   'For areas that have not moved to FOGO yet: general waste weekly, recycling fortnightly, garden organics fortnightly.', 20),
  ('RES_2BIN', '2-bin residential',
   'General waste weekly and recycling fortnightly, for properties with no room for a third bin.', 30),
  ('MULTI_UNIT', 'Multi-unit dwelling',
   'Shared bins in a common area, emptied more often. The bin count is recorded against the property rather than the service.', 40)
ON CONFLICT (code) DO UPDATE
   SET name = EXCLUDED.name, description = EXCLUDED.description, sort_order = EXCLUDED.sort_order;

/* ---------------------------------------------------------------------------
 * 3. WHICH BINS, AND HOW OFTEN
 *
 * frequency_weeks / week_offset, counted from the zone's cycle anchor:
 *   1 / 0  every week
 *   2 / 0  fortnightly, week A
 *   2 / 1  fortnightly, week B
 *
 * The 3-bin FOGO service is the interesting one and it is the arrangement most
 * NSW councils have landed on: FOGO every week because it is the bin that
 * smells, and general and recycling alternating so the truck visits the same
 * street the same number of times.
 * ------------------------------------------------------------------------- */
INSERT INTO property.waste_service_bin (service_type_id, bin_type_id, frequency_weeks, week_offset, sort_order)
SELECT st.id, b.id, x.freq, x.off, x.sort
  FROM (VALUES
    ('RES_3BIN',        'FOGO',      1, 0, 10),
    ('RES_3BIN',        'GENERAL',   2, 0, 20),
    ('RES_3BIN',        'RECYCLING', 2, 1, 30),

    ('RES_3BIN_GARDEN', 'GENERAL',   1, 0, 10),
    ('RES_3BIN_GARDEN', 'RECYCLING', 2, 0, 20),
    ('RES_3BIN_GARDEN', 'GARDEN',    2, 1, 30),

    ('RES_2BIN',        'GENERAL',   1, 0, 10),
    ('RES_2BIN',        'RECYCLING', 2, 0, 20),

    ('MULTI_UNIT',      'GENERAL',   1, 0, 10),
    ('MULTI_UNIT',      'RECYCLING', 1, 0, 20)
  ) AS x(service, bin, freq, off, sort)
  JOIN property.waste_service_type st ON st.code = x.service
  JOIN property.waste_bin_type b ON b.code = x.bin
ON CONFLICT (service_type_id, bin_type_id) DO UPDATE
   SET frequency_weeks = EXCLUDED.frequency_weeks, week_offset = EXCLUDED.week_offset,
       sort_order = EXCLUDED.sort_order;

/* ---------------------------------------------------------------------------
 * 4. THE HOLIDAY ARRANGEMENT
 *
 * Left at 'none' on a real install, deliberately, and NOT set here. Councils
 * differ, and the difference is visible to a resident standing in the driveway.
 * An upgrade that silently started moving people's bin days on an arrangement
 * nobody chose would be worse than doing nothing. The staff screen asks.
 * ------------------------------------------------------------------------- */

-- @demo-begin
/* ---------------------------------------------------------------------------
 * 5. A DEMONSTRATION ROUND
 *
 * Five zones, one per weekday, with two different cycle anchors so week A and
 * week B are both visible in the demonstration data rather than only one of
 * them. Stripped by `run.js seed --clean`, because a real council's rounds are
 * its own and a wrong bin day in front of a real resident is the one failure
 * this module exists to prevent.
 * ------------------------------------------------------------------------- */
INSERT INTO property.waste_zone (code, name, weekday, cycle_anchor_date, notes) VALUES
  ('MON_NORTH', 'Monday north',    1, date_trunc('week', current_date)::date,             'Demonstration round.'),
  ('TUE_CENTRAL','Tuesday central', 2, date_trunc('week', current_date)::date,             'Demonstration round.'),
  ('WED_SOUTH', 'Wednesday south', 3, (date_trunc('week', current_date) - interval '7 days')::date, 'Demonstration round, on the opposite week to Monday north.'),
  ('THU_EAST',  'Thursday east',   4, date_trunc('week', current_date)::date,             'Demonstration round.'),
  ('FRI_WEST',  'Friday west',     5, (date_trunc('week', current_date) - interval '7 days')::date, 'Demonstration round, on the opposite week to Monday north.')
ON CONFLICT (code) DO UPDATE
   SET name = EXCLUDED.name, weekday = EXCLUDED.weekday, notes = EXCLUDED.notes;

/* Put the demonstration properties on a round, spread across the zones so the
 * screens have something with more than one answer in it. `MULTI_UNIT` where
 * the property is a unit, which is what a council would do. */
INSERT INTO property.waste_property_service (property_id, zone_id, service_type_id, effective_from)
SELECT p.id,
       (SELECT id FROM property.waste_zone
         ORDER BY code OFFSET (abs(hashtext(p.id::text)) % 5) LIMIT 1),
       (SELECT id FROM property.waste_service_type
         WHERE code = CASE WHEN p.unit_number IS NOT NULL THEN 'MULTI_UNIT' ELSE 'RES_3BIN' END),
       current_date
  FROM property.property p
 WHERE p.status = 'active'
ON CONFLICT (property_id) DO NOTHING;
-- @demo-end
