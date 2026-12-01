/* =============================================================================
 * 0379 DEBTOR RULES ON FUTURE BOOKINGS (M08 BR-05)
 *
 * A hirer with invoices overdue beyond the council's threshold (days past due
 * and a smallest amount) is acted on by a daily run, in the way the council
 * chooses: flagged for review, held (no new bookings), or, after a warning sent
 * a set number of days ahead, their future bookings cancelled. Staff can
 * override a hirer with a reason and an expiry; the override is audited, and an
 * overridden hirer is skipped until it expires. Each run is kept with the
 * hirers and bookings it actioned.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.venue_debtor_rule_settings (
  id             int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled        boolean NOT NULL DEFAULT false,
  overdue_days   int NOT NULL DEFAULT 60 CHECK (overdue_days >= 1),
  min_amount     numeric(14,2) NOT NULL DEFAULT 0 CHECK (min_amount >= 0),
  action         text NOT NULL DEFAULT 'flag' CHECK (action IN ('flag', 'hold', 'cancel')),
  warning_days   int NOT NULL DEFAULT 14 CHECK (warning_days >= 0),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.venue_debtor_rule_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS property.venue_hirer_debt_status (
  customer_id    uuid PRIMARY KEY REFERENCES property.customer(id) ON DELETE CASCADE,
  state          text NOT NULL CHECK (state IN ('flagged', 'held', 'warned', 'cancelled')),
  since          date NOT NULL DEFAULT current_date,
  overdue        numeric(14,2) NOT NULL DEFAULT 0,
  oldest_days    int NOT NULL DEFAULT 0,
  warned_at      timestamptz,
  cancel_after   date,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.venue_hirer_override (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id    uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  reason         text NOT NULL,
  expires_on     date NOT NULL,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  revoked_at     timestamptz,
  revoked_by     uuid
);
CREATE INDEX IF NOT EXISTS idx_venue_hirer_override ON property.venue_hirer_override (customer_id, expires_on);
DROP TRIGGER IF EXISTS trg_audit_venue_hirer_override ON property.venue_hirer_override;
CREATE TRIGGER trg_audit_venue_hirer_override AFTER INSERT OR UPDATE OR DELETE ON property.venue_hirer_override FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_venue_debtor_rule_settings ON property.venue_debtor_rule_settings;
CREATE TRIGGER trg_audit_venue_debtor_rule_settings AFTER INSERT OR UPDATE OR DELETE ON property.venue_debtor_rule_settings FOR EACH ROW EXECUTE FUNCTION audit.log_change();

CREATE TABLE IF NOT EXISTS property.venue_debtor_run (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  as_at          date NOT NULL,
  settings       jsonb NOT NULL,
  hirers         int NOT NULL DEFAULT 0,
  bookings_cancelled int NOT NULL DEFAULT 0,
  trigger        text NOT NULL DEFAULT 'manual',
  run_by         uuid,
  run_at         timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.venue_debtor_run_item (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id         uuid NOT NULL REFERENCES property.venue_debtor_run(id) ON DELETE CASCADE,
  customer_id    uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  outcome        text NOT NULL,
  overdue        numeric(14,2),
  oldest_days    int,
  booking_id     uuid REFERENCES property.venue_booking(id) ON DELETE SET NULL,
  detail         text
);
CREATE INDEX IF NOT EXISTS idx_venue_debtor_run_item ON property.venue_debtor_run_item (run_id);
