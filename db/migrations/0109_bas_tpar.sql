-- =============================================================================
-- 0109_bas_tpar.sql — full BAS (PAYG W1/W2, G10/G11) and TPAR / no-ABN
-- withholding. PAYG wages (W1) and amounts withheld (W2) are recorded per BAS
-- period (payroll runs in a separate system); no-ABN withholding (W4) and the
-- Taxable Payments Annual Report (TPAR) are derived from AP payments to
-- creditors. Idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.bas_period (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_from  date NOT NULL,
  period_to    date NOT NULL,
  w1_wages     numeric NOT NULL DEFAULT 0,   -- W1 total salary, wages & other payments
  w2_withheld  numeric NOT NULL DEFAULT 0,   -- W2 amounts withheld from W1
  notes        text,
  finalised    boolean NOT NULL DEFAULT false,
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (period_from, period_to)
);

-- A no-ABN supplier can be exempt from withholding (e.g. supply ≤ $75 ex GST, or
-- a private-recreational-pursuit / hobby individual who supplied a written
-- statement). Marked here so the withholding calc excludes them.
ALTER TABLE property.ap_creditor
  ADD COLUMN IF NOT EXISTS withholding_exempt boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS tpar_reportable    boolean NOT NULL DEFAULT true;
