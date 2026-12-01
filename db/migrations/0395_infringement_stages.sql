/* =============================================================================
 * 0395 STATUTORY STAGES FOR INFRINGEMENTS (M17 WP13.02 to WP13.07)
 *
 * THE STAGES ARE THE COUNCIL'S TO SET. Each stage has its order, the number of
 * days after the previous stage (or after the notice fell due) it begins, the
 * additional fee it adds, the status it puts the notice in, and the notice it
 * sends. A council changes them when the legislation changes, without a
 * release. Two sets are supplied as proposals: Western Australia (final demand,
 * then registration with the Fines Enforcement Registry) and New South Wales
 * (penalty reminder, then referral to Revenue NSW). The fees are placeholders
 * to confirm against the current regulations.
 *
 * A NOTICE MOVES ON BY ITSELF. Once a day, an unpaid notice whose time at its
 * stage has run moves to the next: its status changes, the stage's fee is
 * added to what is owed, the event is recorded, and the stage's notice is sent
 * (to the offender's inbox and email where the council has them) or put on the
 * print run.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.infringement_stage (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  jurisdiction     text NOT NULL,
  code             text NOT NULL,
  name             text NOT NULL,
  seq              int NOT NULL,
  days_after       int NOT NULL DEFAULT 0 CHECK (days_after >= 0),
  fee_amount       numeric(10,2) NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  status_on_entry  text NOT NULL,
  notice_kind      text,
  is_active        boolean NOT NULL DEFAULT true,
  note             text,
  updated_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (jurisdiction, code),
  UNIQUE (jurisdiction, seq)
);
INSERT INTO property.infringement_stage (jurisdiction, code, name, seq, days_after, fee_amount, status_on_entry, notice_kind, note) VALUES
  ('WA', 'issued', 'Infringement notice issued', 1, 0, 0, 'served', 'infringement_notice', 'The notice itself. 28 days to pay.'),
  ('WA', 'final_demand', 'Final demand', 2, 28, 25.50, 'final_demand', 'final_demand', 'Final demand costs: placeholder to confirm against the Fines, Penalties and Infringement Notices Enforcement Regulations.'),
  ('WA', 'fer_registered', 'Registered with the Fines Enforcement Registry', 3, 28, 72.00, 'fer_registered', 'fer_lodgement', 'Registration costs: placeholder to confirm. The lodgement file is produced for the Registry.'),
  ('NSW', 'issued', 'Penalty notice issued', 1, 0, 0, 'served', 'infringement_notice', 'The notice itself. 21 days to pay.'),
  ('NSW', 'reminder', 'Penalty reminder notice', 2, 21, 0, 'final_demand', 'final_demand', 'No fee at reminder stage: placeholder to confirm.'),
  ('NSW', 'revenue_nsw', 'Referred to Revenue NSW', 3, 28, 65.00, 'referred', 'fer_lodgement', 'Enforcement order costs: placeholder to confirm.')
ON CONFLICT (jurisdiction, code) DO NOTHING;

ALTER TABLE property.infringement ADD COLUMN IF NOT EXISTS stage_code text;
ALTER TABLE property.infringement ADD COLUMN IF NOT EXISTS stage_entered_at timestamptz;
ALTER TABLE property.infringement ADD COLUMN IF NOT EXISTS additional_fees numeric(12,2) NOT NULL DEFAULT 0;

ALTER TABLE property.infringement DROP CONSTRAINT IF EXISTS infringement_status_chk;
ALTER TABLE property.infringement ADD CONSTRAINT infringement_status_chk CHECK (status IN
  ('draft','issued','served','under_review','court_elected','referred','paid','withdrawn','cautioned','final_demand','fer_registered'));
ALTER TABLE property.infringement_event DROP CONSTRAINT IF EXISTS infringement_event_kind_chk;
ALTER TABLE property.infringement_event ADD CONSTRAINT infringement_event_kind_chk CHECK (kind IN
  ('created','issued','served','reminded','payment','paid','review_requested','review_decided',
   'withdrawn','cautioned','court_elected','referred','nominated','note','amended','stage','notice_sent'));

CREATE TABLE IF NOT EXISTS property.infringement_fee (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  infringement_id  uuid NOT NULL REFERENCES property.infringement(id) ON DELETE CASCADE,
  stage_code       text NOT NULL,
  amount           numeric(10,2) NOT NULL,
  applied_at       timestamptz NOT NULL DEFAULT now(),
  applied_by       uuid
);
CREATE INDEX IF NOT EXISTS idx_infringement_fee ON property.infringement_fee (infringement_id);

CREATE TABLE IF NOT EXISTS property.infringement_stage_settings (
  id            int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  jurisdiction  text NOT NULL DEFAULT 'WA',
  auto_progress boolean NOT NULL DEFAULT false,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.infringement_stage_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

DROP TRIGGER IF EXISTS trg_audit_infringement_stage ON property.infringement_stage;
CREATE TRIGGER trg_audit_infringement_stage AFTER INSERT OR UPDATE OR DELETE ON property.infringement_stage FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_infringement_fee ON property.infringement_fee;
CREATE TRIGGER trg_audit_infringement_fee AFTER INSERT OR UPDATE OR DELETE ON property.infringement_fee FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* A notice at final demand or registered with the Registry is still unpaid
   and still payable, so paying its charge in full marks it paid like any
   other; a reversed payment puts it back at the stage it had reached. */
CREATE OR REPLACE FUNCTION property.infringement_follows_charge() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'paid' AND COALESCE(OLD.status, '') <> 'paid' THEN
    WITH touched AS (
      UPDATE property.infringement
         SET status = 'paid', paid_at = now(), updated_at = now()
       WHERE fee_charge_id = NEW.id
         AND status IN ('issued', 'served', 'under_review', 'court_elected', 'referred', 'final_demand', 'fer_registered')
      RETURNING id, notice_number
    )
    INSERT INTO property.infringement_event (infringement_id, kind, detail)
    SELECT id, 'paid', 'Paid in full. Nothing further is owed on this notice.' FROM touched;
  ELSIF COALESCE(OLD.status, '') = 'paid' AND NEW.status <> 'paid' AND NEW.balance > 0 THEN
    WITH touched AS (
      UPDATE property.infringement i
         SET status = COALESCE((SELECT s.status_on_entry FROM property.infringement_stage s
                                 WHERE s.code = i.stage_code
                                   AND s.jurisdiction = (SELECT jurisdiction FROM property.infringement_stage_settings WHERE id = 1)),
                               CASE WHEN i.served_at IS NULL THEN 'issued' ELSE 'served' END),
             paid_at = NULL, updated_at = now()
       WHERE i.fee_charge_id = NEW.id AND i.status = 'paid'
      RETURNING i.id
    )
    INSERT INTO property.infringement_event (infringement_id, kind, detail)
    SELECT id, 'note', 'A payment on this notice was reversed, so it is payable again.' FROM touched;
  END IF;
  RETURN NEW;
END $$;
