-- Budgeting and the LTFP (migration 0396): the accounts the salary model
-- posts to, and the driver rates income and employee costs follow in the
-- long term financial plan. Seeded here because the accounts are seeded.
UPDATE property.budget_salary_settings
   SET salary_account_id = COALESCE(salary_account_id, (SELECT id FROM property.gl_account WHERE code='5300')),
       oncost_account_id = COALESCE(oncost_account_id, (SELECT id FROM property.gl_account WHERE code='5300'))
 WHERE id = 1;
UPDATE property.gl_account SET ltfp_driver='wages' WHERE code='5300' AND ltfp_driver IS NULL;
UPDATE property.gl_account SET ltfp_driver='rate_increase' WHERE code='4100' AND ltfp_driver IS NULL;
