-- =============================================================================
-- 0469: the Market Leadership Requirements, first delivery (13b).
--
--   1. Outside connections (ML-02 to ML-05): one register of the agencies this
--      product can send to (the NSW Planning Portal, the fines enforcement
--      agency, the Pet Registry, a transcription service), and one queue of
--      what has been sent, with every attempt, the agency's answer and its
--      reference. Every connection ships switched OFF: until a council enters
--      its own address and credential and switches it on, nothing is sent and
--      every screen behaves exactly as it did before.
--   2. Capital grants under AASB 1058 (ML-07): a capital grant to build or buy
--      a council asset is held as a liability when it is received and taken to
--      income as the money is spent on the asset.
--   3. A fund on each payables line (ML-07), so special purpose statements
--      match income and expense by fund.
--   4. The rest of the IPART permissible income framework (ML-07): the Crown
--      land adjustment, prior year adjustments, an excess carried forward and
--      the catch-up or excess this year carries to the next.
-- Every one of these is additive.
-- =============================================================================

-- ---- 1. Outside connections ---------------------------------------------------
CREATE TABLE IF NOT EXISTS property.agency_channel (
  code                text PRIMARY KEY,
  label               text NOT NULL,
  agency              text NOT NULL,
  enabled             boolean NOT NULL DEFAULT false,
  environment         text NOT NULL DEFAULT 'test',
  endpoint            text,
  api_key             text,
  client_id           text,
  -- The council's own statement that the service keeps the data in Australia.
  -- The transcription channel refuses to switch on without it (ML-05).
  hosted_in_australia boolean NOT NULL DEFAULT false,
  notes               text,
  updated_by          uuid,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agency_channel_env_chk CHECK (environment IN ('test','production'))
);
INSERT INTO property.agency_channel (code, label, agency) VALUES
  ('planning_portal', 'Planning Portal (determinations, further information and status)', 'NSW Planning Portal'),
  ('fines_referral',  'Fines enforcement referral', 'Revenue NSW'),
  ('pet_registry',    'Pet registry (registrations, changes of owner and declarations)', 'NSW Pet Registry'),
  ('transcription',   'Meeting speech to text', 'Australian-hosted transcription service')
ON CONFLICT (code) DO NOTHING;

DROP TRIGGER IF EXISTS trg_audit_agency_channel ON property.agency_channel;
CREATE TRIGGER trg_audit_agency_channel AFTER INSERT OR UPDATE OR DELETE
  ON property.agency_channel FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('code', 'api_key');

CREATE TABLE IF NOT EXISTS property.agency_message (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel          text NOT NULL REFERENCES property.agency_channel(code),
  kind             text NOT NULL,
  subject_type     text NOT NULL,
  subject_id       uuid NOT NULL,
  subject_label    text,
  -- The same event is never queued twice (a double press, a retried request).
  idempotency_key  text NOT NULL UNIQUE,
  payload          jsonb NOT NULL,
  status           text NOT NULL DEFAULT 'queued',
  attempts         int NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  last_attempt_at  timestamptz,
  last_status      int,
  last_error       text,
  agency_reference text,
  agency_message   text,
  response         jsonb,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  completed_at     timestamptz,
  CONSTRAINT agency_message_status_chk CHECK (status IN ('queued','failed','accepted','rejected','gave_up','cancelled'))
);
CREATE INDEX IF NOT EXISTS idx_agency_message_due ON property.agency_message (next_attempt_at) WHERE status IN ('queued','failed');
CREATE INDEX IF NOT EXISTS idx_agency_message_subject ON property.agency_message (subject_type, subject_id);

-- Transcription: the provider's job, so the answer can be collected later.
ALTER TABLE property.gov_transcript ADD COLUMN IF NOT EXISTS provider_job_id text;
-- When the officer gives the time in the recording each item started.
ALTER TABLE property.gov_transcript ADD COLUMN IF NOT EXISTS item_times jsonb;
ALTER TABLE property.gov_transcript ADD COLUMN IF NOT EXISTS agency_message_id uuid REFERENCES property.agency_message(id) ON DELETE SET NULL;
ALTER TABLE property.gov_transcript DROP CONSTRAINT IF EXISTS gov_transcript_status_chk;
ALTER TABLE property.gov_transcript ADD CONSTRAINT gov_transcript_status_chk
  CHECK (status IN ('received','aligned','failed','awaiting_provider','transcribing'));

-- ---- 2. Capital grants under AASB 1058 ------------------------------------------
ALTER TABLE property.grant_award ADD COLUMN IF NOT EXISTS aasb1058_capital boolean NOT NULL DEFAULT false;
ALTER TABLE property.grant_award ADD COLUMN IF NOT EXISTS liability_account_code text NOT NULL DEFAULT '2460';
ALTER TABLE property.grant_transaction DROP CONSTRAINT IF EXISTS grant_txn_type_chk;
ALTER TABLE property.grant_transaction ADD CONSTRAINT grant_txn_type_chk CHECK (txn_type IN ('receipt','expenditure','recognition'));
INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code)
SELECT '2460', 'Unspent Capital Grants (AASB 1058)', 'liability', 'credit', false, 87, '2000'
 WHERE EXISTS (SELECT 1 FROM property.gl_account WHERE code = '2000')
ON CONFLICT (code) DO NOTHING;

-- ---- 3. A fund on each payables line ---------------------------------------------
ALTER TABLE property.ap_invoice_line ADD COLUMN IF NOT EXISTS fund text;

-- ---- 4. The IPART permissible income framework -------------------------------------
ALTER TABLE property.permissible_income ADD COLUMN IF NOT EXISTS crown_land_adjustment numeric NOT NULL DEFAULT 0;
ALTER TABLE property.permissible_income ADD COLUMN IF NOT EXISTS prior_year_adjustment numeric NOT NULL DEFAULT 0;
ALTER TABLE property.permissible_income ADD COLUMN IF NOT EXISTS excess_brought_forward numeric NOT NULL DEFAULT 0;
ALTER TABLE property.permissible_income ADD COLUMN IF NOT EXISTS valuation_objections numeric NOT NULL DEFAULT 0;
