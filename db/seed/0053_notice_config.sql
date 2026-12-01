-- =============================================================================
-- 0053_notice_config.sql — notice details so the rates notice matches a real NSW
-- notice: valuation base date, council contact/ABN + payment-option config, and
-- legal land descriptions (Lot/Plan) on the demo rate-assessment properties.
-- Idempotent.
-- =============================================================================

-- Valuation base date for each rating year (VG base date is the 1 July before the
-- rating year in this demo — real councils set it per general revaluation).
UPDATE property.financial_year
   SET valuation_base_date = (start_date - interval '1 year')::date
 WHERE valuation_base_date IS NULL;

-- Council contact block + ABN + payment options + notice text, merged into the
-- council settings (JSONB). Used by the notice header, payment slip and back page.
UPDATE platform.council
   SET settings = jsonb_set(
     jsonb_set(COALESCE(settings, '{}'::jsonb), '{rates}', COALESCE(settings->'rates', '{}'::jsonb), true),
     '{rates,notice}',
     '{
        "abn": "22 636 550 790",
        "correspondence": ["GPO Box 1591", "SYDNEY NSW 2001"],
        "phone": "02 9265 9333",
        "website": "council.nsw.gov.au",
        "email": "council@council.nsw.gov.au",
        "payUrl": "council.nsw.gov.au/pay-rates",
        "changeAddressUrl": "council.nsw.gov.au/change-address",
        "customerServiceUrl": "council.nsw.gov.au/customer-service",
        "bpayBillerCode": "7500",
        "cardPhone": "1300 360 062",
        "options": ["online", "phone", "bpay", "directDebit", "mail"]
      }'::jsonb, true)
 WHERE NOT COALESCE((settings #> '{rates,notice}') ? 'abn', false);

-- Legal land descriptions (Lot/Plan) on the properties that carry a rate
-- assessment, so the notice's "Description and situation of land rated" shows them.
UPDATE property.property p
   SET title_display = v.title
  FROM (VALUES
    (1, 'Lot 7 SP 66375'),
    (2, 'Lot 12 DP 1094771'),
    (3, 'Lot 3 Sec 4 DP 758115'),
    (4, 'Lot 201 DP 1215544'),
    (5, 'Lot 5 DP 12345')
  ) AS v(rn, title)
 WHERE p.id = (
   SELECT id FROM (
     SELECT ra.property_id AS id, row_number() OVER (ORDER BY ra.assessment_number) AS rn
       FROM property.rate_assessment ra WHERE ra.status='active'
   ) q WHERE q.rn = v.rn
 ) AND (p.title_display IS NULL OR p.title_display = '');
