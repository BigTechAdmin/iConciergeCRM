-- =============================================================================
-- 0107_rates_sale_of_land.sql — sale of land for unpaid rates (LG Act 1993
-- s713–s719): the statutory recovery endgame. A sale case is opened against an
-- eligible assessment (rates unpaid > 5 years) and progressed through the
-- statutory stages; on sale the proceeds clear the outstanding rates (posted as
-- a payment through the rates ledger, so the debtors control still reconciles),
-- with any surplus held in trust for the former owner / mortgagees. Idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.rate_sale_case (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_number       text UNIQUE,
  assessment_id     uuid NOT NULL REFERENCES property.rate_assessment(id) ON DELETE CASCADE,
  status            text NOT NULL DEFAULT 'opened',   -- opened|resolved|notice_given|advertised|sold|completed|withdrawn
  opened_date       date NOT NULL DEFAULT current_date,
  arrears_at_open   numeric NOT NULL DEFAULT 0,       -- outstanding balance when the case opened
  oldest_since      date,                             -- the "unpaid since" date driving eligibility
  resolution_date   date,                             -- council resolved to sell (s715)
  notice_date       date,                             -- notice to owner/interested parties (s716)
  advertised_date   date,                             -- advertised in the Gazette / newspaper (s715)
  sale_date         date,
  sale_price        numeric,
  recovery_costs    numeric NOT NULL DEFAULT 0,
  arrears_cleared   numeric NOT NULL DEFAULT 0,
  surplus           numeric NOT NULL DEFAULT 0,       -- proceeds beyond rates + costs, held in trust
  shortfall         numeric NOT NULL DEFAULT 0,       -- proceeds insufficient to clear the rates
  purchaser         text,
  notes             text,
  withdrawn_reason  text,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rate_sale_case_asmt ON property.rate_sale_case (assessment_id);
CREATE INDEX IF NOT EXISTS idx_rate_sale_case_status ON property.rate_sale_case (status);

CREATE TABLE IF NOT EXISTS property.rate_sale_event (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id      uuid NOT NULL REFERENCES property.rate_sale_case(id) ON DELETE CASCADE,
  stage        text NOT NULL,
  event_date   date NOT NULL DEFAULT current_date,
  notes        text,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rate_sale_event_case ON property.rate_sale_event (case_id, event_date);

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits)
VALUES ('SALE_CASE_NUMBER', 'Sale of land case number', 'S713-', 1, 4)
ON CONFLICT (code) DO NOTHING;
