-- =============================================================================
-- 0056_venue_fees.sql — venue hire fees in the central Fees & Charges catalogue,
-- and links from the demo venues to those fee items so pricing is driven from
-- the Fees module (adopted amount per financial year, GST handled centrally).
-- Idempotent.
-- =============================================================================
DO $$
DECLARE
  v_cat uuid;
  v_fy  uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM property.fee WHERE fee_code = 'VEN_TOWNHALL_HR') THEN RETURN; END IF;
  SELECT id INTO v_fy FROM property.financial_year WHERE is_current LIMIT 1;

  INSERT INTO property.fee_category (code, name, module_code, sort_order)
  VALUES ('VENUEHIRE', 'Venue Hire', 'venue', 55)
  ON CONFLICT (code) DO NOTHING;
  SELECT id INTO v_cat FROM property.fee_category WHERE code = 'VENUEHIRE';

  INSERT INTO property.fee (fee_code, name, category_id, module_code, fee_kind, unit_label, gst_treatment, gl_account_code, is_statutory, allow_waiver)
  VALUES
    ('VEN_TOWNHALL_HR',      'Town Hall — hire (per hour)',      v_cat, 'venue', 'per_unit', 'per hour', 'gst',      '4400', false, true),
    ('VEN_TOWNHALL_DAY',     'Town Hall — hire (full day)',      v_cat, 'venue', 'flat',     NULL,       'gst',      '4400', false, true),
    ('VEN_TOWNHALL_BOND',    'Town Hall — refundable bond',      v_cat, 'venue', 'bond',     NULL,       'gst_free', '2500', false, false),
    ('VEN_MEETING_HR',       'Meeting Room — hire (per hour)',   v_cat, 'venue', 'per_unit', 'per hour', 'gst',      '4400', false, true),
    ('VEN_MEETING_SESSION',  'Meeting Room — hire (per session)',v_cat, 'venue', 'flat',     NULL,       'gst',      '4400', false, true),
    ('VEN_MEETING_BOND',     'Meeting Room — refundable bond',   v_cat, 'venue', 'bond',     NULL,       'gst_free', '2500', false, false)
  ON CONFLICT (fee_code) DO NOTHING;

  -- Adopted amounts for the current financial year (GST-inclusive per the module convention).
  INSERT INTO property.fee_schedule (fee_id, financial_year_id, amount, adopted_date)
  SELECT f.id, v_fy, v.amount, (SELECT start_date FROM property.financial_year WHERE id = v_fy)
  FROM (VALUES
    ('VEN_TOWNHALL_HR', 55.00), ('VEN_TOWNHALL_DAY', 350.00), ('VEN_TOWNHALL_BOND', 500.00),
    ('VEN_MEETING_HR', 25.00), ('VEN_MEETING_SESSION', 90.00), ('VEN_MEETING_BOND', 100.00)
  ) AS v(fee_code, amount)
  JOIN property.fee f ON f.fee_code = v.fee_code
  ON CONFLICT (fee_id, financial_year_id) DO NOTHING;

  -- Link the demo venues to their fee items.
  UPDATE property.venue SET
    hourly_fee_id = (SELECT id FROM property.fee WHERE fee_code = 'VEN_TOWNHALL_HR'),
    daily_fee_id  = (SELECT id FROM property.fee WHERE fee_code = 'VEN_TOWNHALL_DAY'),
    bond_fee_id   = (SELECT id FROM property.fee WHERE fee_code = 'VEN_TOWNHALL_BOND')
  WHERE code = 'VEN_TOWNHALL';
  UPDATE property.venue SET
    hourly_fee_id  = (SELECT id FROM property.fee WHERE fee_code = 'VEN_MEETING_HR'),
    session_fee_id = (SELECT id FROM property.fee WHERE fee_code = 'VEN_MEETING_SESSION'),
    bond_fee_id    = (SELECT id FROM property.fee WHERE fee_code = 'VEN_MEETING_BOND')
  WHERE code = 'VEN_MEETING';
END $$;
