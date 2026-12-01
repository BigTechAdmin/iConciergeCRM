-- =============================================================================
-- 0032_fees.sql  —  demo NSW council Fees & Charges catalogue.
--
-- A representative cross-module set of fees + this year's adopted amounts, so
-- the module is demonstrable: statutory certificates, animal registration,
-- health inspections, planning/DA, hall hire (flat + per-hour + a refundable
-- bond), and a property/rates admin fee. Idempotent.
-- =============================================================================

-- --- Categories (grouped by owning module) -----------------------------------
INSERT INTO property.fee_category (code, name, module_code, sort_order) VALUES
  ('CERTIFICATES', 'Planning Certificates', 'certificates', 10),
  ('ANIMALS',      'Companion Animals',     'animals',      20),
  ('HEALTH',       'Health & Food',         'health',       30),
  ('PLANNING',     'Development & Planning', 'planning',     40),
  ('HALLHIRE',     'Halls & Facilities',    'bookings',     50),
  ('PROPERTY',     'Property & Rates Admin', 'rates',        60)
ON CONFLICT (code) DO NOTHING;

-- --- Fees (definition) -------------------------------------------------------
-- gst_free is the norm for statutory council fees; hire/discretionary carry GST.
INSERT INTO property.fee (fee_code, name, category_id, module_code, fee_kind, unit_label, gst_treatment, gl_account_code, is_statutory, allow_waiver)
SELECT v.fee_code, v.name, c.id, COALESCE(c.module_code,'general'), v.fee_kind, v.unit_label, v.gst, v.gl, v.stat, v.waiv
FROM (VALUES
  -- Certificates (statutory, GST-free)
  ('CERT_10_7_2',   'Planning Certificate s10.7(2)',        'CERTIFICATES','flat', NULL,        'gst_free','4400', true,  false),
  ('CERT_10_7_5',   'Planning Certificate s10.7(2)&(5)',    'CERTIFICATES','flat', NULL,        'gst_free','4400', true,  false),
  ('CERT_603',      'Section 603 Rates Certificate',        'CERTIFICATES','flat', NULL,        'gst_free','4400', true,  false),
  ('CERT_URGENT',   'Certificate urgency surcharge',        'CERTIFICATES','flat', NULL,        'gst_free','4400', false, true),
  -- Companion animals (statutory)
  ('ANIMAL_DESEXED','Dog registration - desexed (lifetime)','ANIMALS',     'flat', NULL,        'gst_free','4400', true,  true),
  ('ANIMAL_ENTIRE', 'Dog registration - entire (lifetime)', 'ANIMALS',     'flat', NULL,        'gst_free','4400', true,  true),
  ('ANIMAL_PENSION','Dog registration - pensioner desexed', 'ANIMALS',     'flat', NULL,        'gst_free','4400', true,  true),
  -- Health & food (per-unit example + flat)
  ('HEALTH_FOOD',   'Food premises annual inspection',      'HEALTH',      'flat', NULL,        'gst_free','4400', true,  true),
  ('HEALTH_REINSP', 'Health re-inspection',                 'HEALTH',      'flat', NULL,        'gst_free','4400', false, true),
  -- Planning / development (per-unit: per $1,000 of dev cost is complex; keep flat lodgement + copy fee per page)
  ('DA_LODGE',      'Development application lodgement (base)','PLANNING',  'flat', NULL,        'gst_free','4400', true,  false),
  ('DA_COPY',       'Plan copy / printing',                 'PLANNING',    'per_unit','per page','gst','4400',     false, false),
  -- Halls & facilities (discretionary, GST) + a refundable bond
  ('HALL_HIRE_HR',  'Community hall hire',                  'HALLHIRE',    'per_unit','per hour','gst','4400',     false, true),
  ('HALL_DAY',      'Community hall hire - full day',       'HALLHIRE',    'flat', NULL,        'gst','4400',     false, true),
  ('HALL_BOND',     'Community hall hire - refundable bond','HALLHIRE',    'bond', NULL,        'gst_free','2500', false, false),
  -- Property / rates admin
  ('RATES_ENQUIRY', 'Rates enquiry / history statement',    'PROPERTY',    'flat', NULL,        'gst_free','4400', false, true),
  ('DISHONOUR',     'Dishonoured payment fee',              'PROPERTY',    'flat', NULL,        'gst_free','4400', false, false)
) AS v(fee_code,name,cat,fee_kind,unit_label,gst,gl,stat,waiv)
LEFT JOIN property.fee_category c ON c.code = v.cat
ON CONFLICT (fee_code) DO NOTHING;

-- --- This year's adopted amounts (fee_schedule for the current FY) -----------
INSERT INTO property.fee_schedule (fee_id, financial_year_id, amount, adopted_date)
SELECT f.id, fy.id, v.amount, fy.start_date
FROM (VALUES
  ('CERT_10_7_2',   67.00),
  ('CERT_10_7_5',   156.00),
  ('CERT_603',      95.00),
  ('CERT_URGENT',   58.50),
  ('ANIMAL_DESEXED',75.60),
  ('ANIMAL_ENTIRE', 234.00),
  ('ANIMAL_PENSION',31.30),
  ('HEALTH_FOOD',   360.00),
  ('HEALTH_REINSP', 190.00),
  ('DA_LODGE',      380.00),
  ('DA_COPY',       2.50),
  ('HALL_HIRE_HR',  27.50),
  ('HALL_DAY',      330.00),
  ('HALL_BOND',     500.00),
  ('RATES_ENQUIRY', 42.00),
  ('DISHONOUR',     35.00)
) AS v(fee_code, amount)
JOIN property.fee f ON f.fee_code = v.fee_code
JOIN property.financial_year fy ON fy.is_current
ON CONFLICT (fee_id, financial_year_id) DO NOTHING;
