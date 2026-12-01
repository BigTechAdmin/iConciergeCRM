-- =============================================================================
-- 0357  WA PENSIONER AND SENIOR REBATES, AND THE CLAIM TO THE STATE
--
-- Requirements list v0.1, Release 2, M06 WP01.03 (the claim report for the
-- Office of State Revenue under the Rates and Charges (Rebates and Deferments)
-- Act 1992, including the Emergency Services Levy component) and WP01.04 (a
-- claim register in which rejected claims are corrected and resubmitted).
--
-- THE REBATE. A WA rebate is a percentage of the year's rates up to a cap, and
-- separately a percentage of the Emergency Services Levy up to its own cap, from
-- the date the ratepayer became entitled (pro rata). The State refunds it in
-- full, so the government share of a WA rebate is 100 per cent. The caps are
-- set by the State each year; the council enters them.
--
-- THE CLAIM. A claim is a batch of lines, one per assessment, each carrying
-- the entitlement it claims and the card it relies on as it stood when claimed.
-- The State's response marks each line accepted or rejected with its reason. A
-- rejected line is corrected (the card details fixed, or the amount) and goes
-- into a resubmission batch; the original line records which batch took it.
-- =============================================================================
ALTER TABLE property.rate_rebate
  ADD COLUMN IF NOT EXISTS esl_percent    numeric,
  ADD COLUMN IF NOT EXISTS esl_max_amount numeric;
DO $$ BEGIN
  ALTER TABLE property.rate_rebate DROP CONSTRAINT IF EXISTS rate_rebate_type_chk;
  ALTER TABLE property.rate_rebate ADD CONSTRAINT rate_rebate_type_chk CHECK (rebate_type IN ('pensioner', 'special', 'extra_pension', 'senior', 'senior_pensioner'));
END $$;

-- Which charges are the Emergency Services Levy, so the ESL rebate has its own cap.
ALTER TABLE property.rate_charge
  ADD COLUMN IF NOT EXISTS is_esl boolean NOT NULL DEFAULT false;
UPDATE property.rate_charge SET is_esl = true WHERE (upper(code) LIKE 'ESL%' OR charge_kind = 'esl') AND NOT is_esl;

-- The card the entitlement rests on, and from when.
ALTER TABLE property.rate_assessment
  ADD COLUMN IF NOT EXISTS concession_holder      text,
  ADD COLUMN IF NOT EXISTS concession_card_type   text,
  ADD COLUMN IF NOT EXISTS concession_card_number text,
  ADD COLUMN IF NOT EXISTS concession_from        date;
DO $$ BEGIN
  ALTER TABLE property.rate_assessment ADD CONSTRAINT rate_assessment_concession_card_chk
    CHECK (concession_card_type IS NULL OR concession_card_type IN ('pensioner_concession', 'state_concession', 'seniors', 'seniors_health', 'dva_gold', 'dva_white'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The WA concessions, ready for the year's caps. Percentages are the Act's;
-- the caps are left for the council to enter from the State's figures. Off until
-- a WA council turns them on, so an NSW council is never offered them.
INSERT INTO property.rate_rebate (code, name, rebate_type, calc_basis, percent, esl_percent, government_share_percent, pro_rata, jurisdiction, is_active, notes) VALUES
  ('WA-PEN', 'WA pensioner rebate', 'pensioner', 'percentage', 50, 50, 100, true, 'WA', false, 'Rates and Charges (Rebates and Deferments) Act 1992. Enter this year''s rates and ESL caps from the State before the levy.'),
  ('WA-SEN', 'WA seniors rebate', 'senior', 'percentage', 25, 25, 100, true, 'WA', false, 'Rates and Charges (Rebates and Deferments) Act 1992. Enter this year''s rates and ESL caps from the State before the levy.')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.wa_rebate_claim (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_number      text NOT NULL UNIQUE,
  financial_year_id uuid NOT NULL REFERENCES property.financial_year(id),
  kind              text NOT NULL DEFAULT 'original',
  status            text NOT NULL DEFAULT 'draft',
  line_count        int NOT NULL DEFAULT 0,
  rates_total       numeric NOT NULL DEFAULT 0,
  esl_total         numeric NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  lodged_at         timestamptz,
  lodged_by         uuid,
  file_sha256       text,
  response_at       timestamptz,
  CONSTRAINT wa_claim_kind_chk CHECK (kind IN ('original', 'resubmission')),
  CONSTRAINT wa_claim_status_chk CHECK (status IN ('draft', 'lodged', 'responded'))
);

CREATE TABLE IF NOT EXISTS property.wa_rebate_claim_line (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id          uuid NOT NULL REFERENCES property.wa_rebate_claim(id) ON DELETE CASCADE,
  line_no           int NOT NULL,
  assessment_id     uuid NOT NULL REFERENCES property.rate_assessment(id),
  rebate_code       text NOT NULL,
  holder_name       text,
  card_type         text,
  card_number       text,
  entitled_from     date,
  rates_levied      numeric NOT NULL DEFAULT 0,
  esl_levied        numeric NOT NULL DEFAULT 0,
  rates_rebate      numeric NOT NULL DEFAULT 0,
  esl_rebate        numeric NOT NULL DEFAULT 0,
  status            text NOT NULL DEFAULT 'pending',
  rejection_code    text,
  rejection_reason  text,
  amount_paid       numeric,
  corrected_at      timestamptz,
  corrected_by      uuid,
  resubmitted_in    uuid REFERENCES property.wa_rebate_claim_line(id) ON DELETE SET NULL,
  CONSTRAINT wa_line_status_chk CHECK (status IN ('pending', 'accepted', 'rejected', 'corrected', 'resubmitted', 'withdrawn')),
  CONSTRAINT uq_wa_line UNIQUE (claim_id, line_no)
);
CREATE INDEX IF NOT EXISTS idx_wa_line_asmt ON property.wa_rebate_claim_line (assessment_id);
CREATE INDEX IF NOT EXISTS idx_wa_line_status ON property.wa_rebate_claim_line (status);

DROP TRIGGER IF EXISTS trg_audit_wa_rebate_claim ON property.wa_rebate_claim;
CREATE TRIGGER trg_audit_wa_rebate_claim AFTER INSERT OR UPDATE OR DELETE ON property.wa_rebate_claim FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_wa_rebate_claim_line ON property.wa_rebate_claim_line;
CREATE TRIGGER trg_audit_wa_rebate_claim_line AFTER INSERT OR UPDATE OR DELETE ON property.wa_rebate_claim_line FOR EACH ROW EXECUTE FUNCTION audit.log_change();
