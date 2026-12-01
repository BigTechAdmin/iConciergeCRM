-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0141_job_costing_demo.sql — a works programme an evaluator can open.
--
-- Migration 0301 ships job costing with empty registers, and 0140 ships the
-- codes and the types, which is what a real council starts with. This file adds
-- the jobs themselves so every screen in the module has something on it: a
-- three-level hierarchy with budgets, a private works job with a customer behind
-- it, and an agency contract schedule with its activities and unit rates.
--
-- ==================== WHAT IS DELIBERATELY NOT DONE HERE ====================
--
-- NO COSTS. Not one `gl_entry` is written against these jobs, and that is the
-- whole point: an actual cost on a job is a GENERAL LEDGER POSTING, and a seed
-- that inserted one would be inventing a journal that no subledger raised. A
-- journal nobody can explain is worse than an empty report. The costs appear the
-- moment an evaluator enters a supplier bill coded to the job, approves a
-- purchase order against it, or posts a plant recovery, which is also the only
-- way they appear for a real council.
--
-- NO CLAIM AND NO RECOVERY either, for the same reason: both turn into a debtor
-- invoice, and both are computed from costs that are not there yet.
--
-- Idempotent, and dated relative to today rather than to a fixed year.
-- =============================================================================

-- --- 1. A roads programme, three levels deep --------------------------------
INSERT INTO property.job (job_number, code, name, description, level, job_type_id, status,
                          activity_code_id, start_date, target_date)
SELECT meta.next_sequence_value('JOB_NUMBER'), 'MR7601',
       'Bellevue Road rehabilitation', 'Pavement rehabilitation and drainage renewal, MR7601 between 2.4 km and 5.1 km.',
       'job', (SELECT id FROM property.job_type WHERE lower(code)='roads'), 'open',
       NULL, current_date - interval '60 days', current_date + interval '120 days'
 WHERE NOT EXISTS (SELECT 1 FROM property.job WHERE lower(code) = 'mr7601');

INSERT INTO property.job (job_number, name, description, level, parent_id, job_type_id, status, activity_code_id, start_date)
SELECT meta.next_sequence_value('JOB_NUMBER'), v.name, v.descr, 'work_order', p.id,
       (SELECT id FROM property.job_type WHERE lower(code)='roads'), 'open',
       (SELECT id FROM property.job_code WHERE kind='activity' AND code = v.act), current_date - interval '45 days'
  FROM property.job p
  CROSS JOIN (VALUES
    ('Bellevue Road, heavy patching',  'Heavy patching of the failed pavement between 2.4 km and 3.6 km.', 'PATCH'),
    ('Bellevue Road, drainage renewal','Pit and pipe renewal at the four low points.', 'DRAIN')
  ) AS v(name, descr, act)
 WHERE lower(p.code) = 'mr7601'
   AND NOT EXISTS (SELECT 1 FROM property.job x WHERE x.parent_id = p.id AND x.name = v.name);

INSERT INTO property.job (job_number, name, level, parent_id, job_type_id, status, element_code_id, start_date)
SELECT meta.next_sequence_value('JOB_NUMBER'), v.name, 'activity', w.id,
       (SELECT id FROM property.job_type WHERE lower(code)='roads'), 'open',
       (SELECT id FROM property.job_code WHERE kind='element' AND code = v.elem), current_date - interval '45 days'
  FROM property.job w
  CROSS JOIN (VALUES
    ('Labour and plant', 'LAB'),
    ('Asphalt and aggregate', 'MAT')
  ) AS v(name, elem)
 WHERE w.name = 'Bellevue Road, heavy patching'
   AND NOT EXISTS (SELECT 1 FROM property.job x WHERE x.parent_id = w.id AND x.name = v.name);

-- A second, smaller job so the register is not one tree.
INSERT INTO property.job (job_number, name, description, level, job_type_id, status, activity_code_id, start_date)
SELECT meta.next_sequence_value('JOB_NUMBER'),
       'Routine grading programme', 'Maintenance grading of the unsealed network, annual programme.',
       'job', (SELECT id FROM property.job_type WHERE lower(code)='roads'), 'open',
       (SELECT id FROM property.job_code WHERE kind='activity' AND code='GRADE'), current_date - interval '90 days'
 WHERE NOT EXISTS (SELECT 1 FROM property.job WHERE name = 'Routine grading programme');

-- --- 2. Budgets on the current year -----------------------------------------
INSERT INTO property.job_budget (job_id, financial_year_id, amount, original_amount, notes)
SELECT j.id, fy.id, v.amount, v.amount, 'Demonstration budget.'
  FROM property.job j
  CROSS JOIN property.financial_year fy
  JOIN (VALUES
    ('Bellevue Road rehabilitation', 480000::numeric),
    ('Bellevue Road, heavy patching', 260000::numeric),
    ('Bellevue Road, drainage renewal', 140000::numeric),
    ('Routine grading programme', 310000::numeric)
  ) AS v(name, amount) ON v.name = j.name
 WHERE fy.is_current
ON CONFLICT (job_id, financial_year_id) DO NOTHING;

-- --- 3. A private works job, with a real customer behind it -----------------
-- Private works is the one job type that cannot demonstrate anything without a
-- customer, so this picks the first person in the demonstration register. It is
-- also why a debtor account is created for them if they do not have one: the
-- recovery is raised against a debtor, and "that customer has no debtor account"
-- is the blocker an evaluator would otherwise meet first.
INSERT INTO property.ar_debtor (debtor_number, customer_id, name, email, terms_days, notes)
SELECT meta.next_sequence_value('AR_DEBTOR_NUMBER'), cu.id, cu.full_name, cu.email, 30,
       'Created for the private works demonstration.'
  FROM property.customer cu
 WHERE cu.kind = 'person'
   AND cu.id = (SELECT id FROM property.customer WHERE kind='person' ORDER BY customer_number LIMIT 1)
   AND NOT EXISTS (SELECT 1 FROM property.ar_debtor d WHERE d.customer_id = cu.id);

INSERT INTO property.job (job_number, name, description, level, job_type_id, status, activity_code_id,
                          customer_id, is_private_works, margin_percent, recovery_account_id, start_date)
SELECT meta.next_sequence_value('JOB_NUMBER'),
       'Private works, vehicle crossing', 'Construct a vehicle crossing and reinstate the kerb, at the owner''s cost.',
       'job', t.id, 'open',
       (SELECT id FROM property.job_code WHERE kind='activity' AND code='PRIVATE'),
       (SELECT id FROM property.customer WHERE kind='person' ORDER BY customer_number LIMIT 1),
       true, t.default_margin_percent, t.recovery_account_id, current_date - interval '14 days'
  FROM property.job_type t
 WHERE lower(t.code) = 'private'
   AND NOT EXISTS (SELECT 1 FROM property.job WHERE name = 'Private works, vehicle crossing');

-- --- 4. An agency contract schedule, approved, with its activities ----------
INSERT INTO property.contract_schedule (schedule_number, name, agency, agreement_ref, financial_year_id,
                                        state, total_budget, income_account_id, notes)
SELECT meta.next_sequence_value('RMPC_SCHEDULE_NUMBER'),
       'Road Maintenance Council Contract', 'Transport for NSW', 'RMCC-DEMO-01', fy.id,
       'approved', 420000, (SELECT id FROM property.gl_account WHERE code='4400'),
       'Demonstration schedule. The unit rates are indicative, not the agency''s.'
  FROM property.financial_year fy
 WHERE fy.is_current
   AND NOT EXISTS (SELECT 1 FROM property.contract_schedule WHERE agreement_ref = 'RMCC-DEMO-01');

INSERT INTO property.contract_schedule_activity
  (schedule_id, seq, road_name, road_number, chainage_from, chainage_to, activity_code_id,
   description, claim_basis, unit, unit_rate, budget_amount, job_id)
SELECT s.id, v.seq, v.road, v.rnum, v.ch_from, v.ch_to,
       (SELECT id FROM property.job_code WHERE kind='activity' AND code = v.act),
       v.descr, v.basis, v.unit, v.rate, v.budget,
       (SELECT id FROM property.job WHERE name = v.job)
  FROM property.contract_schedule s
  CROSS JOIN (VALUES
    (1, 'Bellevue Road',  'MR7601', 2.4::numeric, 5.1::numeric, 'PATCH',   'Heavy patching, MR7601',          'unit_rate', 'm2',  86.50::numeric, 180000::numeric, 'Bellevue Road, heavy patching'),
    (2, 'Bellevue Road',  'MR7601', 2.4::numeric, 5.1::numeric, 'DRAIN',   'Drainage renewal, MR7601',        'unit_rate', 'm',  310.00::numeric, 140000::numeric, 'Bellevue Road, drainage renewal'),
    (3, 'Network wide',   NULL,     NULL,         NULL,         'SIGNS',   'Signs and delineation, network',  'lump_sum',  NULL,  NULL,            40000::numeric, NULL),
    (4, 'Network wide',   NULL,     NULL,         NULL,         'SLASH',   'Roadside slashing, network',      'unit_rate', 'km', 240.00::numeric,  60000::numeric, 'Routine grading programme')
  ) AS v(seq, road, rnum, ch_from, ch_to, act, descr, basis, unit, rate, budget, job)
 WHERE s.agreement_ref = 'RMCC-DEMO-01'
   AND NOT EXISTS (SELECT 1 FROM property.contract_schedule_activity a WHERE a.schedule_id = s.id AND a.seq = v.seq);
-- @demo-end
