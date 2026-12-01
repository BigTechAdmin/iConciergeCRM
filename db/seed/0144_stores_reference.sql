-- =============================================================================
-- 0144_stores_reference.sql
--
-- THE UNITS, CATEGORIES AND ACCOUNTS A COUNCIL STORE CANNOT OPEN WITHOUT.
--
-- Reference data, not demonstration data. An install that started with none of
-- it would refuse the first stock item somebody tried to create, because an item
-- must have a unit, and it would have nowhere to post the first receipt.
--
-- ===================== WHY THIS IS A SEED AND NOT A MIGRATION ================
--
-- The same reason as 0139 and 0142: the two accounts below have to EXIST, and
-- the chart of accounts arrives in a seed. A migration that created the stores
-- settings row pointing at accounts would point it at nothing, and the product
-- would look configured and refuse the first receipt of its life.
--
-- ======================= THE TWO ACCOUNTS, AND WHY THEY ARE NEW ==============
--
-- `1500 Stores Inventory` is the balance sheet account the store's value sits
-- in, and 0024's chart has no equivalent: `1400 Property, Plant & Equipment` is
-- for assets a council depreciates and a pallet of road base is not one. This is
-- the account that makes "inventory valuation balanced to the general ledger"
-- (F263) a fact rather than a monthly reconciliation: every receipt puts value
-- into it, every issue takes value out, and the sum of the movement ledger is
-- its balance.
--
-- `5420 Stores Write-offs & Adjustments` is where a stocktake variance goes
-- (F261). It is deliberately its own account rather than a line in Materials &
-- Contracts, because a council's auditor asks what the stores discrepancy was for
-- the year and "it is in with the materials" is not an answer. A store that is
-- counted properly puts a small number through it; a store that is not puts a
-- large one, and that is the figure worth being able to see.
-- =============================================================================

-- --- 1. The accounts ---------------------------------------------------------
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code) VALUES
  ('1500', 'Stores Inventory',                'asset',   'debit',  false, 27, '1000'),
  ('5420', 'Stores Write-offs & Adjustments', 'expense', 'debit',  false, 76, '5000')
ON CONFLICT (code) DO NOTHING;

UPDATE property.stock_settings
   SET inventory_account_id = COALESCE(inventory_account_id, (SELECT id FROM property.gl_account WHERE code='1500')),
       write_off_account_id = COALESCE(write_off_account_id, (SELECT id FROM property.gl_account WHERE code='5420')),
       accrual_account_id   = COALESCE(accrual_account_id,   (SELECT id FROM property.gl_account WHERE code='2400'))
 WHERE id = 1;

/* --- 2. The units -----------------------------------------------------------
 *
 * The units a NSW council store actually issues in. `decimals` is how many
 * places a quantity in the unit is meaningful to, and it is not decoration: a
 * store issues 2.5 metres of pipe and never 2.5 traffic cones, and a screen that
 * offers three decimal places on everything invites a count of 11.333 signs.
 * ------------------------------------------------------------------------- */
INSERT INTO property.stock_unit (code, name, decimals, sort_order)
SELECT v.code, v.name, v.dec, v.ord
  FROM (VALUES
    ('EACH',  'Each',          0, 10),
    ('PACK',  'Pack',          0, 20),
    ('BOX',   'Box',           0, 30),
    ('PAIR',  'Pair',          0, 40),
    ('ROLL',  'Roll',          0, 50),
    ('M',     'Metre',         2, 60),
    ('M2',    'Square metre',  2, 70),
    ('M3',    'Cubic metre',   2, 80),
    ('L',     'Litre',         1, 90),
    ('KG',    'Kilogram',      2, 100),
    ('TONNE', 'Tonne',         3, 110),
    ('HOUR',  'Hour',          2, 120)
  ) AS v(code, name, dec, ord)
 WHERE NOT EXISTS (SELECT 1 FROM property.stock_unit u WHERE lower(u.code) = lower(v.code));

/* --- 3. The categories ------------------------------------------------------
 *
 * The groups a council's stores report is split into. The expense account is
 * left NULL on every one of them, deliberately and for the reason 0140 gives
 * about job types: where an issue's cost lands is a decision about a council's
 * own chart of accounts, the JOB it is issued to usually names the account
 * anyway, and a guess sends real money somewhere somebody has to find and move.
 *
 * The one exception is FUEL, which gets the cost element `PLT` so that diesel
 * issued to a machine reports as plant rather than as materials. That is not a
 * guess: fuel in a grader is plant cost by definition, and the element decides
 * only how the job report splits it, not which account it hits.
 * ------------------------------------------------------------------------- */
INSERT INTO property.stock_category (code, name, description, default_element_code_id, sort_order)
SELECT v.code, v.name, v.descr,
       (SELECT id FROM property.job_code WHERE kind='element' AND upper(code) = v.elem),
       v.ord
  FROM (VALUES
    ('FUEL',    'Fuel and oils',          'Diesel, petrol, engine oil, hydraulic oil and grease, held in bulk or in drums.', 'PLT', 10),
    ('ROADMAT', 'Road materials',         'Road base, aggregate, asphalt, emulsion, pipes, pits and kerb units.', 'MAT', 20),
    ('SIGNS',   'Signs and traffic',      'Regulatory and warning signs, posts, cones, barriers and traffic control equipment.', 'MAT', 30),
    ('PARTS',   'Plant parts',            'Filters, belts, hoses, tyres and consumable parts for the fleet.', 'MAT', 40),
    ('HARD',    'Hardware and fixings',   'Bolts, nuts, screws, fittings, timber and small hardware.', 'MAT', 50),
    ('TOOLS',   'Tools and small plant',  'Hand tools, power tools and small plant held in the store.', 'MAT', 60),
    ('PPE',     'Safety and PPE',         'Hard hats, gloves, high visibility clothing, boots and first aid supplies.', 'MAT', 70),
    ('CLEAN',   'Cleaning and amenities', 'Cleaning products, amenities consumables and bin liners.', 'MAT', 80),
    ('PARKS',   'Parks and horticulture', 'Seed, fertiliser, mulch, irrigation fittings and line trimmer cord.', 'MAT', 90)
  ) AS v(code, name, descr, elem, ord)
 WHERE NOT EXISTS (SELECT 1 FROM property.stock_category c WHERE lower(c.code) = lower(v.code));

/* --- 4. One location, which is the honest minimum ---------------------------
 *
 * A council has one main store, and an item cannot be received anywhere until
 * there is a location to receive it into. More than one is a council's own
 * arrangement: the depots, the tanks and the tanker trailers are set up in Stores
 * and Inventory → Locations, and a tanker trailer is linked to the plant record
 * it is, which is what lets a council see the trailer it is servicing is holding
 * four thousand litres of diesel.
 * ------------------------------------------------------------------------- */
INSERT INTO property.stock_location (code, name, kind, sort_order)
SELECT 'MAIN', 'Main store', 'store', 10
 WHERE NOT EXISTS (SELECT 1 FROM property.stock_location WHERE lower(code) = 'main');
