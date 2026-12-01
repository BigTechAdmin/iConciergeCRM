/* =============================================================================
 * 0392 FLEXI-TIME (M12 WF-B6)
 *
 * A flexi scheme sets the bandwidth (the hours of the day that count), the
 * core hours (when staff are expected to be at work), the settlement period,
 * how much credit carries over and how much debit is allowed, and how many
 * flexi days may be taken in a period. Each settlement is kept: hours worked,
 * hours expected, the opening and closing balance, and what was carried or
 * forfeited.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.flexi_scheme (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                   text NOT NULL UNIQUE,
  bandwidth_start        int NOT NULL DEFAULT 420,
  bandwidth_end          int NOT NULL DEFAULT 1140,
  core_start             int NOT NULL DEFAULT 600,
  core_end               int NOT NULL DEFAULT 900,
  standard_daily_hours   numeric(5,2) NOT NULL DEFAULT 7.6,
  settlement_weeks       int NOT NULL DEFAULT 4,
  anchor_date            date NOT NULL DEFAULT DATE '2026-07-06',
  carry_over_max         numeric(6,2) NOT NULL DEFAULT 10,
  debit_max              numeric(6,2) NOT NULL DEFAULT 10,
  flexi_days_per_period  int NOT NULL DEFAULT 1,
  is_active              boolean NOT NULL DEFAULT true,
  created_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (bandwidth_end > bandwidth_start AND core_end > core_start AND core_start >= bandwidth_start AND core_end <= bandwidth_end),
  CHECK (settlement_weeks BETWEEN 1 AND 13)
);
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS flexi_scheme_id uuid REFERENCES property.flexi_scheme(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS property.flexi_settlement (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id   uuid NOT NULL REFERENCES property.employee(id) ON DELETE CASCADE,
  scheme_id     uuid REFERENCES property.flexi_scheme(id) ON DELETE SET NULL,
  period_start  date NOT NULL,
  period_end    date NOT NULL,
  opening       numeric(8,2) NOT NULL,
  worked        numeric(8,2) NOT NULL,
  expected      numeric(8,2) NOT NULL,
  closing       numeric(8,2) NOT NULL,
  carried       numeric(8,2) NOT NULL,
  forfeited     numeric(8,2) NOT NULL DEFAULT 0,
  over_debit    numeric(8,2) NOT NULL DEFAULT 0,
  settled_by    uuid,
  settled_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, period_start)
);

INSERT INTO property.leave_type (code, name, accrues, annual_hours, is_liability, allow_negative, paid, requires_certificate_after_days, sort_order)
VALUES ('FLEXI', 'Flexi day', false, 0, false, true, true, NULL, 97) ON CONFLICT (code) DO NOTHING;

DROP TRIGGER IF EXISTS trg_audit_flexi_scheme ON property.flexi_scheme;
CREATE TRIGGER trg_audit_flexi_scheme AFTER INSERT OR UPDATE OR DELETE ON property.flexi_scheme FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_flexi_settlement ON property.flexi_settlement;
CREATE TRIGGER trg_audit_flexi_settlement AFTER INSERT OR UPDATE OR DELETE ON property.flexi_settlement FOR EACH ROW EXECUTE FUNCTION audit.log_change();
