-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0145_stores_demo.sql — a store an evaluator can issue from.
--
-- 0144 ships the units, the categories, the two accounts and one location, which
-- is what a real council starts with. This adds the stock itself, so every screen
-- in the module has something on it: three locations including a bulk tank and a
-- tanker trailer, fourteen items across six categories, opening stock received at
-- a real cost, an item below its minimum and another below its safe level so the
-- dashboard has something to warn about, a bolt with a weight conversion on it so
-- a stocktake can be weighed, and an open issue batch with two lines on it
-- waiting to be posted.
--
-- ==================== WHAT IS DELIBERATELY NOT DONE HERE ====================
--
-- NO MOVEMENTS WRITTEN BY HAND, and no `gl_entry`. The opening stock arrives as
-- a POSTED RECEIPT with its movements and its journal, written here the way
-- InventoryService writes one, because a store with a quantity and no movement
-- behind it is exactly the defect the movement ledger exists to prevent: the
-- figure cannot be explained, and the first stocktake "corrects" a number that
-- was never wrong. Every quantity below is recoverable from
-- `property.stock_movement` alone, which is what `db/inventorytest.js` asserts
-- by recomputing the lot and comparing.
--
-- NO FUEL IMPORT. The import is the one thing in this module that needs a FILE,
-- and a seeded batch would be a file nobody can see. An evaluator uploads the
-- sample CSV in `docs/` instead, which is also the only way to meet the
-- unrecognised-plant case the requirement is really about.
--
-- Idempotent, and dated relative to today rather than to a fixed year.
-- =============================================================================

-- --- 1. The other locations -------------------------------------------------
INSERT INTO property.stock_location (code, name, kind, address, sort_order)
SELECT v.code, v.name, v.kind, v.addr, v.ord
  FROM (VALUES
    ('DEPOT', 'Works depot store',  'store',  'Works Depot, Industrial Drive', 20),
    ('TANK1', 'Depot diesel tank',  'tank',   'Works Depot, bulk fuel compound', 30)
  ) AS v(code, name, kind, addr, ord)
 WHERE NOT EXISTS (SELECT 1 FROM property.stock_location l WHERE lower(l.code) = lower(v.code));

-- The tanker trailer is a location AND a machine, which is the case a transfer
-- exists for: bulk fuel moves from the tank to the trailer, and is issued from
-- the trailer at a work site.
INSERT INTO property.stock_location (code, name, kind, plant_id, sort_order)
SELECT 'TRAIL', 'Diesel tanker trailer', 'mobile',
       (SELECT id FROM property.plant WHERE name = 'Excavator, hired, 20 tonne'), 40
 WHERE NOT EXISTS (SELECT 1 FROM property.stock_location WHERE lower(code) = 'trail');

-- --- 2. The items -----------------------------------------------------------
INSERT INTO property.stock_item
  (item_number, code, name, description, category_id, unit_id, valuation_method,
   min_level, safe_level, reorder_quantity, allow_negative, notes)
SELECT meta.next_sequence_value('STOCK_ITEM_NUMBER'), v.code, v.name, v.descr,
       (SELECT id FROM property.stock_category WHERE code = v.cat),
       (SELECT id FROM property.stock_unit WHERE code = v.unit),
       v.method, v.minl, v.safel, v.reorder, v.neg,
       'Demonstration stock item.'
  FROM (VALUES
    -- Fuel, in bulk, measured rather than counted, so it may go negative.
    ('DIESEL',  'Diesel fuel',                 'Bulk diesel for the fleet, held in the depot tank and the tanker trailer.', 'FUEL',    'L',     'rolling', 3000::numeric, 6000::numeric, 9000::numeric, true),
    ('OIL15W40','Engine oil 15W-40, 20L',      'Engine oil in 20 litre drums.',                                             'FUEL',    'EACH',  'rolling',    4::numeric,    8::numeric,   12::numeric, false),
    -- Road materials.
    ('DGB20',   'Road base DGB20',             'Dense graded road base, 20mm, delivered to the depot stockpile.',           'ROADMAT', 'TONNE', 'rolling',   40::numeric,   80::numeric,  120::numeric, false),
    ('COLDMIX', 'Cold mix asphalt, 20kg bag',  'Bagged cold mix for pothole patching.',                                     'ROADMAT', 'EACH',  'rolling',   30::numeric,   60::numeric,  100::numeric, false),
    ('PIPE300', 'Concrete pipe 300mm',         'Reinforced concrete pipe, 300mm, 2.44m lengths.',                           'ROADMAT', 'EACH',  'last',       6::numeric,   12::numeric,   20::numeric, false),
    ('EMULS',   'Bitumen emulsion',            'Bitumen emulsion for primer sealing and patching.',                         'ROADMAT', 'L',     'rolling',  200::numeric,  400::numeric,  800::numeric, false),
    -- Signs and traffic.
    ('CONE',    'Traffic cone, 900mm',         'Reflective traffic cone, 900mm.',                                           'SIGNS',   'EACH',  'rolling',   40::numeric,   80::numeric,  100::numeric, false),
    ('SIGNRW',  'Roadwork ahead sign',         'Class 1 roadwork ahead sign, 900mm triangle.',                              'SIGNS',   'EACH',  'rolling',    6::numeric,   12::numeric,   12::numeric, false),
    -- Plant parts.
    ('FILTOIL', 'Oil filter, heavy plant',     'Oil filter to suit the grader and the tippers.',                            'PARTS',   'EACH',  'rolling',    4::numeric,    8::numeric,   10::numeric, false),
    ('TYRE110', 'Tyre 11R22.5',                'Steer tyre to suit the tipper and the water cart.',                         'PARTS',   'EACH',  'last',       2::numeric,    4::numeric,    4::numeric, false),
    -- Hardware. The bolt is the item a stocktake is WEIGHED for.
    ('BOLTM16', 'Bolt M16 x 50, galvanised',   'Galvanised hex bolt, M16 x 50, with nut and washer.',                       'HARD',    'EACH',  'rolling',  500::numeric, 1000::numeric, 2000::numeric, false),
    ('TIMB100', 'Hardwood 100 x 50',           'Treated hardwood, 100 x 50, by the metre.',                                 'HARD',    'M',     'rolling',   60::numeric,  120::numeric,  200::numeric, false),
    -- Safety.
    ('VESTHV',  'High visibility vest',        'Class D/N high visibility vest.',                                           'PPE',     'EACH',  'rolling',   20::numeric,   40::numeric,   50::numeric, false),
    ('GLOVE',   'Work gloves, pair',           'General purpose work gloves.',                                              'PPE',     'PAIR',  'rolling',   40::numeric,   80::numeric,  100::numeric, false)
  ) AS v(code, name, descr, cat, unit, method, minl, safel, reorder, neg)
 WHERE NOT EXISTS (SELECT 1 FROM property.stock_item i WHERE lower(i.code) = lower(v.code));

-- The weight conversion that lets the bolts be counted on a set of scales
-- (F262). One M16 x 50 galvanised bolt with its nut and washer is about 150
-- grams, so a kilogram is about 6.7 of them.
INSERT INTO property.stock_unit_conversion (stock_item_id, from_unit_id, factor, note)
SELECT i.id, (SELECT id FROM property.stock_unit WHERE code='KG'), 6.7,
       'A kilogram is about 6.7 bolts with their nuts and washers. Nobody counts four thousand bolts.'
  FROM property.stock_item i
 WHERE lower(i.code) = 'boltm16'
   AND NOT EXISTS (SELECT 1 FROM property.stock_unit_conversion c
                    WHERE c.stock_item_id = i.id
                      AND c.from_unit_id = (SELECT id FROM property.stock_unit WHERE code='KG'));

/* --- 3. The opening stock, as a POSTED RECEIPT ------------------------------
 *
 * Written the way InventoryService writes one: a receipt header, its lines, a
 * movement per line, a journal debiting 1500 Stores Inventory and crediting 2400
 * Provisions & Accruals, and the item-at-location cache brought up to date from
 * the movements. Doing it any other way would leave a quantity nobody can
 * explain, which is the one thing the movement ledger exists to prevent.
 *
 * The quantities are chosen so the dashboard has all three states on it: most
 * items comfortably above their levels, the cold mix BELOW its minimum, and the
 * oil filters below their safe level but above their minimum.
 * ------------------------------------------------------------------------- */
DO $stores_demo$
DECLARE
  v_receipt uuid;
  v_journal uuid;
  v_jnum    text;
  v_loc     uuid;
  v_tank    uuid;
  v_inv     uuid := (SELECT id FROM property.gl_account WHERE code='1500');
  v_accr    uuid := (SELECT id FROM property.gl_account WHERE code='2400');
  v_fy      uuid := (SELECT id FROM property.financial_year WHERE is_current LIMIT 1);
  v_per     record;
  v_total   numeric := 0;
  v_seq     int := 0;
  r         RECORD;
BEGIN
  IF EXISTS (SELECT 1 FROM property.stock_receipt WHERE docket_ref = 'DEMO-OPENING') THEN RETURN; END IF;
  SELECT id INTO v_loc  FROM property.stock_location WHERE lower(code)='depot';
  SELECT id INTO v_tank FROM property.stock_location WHERE lower(code)='tank1';
  IF v_loc IS NULL OR v_tank IS NULL OR v_inv IS NULL OR v_accr IS NULL THEN RETURN; END IF;
  SELECT p.period_no, p.name, f.code AS year_code INTO v_per
    FROM property.gl_period p JOIN property.financial_year f ON f.id = p.financial_year_id
   WHERE current_date BETWEEN p.start_date AND p.end_date ORDER BY p.start_date LIMIT 1;

  INSERT INTO property.stock_receipt (receipt_number, location_id, receipt_date, docket_ref, state, note)
  VALUES (meta.next_sequence_value('STOCK_RECEIPT_NUMBER'), v_loc, current_date - interval '30 days',
          'DEMO-OPENING', 'open', 'Opening stock for the demonstration store.')
  RETURNING id INTO v_receipt;

  FOR r IN
    SELECT * FROM (VALUES
      ('DIESEL',  8200::numeric, 1.72::numeric, true),
      ('OIL15W40',    5::numeric, 118.00::numeric, false),
      ('DGB20',     140::numeric,  38.50::numeric, false),
      ('COLDMIX',    18::numeric,  14.20::numeric, false),
      ('PIPE300',    14::numeric, 162.00::numeric, false),
      ('EMULS',     900::numeric,   1.95::numeric, false),
      ('CONE',      120::numeric,  21.50::numeric, false),
      ('SIGNRW',     14::numeric,  96.00::numeric, false),
      ('FILTOIL',     6::numeric,  41.80::numeric, false),
      ('TYRE110',     4::numeric, 612.00::numeric, false),
      ('BOLTM16',  3200::numeric,   1.08::numeric, false),
      ('TIMB100',   240::numeric,   7.40::numeric, false),
      ('VESTHV',     60::numeric,  18.90::numeric, false),
      ('GLOVE',     110::numeric,   9.60::numeric, false)
    ) AS v(code, qty, cost, is_fuel)
  LOOP
    v_seq := v_seq + 1;
    v_total := v_total + round(r.qty * r.cost, 2);
    INSERT INTO property.stock_receipt_line (receipt_id, line_no, stock_item_id, quantity, unit_cost)
    SELECT v_receipt, v_seq, i.id, r.qty, r.cost FROM property.stock_item i WHERE lower(i.code) = lower(r.code);
  END LOOP;

  /* The journal, written here rather than through the service because a seed has
     no acting user. `source` is `stores`, which is what makes a job report class
     a stores issue as a MATERIAL cost (see JobCostingService COST_TYPE_SQL). */
  INSERT INTO property.gl_journal
    (journal_number, journal_date, financial_year_id, period_code, period_no, source, journal_type,
     status, narration, total_debit, total_credit, fund)
  VALUES (meta.next_sequence_value('GL_MANUAL_JOURNAL'), current_date - interval '30 days', v_fy,
          v_per.year_code, v_per.period_no, 'stores', 'system', 'posted',
          'Opening stock for the demonstration store', v_total, v_total, 'general')
  RETURNING id, journal_number INTO v_journal, v_jnum;

  INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, narration)
  VALUES (v_journal, v_inv, v_total, 0, 'Opening stock received into the works depot store'),
         (v_journal, v_accr, 0, v_total, 'Opening stock accrual');

  -- A movement per line, which is the only thing that ever creates a quantity.
  INSERT INTO property.stock_movement
    (stock_item_id, location_id, movement_date, kind, quantity, unit_cost, value,
     source, receipt_id, gl_journal_id, note)
  SELECT l.stock_item_id,
         -- The diesel goes into the TANK; everything else into the depot store.
         CASE WHEN si.code = 'DIESEL' THEN v_tank ELSE v_loc END,
         current_date - interval '30 days', 'receipt', l.quantity, l.unit_cost,
         round(l.quantity * l.unit_cost, 2), 'stores', v_receipt, v_journal,
         'Opening stock.'
    FROM property.stock_receipt_line l
    JOIN property.stock_item si ON si.id = l.stock_item_id
   WHERE l.receipt_id = v_receipt;

  UPDATE property.stock_receipt
     SET state='posted', line_count=v_seq, total_value=v_total, gl_journal_id=v_journal,
         posted_at = now()
   WHERE id = v_receipt;

  /* And the cache, computed FROM the movements rather than from the lines, which
     is the same direction the service computes it in and the direction
     `db/inventorytest.js` checks. */
  INSERT INTO property.stock_item_location
    (stock_item_id, location_id, on_hand, value_on_hand, average_cost, last_cost, last_movement_at)
  SELECT m.stock_item_id, m.location_id, sum(m.quantity), sum(m.value),
         CASE WHEN sum(m.quantity) <> 0 THEN round(sum(m.value) / sum(m.quantity), 4) ELSE 0 END,
         max(m.unit_cost), max(m.created_at)
    FROM property.stock_movement m
   WHERE m.receipt_id = v_receipt
   GROUP BY m.stock_item_id, m.location_id
  ON CONFLICT (stock_item_id, location_id) DO NOTHING;
END
$stores_demo$;

/* --- 4. An open issue batch, with lines already saved -----------------------
 *
 * Left OPEN on purpose. The requirement this module is most pointed about is
 * that lines are saved progressively and a batch survives a disconnection
 * (F256, N59), and an evaluator can only see that if there is a batch sitting
 * there with lines on it that nobody has posted. Pressing Post turns these two
 * lines into movements and one journal.
 * ------------------------------------------------------------------------- */
DO $stores_issue$
DECLARE
  v_issue uuid;
  v_loc   uuid := (SELECT id FROM property.stock_location WHERE lower(code)='depot');
  v_job   uuid := (SELECT id FROM property.job WHERE name = 'Bellevue Road, heavy patching');
BEGIN
  IF v_loc IS NULL OR v_job IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM property.stock_issue WHERE note = 'Demonstration issue batch, left open on purpose.') THEN RETURN; END IF;

  INSERT INTO property.stock_issue (issue_number, location_id, issue_date, job_id, taken_by, state, note)
  VALUES (meta.next_sequence_value('STOCK_ISSUE_NUMBER'), v_loc, current_date, v_job, 'B. Harwood',
          'open', 'Demonstration issue batch, left open on purpose.')
  RETURNING id INTO v_issue;

  INSERT INTO property.stock_issue_line (issue_id, line_no, stock_item_id, quantity, note)
  SELECT v_issue, v.seq, i.id, v.qty, v.note
    FROM (VALUES
      (1, 'COLDMIX', -6::numeric, 'Patching crew, Bellevue Road.'),
      (2, 'CONE',   -12::numeric, 'Traffic control for the patching.')
    ) AS v(seq, code, qty, note)
    JOIN property.stock_item i ON lower(i.code) = lower(v.code);

  UPDATE property.stock_issue SET line_count = 2 WHERE id = v_issue;
END
$stores_issue$;

-- --- 5. A mapping the fuel import can already use ----------------------------
-- The council's fuel system calls the grader GRADER1 and the plant register
-- calls it P00001. Mapping it once is enough, which is what `plant_ref_map` is
-- for; the sample CSV in docs/ carries one reference that is deliberately NOT
-- mapped, so an evaluator meets the unrecognised-plant case the requirement is
-- really about.
INSERT INTO property.plant_ref_map (source_system, external_ref, plant_id)
SELECT 'CompacOnline', 'GRADER1', p.id
  FROM property.plant p
 WHERE p.name = 'Grader, Caterpillar 12M'
   AND NOT EXISTS (SELECT 1 FROM property.plant_ref_map m WHERE lower(m.external_ref) = 'grader1');
-- @demo-end
