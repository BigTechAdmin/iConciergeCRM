-- =============================================================================
-- 0047_certificate_fee_link.sql
--
-- Completes the Fees & Charges catalogue for the statutory certificate set and
-- maps every certificate type to its adopted fee, so issuing a certificate takes
-- its fee (and GL revenue account) from the schedule and posts it to the ledger.
--
-- The planning (s10.7) and s603 certificate fees are already seeded in
-- 0032_fees.sql; this adds the remaining statutory certificates and the
-- type→fee mapping. Idempotent.
-- =============================================================================

-- --- Fees for the certificate types that didn't have one yet ------------------
INSERT INTO property.fee (fee_code, name, category_id, module_code, fee_kind, gst_treatment, gl_account_code, is_statutory, allow_waiver)
SELECT v.fee_code, v.name, c.id, 'certificates', 'flat', 'gst_free', '4400', true, false
FROM (VALUES
  ('CERT_735A',          'Section 735A Outstanding Notices Certificate'),
  ('CERT_121ZP',         'Section 121ZP Outstanding Notices Certificate'),
  ('CERT_88G',           'Section 88G Positive Covenant Certificate'),
  ('CERT_BUILDING_INFO', 'Building Information Certificate'),
  ('CERT_POOL',          'Swimming Pool Certificate of Compliance')
) AS v(fee_code, name)
LEFT JOIN property.fee_category c ON c.code = 'CERTIFICATES'
ON CONFLICT (fee_code) DO NOTHING;

-- --- This year's adopted amounts ---------------------------------------------
INSERT INTO property.fee_schedule (fee_id, financial_year_id, amount, adopted_date)
SELECT f.id, fy.id, v.amount, fy.start_date
FROM (VALUES
  ('CERT_735A',           95.00),
  ('CERT_121ZP',          95.00),
  ('CERT_88G',            95.00),
  ('CERT_BUILDING_INFO', 250.00),
  ('CERT_POOL',          150.00)
) AS v(fee_code, amount)
JOIN property.fee f ON f.fee_code = v.fee_code
JOIN property.financial_year fy ON fy.is_current
ON CONFLICT (fee_id, financial_year_id) DO NOTHING;

-- --- Map each certificate type to its fee ------------------------------------
INSERT INTO property.certificate_type_fee (certificate_type_code, fee_id)
SELECT v.type_code, f.id
FROM (VALUES
  ('S10_7_2',       'CERT_10_7_2'),
  ('S10_7_2_5',     'CERT_10_7_5'),
  ('S603',          'CERT_603'),
  ('S735A',         'CERT_735A'),
  ('S121ZP',        'CERT_121ZP'),
  ('S88G',          'CERT_88G'),
  ('BUILDING_INFO', 'CERT_BUILDING_INFO'),
  ('POOL',          'CERT_POOL')
) AS v(type_code, fee_code)
JOIN property.fee f ON f.fee_code = v.fee_code
ON CONFLICT (certificate_type_code) DO UPDATE SET fee_id = EXCLUDED.fee_id;
