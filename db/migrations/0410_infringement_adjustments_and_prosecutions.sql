/* =============================================================================
 * 0410 WITHDRAWALS AND WRITE-OFFS ON APPROVAL, AND PROSECUTIONS
 * (WP13.10, WP13.11, WP13.12)
 *
 * ADJUSTMENTS. An officer asks to withdraw a notice, write off what is owing or
 * reduce it, with a reason. Somebody else with the authority to decide approves
 * or declines it; nothing changes until they do, and both are recorded.
 *
 * PROSECUTIONS. A matter for court, usually from a notice the recipient elected
 * to take to court: the defendant, the charge, the court and the hearing, and
 * the court attendance notice and statement of material facts generated from
 * what the register already holds. When the court decides, the fine and costs
 * are recorded and an invoice is raised to the defendant for what is owed.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.infringement_adjustment (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  infringement_id  uuid NOT NULL REFERENCES property.infringement(id) ON DELETE CASCADE,
  kind             text NOT NULL CHECK (kind IN ('withdraw','write_off','reduce')),
  amount           numeric(12,2),
  reason           text NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined')),
  requested_by     uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  requested_at     timestamptz NOT NULL DEFAULT now(),
  decided_by       uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  decided_at       timestamptz,
  decision_note    text
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_infringement_adjustment_pending ON property.infringement_adjustment (infringement_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS property.prosecution (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  matter_number      text UNIQUE NOT NULL,
  infringement_id    uuid REFERENCES property.infringement(id) ON DELETE SET NULL,
  customer_id        uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  defendant_name     text NOT NULL,
  defendant_address  text,
  offence_id         uuid REFERENCES property.offence(id) ON DELETE SET NULL,
  charge_text        text NOT NULL,
  offence_at         timestamptz,
  location_text      text,
  informant_name     text,
  court              text,
  hearing_at         timestamptz,
  facts              text,
  status             text NOT NULL DEFAULT 'preparing' CHECK (status IN ('preparing','filed','heard','finalised','withdrawn')),
  plea               text,
  outcome            text,
  fine_amount        numeric(12,2),
  costs_amount       numeric(12,2),
  other_orders       text,
  decided_on         date,
  ar_invoice_id      uuid,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('PROSECUTION_NUMBER', 'Prosecution matter number', 'PM', 1, 5)
ON CONFLICT (code) DO NOTHING;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['infringement_adjustment','prosecution'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

ALTER TABLE property.infringement_event DROP CONSTRAINT IF EXISTS infringement_event_kind_chk;
ALTER TABLE property.infringement_event ADD CONSTRAINT infringement_event_kind_chk CHECK (kind IN
  ('created','issued','served','reminded','payment','paid','review_requested','review_decided',
   'withdrawn','cautioned','court_elected','referred','nominated','note','amended','stage','notice_sent',
   'adjustment_requested','adjustment_decided','written_off','reduced','prosecution'));
