-- =============================================================================
-- 0481: Council enterprise sales from stock (build 20a, the sixth of the
-- Norfolk Island build-outs): the bonded liquor store and the treated timber
-- plant.
--
-- The stock itself is not new. It is held in Stores and Inventory (items,
-- stores, receipts from suppliers, stock on hand and its value). What was
-- missing is selling it: a price list, trade accounts, sales that take the
-- stock out of the store and charge the customer, and orders a resident places
-- for collection.
--
--   ent_outlet          a council enterprise that sells from stock, and the
--                       Stores and Inventory store its stock is held in
--   ent_price           the selling price of a stock item at an outlet,
--                       confirmed by the council before use
--   ent_trade_account   a business's trade account with an outlet, settled on
--                       a monthly statement; at the bonded store it names the
--                       business's liquor licence
--   ent_order           an order placed for collection (timber, or a trade
--                       order), made up when it is ready and charged when it
--                       is collected
--   ent_sale            a sale: the stock issued from the store, and the
--                       charge (straight away, or on the account's next
--                       statement)
--   ent_sale_line       the items, quantities and prices on a sale or order
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.ent_outlet (
  code               text PRIMARY KEY,
  label              text NOT NULL,
  stock_location_id  uuid REFERENCES property.stock_location(id),
  needs_liquor_licence boolean NOT NULL DEFAULT false,
  takes_orders       boolean NOT NULL DEFAULT false,
  statement_terms_days int,
  is_active          boolean NOT NULL DEFAULT true,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ent_outlet_terms_chk CHECK (statement_terms_days IS NULL OR statement_terms_days BETWEEN 1 AND 120)
);
INSERT INTO property.ent_outlet (code, label, needs_liquor_licence, takes_orders) VALUES
  ('bonded_store', 'Bonded liquor store', true, false),
  ('timber_plant', 'Treated timber plant', false, true)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.ent_price (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  outlet_code    text NOT NULL REFERENCES property.ent_outlet(code),
  stock_item_id  uuid NOT NULL REFERENCES property.stock_item(id),
  unit_price     numeric(12,2),
  taxable        boolean NOT NULL DEFAULT true,
  trade_only     boolean NOT NULL DEFAULT false,
  confirmed_at   timestamptz,
  confirmed_by   uuid,
  is_active      boolean NOT NULL DEFAULT true,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ent_price_amount_chk CHECK (unit_price IS NULL OR unit_price >= 0),
  CONSTRAINT uq_ent_price UNIQUE (outlet_code, stock_item_id)
);

CREATE TABLE IF NOT EXISTS property.ent_trade_account (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_number   text NOT NULL UNIQUE,
  outlet_code      text NOT NULL REFERENCES property.ent_outlet(code),
  customer_id      uuid REFERENCES property.customer(id),
  business_name    text NOT NULL,
  liq_licence_id   uuid REFERENCES property.liq_licence(id),
  credit_limit     numeric(12,2),
  status           text NOT NULL DEFAULT 'pending',
  status_note      text,
  applied_in_app   boolean NOT NULL DEFAULT false,
  opened_on        date,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ent_trade_status_chk CHECK (status IN ('pending','open','suspended','closed','refused')),
  CONSTRAINT ent_trade_limit_chk CHECK (credit_limit IS NULL OR credit_limit >= 0)
);
CREATE INDEX IF NOT EXISTS ix_ent_trade_customer ON property.ent_trade_account (customer_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ent_trade_live ON property.ent_trade_account (outlet_code, customer_id) WHERE status IN ('pending','open','suspended') AND customer_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS property.ent_order (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number      text NOT NULL UNIQUE,
  outlet_code       text NOT NULL REFERENCES property.ent_outlet(code),
  customer_id       uuid REFERENCES property.customer(id),
  trade_account_id  uuid REFERENCES property.ent_trade_account(id),
  customer_name     text NOT NULL,
  wanted_by         date,
  note              text,
  status            text NOT NULL DEFAULT 'placed',
  status_note       text,
  placed_in_app     boolean NOT NULL DEFAULT false,
  sale_id           uuid,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ent_order_status_chk CHECK (status IN ('placed','ready','collected','cancelled'))
);
CREATE INDEX IF NOT EXISTS ix_ent_order_customer ON property.ent_order (customer_id);

CREATE TABLE IF NOT EXISTS property.ent_sale (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_number       text NOT NULL UNIQUE,
  outlet_code       text NOT NULL REFERENCES property.ent_outlet(code),
  trade_account_id  uuid REFERENCES property.ent_trade_account(id),
  customer_id       uuid REFERENCES property.customer(id),
  customer_name     text NOT NULL,
  sale_date         date NOT NULL DEFAULT current_date,
  stock_issue_id    uuid REFERENCES property.stock_issue(id),
  total             numeric(12,2) NOT NULL,
  invoice_id        uuid REFERENCES property.ar_invoice(id),
  statement_month   text,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ent_sale_total_chk CHECK (total >= 0),
  CONSTRAINT ent_sale_month_chk CHECK (statement_month IS NULL OR statement_month ~ '^[0-9]{4}-[0-9]{2}$')
);
CREATE INDEX IF NOT EXISTS ix_ent_sale_account ON property.ent_sale (trade_account_id) WHERE invoice_id IS NULL;
ALTER TABLE property.ent_order DROP CONSTRAINT IF EXISTS ent_order_sale_fk;
ALTER TABLE property.ent_order ADD CONSTRAINT ent_order_sale_fk FOREIGN KEY (sale_id) REFERENCES property.ent_sale(id);

CREATE TABLE IF NOT EXISTS property.ent_sale_line (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id        uuid REFERENCES property.ent_sale(id),
  order_id       uuid REFERENCES property.ent_order(id),
  stock_item_id  uuid NOT NULL REFERENCES property.stock_item(id),
  quantity       numeric(12,3) NOT NULL,
  unit_price     numeric(12,2),
  taxable        boolean NOT NULL DEFAULT true,
  line_total     numeric(12,2),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ent_sale_line_qty_chk CHECK (quantity > 0),
  CONSTRAINT ent_sale_line_owner_chk CHECK (sale_id IS NOT NULL OR order_id IS NOT NULL)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['ent_outlet','ent_price','ent_trade_account','ent_order','ent_sale','ent_sale_line'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('ENT_ACCOUNT', 'Council enterprise trade account number', 'TA', 1, 6),
  ('ENT_ORDER', 'Council enterprise order number', 'ORD', 1, 6),
  ('ENT_SALE', 'Council enterprise sale number', 'SAL', 1, 6)
ON CONFLICT (code) DO NOTHING;

UPDATE property.csvc_type SET is_active = false, resident_online = false, updated_at = now()
 WHERE code IN ('NIRC-LIQBOND','NIRC-TANALITH') AND (is_active OR resident_online);
