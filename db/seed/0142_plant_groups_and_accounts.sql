-- =============================================================================
-- 0142_plant_groups_and_accounts.sql
--
-- THE PLANT GROUPS A COUNCIL'S FLEET DIVIDES INTO, THE FUEL TAX CREDIT CODES IT
-- CLAIMS UNDER, AND THE THREE LEDGER ACCOUNTS AN INTERNAL RECOVERY NEEDS.
--
-- Reference data, not demonstration data: an install that started with none of
-- it would refuse nothing but would offer nothing either, and the first thing a
-- plant officer would meet is a machine that cannot be charged out.
--
-- ===================== WHY THIS IS A SEED AND NOT A MIGRATION ================
--
-- Because every row below has to NAME A GENERAL LEDGER ACCOUNT, and the chart of
-- accounts does not exist when migrations run: 0022 and 0024 insert it and they
-- are seeds. That is the same mistake water billing made and had to have
-- repaired in 0139 — posting rules created in a migration with both account
-- columns NULL, a product that looked configured, and a refusal at the moment
-- somebody pressed the button. So the groups are created here, after the chart.
--
-- ================== THE THREE ACCOUNTS, AND WHY THEY ARE NEW =================
--
-- An INTERNAL RECOVERY is the one posting a council's chart of accounts almost
-- never has an account for until it starts doing it, because both sides of it
-- are the council. A plant recovery debits the works job with what the machine
-- cost to run and credits the place the machine's own costs were collected, so
-- that at the end of the year the grader's fuel, tyres and repairs have been
-- carried out to the roads that used it instead of sitting in one lump nobody
-- can attribute. The same for an hour of a works crew's time.
--
-- Shipping those two as a GUESS at an existing account would send real money
-- somewhere somebody has to find and move, which is the argument 0140 makes for
-- leaving the job types' default expense accounts NULL. The difference here is
-- that there is nothing to guess AT: no account in 0024 means "plant recovered
-- to jobs", so the honest answer is to create the accounts the posting needs,
-- under the headings they belong to, and let a council move them if its chart
-- says otherwise.
--
-- 5410 and 5310 are CONTRA EXPENSE accounts: an expense account whose normal
-- side is credit. That is not a trick, it is what an internal recovery is — the
-- cost was already recognised once when the fuel was bought, and crediting it
-- back out as it is charged to jobs is what stops it being counted twice.
--
-- ======================= WHAT IS DELIBERATELY NOT SEEDED =====================
--
-- NO FUEL TAX CREDIT RATES. The codes are here; not one rate is. The ATO's rate
-- depends on the fuel and the use, changes with the consumer price index every
-- February and every August, and the number goes onto a business activity
-- statement. A rate shipped by a software vendor is a figure nobody checked, and
-- it is wrong twice a year. PlantService.ftcPreview names every litre it could
-- not value rather than quietly leaving it out, so a council that has not
-- entered the rates gets a claim that says so instead of one that is short.
--
-- NO CHARGE-OUT RATES EITHER, for the same reason in miniature: what a council
-- charges its own jobs for a grader is the council's figure. The readiness check
-- `modules.plant_rates` counts the active machines that have none, because a
-- machine with no rate is silently left out of a works cost.
--
-- Every row is guarded, so a council that has already set its own keeps them.
-- =============================================================================

-- --- 1. The accounts an internal recovery posts to ---------------------------
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code) VALUES
  ('4410', 'Plant & Vehicle Hire to Others',  'income',  'credit', false, 53, '4000'),
  ('5410', 'Plant Operating Costs Recovered', 'expense', 'credit', false, 75, '5000'),
  ('5310', 'Labour Recovered to Jobs',        'expense', 'credit', false, 73, '5000')
ON CONFLICT (code) DO NOTHING;

/* --- 2. The plant groups ----------------------------------------------------
 *
 * Five, which is the division nearly every NSW council's fleet report uses, and
 * the division that matters for the two things a group decides: the CHARGING
 * BASIS (a grader is charged by the hour, a utility by the kilometre) and the
 * default service interval a machine inherits.
 *
 * Both account columns are 5410 on all five, and that is not a copy-paste: in a
 * recovery model the account the machine's costs are DEBITED to and the account
 * the charge-out is CREDITED to are the same account, which is exactly why it
 * nets to nothing over a year. The grader's fuel goes in, the roads it worked on
 * take it out, and what is left in 5410 at 30 June is the plant the council ran
 * and did not charge to anything — a figure worth looking at.
 *
 * A council that wants heavy plant reported separately changes the accounts on
 * that group, which is why the columns are on the group rather than in settings.
 * ------------------------------------------------------------------------- */
INSERT INTO property.plant_group (code, name, description, default_element_code_id,
                                  recovery_account_id, expense_account_id, default_basis, sort_order)
SELECT v.code, v.name, v.descr,
       (SELECT id FROM property.job_code WHERE kind='element' AND upper(code)='PLT'),
       (SELECT id FROM property.gl_account WHERE code='5410'),
       (SELECT id FROM property.gl_account WHERE code='5410'),
       v.basis, v.ord
  FROM (VALUES
    ('HEAVY',  'Heavy plant',      'Graders, rollers, excavators, loaders and dozers, charged by the hour.', 'hours', 10),
    ('TRUCK',  'Trucks',           'Tippers, water carts, patching trucks and prime movers.', 'hours', 20),
    ('LIGHT',  'Light vehicles',   'Utilities, vans and passenger vehicles, charged by the kilometre.', 'kilometres', 30),
    ('SMALL',  'Small plant',      'Mowers, slashers, compactors, saws, pumps and generators.', 'hours', 40),
    ('ATTACH', 'Attachments and trailers', 'Attachments, trailers and towed equipment, charged with the machine that tows them.', 'hours', 50)
  ) AS v(code, name, descr, basis, ord)
 WHERE NOT EXISTS (SELECT 1 FROM property.plant_group g WHERE lower(g.code) = lower(v.code));

/* The recovery CREDIT is 5410 on purpose, and it is worth being explicit: the
   plant recovery credits the account the machine's own operating costs were
   debited to, which is what carries those costs out to the jobs. 4410 above is
   a DIFFERENT posting — plant hired out to somebody who is not the council, which
   is real income — and a council that does that sets 4410 on the rate for the
   machine it hires out. The two are not the same transaction and must not share
   an account, which is the mistake that makes a council's plant income look like
   it doubled. */

-- --- 3. The fuel tax credit eligibility codes --------------------------------
-- The ATO's own categories, in its own words, because a council's accountant
-- reconciles these against the published table. `is_eligible = false` still gets
-- a code, so "this machine earns no credit" is a decision recorded against the
-- machine rather than a blank that looks like nobody got to it.
INSERT INTO property.plant_ftc_code (code, name, description, is_eligible)
SELECT v.code, v.name, v.descr, v.elig
  FROM (VALUES
    ('HEAVY-ROAD', 'Heavy vehicle, travelling on a public road',
     'Diesel used in a vehicle over 4.5 tonnes gross on a public road. Claimed at the reduced rate because the road user charge applies.', true),
    ('OFF-ROAD',   'Off public roads',
     'Fuel used in plant and vehicles operating off a public road, including on a work site closed to traffic. Claimed at the full rate.', true),
    ('AUXILIARY',  'Auxiliary equipment on a heavy vehicle',
     'Fuel used by equipment carried on a heavy vehicle rather than to propel it: a hoist, a pump, a compactor, a refrigeration unit. Claimed at the full rate even while the vehicle is on a road.', true),
    ('STATIONARY', 'Stationary plant and generators',
     'Fuel used in generators, pumps and other plant that does not travel.', true),
    ('LIGHT-ROAD', 'Light vehicle on a public road',
     'Fuel used in a vehicle of 4.5 tonnes gross or less travelling on a public road. NO credit is claimable, and the code exists so the decision is on the record.', false)
  ) AS v(code, name, descr, elig)
 WHERE NOT EXISTS (SELECT 1 FROM property.plant_ftc_code f WHERE lower(f.code) = lower(v.code));

/* --- 4. The two defaults that have exactly one right answer -----------------
 *
 * The PLANT job type gets the expense account a machine's own costs collect in,
 * which is what makes "what has this grader cost us" answerable: every plant
 * record creates a maintenance job of this type, and a repair coded to that job
 * lands in 5410, where the recovery takes it back out again as the machine is
 * charged to work. Only set where a council has not set its own.
 *
 * And the LABOUR RECOVERY account, which is the credit side of costing an hour
 * of a works crew to a job. Until it is set, PlantService.recoverTimesheet
 * refuses the labour half of every timesheet and says why, which is correct
 * behaviour and a poor first day.
 * ------------------------------------------------------------------------- */
UPDATE property.job_type
   SET default_account_id = (SELECT id FROM property.gl_account WHERE code='5410')
 WHERE lower(code) = 'plant' AND default_account_id IS NULL;

UPDATE property.job_settings
   SET labour_recovery_account_id = (SELECT id FROM property.gl_account WHERE code='5310')
 WHERE id = 1 AND labour_recovery_account_id IS NULL;

/* The on-cost percentage is left at the migration's default of 0, and that is
   deliberate: superannuation, leave, workers compensation and the rest are a
   council's own figure, usually between 25 and 45 per cent, and an on-cost this
   product invented would overstate or understate every works job in the council
   by that much. Zero means "the award rate and nothing added", which is wrong in
   a knowable direction and obvious on the first job report, rather than wrong in
   an amount nobody can see. It is set in Job Costing settings. */
