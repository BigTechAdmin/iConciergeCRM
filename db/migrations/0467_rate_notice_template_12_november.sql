-- =============================================================================
-- 0467: the council's own wording on the rate notice (12 November 2026, Gloria:
-- "how do I create the rates notice template?").
--
-- One row. Each part the council fills in replaces the shipped wording for that
-- part; a part left empty keeps the shipped wording. The figures (charges,
-- instalments, totals, BPAY) are never in here: they are always calculated.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.rate_notice_template (
  id          int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  content     jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
