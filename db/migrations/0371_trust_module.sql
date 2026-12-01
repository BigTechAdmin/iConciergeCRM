-- =============================================================================
-- 0371  THE TRUST MODULE: CATEGORIES AND TYPES, RECEIPTING, PARTIAL REFUNDS TO
--       A CREDITOR, INTEREST, HISTORICAL MONIES AND THE LEDGER RECONCILIATION
--
-- Requirements list v0.1, Release 2, M07 WP02.04 to WP02.07, WP02.09, WP02.10,
-- WP02.15, WP02.16 and WP02.24. Builds on the trust register (0345).
--
-- CATEGORIES AND TYPES. Every holding belongs to a trust category (bonds,
-- deposits, retentions, unclaimed money, and restricted municipal money held
-- outside trust) and a type within it. Each category names the liability
-- account it is held in and the account its interest is charged to. A
-- category or type that is no longer used is archived: it cannot take new
-- holdings and keeps every old one for reporting.
--
-- RECEIPTING. A new holding must have its category, type, whose money it is
-- and the date. It is either linked to the receipt that brought the money in
-- or receipted here (debit the bank, credit the category's liability).
--
-- HISTORICAL MONIES. Trust money held from before LGERP is brought in as a
-- historical holding, with its original date and reference, and no journal:
-- the ledger already has it.
--
-- REFUNDS go only to a creditor in accounts payable, never to a payee typed
-- in. The creditor's bank details are confirmed (how, and by whom) before the
-- refund is approved by somebody else; approval raises the AP bill (debit the
-- category's liability, credit Creditors Control). A refund can be part of
-- what is held; the holding stays held for the rest.
--
-- INTEREST posted against a holding adds to what is owed to its owner (debit
-- the category's interest account, credit its liability).
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.trust_category (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                   text NOT NULL UNIQUE,
  name                   text NOT NULL,
  liability_account_code text NOT NULL DEFAULT '2500',
  interest_account_code  text NOT NULL DEFAULT '5600',
  held_outside_trust     boolean NOT NULL DEFAULT false,
  archived               boolean NOT NULL DEFAULT false,
  archived_at            timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.trust_type (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id  uuid NOT NULL REFERENCES property.trust_category(id),
  code         text NOT NULL,
  name         text NOT NULL,
  archived     boolean NOT NULL DEFAULT false,
  archived_at  timestamptz,
  CONSTRAINT uq_trust_type UNIQUE (category_id, code)
);

ALTER TABLE property.trust_holding
  ADD COLUMN IF NOT EXISTS category_id     uuid REFERENCES property.trust_category(id),
  ADD COLUMN IF NOT EXISTS type_id         uuid REFERENCES property.trust_type(id),
  ADD COLUMN IF NOT EXISTS receipt_reference text,
  ADD COLUMN IF NOT EXISTS receipt_journal_id uuid,
  ADD COLUMN IF NOT EXISTS is_historical   boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS refunded_amount numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS interest_amount numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE property.trust_holding DROP CONSTRAINT IF EXISTS trust_closed_amount_chk;
ALTER TABLE property.trust_holding ADD CONSTRAINT trust_closed_amount_chk
  CHECK (closed_amount IS NULL OR (closed_amount >= 0 AND closed_amount <= amount + interest_amount));
ALTER TABLE property.trust_holding DROP CONSTRAINT IF EXISTS trust_refunded_chk;
ALTER TABLE property.trust_holding ADD CONSTRAINT trust_refunded_chk
  CHECK (refunded_amount >= 0 AND refunded_amount <= amount + interest_amount);
ALTER TABLE property.trust_holding DROP CONSTRAINT IF EXISTS trust_source_chk;
ALTER TABLE property.trust_holding ADD CONSTRAINT trust_source_chk CHECK (source IN ('manual', 'fee_bond', 'lease_bond', 'historical'));

CREATE TABLE IF NOT EXISTS property.trust_refund (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_number        text NOT NULL UNIQUE,
  holding_id           uuid NOT NULL REFERENCES property.trust_holding(id),
  creditor_id          uuid NOT NULL REFERENCES property.ap_creditor(id),
  amount               numeric(14,2) NOT NULL,
  reason               text,
  status               text NOT NULL DEFAULT 'requested',
  requested_by         uuid,
  requested_at         timestamptz NOT NULL DEFAULT now(),
  bank_confirmed_method text,
  bank_confirmed_note  text,
  bank_confirmed_by    uuid,
  bank_confirmed_at    timestamptz,
  approved_by          uuid,
  approved_at          timestamptz,
  declined_by          uuid,
  declined_at          timestamptz,
  decline_reason       text,
  ap_invoice_id        uuid REFERENCES property.ap_invoice(id) ON DELETE SET NULL,
  bill_number          text,
  CONSTRAINT trust_refund_status_chk CHECK (status IN ('requested', 'confirmed', 'approved', 'declined')),
  CONSTRAINT trust_refund_amount_chk CHECK (amount > 0),
  CONSTRAINT trust_refund_method_chk CHECK (bank_confirmed_method IS NULL OR bank_confirmed_method IN ('call_back', 'document', 'in_person'))
);
CREATE INDEX IF NOT EXISTS idx_trust_refund_holding ON property.trust_refund (holding_id);

CREATE TABLE IF NOT EXISTS property.trust_interest (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  holding_id  uuid NOT NULL REFERENCES property.trust_holding(id),
  amount      numeric(14,2) NOT NULL,
  rate_percent numeric(6,3),
  period_from date,
  period_to   date,
  journal_id  uuid,
  posted_by   uuid,
  posted_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT trust_interest_amount_chk CHECK (amount > 0)
);

INSERT INTO meta.sequence_generator (code, name, prefix, min_digits, next_value, reset_scope)
VALUES ('TRUST_REFUND', 'Trust refund', 'TRF-', 5, 1, NULL)
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.trust_category (code, name, held_outside_trust) VALUES
  ('BONDS', 'Bonds', false), ('DEPOSITS', 'Deposits', false), ('RETENTIONS', 'Retentions and securities', false),
  ('UNCLAIMED', 'Unclaimed money', false), ('RESTRICTED', 'Restricted municipal money held outside trust', true)
ON CONFLICT (code) DO NOTHING;
INSERT INTO property.trust_type (category_id, code, name)
SELECT c.id, v.code, v.name FROM (VALUES
  ('BONDS', 'HALL', 'Hall and venue hire bond'), ('BONDS', 'CROSSOVER', 'Crossover and footpath bond'), ('BONDS', 'LEASE', 'Lease or licence bond'), ('BONDS', 'OTHER', 'Other bond'),
  ('DEPOSITS', 'KEY', 'Key deposit'), ('DEPOSITS', 'OTHER', 'Other deposit'),
  ('RETENTIONS', 'CONTRACT', 'Contract retention'), ('RETENTIONS', 'SECURITY', 'Security held'),
  ('UNCLAIMED', 'MONEY', 'Unclaimed money'),
  ('RESTRICTED', 'GRANT', 'Unspent grant held for its purpose'), ('RESTRICTED', 'OTHER', 'Other restricted money')
) AS v(cat, code, name) JOIN property.trust_category c ON c.code = v.cat
ON CONFLICT (category_id, code) DO NOTHING;

/* Every existing holding gets a category and type from its kind. */
UPDATE property.trust_holding t SET category_id = c.id, type_id = ty.id
  FROM property.trust_category c JOIN property.trust_type ty ON ty.category_id = c.id
 WHERE t.category_id IS NULL
   AND c.code = CASE t.kind WHEN 'bond' THEN 'BONDS' WHEN 'deposit' THEN 'DEPOSITS' WHEN 'retention' THEN 'RETENTIONS' WHEN 'security' THEN 'RETENTIONS' WHEN 'unclaimed' THEN 'UNCLAIMED' ELSE 'DEPOSITS' END
   AND ty.code = CASE WHEN t.source = 'lease_bond' THEN 'LEASE' WHEN t.kind = 'retention' THEN 'CONTRACT' WHEN t.kind = 'security' THEN 'SECURITY' WHEN t.kind = 'unclaimed' THEN 'MONEY' ELSE 'OTHER' END;

/* The sync that brings bonds onto the register gives them their category too. */
CREATE OR REPLACE FUNCTION property.trust_categorise() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.category_id IS NULL THEN
    SELECT c.id, ty.id INTO NEW.category_id, NEW.type_id
      FROM property.trust_category c JOIN property.trust_type ty ON ty.category_id = c.id
     WHERE c.code = CASE NEW.kind WHEN 'bond' THEN 'BONDS' WHEN 'deposit' THEN 'DEPOSITS' WHEN 'retention' THEN 'RETENTIONS' WHEN 'security' THEN 'RETENTIONS' WHEN 'unclaimed' THEN 'UNCLAIMED' ELSE 'DEPOSITS' END
       AND ty.code = CASE WHEN NEW.source = 'lease_bond' THEN 'LEASE' WHEN NEW.kind = 'retention' THEN 'CONTRACT' WHEN NEW.kind = 'security' THEN 'SECURITY' WHEN NEW.kind = 'unclaimed' THEN 'MONEY' ELSE 'OTHER' END
     LIMIT 1;
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS trg_trust_categorise ON property.trust_holding;
CREATE TRIGGER trg_trust_categorise BEFORE INSERT ON property.trust_holding FOR EACH ROW EXECUTE FUNCTION property.trust_categorise();

DROP TRIGGER IF EXISTS trg_audit_trust_category ON property.trust_category;
CREATE TRIGGER trg_audit_trust_category AFTER INSERT OR UPDATE OR DELETE ON property.trust_category FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_trust_type ON property.trust_type;
CREATE TRIGGER trg_audit_trust_type AFTER INSERT OR UPDATE OR DELETE ON property.trust_type FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_trust_refund ON property.trust_refund;
CREATE TRIGGER trg_audit_trust_refund AFTER INSERT OR UPDATE OR DELETE ON property.trust_refund FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_trust_interest ON property.trust_interest;
CREATE TRIGGER trg_audit_trust_interest AFTER INSERT OR UPDATE OR DELETE ON property.trust_interest FOR EACH ROW EXECUTE FUNCTION audit.log_change();
