-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0143_plant_demo.sql — a fleet an evaluator can open.
--
-- Migration 0302 ships the plant register empty and 0142 ships the groups, the
-- eligibility codes and the accounts, which is what a real council starts with.
-- This adds the machines, so every screen in the module has something on it: six
-- plant items across four groups, each with its own maintenance job the way the
-- service creates one, charge-out rates, meter readings, service regimes at
-- different stages of falling due, a tools list, fuel issues, and one hired
-- excavator with no asset behind it.
--
-- ==================== WHAT IS DELIBERATELY NOT DONE HERE ====================
--
-- NO POSTED RECOVERIES, and no `gl_entry` against any of it. The same argument
-- 0141 makes for jobs: a charge-out is a GENERAL LEDGER POSTING, and a seed that
-- wrote one would be inventing a journal that no subledger raised. Two
-- hand-entered usage rows are left in the `recorded` state instead, which is
-- exactly what an evaluator needs: open Plant and Fleet, press Post, and watch a
-- real journal appear with a real job debited and 5410 credited.
--
-- NO FUEL TAX CREDIT RATES either, for the reason 0142 gives at length. The fuel
-- below is real litres against real eligibility codes, so the claim preview
-- computes to nothing and NAMES every machine it could not value — which is the
-- behaviour worth demonstrating, because it is what stops a wrong number
-- reaching a business activity statement.
--
-- NO ASSET LINKS. The asset register's demonstration data does not know about
-- these machines, and inventing a link would make a grader depreciate twice in a
-- plant report. The dashboard's "owned, with no fixed asset behind it" count
-- therefore reads five, which is a true statement about this demonstration data
-- and the first thing a finance officer would chase on a real install.
--
-- Idempotent, and dated relative to today rather than to a fixed year.
-- =============================================================================

-- --- 1. The works jobs need an expense account before anything can be charged
-- A plant recovery DEBITS the job it worked on, so a job with no expense account
-- is refused by name (PlantService.recoverTimesheet: "the job names no expense
-- account"). 0140 leaves the job types' defaults NULL on purpose — a default
-- expense account is a decision about a council's own chart — so the
-- DEMONSTRATION jobs get one here, where it is fenced as demonstration data.
UPDATE property.job
   SET account_id = (SELECT id FROM property.gl_account WHERE code='5400')
 WHERE account_id IS NULL
   AND name IN ('Bellevue Road rehabilitation', 'Bellevue Road, heavy patching',
                'Bellevue Road, drainage renewal', 'Routine grading programme',
                'Private works, vehicle crossing');

-- --- 2. The machines, each with its own maintenance job -----------------------
-- The job is created first and the plant row points at it, which is the order
-- PlantService.savePlant uses: a machine without somewhere to put its costs is
-- the thing this module exists to prevent.
DO $plant_demo$
DECLARE
  v RECORD;
  v_job uuid;
  v_plant uuid;
  v_type uuid := (SELECT id FROM property.job_type WHERE lower(code)='plant');
  v_acct uuid := (SELECT id FROM property.gl_account WHERE code='5410');
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('Grader, Caterpillar 12M',        'HEAVY',  'hours',      'ZZ-11-AA', 'Caterpillar', '12M',   2019, 'diesel', 'Works Depot',    'OFF-ROAD',   'Plant Operator Grade 4', 4820.5::numeric, 142.50::numeric,  0::numeric),
      ('Roller, Dynapac CA2500',         'HEAVY',  'hours',      NULL,       'Dynapac',     'CA2500',2017, 'diesel', 'Works Depot',    'OFF-ROAD',   'Plant Operator Grade 3',  2960.0::numeric,  88.00::numeric,  0::numeric),
      ('Tipper, Isuzu FVZ 1400',         'TRUCK',  'hours',      'ZZ-22-BB', 'Isuzu',       'FVZ 1400', 2021, 'diesel', 'Works Depot', 'HEAVY-ROAD', 'Truck Driver Grade 2',    1310.0::numeric,  96.00::numeric, 40.00::numeric),
      ('Water cart, Hino 500',           'TRUCK',  'hours',      'ZZ-33-CC', 'Hino',        '500',   2016, 'diesel', 'Works Depot',    'AUXILIARY',  'Truck Driver Grade 2',    3475.0::numeric,  78.00::numeric,  0::numeric),
      ('Utility, Toyota Hilux, works',   'LIGHT',  'kilometres', 'ZZ-44-DD', 'Toyota',      'Hilux', 2022, 'diesel', 'Works Depot',    'LIGHT-ROAD', NULL,                     68420.0::numeric,   1.15::numeric,  0::numeric),
      ('Slasher, tractor mounted',       'SMALL',  'hours',      NULL,       'John Deere',  '5075E', 2018, 'diesel', 'Parks Depot',    'OFF-ROAD',   'Parks Operator Grade 2',  1890.0::numeric,  54.00::numeric,  0::numeric)
    ) AS t(name, grp, basis, rego, make, model, yr, fuel, depot, ftc, classification, meter, rate, standing)
  LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM property.plant p WHERE p.name = v.name);

    INSERT INTO property.job (job_number, name, description, level, job_type_id, status, account_id)
    VALUES (meta.next_sequence_value('JOB_NUMBER'),
            v.name, 'Costs of operating and maintaining ' || v.name || '. Created with the plant record.',
            'job', v_type, 'open', v_acct)
    RETURNING id INTO v_job;

    INSERT INTO property.plant
      (plant_number, name, group_id, charging_basis, registration, make, model, year_built, fuel_type,
       depot, responsible_officer, maintenance_job_id, ftc_code_id, operator_classification,
       status, commissioned_date, notes)
    VALUES (meta.next_sequence_value('PLANT_NUMBER'), v.name,
            (SELECT id FROM property.plant_group WHERE code = v.grp), v.basis, v.rego, v.make, v.model,
            v.yr, v.fuel, v.depot, 'Plant Officer', v_job,
            (SELECT id FROM property.plant_ftc_code WHERE code = v.ftc), v.classification,
            'active', (v.yr || '-07-01')::date,
            'Demonstration plant record. No fixed asset is linked, which is why it appears on the dashboard''s "owned, with no asset" count.')
    RETURNING id INTO v_plant;

    -- The job carries the plant number now that there is one, the way the
    -- service names it, so a works officer picking a job can tell which machine.
    UPDATE property.job
       SET name = (SELECT plant_number FROM property.plant WHERE id = v_plant) || ' ' || v.name
     WHERE id = v_job;

    -- The current charge-out rate, open ended.
    INSERT INTO property.plant_rate (plant_id, effective_from, rate_per_unit, standing_per_day, note)
    VALUES (v_plant, date_trunc('year', current_date)::date, v.rate, v.standing,
            'Demonstration rate. A council sets its own from its plant hire schedule.');

    -- Two meter readings, so there is a movement rather than a single number.
    INSERT INTO property.plant_meter_reading (plant_id, reading_date, reading, source, note)
    VALUES (v_plant, current_date - interval '45 days', round(v.meter * 0.97, 1), 'manual', 'Demonstration reading.'),
           (v_plant, current_date - interval '3 days',  v.meter, 'manual', 'Demonstration reading.');

    /* THREE SERVICE REGIMES ACROSS THE FLEET, at three different stages, because
       a service list where nothing is due demonstrates nothing:
         the grader is OVERDUE on hours, which is the row that should be red;
         the tipper falls due on DATE inside the lead time;
         everything else has a regime that is comfortably not due.
       The slasher's regime is left with no last service recorded, which is the
       third case the forecast reports separately: not "fine", but "cannot be
       told", which is a thing a plant officer has to go and fix. */
    IF v.name = 'Grader, Caterpillar 12M' THEN
      INSERT INTO property.plant_service_regime
        (plant_id, name, interval_days, interval_units, last_service_date, last_service_reading, lead_days, lead_units, note)
      VALUES (v_plant, '500 hour service', NULL, 500, current_date - interval '200 days', v.meter - 540, 14, 25,
              'Overdue on hours in the demonstration data, which is what the service forecast is for.');
    ELSIF v.name = 'Tipper, Isuzu FVZ 1400' THEN
      INSERT INTO property.plant_service_regime
        (plant_id, name, interval_days, interval_units, last_service_date, last_service_reading, lead_days, lead_units, note)
      VALUES (v_plant, 'Six monthly service and inspection', 182, NULL, current_date - interval '175 days', v.meter - 180, 14, 25,
              'Falls due inside the lead time in the demonstration data.');
    ELSIF v.name = 'Slasher, tractor mounted' THEN
      INSERT INTO property.plant_service_regime
        (plant_id, name, interval_days, interval_units, last_service_date, last_service_reading, lead_days, lead_units, note)
      VALUES (v_plant, '250 hour service', NULL, 250, NULL, NULL, 14, 25,
              'No last service recorded, so the forecast reports it as "cannot be told" rather than as not due.');
    ELSE
      INSERT INTO property.plant_service_regime
        (plant_id, name, interval_days, interval_units, last_service_date, last_service_reading, lead_days, lead_units, note)
      VALUES (v_plant, 'Annual service', 365, NULL, current_date - interval '60 days', v.meter - 90, 14, 25,
              'Demonstration regime.');
    END IF;

    -- Fuel, against the eligibility code on the machine, so the claim preview
    -- has litres to work on and names the ones it cannot value.
    INSERT INTO property.plant_fuel (plant_id, issue_date, litres, fuel_type, cost_amount, source, docket_ref, meter_reading, ftc_code_id, note)
    SELECT v_plant, current_date - (d.n || ' days')::interval,
           round((120 + d.n * 3)::numeric, 1), v.fuel, round((120 + d.n * 3) * 1.85::numeric, 2),
           'bowser', 'DEMO-' || d.n, NULL,
           (SELECT id FROM property.plant_ftc_code WHERE code = v.ftc),
           'Demonstration fuel issue.'
      FROM (VALUES (7), (21), (35)) AS d(n);
  END LOOP;
END
$plant_demo$;

/* --- 3. One hired excavator -------------------------------------------------
 * The case the register exists to hold (F232): a plant number, a charge-out
 * rate, a service regime, a hire agreement — and NO fixed asset, which the
 * `plant_hired_has_no_asset_chk` constraint enforces rather than merely
 * recommends. A council hiring a 20 tonne excavator for a culvert job needs it
 * costed to that job exactly like its own plant, and must never find it on the
 * asset register.
 * ------------------------------------------------------------------------- */
DO $plant_hired$
DECLARE
  v_job uuid;
  v_plant uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM property.plant WHERE name = 'Excavator, hired, 20 tonne') THEN RETURN; END IF;

  INSERT INTO property.job (job_number, name, description, level, job_type_id, status, account_id)
  VALUES (meta.next_sequence_value('JOB_NUMBER'), 'Excavator, hired, 20 tonne',
          'Costs of the hired excavator, including the hire invoices themselves.', 'job',
          (SELECT id FROM property.job_type WHERE lower(code)='plant'), 'open',
          (SELECT id FROM property.gl_account WHERE code='5410'))
  RETURNING id INTO v_job;

  INSERT INTO property.plant
    (plant_number, name, group_id, charging_basis, make, model, fuel_type, depot, responsible_officer,
     is_hired, hire_supplier, hire_agreement_ref, hire_rate, hire_from, hire_to,
     maintenance_job_id, ftc_code_id, operator_classification, status, commissioned_date, notes)
  VALUES (meta.next_sequence_value('PLANT_NUMBER'), 'Excavator, hired, 20 tonne',
          (SELECT id FROM property.plant_group WHERE code='HEAVY'), 'hours',
          'Komatsu', 'PC200', 'diesel', 'Bellevue Road site', 'Works Supervisor',
          true, 'Regional Plant Hire', 'HIRE-DEMO-01', 210.00, current_date - interval '20 days',
          current_date + interval '40 days', v_job,
          (SELECT id FROM property.plant_ftc_code WHERE code='OFF-ROAD'),
          'Plant Operator Grade 4', 'active', current_date - interval '20 days',
          'HIRED plant. It has a plant number, a charge-out rate and a service regime, and it is deliberately not a fixed asset.')
  RETURNING id INTO v_plant;

  UPDATE property.job
     SET name = (SELECT plant_number FROM property.plant WHERE id = v_plant) || ' Excavator, hired, 20 tonne'
   WHERE id = v_job;

  /* Charged out at MORE than it is hired for, which is the ordinary arrangement
     and worth showing: the margin covers the operator's time getting it to site,
     the float and the fuel, none of which the hire company charges for. */
  INSERT INTO property.plant_rate (plant_id, effective_from, rate_per_unit, standing_per_day, note)
  VALUES (v_plant, current_date - interval '20 days', 245.00, 0,
          'Hired at $210 an hour and charged out at $245, which is the hire plus the council''s own cost of having it on site.');

  INSERT INTO property.plant_meter_reading (plant_id, reading_date, reading, source, note)
  VALUES (v_plant, current_date - interval '20 days', 7420.0, 'manual', 'Meter at the start of the hire.'),
         (v_plant, current_date - interval '2 days',  7498.5, 'manual', 'Demonstration reading.');

  INSERT INTO property.plant_service_regime
    (plant_id, name, interval_days, interval_units, last_service_date, last_service_reading, note)
  VALUES (v_plant, 'Daily pre-start check', 1, NULL, current_date - interval '2 days', 7498.5,
          'A hired machine still has a pre-start check, and the council is the one operating it.');
END
$plant_hired$;

/* --- 4. The tools on one truck (F226) --------------------------------------
 * Put on the tipper rather than spread across the fleet, because a tools audit
 * is a screen somebody works through on one vehicle at a time. One is recorded
 * MISSING on purpose: a tools register where everything is present demonstrates
 * the list and not the point of it.
 */
INSERT INTO property.plant_tool (plant_id, name, serial_number, quantity, status, last_audited_date, last_audited_by, note)
SELECT p.id, v.name, v.serial, v.qty, v.status, current_date - interval '90 days', 'Plant Officer', v.note
  FROM property.plant p
  CROSS JOIN (VALUES
    ('Load binder and chains',  NULL,        4::numeric, 'present', NULL),
    ('Fire extinguisher, 4.5kg','FE-DEMO-1', 1::numeric, 'present', 'Tagged and tested.'),
    ('First aid kit',           NULL,        1::numeric, 'present', NULL),
    ('Traffic cones',           NULL,       12::numeric, 'present', NULL),
    ('Wheel brace and jack',    NULL,        1::numeric, 'missing', 'Not on the vehicle at the last audit.'),
    ('UHF radio',               'UHF-DEMO-1',1::numeric, 'present', NULL)
  ) AS v(name, serial, qty, status, note)
 WHERE p.name = 'Tipper, Isuzu FVZ 1400'
   AND NOT EXISTS (SELECT 1 FROM property.plant_tool t WHERE t.plant_id = p.id AND t.name = v.name);

/* --- 5. Two charge-outs waiting to be posted -------------------------------
 * In the `recorded` state, with the rate resolved and the amount computed, so an
 * evaluator can press Post and watch a journal appear: the works job debited
 * with what the machine cost it, and 5410 credited, which is the posting the
 * whole module is built to produce.
 */
INSERT INTO property.plant_usage
  (plant_id, job_id, usage_date, units, basis, rate_id, rate_per_unit, standing_amount, amount, state, note)
SELECT p.id, j.id, current_date - (v.ago || ' days')::interval, v.units, p.charging_basis,
       r.id, r.rate_per_unit, r.standing_per_day,
       round(v.units * r.rate_per_unit + r.standing_per_day, 2), 'recorded',
       'Demonstration charge-out, entered by hand rather than off a timesheet.'
  FROM property.plant p
  JOIN property.plant_rate r ON r.plant_id = p.id AND r.effective_to IS NULL
  JOIN (VALUES
    ('Grader, Caterpillar 12M', 'Bellevue Road, heavy patching',   6.5::numeric, 4),
    ('Roller, Dynapac CA2500',  'Bellevue Road, heavy patching',   5.0::numeric, 4)
  ) AS v(plant, job, units, ago) ON v.plant = p.name
  JOIN property.job j ON j.name = v.job
 WHERE NOT EXISTS (
         SELECT 1 FROM property.plant_usage u
          WHERE u.plant_id = p.id AND u.job_id = j.id AND u.state = 'recorded');

-- --- 6. Where the commissioning notice would go ------------------------------
-- A demonstration address, so an evaluator switching the notice on can see what
-- it looks like. Real installs type their own in Plant and Fleet → Settings, and
-- an EMPTY address means no notice rather than an invented recipient.
UPDATE property.plant_settings
   SET commissioning_notify_email = 'stores@demo.nsw.gov.au'
 WHERE id = 1 AND commissioning_notify_email IS NULL;
-- @demo-end
