-- =============================================================================
-- 0160_companion_animal_reference.sql — the registration categories a NSW
-- council charges under, the pound's own fees, and the council's settings.
--
-- =============================================================================
-- THE AMOUNTS ARE DELIBERATELY NOT HERE, for the reason the penalty notice
-- catalogue gives and one more besides.
-- =============================================================================
-- A companion animal registration fee is set by the Companion Animals
-- Regulation, changes on 1 July, and part of what the council collects is
-- REMITTED to the Companion Animals Fund rather than kept. A figure shipped in a
-- product is therefore stale from the day it ships AND wrong about whose money
-- it is. So what ships is the category and the fee row to hold the figure, and
-- the figure is set by the council from the current regulation in Fees and
-- Charges, per financial year, where its finance team already keeps every other
-- "what applies this year".
--
-- The pound's fees are the council's own, adopted in its fees and charges, so
-- they ship with no amount for the ordinary reason: a sentence that arrives in a
-- seed is a sentence nobody made.
--
-- =============================================================================
-- WHY THESE CATEGORIES
-- =============================================================================
-- They are the ones the Regulation distinguishes, and the distinctions are not
-- cosmetic: each one is a different figure, and two of them are nil.
--
--   DESEXED and ENTIRE are the two ordinary cases, and the gap between them is
--   the whole point of the scheme.
--   DESEXED, PENSIONER is a concession for an eligible pensioner.
--   DESEXED, SOLD BY A POUND OR SHELTER is registered at a reduced fee, because
--   the council would rather the animal was taken than left.
--   A WORKING DOG on rural land and an ASSISTANCE ANIMAL are registered at NO
--   FEE at all, and a product that had no category for them would have charged
--   a farmer and a blind person for something the Act exempts.
--   A RECOGNISED BREEDER'S animal pays the desexed fee although it is entire.
--   A GREYHOUND registered as a racing dog is registered with the racing
--   authority, so the council's fee is nil and the category exists to record
--   WHY it is nil.
--   AN ANNUAL PERMIT is the 2020 addition: a cat not desexed by four months,
--   and a dangerous or restricted dog. It is a separate fee and it recurs.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. A FEE PER REGISTRATION CATEGORY
-- ---------------------------------------------------------------------------
/* `is_statutory` is true on the registration fees: they are set by the
   Regulation rather than adopted by the council, which is a real distinction in
   a council's fee schedule and is what the column is for. `allow_waiver` is
   TRUE, unlike a penalty: a council does waive a registration fee, and it is
   entitled to. The nil categories get a fee row of their own rather than being
   left out, so that a council can see them, prove the figure is nil on purpose,
   and report what it exempted. */
INSERT INTO property.fee (fee_code, name, module_code, fee_kind, gst_treatment, is_statutory, allow_waiver, is_active, description)
SELECT v.code, v.name, 'animals', 'flat', 'gst_free', true, true, true, v.descr
  FROM (VALUES
    ('CA_REG_DESEXED',       'Animal registration: desexed',
       'Set by the Companion Animals Regulation. Part of what is collected is remitted to the Companion Animals Fund.'),
    ('CA_REG_ENTIRE',        'Animal registration: not desexed',
       'Set by the Companion Animals Regulation. The gap between this and the desexed fee is the whole point of the scheme.'),
    ('CA_REG_DESEXED_PENS',  'Animal registration: desexed, eligible pensioner',
       'Set by the Companion Animals Regulation. A concession, not a council discount.'),
    ('CA_REG_DESEXED_POUND', 'Animal registration: desexed, sold by a pound or shelter',
       'Set by the Companion Animals Regulation. Reduced, because the council would rather the animal was taken than left.'),
    ('CA_REG_BREEDER',       'Animal registration: recognised breeder''s animal',
       'Set by the Companion Animals Regulation. An entire animal registered at the desexed figure.'),
    ('CA_REG_WORKING',       'Animal registration: working dog on rural land',
       'EXEMPT under the Act. The fee row exists so a council can see the exemption and report what it exempted, not so it can charge for it.'),
    ('CA_REG_ASSISTANCE',    'Animal registration: assistance animal',
       'EXEMPT under the Act. The fee row exists so the exemption is visible and reportable.'),
    ('CA_REG_GREYHOUND',     'Animal registration: greyhound registered for racing',
       'NIL: registered with the racing authority rather than with the council. The row records why it is nil.'),
    ('CA_PERMIT_CAT_ENTIRE', 'Annual permit: cat not desexed by four months',
       'Set by the Companion Animals Regulation. Recurs annually while the animal is not desexed.'),
    ('CA_PERMIT_DOG_DANGEROUS', 'Annual permit: dangerous or restricted dog',
       'Set by the Companion Animals Regulation. Recurs annually while the declaration stands.')
  ) AS v(code, name, descr)
 WHERE NOT EXISTS (SELECT 1 FROM property.fee f WHERE f.fee_code = v.code);

-- ---------------------------------------------------------------------------
-- 2. THE POUND'S OWN FEES, which are the council's to adopt
-- ---------------------------------------------------------------------------
/* `per_unit` on the maintenance fee because it is charged by the DAY, and a
   flat fee would make a council either undercharge a three-week stay or
   overcharge an overnight one. The unit label is what the charge line says on
   the resident's receipt. */
INSERT INTO property.fee (fee_code, name, module_code, fee_kind, unit_label, gst_treatment, is_statutory, allow_waiver, is_active, description)
SELECT v.code, v.name, 'animals', v.kind, v.unit, 'gst_free', false, true, true, v.descr
  FROM (VALUES
    ('CA_POUND_RELEASE', 'Pound release fee',                    'flat',     NULL,
       'Adopted by the council. Charged once on release of an impounded animal.'),
    ('CA_POUND_DAILY',   'Pound maintenance, per day',           'per_unit', 'day',
       'Adopted by the council. Charged per day held, which is why it is a per-unit fee rather than a flat one.'),
    ('CA_POUND_VET',     'Veterinary costs incurred at the pound','flat',    NULL,
       'Adopted by the council as a recovery of what it actually paid. Entered per animal.'),
    ('CA_POUND_SURRENDER','Surrender of an animal to the pound', 'flat',     NULL,
       'Adopted by the council. An owner surrendering an animal, which is not the same transaction as reclaiming one.'),
    ('CA_MICROCHIP',     'Microchipping by the council',         'flat',     NULL,
       'Adopted by the council where it offers the service itself.')
  ) AS v(code, name, kind, unit, descr)
 WHERE NOT EXISTS (SELECT 1 FROM property.fee f WHERE f.fee_code = v.code);

/* The fee register is keyed by id as well as by code (migration 0169) and the
   Fees and Charges screen groups on the id, so a fee with a module_code and no
   module_id is a fee that is invisible on the screen a council is told to set
   it on. */
UPDATE property.fee f SET module_id = m.id
  FROM property.fee_module m
 WHERE m.code = 'animals' AND f.module_code = 'animals' AND f.module_id IS NULL;

-- ---------------------------------------------------------------------------
-- 3. THE COUNCIL'S SETTINGS, at the statutory defaults
-- ---------------------------------------------------------------------------
/* The holding periods are the Act's own and the service refuses to go below
   them. What is left blank is the pound: most NSW councils contract it to an
   animal welfare organisation, and a product that filled in a name would be
   telling a resident to collect their dog from somewhere it is not. */
UPDATE property.animal_settings
   SET car_wording = COALESCE(car_wording,
         'Your animal''s details are also held on the NSW Companion Animals Register, which is run by the '
      || 'Office of Local Government and not by the council. If you move or your animal''s details change, '
      || 'tell the council and we will update the Register for you.')
 WHERE id = 1;

-- @demo-begin
-- ---------------------------------------------------------------------------
-- 4. FOR THE DEMONSTRATION INSTALL ONLY
-- ---------------------------------------------------------------------------
/* So that an evaluator can register an animal and see the money work, and so
   that the rule about a pound's holding period can be demonstrated rather than
   claimed. These are round numbers in the right order of magnitude and they are
   NOT the current regulation. */
INSERT INTO property.fee_schedule (fee_id, financial_year_id, amount, amount_inc_gst, gst_amount, adopted_date, notes)
SELECT f.id, fy.id, v.amount, v.amount, 0, fy.start_date, 'Demonstration figure. Not the current regulation.'
  FROM (VALUES
    ('CA_REG_DESEXED',        75.00),
    ('CA_REG_ENTIRE',        245.00),
    ('CA_REG_DESEXED_PENS',   32.00),
    ('CA_REG_DESEXED_POUND',  29.00),
    ('CA_REG_BREEDER',        75.00),
    ('CA_REG_WORKING',         0.00),
    ('CA_REG_ASSISTANCE',      0.00),
    ('CA_REG_GREYHOUND',       0.00),
    ('CA_PERMIT_CAT_ENTIRE',  88.00),
    ('CA_PERMIT_DOG_DANGEROUS', 207.00),
    ('CA_POUND_RELEASE',      85.00),
    ('CA_POUND_DAILY',        26.00),
    ('CA_POUND_VET',         120.00),
    ('CA_POUND_SURRENDER',    95.00),
    ('CA_MICROCHIP',          62.00)
  ) AS v(code, amount)
  JOIN property.fee f ON f.fee_code = v.code
  JOIN property.financial_year fy ON fy.start_date <= current_date AND fy.end_date >= current_date
 WHERE NOT EXISTS (SELECT 1 FROM property.fee_schedule s WHERE s.fee_id = f.id AND s.financial_year_id = fy.id);

/* A pound with a name, so the reclaim screen and the resident's own sentence
   have somewhere to send them. */
UPDATE property.animal_settings
   SET pound_name = COALESCE(pound_name, 'Council Animal Care Facility'),
       pound_address = COALESCE(pound_address, '14 Depot Road'),
       pound_phone = COALESCE(pound_phone, '02 6770 3600')
 WHERE id = 1;

/* The declaration that was already in the register (seed 0072) carried a dog
   with a microchip number and no registration, which is the commonest real
   state. Giving it a lifetime registration would misrepresent it, so what is
   added here is the OTHER half of a council's register: an ordinary desexed dog
   and an entire cat, both registered, so the money, the categories and the
   annual permit all have something to show. */
DO $$
DECLARE prop uuid; cust uuid; fy uuid; dogid uuid; catid uuid; feeid uuid; permitfee uuid;
BEGIN
  SELECT p.id INTO prop FROM property.property p
   WHERE p.formatted_address IS NOT NULL ORDER BY p.created_at LIMIT 1;
  SELECT c.id INTO cust FROM property.customer c WHERE c.is_active ORDER BY c.created_at LIMIT 1;
  SELECT y.id INTO fy FROM property.financial_year y
   WHERE y.start_date <= current_date AND y.end_date >= current_date LIMIT 1;
  IF prop IS NULL OR cust IS NULL OR fy IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM property.animal WHERE name IN ('Pepper', 'Marmalade')) THEN RETURN; END IF;

  INSERT INTO property.animal
    (animal_number, species, name, breed, colour, sex, is_desexed, desexed_date,
     date_of_birth, microchip_number, microchip_implanted_date, microchip_implanter,
     customer_id, property_id, notes)
  VALUES (meta.next_sequence_value('ANIMAL_NUMBER'), 'dog', 'Pepper', 'Border Collie', 'Black and white',
          'female', true, current_date - 900, current_date - 1200, '956000011112222',
          current_date - 1150, 'Armidale Veterinary Hospital', cust, prop,
          'Demonstration record.')
  RETURNING id INTO dogid;

  INSERT INTO property.animal
    (animal_number, species, name, breed, colour, sex, is_desexed,
     date_of_birth, microchip_number, microchip_implanted_date, microchip_implanter,
     customer_id, property_id, notes)
  VALUES (meta.next_sequence_value('ANIMAL_NUMBER'), 'cat', 'Marmalade', 'Domestic shorthair', 'Ginger',
          'male', false, current_date - 400, '956000033334444',
          current_date - 360, 'Armidale Veterinary Hospital', cust, prop,
          'Demonstration record: a cat not desexed, so it needs an annual permit as well as a registration.')
  RETURNING id INTO catid;

  SELECT id INTO feeid FROM property.fee WHERE fee_code = 'CA_REG_DESEXED';
  INSERT INTO property.animal_registration
    (animal_id, kind, category_code, fee_id, amount, starts_on, notes)
  VALUES (dogid, 'lifetime', 'desexed', feeid, 75.00, current_date - 880,
          'Demonstration record.');
  INSERT INTO property.animal_event (animal_id, kind, detail)
  VALUES (dogid, 'registered', 'Registered for life as a desexed dog.');

  SELECT id INTO feeid FROM property.fee WHERE fee_code = 'CA_REG_ENTIRE';
  INSERT INTO property.animal_registration
    (animal_id, kind, category_code, fee_id, amount, starts_on, notes)
  VALUES (catid, 'lifetime', 'entire', feeid, 245.00, current_date - 350,
          'Demonstration record.');
  SELECT id INTO permitfee FROM property.fee WHERE fee_code = 'CA_PERMIT_CAT_ENTIRE';
  INSERT INTO property.animal_registration
    (animal_id, kind, category_code, fee_id, amount, starts_on, expires_on, notes)
  VALUES (catid, 'annual_permit', 'cat_not_desexed', permitfee, 88.00,
          current_date - 340, current_date + 25,
          'Demonstration record: inside the renewal window, so the renewals list has something in it.');
  INSERT INTO property.animal_event (animal_id, kind, detail)
  VALUES (catid, 'permit_issued', 'Annual permit issued: a cat not desexed by four months of age.');
END $$;
-- @demo-end
