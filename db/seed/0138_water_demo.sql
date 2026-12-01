-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0138_water_demo.sql — a water business an evaluator can open and use.
--
-- Migration 0300 ships water billing with empty registers, which is correct for
-- a council and useless for an evaluation: every screen in the module needs a
-- scheme, a confirmed tariff, accounts, meters and at least two readings per
-- meter before it shows anything at all, and a reading cycle cannot be
-- demonstrated from one reading.
--
-- SO THIS FILE BUILDS ONE SCHEME AND FILLS IT, and it is entirely demonstration
-- data: `--clean` drops the whole file, and a real council starts with the empty
-- registers and the go-live checklist telling it so (modules.water_schemes in
-- apps/api/src/config/modules.readiness.ts).
--
-- ==================== WHAT IS DELIBERATELY NOT DONE HERE =====================
--
-- NO BILLS. The billing run is the thing worth seeing, and a seeded bill would
-- take it away: with two readings on every meter, pressing Preview in Water
-- Billing raises a quarter that balances, posts a journal to the water fund and
-- prints. A file that did the arithmetic in SQL would also be a SECOND
-- implementation of the tariff, free to disagree with the one the product uses,
-- which is the oldest way for a demonstration to lie.
--
-- NO EXCEPTIONS AND NO ALERTS either, for the same reason: both are raised by
-- the code that validates a reading, and both are visible the moment an officer
-- enters a reading that goes backwards or jumps. Alerts also stay off until a
-- council enables them (property.water_settings.alerts_enabled), and a seed that
-- switched them on would start emailing demonstration residents.
--
-- Idempotent: every statement is keyed, so running the seed twice changes
-- nothing. The readings are dated RELATIVE TO TODAY rather than written as
-- literals, which is the lesson 0020 learnt the hard way — a demonstration dated
-- in a fixed year stops demonstrating anything the following July.
-- =============================================================================

-- --- 1. The scheme -----------------------------------------------------------
-- WHERE NOT EXISTS rather than ON CONFLICT, because the scheme's uniqueness is a
-- unique index on lower(code) and not a constraint on the column.
INSERT INTO property.water_scheme (code, name, is_bulk, billing_cycle, fund, notes)
SELECT 'TOWN', 'Town Water Supply', false, 'quarterly', 'water',
       'The town reticulated supply. Demonstration scheme.'
 WHERE NOT EXISTS (SELECT 1 FROM property.water_scheme WHERE lower(code) = 'town');

-- --- 2. The tariff for the current year, confirmed ---------------------------
-- Figures in the shape a NSW council resolves them: a quarterly access charge,
-- an annual allocation, and tiers above it so the bill shows its working.
INSERT INTO property.water_tariff
  (scheme_id, financial_year_id, access_charge, allocation_kl, excess_rate, revenue_account_id, notes,
   confirmed_at, confirmed_by)
SELECT s.id, fy.id, 62.50, 250, 2.65,
       (SELECT id FROM property.gl_account WHERE code = '4100'),
       'Demonstration tariff. Access charge is per quarter; the allocation is for the year.',
       now(), (SELECT id FROM platform.app_user WHERE username = 'system')
  FROM property.water_scheme s
  CROSS JOIN property.financial_year fy
 WHERE lower(s.code) = 'town' AND fy.is_current
ON CONFLICT (scheme_id, financial_year_id) DO NOTHING;

INSERT INTO property.water_tariff_tier (tariff_id, seq, from_kl, to_kl, rate_per_kl)
SELECT t.id, v.seq, v.from_kl, v.to_kl, v.rate
  FROM property.water_tariff t
  JOIN property.water_scheme s ON s.id = t.scheme_id AND lower(s.code) = 'town'
  JOIN property.financial_year fy ON fy.id = t.financial_year_id AND fy.is_current
  CROSS JOIN (VALUES
    (1, 0::numeric, 100::numeric, 2.65::numeric),
    (2, 100::numeric, 300::numeric, 3.40::numeric),
    (3, 300::numeric, NULL::numeric, 4.95::numeric)
  ) AS v(seq, from_kl, to_kl, rate)
ON CONFLICT (tariff_id, seq) DO NOTHING;

-- --- 3. Accounts, one per demonstration residential assessment ---------------
-- The account number comes from the same generator the product uses
-- (meta.next_sequence_value), so the numbers an evaluator sees are the numbers
-- the next account opened in the screen will continue from.
-- THE PAYER COMES OFF THE PROPERTY'S OWN ROLES rather than off
-- `rate_assessment.ratepayer_customer_id`, which is null on every demonstration
-- assessment: the sample register records ownership in property.property_role
-- and nominates no separate ratepayer. So the account opens with the customer
-- the land says is its ratepayer, or failing that its owner — which is the same
-- person, and is what an officer opening the account in the screen would pick.
-- From then on the trigger in migration 0300 keeps it in step with the
-- assessment, so nominating a ratepayer later moves the water account with it.
-- …and where the land says nothing either, a customer from the demonstration
-- register is nominated by position. The sample property register carries only
-- two ownership roles across its ten assessments, so without this the water
-- bills would be addressed to nobody and the resident-facing half of the module
-- would demonstrate nothing. This is the ONE place this file invents a
-- relationship rather than reading one, which is why it is last in the COALESCE
-- and why it is said out loud here.
WITH picked AS (
  SELECT ra.id, ra.property_id, ra.ratepayer_customer_id, c.code AS category_code,
         (SELECT pr.customer_id FROM property.property_role pr
           WHERE pr.property_id = ra.property_id AND pr.is_current
             AND pr.role IN ('ratepayer', 'owner')
           ORDER BY (pr.role = 'ratepayer') DESC, pr.is_primary DESC, pr.start_date
           LIMIT 1) AS role_customer_id,
         row_number() OVER (ORDER BY ra.assessment_number) AS n
    FROM property.rate_assessment ra
    LEFT JOIN property.rating_category c ON c.id = ra.rating_category_id
   WHERE ra.status = 'active' AND ra.property_id IS NOT NULL
   ORDER BY ra.assessment_number
   LIMIT 6
), people AS (
  SELECT cu.id, row_number() OVER (ORDER BY cu.customer_number) AS n
    FROM property.customer cu
   WHERE cu.kind = 'person'
)
INSERT INTO property.water_account
  (account_number, assessment_id, property_id, scheme_id, customer_id, supply_kind, comms_preference, connected_date)
SELECT meta.next_sequence_value('WATER_ACCOUNT_NUMBER'),
       a.id, a.property_id, s.id,
       COALESCE(a.ratepayer_customer_id, a.role_customer_id, p.id),
       CASE WHEN a.category_code IN ('BUSINESS', 'MIXED') THEN 'commercial'
            WHEN a.category_code = 'FARMLAND' THEN 'rural'
            ELSE 'residential' END,
       'post', current_date - interval '6 years'
  FROM picked a
  LEFT JOIN people p ON p.n = a.n
  CROSS JOIN property.water_scheme s
 WHERE lower(s.code) = 'town'
   AND NOT EXISTS (SELECT 1 FROM property.water_account w WHERE w.assessment_id = a.id);

-- --- 4. A meter on each, and one of them a smart meter ----------------------
-- The smart one carries an external reference, which is what the reading import
-- matches on: Water Billing → Readings → Import will match it by that reference
-- and report the rest as unmatched, which is the behaviour worth seeing.
INSERT INTO property.water_meter
  (meter_number, account_id, kind, make, size_mm, digits, multiplier, installed_date,
   external_ref, external_system, location_note)
SELECT 'M' || lpad((100000 + (row_number() OVER (ORDER BY w.account_number)))::text, 6, '0'),
       w.id,
       CASE WHEN row_number() OVER (ORDER BY w.account_number) = 1 THEN 'smart' ELSE 'manual' END,
       CASE WHEN row_number() OVER (ORDER BY w.account_number) = 1 THEN 'Aqualus' ELSE 'Elster' END,
       20, 6, 1, current_date - interval '6 years',
       CASE WHEN row_number() OVER (ORDER BY w.account_number) = 1 THEN 'AQ-88412' END,
       CASE WHEN row_number() OVER (ORDER BY w.account_number) = 1 THEN 'Aqualus' END,
       'Front boundary, near the driveway'
  FROM property.water_account w
  JOIN property.water_scheme s ON s.id = w.scheme_id AND lower(s.code) = 'town'
 WHERE NOT EXISTS (SELECT 1 FROM property.water_meter m WHERE m.account_id = w.id);

-- --- 5. Two readings per meter, a quarter apart ------------------------------
-- The opening reading is the one the cycle is measured FROM and carries no
-- consumption, which is exactly what a real first reading looks like. The
-- closing one carries its own consumption and names its predecessor, because
-- the chain is what makes the figure defensible (see migration 0300, section 6).
-- Both are 'validated', so the billing run has nothing to refuse.
WITH m AS (
  SELECT mt.id, mt.account_id, row_number() OVER (ORDER BY mt.meter_number) AS n
    FROM property.water_meter mt
    JOIN property.water_account w ON w.id = mt.account_id
    JOIN property.water_scheme s ON s.id = w.scheme_id AND lower(s.code) = 'town'
   WHERE NOT EXISTS (SELECT 1 FROM property.water_reading r WHERE r.meter_id = mt.id)
), opening AS (
  INSERT INTO property.water_reading
    (meter_id, reading_date, reading, source, reader_name, consumption_kl, days, status, is_estimate)
  SELECT m.id, current_date - interval '185 days', 1000 + m.n * 250, 'manual', 'Demonstration round',
         NULL, NULL, 'validated', false
    FROM m
  RETURNING id, meter_id
)
INSERT INTO property.water_reading
  (meter_id, reading_date, reading, source, reader_name, previous_reading_id, consumption_kl, days,
   status, is_estimate)
SELECT o.meter_id, current_date - interval '93 days',
       -- A spread of quarters: 38 kL on the lightest, 158 on the heaviest, so
       -- the tiers, the allocation and the aged-balance buckets all have
       -- something to show rather than six identical accounts.
       (1000 + m.n * 250) + (38 + m.n * 24),
       CASE WHEN m.n = 1 THEN 'smart' ELSE 'manual' END, 'Demonstration round',
       o.id, (38 + m.n * 24), 92, 'validated', false
  FROM opening o
  JOIN m ON m.id = o.meter_id;
-- @demo-end
