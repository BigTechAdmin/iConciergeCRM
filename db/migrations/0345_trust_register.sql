-- =============================================================================
-- 0345  THE TRUST REGISTER: MONEY THE COUNCIL HOLDS FOR SOMEBODY ELSE
--
-- Requirements list v0.1, Release 1, M04 WP14.01 and WP14.05: trust records
-- linked to the one name and address register, as debtors, creditors,
-- employees, owners and applicants are.
--
-- Money held in trust is money that is not the council's: a bond against
-- damage to a footpath, a security deposit on a hall, a retention held on a
-- contract, unclaimed money waiting for its owner. Each holding names whose it
-- is (property.customer), what it is held against (a property, a fee charge, a
-- lease), how much, and what became of it: released back, forfeited to the
-- council, or transferred.
--
-- Bonds LGERP already takes (a fee charged as a bond and paid; a lease or
-- licence bond marked held) are brought onto the register by
-- property.sync_trust_holdings(), so the register is complete without anybody
-- keying a bond twice. A holding the sync brought in is never removed by it;
-- once released or forfeited it stays as the record of what happened.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.trust_holding (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference        text NOT NULL UNIQUE,
  kind             text NOT NULL,
  customer_id      uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  holder_name      text,
  property_id      uuid REFERENCES property.property(id) ON DELETE SET NULL,
  source           text NOT NULL DEFAULT 'manual',
  source_id        uuid,
  description      text NOT NULL,
  amount           numeric(14,2) NOT NULL,
  received_date    date NOT NULL DEFAULT current_date,
  status           text NOT NULL DEFAULT 'held',
  closed_date      date,
  closed_amount    numeric(14,2),
  closed_note      text,
  closed_by        uuid,
  gl_reference     text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT trust_kind_chk CHECK (kind IN ('bond', 'deposit', 'retention', 'security', 'unclaimed', 'other')),
  CONSTRAINT trust_source_chk CHECK (source IN ('manual', 'fee_bond', 'lease_bond')),
  CONSTRAINT trust_status_chk CHECK (status IN ('held', 'released', 'forfeited', 'transferred')),
  CONSTRAINT trust_amount_chk CHECK (amount > 0),
  CONSTRAINT trust_whose_chk CHECK (customer_id IS NOT NULL OR btrim(COALESCE(holder_name, '')) <> ''),
  CONSTRAINT trust_closed_chk CHECK (
    (status = 'held' AND closed_date IS NULL)
    OR (status <> 'held' AND closed_date IS NOT NULL AND closed_amount IS NOT NULL AND btrim(COALESCE(closed_note, '')) <> '')),
  CONSTRAINT trust_closed_amount_chk CHECK (closed_amount IS NULL OR (closed_amount >= 0 AND closed_amount <= amount))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_trust_source ON property.trust_holding (source, source_id) WHERE source_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_trust_customer ON property.trust_holding (customer_id);
CREATE INDEX IF NOT EXISTS idx_trust_property ON property.trust_holding (property_id);
CREATE INDEX IF NOT EXISTS idx_trust_held ON property.trust_holding (received_date) WHERE status = 'held';

CREATE SEQUENCE IF NOT EXISTS property.trust_holding_seq;

DROP TRIGGER IF EXISTS trg_audit_trust_holding ON property.trust_holding;
CREATE TRIGGER trg_audit_trust_holding AFTER INSERT OR UPDATE OR DELETE ON property.trust_holding
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* Bring the bonds LGERP already took onto the register. Returns how many were
   added. A paid bond fee is held against the payer; a lease bond against the
   lessee and the leased property. */
CREATE OR REPLACE FUNCTION property.sync_trust_holdings()
RETURNS int LANGUAGE plpgsql AS $fn$
DECLARE n int := 0; k int;
BEGIN
  INSERT INTO property.trust_holding (reference, kind, customer_id, source, source_id, description, amount, received_date)
  SELECT 'TR' || lpad(nextval('property.trust_holding_seq')::text, 6, '0'), 'bond', f.customer_id, 'fee_bond', f.id,
         COALESCE(NULLIF(f.regarding, ''), 'Bond') || ' (' || f.charge_number || ')', f.amount_paid, COALESCE(f.charged_date, current_date)
    FROM property.fee_charge f
   WHERE f.is_bond AND f.amount_paid > 0 AND f.customer_id IS NOT NULL AND f.status NOT IN ('refunded', 'cancelled', 'waived')
     AND NOT EXISTS (SELECT 1 FROM property.trust_holding t WHERE t.source = 'fee_bond' AND t.source_id = f.id);
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;

  INSERT INTO property.trust_holding (reference, kind, customer_id, holder_name, property_id, source, source_id, description, amount, received_date)
  SELECT 'TR' || lpad(nextval('property.trust_holding_seq')::text, 6, '0'), 'bond', l.lessee_customer_id,
         CASE WHEN l.lessee_customer_id IS NULL THEN COALESCE(NULLIF(l.lessee_name, ''), 'Lessee') END, l.property_id, 'lease_bond', l.id,
         'Bond on ' || COALESCE(NULLIF(l.title, ''), l.kind) || ' (' || l.reference || ')', l.bond_amount, COALESCE(l.start_date, current_date)
    FROM property.lease_agreement l
   WHERE l.bond_held AND COALESCE(l.bond_amount, 0) > 0
     AND NOT EXISTS (SELECT 1 FROM property.trust_holding t WHERE t.source = 'lease_bond' AND t.source_id = l.id);
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;

  /* And close what the module that took it has given back: a bond fee
     refunded, a lease bond no longer held. */
  UPDATE property.trust_holding t SET status='released', closed_date=current_date, closed_amount=t.amount,
         closed_note='Refunded through Fees (' || f.charge_number || ')', updated_at=now()
    FROM property.fee_charge f
   WHERE t.source='fee_bond' AND t.source_id=f.id AND t.status='held' AND f.status='refunded';
  UPDATE property.trust_holding t SET status='released', closed_date=current_date, closed_amount=t.amount,
         closed_note='No longer held on the lease (' || l.reference || ')', updated_at=now()
    FROM property.lease_agreement l
   WHERE t.source='lease_bond' AND t.source_id=l.id AND t.status='held' AND NOT l.bond_held;
  RETURN n;
END $fn$;

CREATE OR REPLACE FUNCTION property.trg_sync_trust() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM property.sync_trust_holdings();
  RETURN NULL;
END $fn$;
DROP TRIGGER IF EXISTS trg_fee_charge_trust ON property.fee_charge;
CREATE TRIGGER trg_fee_charge_trust AFTER INSERT OR UPDATE ON property.fee_charge
  FOR EACH STATEMENT EXECUTE FUNCTION property.trg_sync_trust();
DROP TRIGGER IF EXISTS trg_lease_trust ON property.lease_agreement;
CREATE TRIGGER trg_lease_trust AFTER INSERT OR UPDATE ON property.lease_agreement
  FOR EACH STATEMENT EXECUTE FUNCTION property.trg_sync_trust();

SELECT property.sync_trust_holdings();
