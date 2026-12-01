-- =============================================================================
-- 0021_rates_zones.sql — seed common NSW rating zones / localities, and one
-- differential example (a higher ordinary rate for Business in the CBD).
-- Idempotent.
-- =============================================================================

INSERT INTO property.rating_zone (code, name, description, sort_order) VALUES
  ('TOWN',       'Town / Urban',        'Land within a town or urban centre',              10),
  ('VILLAGE',    'Village',             'Land within a village',                            20),
  ('RURAL',      'Rural',               'Rural and rural-residential land',                 30),
  ('CBD',        'Central Business',    'Central business district',                        40),
  ('INDUSTRIAL', 'Industrial',          'Industrial estates',                               50)
ON CONFLICT (code) DO NOTHING;

-- Example differential: Business assessments in the CBD pay a higher ordinary
-- rate-in-$ than the Business default. Only added if the Business/Ordinary
-- default rule exists for the current year.
INSERT INTO property.rate_config (financial_year_id, rating_category_id, rate_charge_id, ad_valorem, rate_in_dollar, base_amount, minimum_amount, value_basis, rebate_eligible, cap_eligible, rating_zone_id)
SELECT fy.id, cat.id, chg.id, true,
       round(COALESCE(def.rate_in_dollar, 0.00184) * 1.25, 6),   -- 25% higher in the CBD
       def.base_amount, def.minimum_amount, def.value_basis, COALESCE(def.rebate_eligible, false), COALESCE(def.cap_eligible, true),
       z.id
  FROM property.financial_year fy
  JOIN property.rating_category cat ON cat.code='BUSINESS'
  JOIN property.rate_charge chg ON chg.code='ORD_GEN'
  JOIN property.rating_zone z ON z.code='CBD'
  LEFT JOIN property.rate_config def ON def.financial_year_id=fy.id AND def.rating_category_id=cat.id AND def.rate_charge_id=chg.id AND def.rating_zone_id IS NULL
 WHERE fy.is_current
ON CONFLICT DO NOTHING;
