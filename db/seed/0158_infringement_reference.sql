-- =============================================================================
-- 0158_infringement_reference.sql — the offence catalogue a council starts from,
-- and the fee rows its statutory penalties are held in.
--
-- =============================================================================
-- THE AMOUNTS ARE DELIBERATELY NOT HERE
-- =============================================================================
-- Every offence below points at a fee, and NOT ONE of those fees is given an
-- amount by this seed. That is the most important decision in this file.
--
-- A penalty amount is set by regulation and is changed by somebody who is not
-- the council, usually in the week before 1 July. A figure shipped in a product
-- is stale from the day it ships, and a stale penalty is not a cosmetic fault:
-- a notice issued for the wrong amount is unenforceable, and nobody finds out
-- until it is challenged, by which time the council has issued hundreds.
--
-- So what ships is the CATALOGUE — the offence, the Act, the clause, and a fee
-- to hold the figure — and the figure is set by the council from the current
-- regulation, in Fees & Charges, where its finance team already maintains every
-- other "what applies this year". The module refuses by name to issue a notice
-- under an offence with no amount for the year of the offence, and the
-- readiness check on the Modules screen counts how many are ready.
--
-- =============================================================================
-- WHY THESE TWENTY
-- =============================================================================
-- They are the offences a NSW council's own officers issue, across the five
-- things a council enforces: parking, companion animals, waste and littering,
-- the environment, and its own local approvals. They are not the complete list
-- in any of those Acts, which runs to thousands and most of which are the
-- police's or the EPA's. A council adds its own in Infringements -> Offences.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. A FEE PER OFFENCE, to hold the statutory amount
-- ---------------------------------------------------------------------------
/* `is_statutory` is true on every one: these are set by regulation rather than
   adopted in the council's own fees and charges, which is a real distinction in
   a council's fee schedule and is what the column is for. `allow_waiver` is
   FALSE: a penalty notice is not waived at a counter, it is withdrawn by
   somebody with the authority to withdraw it, and that path is the one in the
   module with a reason, a decision maker and an audit trail. */
INSERT INTO property.fee (fee_code, name, module_code, fee_kind, gst_treatment, is_statutory, allow_waiver, is_active, description)
SELECT v.code, v.name, 'infringements', 'flat', 'gst_free', true, false, true, v.descr
  FROM (VALUES
    ('PN_PARK_NOSTAND',   'Penalty: stand in a no-standing area',                 'Set by regulation. Not adopted by the council.'),
    ('PN_PARK_PERMITZONE','Penalty: park in a permit zone without a permit',      'Set by regulation. Not adopted by the council.'),
    ('PN_PARK_OVERSTAY',  'Penalty: stand longer than permitted',                 'Set by regulation. Not adopted by the council.'),
    ('PN_PARK_DISABLED',  'Penalty: stand in a disabled parking space',           'Set by regulation. Not adopted by the council.'),
    ('PN_PARK_FOOTPATH',  'Penalty: stand on a footpath or nature strip',         'Set by regulation. Not adopted by the council.'),
    ('PN_PARK_METER',     'Penalty: stand in a metered space without paying',     'Set by regulation. Not adopted by the council.'),
    ('PN_PARK_BUSZONE',   'Penalty: stand in a bus zone',                         'Set by regulation. Not adopted by the council.'),
    ('PN_ANIMAL_UNREG',   'Penalty: companion animal not registered',             'Set by regulation. Not adopted by the council.'),
    ('PN_ANIMAL_NOCHIP',  'Penalty: companion animal not identified',             'Set by regulation. Not adopted by the council.'),
    ('PN_ANIMAL_LOOSE',   'Penalty: dog not under effective control',             'Set by regulation. Not adopted by the council.'),
    ('PN_ANIMAL_FOUL',    'Penalty: fail to remove dog faeces',                   'Set by regulation. Not adopted by the council.'),
    ('PN_ANIMAL_PROHIB',  'Penalty: dog in a prohibited place',                   'Set by regulation. Not adopted by the council.'),
    ('PN_WASTE_LITTER',   'Penalty: littering from a vehicle or by hand',         'Set by regulation. Not adopted by the council.'),
    ('PN_WASTE_DUMP',     'Penalty: unlawful dumping of waste',                   'Set by regulation. Not adopted by the council.'),
    ('PN_WASTE_BIN',      'Penalty: bin presented or left out contrary to notice','Set by regulation. Not adopted by the council.'),
    ('PN_ENV_POLLUTE',    'Penalty: pollute land or water',                       'Set by regulation. Not adopted by the council.'),
    ('PN_ENV_SMOKE',      'Penalty: smoke in a smoke-free area',                  'Set by regulation. Not adopted by the council.'),
    ('PN_HEALTH_FOOD',    'Penalty: fail to comply with the Food Standards Code', 'Set by regulation. Not adopted by the council.'),
    ('PN_LOCAL_NOAPPROVAL','Penalty: carry out an activity without approval',     'Set by regulation. Not adopted by the council.'),
    ('PN_LOCAL_OBSTRUCT', 'Penalty: obstruct a public place',                     'Set by regulation. Not adopted by the council.')
  ) AS v(code, name, descr)
 WHERE NOT EXISTS (SELECT 1 FROM property.fee f WHERE f.fee_code = v.code);

/* A SECOND FEE WHERE A CORPORATION PAYS MORE, which is most of the environment
   and health offences and is the case a council gets wrong most often. */
INSERT INTO property.fee (fee_code, name, module_code, fee_kind, gst_treatment, is_statutory, allow_waiver, is_active, description)
SELECT v.code, v.name, 'infringements', 'flat', 'gst_free', true, false, true, 'The corporation amount. Set by regulation.'
  FROM (VALUES
    ('PN_WASTE_DUMP_CORP', 'Penalty (corporation): unlawful dumping of waste'),
    ('PN_ENV_POLLUTE_CORP','Penalty (corporation): pollute land or water'),
    ('PN_HEALTH_FOOD_CORP','Penalty (corporation): fail to comply with the Food Standards Code'),
    ('PN_LOCAL_NOAPPROVAL_CORP','Penalty (corporation): carry out an activity without approval')
  ) AS v(code, name)
 WHERE NOT EXISTS (SELECT 1 FROM property.fee f WHERE f.fee_code = v.code);

/* The fee register is keyed by id as well as by code (migration 0169), and the
   Fees & Charges screen groups on the id. Without this the twenty-four rows
   above are grouped by `module_code` in some places and by nothing in others,
   which is how a fee becomes invisible on the screen a council is told to set
   it on. */
UPDATE property.fee f SET module_id = m.id
  FROM property.fee_module m
 WHERE m.code = 'infringements' AND f.module_code = 'infringements' AND f.module_id IS NULL;

-- ---------------------------------------------------------------------------
-- 2. THE OFFENCES
-- ---------------------------------------------------------------------------
/* `clause` is the provision a notice has to name. Where a council's own
   solicitor words it differently, the column is theirs to edit: what matters is
   that the notice carries one, because a penalty notice that does not say what
   it is issued under is not a valid notice. */
INSERT INTO property.offence (code, short_title, legislation, clause, category, penalty_fee_id, company_fee_id, demerit_points, is_vehicle, guidance, seq)
SELECT v.code, v.title, v.act, v.clause, v.cat, pf.id, cf.id, v.demerit, v.vehicle, v.guidance, v.seq
  FROM (VALUES
    ('P_NOSTAND',    'Stand in a no-standing area',                  'Road Rules 2014', 'r 167', 'parking', 'PN_PARK_NOSTAND',   NULL, 0, true,
     'The sign has to be legible from where the vehicle stood. Photograph the sign and the vehicle in one frame.', 10),
    ('P_PERMITZONE', 'Stand in a permit zone without a permit',      'Road Rules 2014', 'r 207(2)', 'parking', 'PN_PARK_PERMITZONE', NULL, 0, true,
     'Check the plate against the permit register before issuing. A current permit for the area is a complete answer.', 20),
    ('P_OVERSTAY',   'Stand for longer than permitted',              'Road Rules 2014', 'r 205', 'parking', 'PN_PARK_OVERSTAY',  NULL, 0, true,
     'The first observation and the second are both needed, and the gap between them has to exceed the limit on the sign.', 30),
    ('P_DISABLED',   'Stand in a disabled parking space',            'Road Rules 2014', 'r 203(1)', 'parking', 'PN_PARK_DISABLED', NULL, 0, true,
     'A current Mobility Parking Scheme permit displayed is a complete answer. Photograph the windscreen.', 40),
    ('P_FOOTPATH',   'Stand on a footpath or nature strip',          'Road Rules 2014', 'r 197(1)', 'parking', 'PN_PARK_FOOTPATH', NULL, 0, true,
     'Any part of the vehicle on the footpath is enough.', 50),
    ('P_METER',      'Stand in a metered space without paying',      'Road Rules 2014', 'r 207(2)', 'parking', 'PN_PARK_METER',    NULL, 0, true,
     'Record the meter or bay number. A meter that was out of order is a complete answer and is a reason to withdraw.', 60),
    ('P_BUSZONE',    'Stand in a bus zone',                          'Road Rules 2014', 'r 183(1)', 'parking', 'PN_PARK_BUSZONE',  NULL, 0, true,
     'A public bus, or a vehicle picking up under the sign, is excepted.', 70),
    ('A_UNREG',      'Companion animal not registered',              'Companion Animals Act 1998', 's 10A', 'animals', 'PN_ANIMAL_UNREG', NULL, 0, false,
     'Check the NSW Companion Animals Register before issuing: registration is state-wide and not this council''s own record.', 110),
    ('A_NOCHIP',     'Companion animal not identified',              'Companion Animals Act 1998', 's 8', 'animals', 'PN_ANIMAL_NOCHIP', NULL, 0, false,
     'Identification means microchipped and recorded. An animal under the identification age is excepted.', 120),
    ('A_LOOSE',      'Dog not under effective control in a public place', 'Companion Animals Act 1998', 's 13(1)', 'animals', 'PN_ANIMAL_LOOSE', NULL, 0, false,
     'Effective control means held by a chain, cord or leash by somebody able to control the dog. An off-leash area is excepted.', 130),
    ('A_FOUL',       'Fail to remove dog faeces',                    'Companion Animals Act 1998', 's 20(6)', 'animals', 'PN_ANIMAL_FOUL', NULL, 0, false,
     'The person in charge of the dog at the time, who may not be the owner.', 140),
    ('A_PROHIB',     'Dog in a prohibited place',                    'Companion Animals Act 1998', 's 14(1)', 'animals', 'PN_ANIMAL_PROHIB', NULL, 0, false,
     'The place has to be one the Act names or the council has declared, and the declaration has to be signposted.', 150),
    ('W_LITTER',     'Littering',                                    'Protection of the Environment Operations Act 1997', 's 145', 'waste', 'PN_WASTE_LITTER', NULL, 0, false,
     'Littering from a vehicle is issued to the registered operator, who may nominate the person who threw it.', 210),
    ('W_DUMP',       'Unlawful dumping of waste',                    'Protection of the Environment Operations Act 1997', 's 143', 'waste', 'PN_WASTE_DUMP', 'PN_WASTE_DUMP_CORP', 0, false,
     'Photograph the waste in place before it is moved, and record anything in it that names a person.', 220),
    ('W_BIN',        'Bin presented or left out contrary to notice', 'Local Government Act 1993', 's 628', 'waste', 'PN_WASTE_BIN', NULL, 0, false,
     'The council''s own collection notice has to have been given before a notice is issued.', 230),
    ('E_POLLUTE',    'Pollute land or water',                        'Protection of the Environment Operations Act 1997', 's 120', 'environment', 'PN_ENV_POLLUTE', 'PN_ENV_POLLUTE_CORP', 0, false,
     'A council is an appropriate regulatory authority for non-scheduled activities. Anything scheduled is the EPA''s.', 310),
    ('E_SMOKE',      'Smoke in a smoke-free area',                   'Smoke-free Environment Act 2000', 's 7', 'environment', 'PN_ENV_SMOKE', NULL, 0, false,
     'The area has to be one the Act names or the council has declared and signposted.', 320),
    ('H_FOOD',       'Fail to comply with the Food Standards Code',  'Food Act 2003', 's 21', 'health', 'PN_HEALTH_FOOD', 'PN_HEALTH_FOOD_CORP', 0, false,
     'Record the clause of the Code and the observation. This is the notice most often reviewed, so the particulars matter.', 410),
    ('L_NOAPPROVAL', 'Carry out an activity without approval',       'Local Government Act 1993', 's 626', 'local_law', 'PN_LOCAL_NOAPPROVAL', 'PN_LOCAL_NOAPPROVAL_CORP', 0, false,
     'Name the activity in the notice. Section 68 lists the activities that need approval.', 510),
    ('L_OBSTRUCT',   'Obstruct a public place',                      'Local Government Act 1993', 's 632', 'local_law', 'PN_LOCAL_OBSTRUCT', NULL, 0, false,
     'Goods on a footway, an A-frame sign and a skip bin are the common ones.', 520)
  ) AS v(code, title, act, clause, cat, fee_code, corp_fee_code, demerit, vehicle, guidance, seq)
  LEFT JOIN property.fee pf ON pf.fee_code = v.fee_code
  LEFT JOIN property.fee cf ON cf.fee_code = v.corp_fee_code
 WHERE NOT EXISTS (SELECT 1 FROM property.offence o WHERE o.code = v.code);

-- @demo-begin
-- ---------------------------------------------------------------------------
-- 3. AMOUNTS, FOR THE DEMONSTRATION INSTALL ONLY
-- ---------------------------------------------------------------------------
/* So that an evaluator can issue a notice and see the money work. These are
   round numbers in the right order of magnitude and they are NOT the current
   regulation: a real council sets its own from the regulation, which is why
   none of this is outside the demonstration fence.

   Two financial years are priced, not one, because the rule this module is
   built around is that a notice carries the amount that applied on the day of
   the offence. With one year priced, that rule cannot be demonstrated and
   cannot be tested. */
INSERT INTO property.fee_schedule (fee_id, financial_year_id, amount, amount_inc_gst, gst_amount, adopted_date, notes)
SELECT f.id, fy.id, v.amount, v.amount, 0, fy.start_date, 'Demonstration figure. Not the current regulation.'
  FROM (VALUES
    ('PN_PARK_NOSTAND',    120.00),
    ('PN_PARK_PERMITZONE', 120.00),
    ('PN_PARK_OVERSTAY',   120.00),
    ('PN_PARK_DISABLED',   660.00),
    ('PN_PARK_FOOTPATH',   120.00),
    ('PN_PARK_METER',      120.00),
    ('PN_PARK_BUSZONE',    200.00),
    ('PN_ANIMAL_UNREG',    330.00),
    ('PN_ANIMAL_NOCHIP',   180.00),
    ('PN_ANIMAL_LOOSE',    330.00),
    ('PN_ANIMAL_FOUL',     275.00),
    ('PN_ANIMAL_PROHIB',   330.00),
    ('PN_WASTE_LITTER',    250.00),
    ('PN_WASTE_DUMP',      1000.00),
    ('PN_WASTE_DUMP_CORP', 5000.00),
    ('PN_WASTE_BIN',       110.00),
    ('PN_ENV_POLLUTE',     2000.00),
    ('PN_ENV_POLLUTE_CORP',8000.00),
    ('PN_ENV_SMOKE',       300.00),
    ('PN_HEALTH_FOOD',     880.00),
    ('PN_HEALTH_FOOD_CORP',1760.00),
    ('PN_LOCAL_NOAPPROVAL', 750.00),
    ('PN_LOCAL_NOAPPROVAL_CORP', 1500.00),
    ('PN_LOCAL_OBSTRUCT',  330.00)
  ) AS v(code, amount)
  JOIN property.fee f ON f.fee_code = v.code
  JOIN property.financial_year fy ON fy.start_date <= current_date AND fy.end_date >= current_date
 WHERE NOT EXISTS (SELECT 1 FROM property.fee_schedule s WHERE s.fee_id = f.id AND s.financial_year_id = fy.id);

/* LAST YEAR'S FIGURES, five per cent lower, so that "the amount that applied on
   the day" is a demonstrable fact rather than a claim. */
INSERT INTO property.fee_schedule (fee_id, financial_year_id, amount, amount_inc_gst, gst_amount, adopted_date, notes)
SELECT s.fee_id, prev.id, round(s.amount * 0.95, 2), round(s.amount * 0.95, 2), 0, prev.start_date,
       'Demonstration figure for the previous year, so that a notice for an older offence carries the older amount.'
  FROM property.fee_schedule s
  JOIN property.fee f ON f.id = s.fee_id AND f.module_code = 'infringements'
  JOIN property.financial_year cur ON cur.id = s.financial_year_id
   AND cur.start_date <= current_date AND cur.end_date >= current_date
  JOIN property.financial_year prev ON prev.end_date = cur.start_date - 1
 WHERE NOT EXISTS (SELECT 1 FROM property.fee_schedule x WHERE x.fee_id = s.fee_id AND x.financial_year_id = prev.id);
-- @demo-end
