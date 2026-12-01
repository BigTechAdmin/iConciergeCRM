-- =============================================================================
-- 0480: Workers compensation (build 19b, the fifth of the Norfolk Island
-- build-outs).
--
-- Until now an employer's registration in the workers compensation scheme was
-- a generic licence record with a fee. This is the scheme.
--
--   wc_industry       the industries premiums are rated by
--   wc_rate           the premium rate for each industry in each policy year,
--                     a percentage of wages, confirmed by the council before use
--   wc_setting        the council's other figures and rules (minimum premium,
--                     days to declare wages, days to lodge a claim)
--   wc_employer       an employer registered in the scheme, and its industry
--   wc_policy         a policy year for an employer: the estimated wages and the
--                     deposit premium on them, then the declared wages and the
--                     adjustment (more to pay, or a credit) once the year ends
--   wc_claim          a claim by an injured worker against an employer's
--                     policy, accepted or declined by an officer
--   wc_payment        payments made on an accepted claim (weekly payments,
--                     medical and other costs, lump sums)
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.wc_industry (
  code         text PRIMARY KEY,
  label        text NOT NULL,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.wc_industry (code, label) VALUES
  ('accommodation', 'Accommodation and hospitality'), ('retail', 'Retail and shops'), ('construction', 'Building and construction'),
  ('agriculture', 'Farming and fishing'), ('tourism', 'Tours and tourism'), ('transport', 'Transport and freight'),
  ('office', 'Office and professional'), ('trades', 'Trades and repairs'), ('community', 'Community, health and education')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.wc_rate (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  policy_year    text NOT NULL,
  industry_code  text NOT NULL REFERENCES property.wc_industry(code),
  rate_pct       numeric(6,3),
  confirmed_at   timestamptz,
  confirmed_by   uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wc_rate_year_chk CHECK (policy_year ~ '^[0-9]{4}-[0-9]{2}$'),
  CONSTRAINT wc_rate_pct_chk CHECK (rate_pct IS NULL OR (rate_pct >= 0 AND rate_pct <= 50)),
  CONSTRAINT uq_wc_rate UNIQUE (policy_year, industry_code)
);

CREATE TABLE IF NOT EXISTS property.wc_setting (
  code          text PRIMARY KEY,
  label         text NOT NULL,
  amount        numeric(12,2),
  confirmed_at  timestamptz,
  confirmed_by  uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wc_setting_amount_chk CHECK (amount IS NULL OR amount >= 0)
);
INSERT INTO property.wc_setting (code, label) VALUES
  ('min_premium', 'Minimum premium for a policy year'),
  ('declare_days', 'Days after the policy year ends to declare the actual wages'),
  ('claim_days', 'Days after an injury within which a claim is lodged without a reason for the delay')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.wc_employer (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employer_number  text NOT NULL UNIQUE,
  customer_id      uuid REFERENCES property.customer(id),
  employer_name    text NOT NULL,
  abn              text,
  industry_code    text NOT NULL REFERENCES property.wc_industry(code),
  address          text,
  status           text NOT NULL DEFAULT 'registered',
  registered_on    date NOT NULL DEFAULT current_date,
  ceased_on        date,
  status_note      text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wc_employer_status_chk CHECK (status IN ('registered','ceased','cancelled')),
  CONSTRAINT wc_employer_abn_chk CHECK (abn IS NULL OR abn ~ '^[0-9]{11}$')
);
CREATE INDEX IF NOT EXISTS ix_wc_employer_customer ON property.wc_employer (customer_id);

CREATE TABLE IF NOT EXISTS property.wc_policy (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employer_id         uuid NOT NULL REFERENCES property.wc_employer(id),
  policy_year         text NOT NULL,
  industry_code       text NOT NULL REFERENCES property.wc_industry(code),
  rate_pct            numeric(6,3) NOT NULL,
  estimated_wages     numeric(14,2) NOT NULL,
  estimated_workers   int,
  deposit_premium     numeric(12,2) NOT NULL,
  deposit_invoice_id  uuid REFERENCES property.ar_invoice(id),
  declared_wages      numeric(14,2),
  declared_workers    int,
  declared_on         date,
  declared_in_app     boolean NOT NULL DEFAULT false,
  final_premium       numeric(12,2),
  adjustment          numeric(12,2),
  adjustment_ref      text,
  status              text NOT NULL DEFAULT 'open',
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wc_policy_year_chk CHECK (policy_year ~ '^[0-9]{4}-[0-9]{2}$'),
  CONSTRAINT wc_policy_status_chk CHECK (status IN ('open','adjusted')),
  CONSTRAINT wc_policy_wages_chk CHECK (estimated_wages >= 0 AND (declared_wages IS NULL OR declared_wages >= 0)),
  CONSTRAINT wc_policy_adjusted_chk CHECK (status = 'open' OR (declared_wages IS NOT NULL AND final_premium IS NOT NULL)),
  CONSTRAINT uq_wc_policy UNIQUE (employer_id, policy_year)
);

CREATE TABLE IF NOT EXISTS property.wc_claim (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_number        text NOT NULL UNIQUE,
  employer_id         uuid NOT NULL REFERENCES property.wc_employer(id),
  policy_id           uuid NOT NULL REFERENCES property.wc_policy(id),
  worker_customer_id  uuid REFERENCES property.customer(id),
  worker_name         text NOT NULL,
  injury_date         date NOT NULL,
  injury              text NOT NULL,
  late_reason         text,
  status              text NOT NULL DEFAULT 'lodged',
  decision_note       text,
  decided_on          date,
  closed_on           date,
  lodged_in_app       boolean NOT NULL DEFAULT false,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wc_claim_status_chk CHECK (status IN ('lodged','accepted','declined','closed')),
  CONSTRAINT wc_claim_declined_chk CHECK (status <> 'declined' OR coalesce(trim(decision_note), '') <> '')
);
CREATE INDEX IF NOT EXISTS ix_wc_claim_worker ON property.wc_claim (worker_customer_id);

CREATE TABLE IF NOT EXISTS property.wc_payment (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id      uuid NOT NULL REFERENCES property.wc_claim(id),
  kind          text NOT NULL,
  period_from   date,
  period_to     date,
  amount        numeric(12,2) NOT NULL,
  paid_on       date NOT NULL DEFAULT current_date,
  payee         text NOT NULL,
  reference     text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wc_payment_kind_chk CHECK (kind IN ('weekly','medical','lump_sum','other')),
  CONSTRAINT wc_payment_amount_chk CHECK (amount > 0),
  CONSTRAINT wc_payment_period_chk CHECK (kind <> 'weekly' OR (period_from IS NOT NULL AND period_to IS NOT NULL AND period_to >= period_from))
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['wc_industry','wc_rate','wc_setting','wc_employer','wc_policy','wc_claim','wc_payment'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('WC_EMPLOYER', 'Workers compensation employer number', 'WCE', 1, 6),
  ('WC_CLAIM', 'Workers compensation claim number', 'WCC', 1, 6)
ON CONFLICT (code) DO NOTHING;

UPDATE property.csvc_type SET is_active = false, resident_online = false, updated_at = now()
 WHERE code = 'NIRC-WORKCOMP' AND (is_active OR resident_online);
