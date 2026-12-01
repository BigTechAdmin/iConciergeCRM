-- =============================================================================
-- 0092_hardship_expanded.sql  —  full NSW rates financial-hardship application.
--
-- Expands hardship_application from a stub (applicant, reason, relief, amount)
-- into a complete Financial Hardship Relief Application in line with NSW council
-- policy & the Local Government Act 1993: applicant & contact, pensioner status,
-- a hardship category, the applicant's full financial position (income, expenses,
-- assets, liabilities as itemised jsonb + computed totals), the rates-to-income
-- test, the fuller set of relief types (s564 payment plan, s567 interest write-
-- off/remission, s577/578 pension concession, s601 valuation relief, Centrepay,
-- postponement/deferral, extension), supporting documents, declaration & consent,
-- and a decision with reasons/conditions/review. Idempotent.
-- =============================================================================

ALTER TABLE property.hardship_application
  -- applicant & contact
  ADD COLUMN IF NOT EXISTS applicant_customer_id uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS contact_phone       text,
  ADD COLUMN IF NOT EXISTS contact_email       text,
  ADD COLUMN IF NOT EXISTS postal_address      text,
  ADD COLUMN IF NOT EXISTS principal_residence boolean,                 -- is the rated property the principal place of residence?
  ADD COLUMN IF NOT EXISTS ownership_type      text,                    -- sole | joint | company | trust | deceased_estate
  ADD COLUMN IF NOT EXISTS eligible_pensioner  boolean,
  ADD COLUMN IF NOT EXISTS pension_type        text,                    -- age | disability | carer | veteran | dva_war_widow | other
  ADD COLUMN IF NOT EXISTS pensioner_card_number text,
  ADD COLUMN IF NOT EXISTS centrelink_reference  text,
  -- hardship circumstances
  ADD COLUMN IF NOT EXISTS hardship_category   text,                    -- loss_of_employment | reduced_income | illness_injury | family_breakdown | bereavement | natural_disaster | business_downturn | excessive_increase | cost_of_living | other
  ADD COLUMN IF NOT EXISTS household_adults     int,
  ADD COLUMN IF NOT EXISTS household_dependents int,
  -- financial position (itemised) + computed rollups
  ADD COLUMN IF NOT EXISTS income_items     jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{source, amount, frequency}]
  ADD COLUMN IF NOT EXISTS expense_items    jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{category, amount, frequency}]
  ADD COLUMN IF NOT EXISTS asset_items      jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{type, value}]
  ADD COLUMN IF NOT EXISTS liability_items  jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{type, balance}]
  ADD COLUMN IF NOT EXISTS annual_income    numeric,                    -- gross household income annualised
  ADD COLUMN IF NOT EXISTS annual_expenses  numeric,
  ADD COLUMN IF NOT EXISTS total_assets     numeric,
  ADD COLUMN IF NOT EXISTS total_liabilities numeric,
  ADD COLUMN IF NOT EXISTS rates_payable    numeric,                    -- current-year net rates (basis of the 5% test)
  ADD COLUMN IF NOT EXISTS rates_to_income_ratio numeric,               -- rates_payable / annual_income * 100
  -- supporting documents + declaration
  ADD COLUMN IF NOT EXISTS documents        jsonb NOT NULL DEFAULT '[]'::jsonb,   -- provided supporting-document codes
  ADD COLUMN IF NOT EXISTS declaration_signed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS declaration_name  text,
  ADD COLUMN IF NOT EXISTS declaration_date  date,
  ADD COLUMN IF NOT EXISTS privacy_consent   boolean NOT NULL DEFAULT false,
  -- assessment & decision
  ADD COLUMN IF NOT EXISTS statutory_reference text,                    -- e.g. 's564 LGA 1993'
  ADD COLUMN IF NOT EXISTS assessment_notes  text,
  ADD COLUMN IF NOT EXISTS recommended_relief text,
  ADD COLUMN IF NOT EXISTS decision_reason   text,
  ADD COLUMN IF NOT EXISTS conditions        text,
  ADD COLUMN IF NOT EXISTS review_date       date,
  ADD COLUMN IF NOT EXISTS custom_data       jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Expand the relief-type and status vocabularies.
ALTER TABLE property.hardship_application DROP CONSTRAINT IF EXISTS hardship_relief_chk;
ALTER TABLE property.hardship_application ADD CONSTRAINT hardship_relief_chk
  CHECK (relief_type IN ('payment_plan','extension','interest_waiver','interest_reduction','write_off','postponement','pension_concession','centrepay','valuation_relief','other'));
ALTER TABLE property.hardship_application DROP CONSTRAINT IF EXISTS hardship_status_chk;
ALTER TABLE property.hardship_application ADD CONSTRAINT hardship_status_chk
  CHECK (status IN ('draft','applied','under_review','approved','declined','deferred','withdrawn'));

-- Register the entity for the custom-fields engine so councils can add their own.
INSERT INTO meta.entity_definition (code, name, plural_name, schema_name, table_name, custom_data_column, is_custom)
VALUES ('hardship_application', 'Hardship Application', 'Hardship Applications', 'property', 'hardship_application', 'custom_data', false)
ON CONFLICT (code) DO NOTHING;
