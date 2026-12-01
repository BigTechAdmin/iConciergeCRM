/* =============================================================================
 * 0393 THE ASSET REGISTER: CONTRIBUTED ASSETS, METHODS, IMPORTS, LINKS AND
 * MOVEMENTS; PLANT REPORTING (M14 WP10.01 to WP10.12)
 *
 * CARRYING CHANGE. Every asset transaction now says how it moved the carrying
 * amount, set by a trigger so every writer agrees: an acquisition, a WIP cost
 * or a revaluation increment adds; depreciation, impairment and a disposal
 * take away (a disposal takes the whole carrying amount at the time). Assets
 * loaded as opening balances get an opening transaction so the sum of every
 * asset's changes is its carrying amount today. That is what lets the
 * movement report give an opening and closing balance for any period.
 *
 * CONTRIBUTED ASSETS. An asset received at no cost (from the State, a
 * developer) is recognised at fair value against 4550 Contributed Assets.
 *
 * METHODS. Diminishing value at a class or asset rate, and condition-based
 * depreciation over the assessed remaining life, beside straight line.
 *
 * LINKS. The purchase order and supplier invoice an asset came from.
 *
 * PLANT. The driver a machine is assigned to.
 * ========================================================================== */
ALTER TABLE property.asset_transaction ADD COLUMN IF NOT EXISTS carrying_change numeric;

CREATE OR REPLACE FUNCTION property.asset_txn_carrying() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.carrying_change IS NULL THEN
    NEW.carrying_change := CASE NEW.txn_type
      WHEN 'acquisition' THEN NEW.amount
      WHEN 'wip_cost' THEN NEW.amount
      WHEN 'revaluation' THEN NEW.amount
      WHEN 'depreciation' THEN -NEW.amount
      WHEN 'impairment' THEN -NEW.amount
      WHEN 'disposal' THEN -(SELECT acquisition_cost - accumulated_depreciation FROM property.asset WHERE id = NEW.asset_id)
      ELSE 0 END;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_asset_txn_carrying ON property.asset_transaction;
CREATE TRIGGER trg_asset_txn_carrying BEFORE INSERT ON property.asset_transaction FOR EACH ROW EXECUTE FUNCTION property.asset_txn_carrying();

UPDATE property.asset_transaction t SET carrying_change = CASE t.txn_type
    WHEN 'acquisition' THEN t.amount WHEN 'wip_cost' THEN t.amount WHEN 'revaluation' THEN t.amount
    WHEN 'depreciation' THEN -t.amount WHEN 'impairment' THEN -t.amount
    WHEN 'disposal' THEN -(SELECT a.acquisition_cost - a.accumulated_depreciation FROM property.asset a WHERE a.id = t.asset_id)
    ELSE 0 END
 WHERE t.carrying_change IS NULL;

/* The opening balance each asset needs so its changes sum to its carrying
   amount: today's carrying amount (nil once disposed) less what its
   transactions already account for. */
INSERT INTO property.asset_transaction (asset_id, txn_type, txn_date, amount, narration, carrying_change)
SELECT a.id, 'opening', COALESCE(a.acquisition_date, current_date), 0, 'Opening carrying amount (migration 0393)',
       (CASE WHEN a.status = 'disposed' THEN 0 ELSE a.acquisition_cost - a.accumulated_depreciation END) - COALESCE(s.total, 0)
  FROM property.asset a
  LEFT JOIN (SELECT asset_id, sum(carrying_change) AS total FROM property.asset_transaction GROUP BY asset_id) s ON s.asset_id = a.id
 WHERE abs((CASE WHEN a.status = 'disposed' THEN 0 ELSE a.acquisition_cost - a.accumulated_depreciation END) - COALESCE(s.total, 0)) > 0.005;

ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS acquisition_type text NOT NULL DEFAULT 'purchase';
DO $$ BEGIN
  ALTER TABLE property.asset ADD CONSTRAINT asset_acquisition_type_chk CHECK (acquisition_type IN ('purchase', 'contributed', 'opening', 'import'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS dv_rate numeric(6,4);
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS source_po_id uuid REFERENCES property.purchase_order(id) ON DELETE SET NULL;
ALTER TABLE property.asset ADD COLUMN IF NOT EXISTS source_ap_invoice_id uuid REFERENCES property.ap_invoice(id) ON DELETE SET NULL;
ALTER TABLE property.asset_class ADD COLUMN IF NOT EXISTS dv_rate numeric(6,4);
DO $$ BEGIN
  ALTER TABLE property.asset ADD CONSTRAINT asset_depreciation_method_chk CHECK (depreciation_method IN ('straight_line', 'diminishing_value', 'condition'));
EXCEPTION WHEN duplicate_object THEN NULL; WHEN check_violation THEN NULL; END $$;

INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code)
SELECT '4550', 'Contributed Assets', 'income', 'credit', false, 55, '4000'
 WHERE EXISTS (SELECT 1 FROM property.gl_account WHERE code = '4000')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.asset_import (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source       text NOT NULL DEFAULT 'file',
  rows_read    int NOT NULL,
  rows_applied int NOT NULL,
  results      jsonb NOT NULL DEFAULT '[]',
  imported_by  uuid,
  imported_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE property.plant ADD COLUMN IF NOT EXISTS assigned_driver text;
