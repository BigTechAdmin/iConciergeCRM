/* WA dog and cat registration fees (migration 0403). The fee rows are reference
   data every council needs; the amounts are the prescribed figures in the Dog
   Regulations 2013 and the Cat Regulations 2012 as we understand them, recorded
   against the current year for the council to confirm before it charges them. */
INSERT INTO property.fee (fee_code, name, module_code, fee_kind, gst_treatment, is_statutory, allow_waiver, is_active, description)
SELECT v.code, v.name, 'animals', 'flat', 'gst_free', true, true, true, v.descr
  FROM (VALUES
    ('WA_DOG_1Y_STER',   'WA dog registration: 1 year, sterilised',     'Dog Regulations 2013. A pensioner pays half and a working dog a quarter.'),
    ('WA_DOG_1Y_UNSTER', 'WA dog registration: 1 year, not sterilised', 'Dog Regulations 2013.'),
    ('WA_DOG_3Y_STER',   'WA dog registration: 3 years, sterilised',     'Dog Regulations 2013.'),
    ('WA_DOG_3Y_UNSTER', 'WA dog registration: 3 years, not sterilised', 'Dog Regulations 2013.'),
    ('WA_DOG_LIFE_STER',   'WA dog registration: lifetime, sterilised',     'Dog Regulations 2013.'),
    ('WA_DOG_LIFE_UNSTER', 'WA dog registration: lifetime, not sterilised', 'Dog Regulations 2013.'),
    ('WA_CAT_1Y',   'WA cat registration: 1 year',   'Cat Regulations 2012. A cat must be sterilised and microchipped unless exempt.'),
    ('WA_CAT_3Y',   'WA cat registration: 3 years',  'Cat Regulations 2012.'),
    ('WA_CAT_LIFE', 'WA cat registration: lifetime', 'Cat Regulations 2012.')
  ) AS v(code, name, descr)
 WHERE NOT EXISTS (SELECT 1 FROM property.fee f WHERE f.fee_code = v.code);

INSERT INTO property.fee_schedule (fee_id, financial_year_id, amount, amount_inc_gst, gst_amount, adopted_date, notes)
SELECT f.id, fy.id, v.amount, v.amount, 0, fy.start_date, 'Prescribed WA figure as understood; confirm against the current regulations.'
  FROM (VALUES
    ('WA_DOG_1Y_STER', 20.00), ('WA_DOG_1Y_UNSTER', 50.00), ('WA_DOG_3Y_STER', 42.50), ('WA_DOG_3Y_UNSTER', 120.00),
    ('WA_DOG_LIFE_STER', 100.00), ('WA_DOG_LIFE_UNSTER', 250.00), ('WA_CAT_1Y', 20.00), ('WA_CAT_3Y', 42.50), ('WA_CAT_LIFE', 100.00)
  ) AS v(code, amount)
  JOIN property.fee f ON f.fee_code = v.code
  JOIN property.financial_year fy ON fy.is_current
 WHERE NOT EXISTS (SELECT 1 FROM property.fee_schedule s WHERE s.fee_id = f.id AND s.financial_year_id = fy.id);
