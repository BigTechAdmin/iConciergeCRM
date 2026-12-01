-- WA statutory reporting (migration 0400): a starting classification of each
-- income and expense account by nature and type, and each cost centre by WA
-- program. Defaults to be confirmed by the council's finance team; only rows
-- not already classified are touched.
UPDATE property.gl_account SET wa_nature = CASE
    WHEN code IN ('4100','4200') THEN 'rates'
    WHEN code = '4500' THEN 'grants_operating'
    WHEN code = '4550' THEN 'grants_capital'
    WHEN code IN ('4400','4410','4300') THEN 'fees_charges'
    WHEN code = '4600' THEN 'interest'
    WHEN code = '4700' THEN 'profit_disposal'
    WHEN code IN ('5300','5310') THEN 'employee_costs'
    WHEN code IN ('5400','5410','5420','5810','5820','5830','5840') THEN 'materials_contracts'
    WHEN code = '5500' THEN 'depreciation'
    WHEN account_type = 'expense' AND (name ILIKE '%interest%' OR name ILIKE '%borrowing%') THEN 'finance_costs'
    WHEN name ILIKE 'loss on disposal%' THEN 'loss_disposal'
    WHEN name ILIKE '%insurance%' THEN 'insurance'
    WHEN name ILIKE '%electric%' OR name ILIKE '%utilit%' OR name ILIKE '%water charges%' THEN 'utilities'
    WHEN account_type = 'income' THEN 'other_revenue'
    ELSE 'other_expenditure' END
 WHERE wa_nature IS NULL AND account_type IN ('income','expense') AND parent_code IS NOT NULL;
UPDATE property.gl_account SET is_interest_income = true WHERE code IN ('4200','4600') AND NOT is_interest_income;

-- Build 50: a cost centre may have been renumbered; its old code is in legacy_code (read through to_jsonb so this also runs on a database from before that column).
UPDATE property.gl_cost_centre c SET wa_program = CASE COALESCE(to_jsonb(c)->>'legacy_code', c.code)
    WHEN 'GOV' THEN 'governance' WHEN 'ADMIN' THEN 'governance' WHEN 'ORDER' THEN 'law_order_public_safety'
    WHEN 'HEALTH' THEN 'health' WHEN 'ENV' THEN 'community_amenities' WHEN 'COMM' THEN 'education_welfare'
    WHEN 'HOUS' THEN 'housing' WHEN 'WATER' THEN 'community_amenities' WHEN 'SEWER' THEN 'community_amenities'
    WHEN 'RECR' THEN 'recreation_culture' WHEN 'MINE' THEN 'economic_services' WHEN 'TRANS' THEN 'transport'
    WHEN 'ECON' THEN 'economic_services' ELSE 'other_property_services' END
 WHERE wa_program IS NULL;
