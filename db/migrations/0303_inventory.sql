-- =============================================================================
-- 0303_inventory.sql
--
-- STORES AND INVENTORY: the last element of a works cost that had nowhere to
-- come from.
--
-- ============================== WHAT WAS THERE ===============================
--
-- Nothing. 0 met, 0 partial, 25 absent (21 functional, 4 non-functional). There
-- was no stock item, no location, no quantity and no movement anywhere in the
-- product. A council's stores issues reached a job the only way they could: as a
-- supplier bill coded to it, which means the council bought a pallet of road base
-- in July and the whole pallet landed on whichever job happened to be open that
-- day.
--
-- ========================= THE FIVE IDEAS IN HERE ===========================
--
-- 1. STOCK ON HAND IS A LEDGER OF MOVEMENTS, NOT A FIELD. `stock_movement` is
--    the only thing that is written. Every quantity a screen shows is a sum over
--    it, and the per-location balance below is a CACHE that the one movement path
--    maintains inside the same transaction, never a second place a person can
--    edit. An on-hand column that anybody can set is the classic inventory
--    defect: it is right the day it is written and wrong by the first
--    stocktake, and the stocktake then "corrects" it to a number that was never
--    wrong.
--
-- 2. VALUATION IS A METHOD, AND THE METHOD IS ON THE ITEM (F263). Rolling
--    average, most recent cost, or a fixed cost a council sets. The average is
--    recomputed on every receipt from the quantity and value already on hand,
--    which is what makes it a ROLLING average rather than an average of the
--    receipts; the alternative, recomputing it from the whole movement history
--    on each read, gives a different number the moment anything is backdated.
--
-- 3. A BATCH IS SAVED LINE BY LINE (F256, N59). The requirement is explicit:
--    non-submitted lines must survive a disconnection. So a stock issue is a
--    HEADER plus lines, each line written as it is entered, and POSTING is a
--    separate act that turns the lines into movements and one journal. A screen
--    that held forty lines in a browser and lost them to a timeout is the thing
--    this shape exists to prevent.
--
-- 4. AN ISSUE IS WHERE THE EXPENSE HAPPENS, NOT THE PURCHASE. A receipt into
--    store puts the value on the balance sheet (Dr stores inventory); the issue
--    takes it off and puts it on the job (Dr the job's expense account, Cr
--    stores inventory). That is what makes "inventory valuation balanced to the
--    general ledger" (F263) true by construction rather than by a reconciliation
--    somebody has to do every month.
--
-- 5. A FUEL IMPORT NAMES WHAT IT COULD NOT MATCH (F266, F267). An external fuel
--    system knows a plant number the council typed into it, and that is the one
--    field that is routinely wrong. So an import is a BATCH that is validated
--    first, every unrecognised identifier is listed with the row it came from,
--    and the batch cannot be posted until each one is mapped, corrected or
--    excluded by a person. Nothing is guessed, and nothing is dropped.
--
-- ========================== WHAT IT REFUSES, AND WHY ========================
--
--   * AN ISSUE THAT WOULD TAKE A LOCATION NEGATIVE, unless the item is declared
--     as one that may go negative (a bulk tank being measured, not counted).
--     Stock that goes negative silently is a store nobody can trust.
--   * A MOVEMENT ON AN ARCHIVED ITEM. The item is hidden from the pickers (F249)
--     and every movement it already has is kept, which is the whole point of
--     archiving rather than deleting.
--   * A SECOND POSTING OF ONE BATCH, by state and by a unique index on the
--     journal link.
--   * A STOCKTAKE COUNT WITH NO COUNTER'S NAME ON IT.
--   * A TRANSFER TO THE LOCATION IT CAME FROM.
--   * CHANGING A POSTED LINE. A posted movement is reversed, never edited.
-- =============================================================================

-- --- 1. The number registers --------------------------------------------------
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('STOCK_ITEM_NUMBER',  'Stock Item Number',      'S',   1, 5),
  ('STOCK_ISSUE_NUMBER', 'Stock Issue Number',     'SI',  1, 5),
  ('STOCK_RECEIPT_NUMBER','Stock Receipt Number',  'SR',  1, 5),
  ('STOCKTAKE_NUMBER',   'Stocktake Number',       'ST',  1, 4),
  ('STOCK_TRANSFER_NUMBER','Stock Transfer Number','SX',  1, 5),
  ('FUEL_IMPORT_NUMBER', 'Fuel Import Batch',      'FI',  1, 4)
ON CONFLICT (code) DO NOTHING;

/* ---------------------------------------------------------------------------
 * 2. UNITS, AND THE CONVERSIONS THAT LET A STOCKTAKE BE WEIGHED (F262).
 *
 * The requirement is about nuts and bolts: a store counts them in EACH and a
 * stocktake weighs them, because nobody counts four thousand bolts. So a unit
 * can carry conversions to other units, the count is entered in whichever unit
 * was used, and the conversion to the item's own unit happens once, on the way
 * in, with BOTH numbers kept on the row. Keeping only the converted figure would
 * leave a variance nobody can check against the sheet the counter wrote on.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.stock_unit (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL,
  name          text NOT NULL,
  -- How many decimal places a quantity in this unit is meaningful to. Litres of
  -- fuel are measured to a tenth; a length of pipe is not a third of a length.
  decimals      int NOT NULL DEFAULT 2,
  is_active     boolean NOT NULL DEFAULT true,
  sort_order    int NOT NULL DEFAULT 100,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_unit_decimals_chk CHECK (decimals BETWEEN 0 AND 4)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_unit_code ON property.stock_unit (lower(code));

CREATE TABLE IF NOT EXISTS property.stock_unit_conversion (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  /* The item this conversion is FOR, because it is a property of the thing and
     not of the units: a kilogram is 250 M8 bolts and 40 M16 bolts, and a
     conversion table that tried to be about kilograms and bolts in general
     would be wrong for every item in the store. */
  stock_item_id uuid NOT NULL,
  from_unit_id  uuid NOT NULL REFERENCES property.stock_unit(id),
  -- How many of the ITEM'S OWN unit one `from_unit` makes.
  factor        numeric NOT NULL,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_unit_conv_factor_chk CHECK (factor > 0)
);

/* ---------------------------------------------------------------------------
 * 3. CATEGORIES AND LOCATIONS (F252).
 *
 * A category carries the PREFIX a council's stock numbers are grouped by and
 * the default coding an item of that category inherits. A location is a store, a
 * depot, or a mobile tanker trailer, which is the case F268 is really about: bulk
 * fuel moves from the depot tank to a trailer and is then issued from the
 * trailer, and both are locations holding the same item.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.stock_category (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL,
  name          text NOT NULL,
  description   text,
  -- The default expense account an issue of this category debits, where the job
  -- does not name one. A council's own decision; left NULL until it makes it.
  expense_account_id uuid REFERENCES property.gl_account(id),
  default_element_code_id uuid REFERENCES property.job_code(id),
  is_active     boolean NOT NULL DEFAULT true,
  sort_order    int NOT NULL DEFAULT 100,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_category_code ON property.stock_category (lower(code));

CREATE TABLE IF NOT EXISTS property.stock_location (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL,
  name          text NOT NULL,
  /* `store` is a building with shelves; `tank` is bulk storage measured rather
     than counted; `mobile` is a tanker trailer or a service van, which is a
     location that moves and is exactly why a transfer exists. */
  kind          text NOT NULL DEFAULT 'store',
  address       text,
  cost_centre_id uuid REFERENCES property.gl_cost_centre(id),
  /* The plant item this location IS, where it is one. A tanker trailer is both a
     machine in the plant register and a place stock sits, and linking the two is
     what lets a council see that the trailer it is servicing is also holding
     four thousand litres of diesel. */
  plant_id      uuid REFERENCES property.plant(id) ON DELETE SET NULL,
  is_active     boolean NOT NULL DEFAULT true,
  sort_order    int NOT NULL DEFAULT 100,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_location_kind_chk CHECK (kind IN ('store','tank','mobile'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_location_code ON property.stock_location (lower(code));

/* ---------------------------------------------------------------------------
 * 4. THE STOCK ITEM (F252, F253, F254, F249).
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.stock_item (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_number   text UNIQUE NOT NULL,
  -- The council's own code, which is what a storeman actually says out loud.
  code          text,
  name          text NOT NULL,
  description   text,
  category_id   uuid REFERENCES property.stock_category(id),
  unit_id       uuid NOT NULL REFERENCES property.stock_unit(id),
  /* HOW IT IS VALUED (F263). `rolling` recomputes the average on each receipt;
     `last` takes the most recent receipt's unit cost; `fixed` is a figure a
     council sets and nothing moves. One method per item, because an item valued
     two ways has two values. */
  valuation_method text NOT NULL DEFAULT 'rolling',
  fixed_cost    numeric,
  /* The levels the dashboard watches (F254, F255). `safe_level` is the second,
     higher mark the requirement asks for "where warranted on the item", which is
     the bulk fuel case: a council wants to know before a tank is merely low. */
  min_level     numeric,
  safe_level    numeric,
  reorder_quantity numeric,
  -- Supplier codes (F252): who it is bought from and what they call it.
  creditor_id   uuid REFERENCES property.ap_creditor(id) ON DELETE SET NULL,
  supplier_code text,
  -- Where an issue of it debits, overriding the category's account.
  expense_account_id uuid REFERENCES property.gl_account(id),
  cost_centre_id uuid REFERENCES property.gl_cost_centre(id),
  /* A BULK ITEM MAY GO NEGATIVE, and nothing else may. A tank's dip reading is a
     measurement with error in it, so a litre or two of apparent overdraw is the
     ordinary state of a fuel tank and refusing it would stop a council issuing
     fuel. A box of bolts going negative is a mistake somebody has to find. */
  allow_negative boolean NOT NULL DEFAULT false,
  -- Archived rather than deleted (F249): hidden from the pickers, and every
  -- movement it already has is kept and still reported.
  is_active     boolean NOT NULL DEFAULT true,
  archived_at   timestamptz,
  archived_by   uuid REFERENCES platform.app_user(id),
  notes         text,
  created_by    uuid,
  updated_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_item_valuation_chk CHECK (valuation_method IN ('rolling','last','fixed')),
  /* A fixed-cost item with no cost is valued at nothing, which is a store full
     of stock worth zero on the balance sheet. */
  CONSTRAINT stock_item_fixed_chk CHECK (valuation_method <> 'fixed' OR fixed_cost IS NOT NULL),
  CONSTRAINT stock_item_levels_chk CHECK (min_level IS NULL OR safe_level IS NULL OR safe_level >= min_level)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_item_code ON property.stock_item (lower(code)) WHERE code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stock_item_category ON property.stock_item (category_id, is_active);
CREATE INDEX IF NOT EXISTS idx_stock_item_name ON property.stock_item (lower(name));

ALTER TABLE property.stock_unit_conversion
  DROP CONSTRAINT IF EXISTS stock_unit_conv_item_fk;
ALTER TABLE property.stock_unit_conversion
  ADD CONSTRAINT stock_unit_conv_item_fk FOREIGN KEY (stock_item_id)
      REFERENCES property.stock_item(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_unit_conv
  ON property.stock_unit_conversion (stock_item_id, from_unit_id);

/* ---------------------------------------------------------------------------
 * 5. THE ITEM AT A LOCATION: the bin, the levels, and the CACHE.
 *
 * `on_hand`, `value_on_hand` and `average_cost` are maintained by
 * InventoryService's one movement path, inside the same transaction as the
 * movement that changed them. They are a cache and they are documented as one:
 * every figure in them is recoverable from `stock_movement` alone, and
 * `db/inventorytest.js` proves it by recomputing the lot from the movements and
 * comparing.
 *
 * WHY A CACHE AT ALL, given the first idea in this file's header. Because the
 * ROLLING AVERAGE is not derivable from a sum: it depends on the order receipts
 * and issues happened in, and recomputing it by replaying history gives a
 * different answer the moment a movement is backdated or reversed. The average
 * has to be carried forward, so the quantity is carried with it rather than
 * being derived from somewhere else and risking the two disagreeing.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.stock_item_location (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stock_item_id uuid NOT NULL REFERENCES property.stock_item(id) ON DELETE CASCADE,
  location_id   uuid NOT NULL REFERENCES property.stock_location(id) ON DELETE CASCADE,
  bin           text,
  -- Per-location overrides of the item's own levels, for a council that keeps a
  -- working quantity at a depot and the bulk of it at the main store.
  min_level     numeric,
  safe_level    numeric,
  on_hand       numeric NOT NULL DEFAULT 0,
  value_on_hand numeric NOT NULL DEFAULT 0,
  average_cost  numeric NOT NULL DEFAULT 0,
  last_cost     numeric,
  last_movement_at timestamptz,
  last_counted_at  timestamptz,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_item_location
  ON property.stock_item_location (stock_item_id, location_id);
CREATE INDEX IF NOT EXISTS idx_stock_item_location_loc ON property.stock_item_location (location_id);
/* The low-stock watch (F255) reads this, so it is indexed on the condition
   rather than scanning the whole store every time a dashboard is opened. */
CREATE INDEX IF NOT EXISTS idx_stock_item_location_low
  ON property.stock_item_location (stock_item_id) WHERE min_level IS NOT NULL;

/* ---------------------------------------------------------------------------
 * 6. THE MOVEMENT LEDGER. The only thing that is ever written.
 *
 * One row per event, signed: a receipt and a return are positive, an issue and a
 * write-off are negative, a transfer is TWO rows linked to each other. The value
 * is carried on the row as well as the quantity, because the unit cost at the
 * moment of the movement is what the general ledger was told, and recomputing it
 * later from today's average cost would quietly restate history.
 *
 * `reverses_movement_id` is how a posted movement is undone. There is no UPDATE
 * of a quantity anywhere in this module.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.stock_movement (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stock_item_id uuid NOT NULL REFERENCES property.stock_item(id) ON DELETE RESTRICT,
  location_id   uuid NOT NULL REFERENCES property.stock_location(id) ON DELETE RESTRICT,
  movement_date date NOT NULL DEFAULT current_date,
  kind          text NOT NULL,
  -- Signed, in the ITEM'S OWN unit. Zero is legal on a `revalue` only (F265).
  quantity      numeric NOT NULL,
  unit_cost     numeric NOT NULL DEFAULT 0,
  -- quantity × unit_cost, rounded once, stored so nothing recomputes it.
  value         numeric NOT NULL DEFAULT 0,
  /* WHERE IT WENT, for an issue: the job (which is the whole point), the account
     it debited, and who took it (F257). `taken_by` is text because the
     requirement asks for "employee name or number" and a storeman writing a name
     on a docket is not going to stop to pick from a list; `employee_id` is
     there as well for when they do. */
  job_id        uuid REFERENCES property.job(id) ON DELETE SET NULL,
  account_id    uuid REFERENCES property.gl_account(id),
  cost_centre_id uuid REFERENCES property.gl_cost_centre(id),
  taken_by      text,
  employee_id   uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  plant_id      uuid REFERENCES property.plant(id) ON DELETE SET NULL,
  -- What produced it, so a figure can always be traced to its cause.
  source        text NOT NULL DEFAULT 'manual',
  issue_id      uuid,
  receipt_id    uuid,
  stocktake_id  uuid,
  transfer_id   uuid,
  fuel_import_id uuid,
  ap_invoice_id uuid REFERENCES property.ap_invoice(id) ON DELETE SET NULL,
  po_line_id    uuid REFERENCES property.purchase_order_line(id) ON DELETE SET NULL,
  gl_journal_id uuid REFERENCES property.gl_journal(id) ON DELETE SET NULL,
  reverses_movement_id uuid REFERENCES property.stock_movement(id) ON DELETE SET NULL,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_movement_kind_chk CHECK (kind IN
    ('receipt','issue','return','adjustment','transfer_out','transfer_in','revalue','write_off')),
  CONSTRAINT stock_movement_source_chk CHECK (source IN
    ('manual','purchase','stores','stocktake','transfer','fuel_import','reversal')),
  /* A ZERO-QUANTITY MOVEMENT IS A REVALUATION AND NOTHING ELSE (F265). The
     requirement is about clearing rounding anomalies in the stock cost file, and
     a zero-quantity issue or receipt is a row that says nothing happened. */
  CONSTRAINT stock_movement_zero_chk CHECK (quantity <> 0 OR kind = 'revalue'),
  /* And the signs mean what they say, so a report can add the column up. */
  CONSTRAINT stock_movement_sign_chk CHECK (
    (kind IN ('receipt','return','transfer_in') AND quantity > 0)
    OR (kind IN ('issue','transfer_out','write_off') AND quantity < 0)
    OR (kind IN ('adjustment','revalue')))
);
CREATE INDEX IF NOT EXISTS idx_stock_movement_item ON property.stock_movement (stock_item_id, movement_date DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movement_loc ON property.stock_movement (location_id, movement_date DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movement_job ON property.stock_movement (job_id) WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stock_movement_journal ON property.stock_movement (gl_journal_id) WHERE gl_journal_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stock_movement_issue ON property.stock_movement (issue_id) WHERE issue_id IS NOT NULL;

/* ---------------------------------------------------------------------------
 * 7. THE ISSUE BATCH (F256, F257, F258, F259, N58, N59).
 *
 * The header is opened, the lines are written AS THEY ARE ENTERED, and posting
 * is a third act. That is the requirement read literally, and it is also the only
 * shape in which "the system must automatically save individual line items
 * progressively" can be true: anything that holds the batch in a browser loses it
 * to a timeout, which is the failure the requirement names.
 *
 * `held` is F259: stock is out of the store and the final invoice has not
 * arrived, so the issue is posted at the value known now and MARKED, and the
 * adjustment follows when the invoice is matched. A council that held the whole
 * issue back instead would have a works job showing no cost for work that is
 * finished.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.stock_issue (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issue_number  text UNIQUE NOT NULL,
  location_id   uuid NOT NULL REFERENCES property.stock_location(id),
  issue_date    date NOT NULL DEFAULT current_date,
  -- The default job and taker for every line, which is what makes a
  -- point-of-sale screen fast: a storeman issues eleven things to one job.
  job_id        uuid REFERENCES property.job(id) ON DELETE SET NULL,
  taken_by      text,
  employee_id   uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  plant_id      uuid REFERENCES property.plant(id) ON DELETE SET NULL,
  state         text NOT NULL DEFAULT 'open',
  line_count    int NOT NULL DEFAULT 0,
  total_value   numeric NOT NULL DEFAULT 0,
  gl_journal_id uuid REFERENCES property.gl_journal(id) ON DELETE SET NULL,
  posted_at     timestamptz,
  posted_by     uuid REFERENCES platform.app_user(id),
  -- F259: released before the invoice arrived, so the cost is provisional.
  is_held       boolean NOT NULL DEFAULT false,
  held_reason   text,
  note          text,
  created_by    uuid,
  updated_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_issue_state_chk CHECK (state IN ('open','posted','cancelled')),
  /* A POSTED BATCH NAMES ITS JOURNAL. The state and the journal are one fact. */
  CONSTRAINT stock_issue_posted_chk CHECK (state <> 'posted' OR gl_journal_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_stock_issue_state ON property.stock_issue (state, issue_date DESC);
/* One journal, one batch. A second posting of the same batch would be a second
   journal pointing at it, and this is what stops it at the database. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_issue_journal
  ON property.stock_issue (gl_journal_id) WHERE gl_journal_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS property.stock_issue_line (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issue_id      uuid NOT NULL REFERENCES property.stock_issue(id) ON DELETE CASCADE,
  line_no       int NOT NULL,
  stock_item_id uuid NOT NULL REFERENCES property.stock_item(id),
  /* Signed, so a RETURN is a negative line on an ordinary issue (F258) rather
     than a second kind of document. The requirement asks for the original issue
     price to be matched or entered, which is `unit_cost` below: left NULL it
     takes the item's current valuation, and a return quoting the original issue
     is given that issue's price. */
  quantity      numeric NOT NULL,
  unit_cost     numeric,
  -- What a return is a return OF, so the price can be matched automatically.
  returns_movement_id uuid REFERENCES property.stock_movement(id) ON DELETE SET NULL,
  job_id        uuid REFERENCES property.job(id) ON DELETE SET NULL,
  account_id    uuid REFERENCES property.gl_account(id),
  taken_by      text,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_issue_line_qty_chk CHECK (quantity <> 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_issue_line_no ON property.stock_issue_line (issue_id, line_no);
CREATE INDEX IF NOT EXISTS idx_stock_issue_line_item ON property.stock_issue_line (stock_item_id);

/* ---------------------------------------------------------------------------
 * 8. THE RECEIPT. Stock arriving, with or without a purchase order behind it.
 *
 * A receipt is what puts a value on the balance sheet, and it is what sets the
 * rolling average. Where it comes from a purchase order line, the line is named,
 * so the stock cost file (F264) can compare what was receipted with what was
 * eventually invoiced.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.stock_receipt (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_number text UNIQUE NOT NULL,
  location_id   uuid NOT NULL REFERENCES property.stock_location(id),
  receipt_date  date NOT NULL DEFAULT current_date,
  creditor_id   uuid REFERENCES property.ap_creditor(id) ON DELETE SET NULL,
  po_id         uuid REFERENCES property.purchase_order(id) ON DELETE SET NULL,
  docket_ref    text,
  state         text NOT NULL DEFAULT 'open',
  line_count    int NOT NULL DEFAULT 0,
  total_value   numeric NOT NULL DEFAULT 0,
  gl_journal_id uuid REFERENCES property.gl_journal(id) ON DELETE SET NULL,
  posted_at     timestamptz,
  posted_by     uuid REFERENCES platform.app_user(id),
  note          text,
  created_by    uuid,
  updated_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_receipt_state_chk CHECK (state IN ('open','posted','cancelled')),
  CONSTRAINT stock_receipt_posted_chk CHECK (state <> 'posted' OR gl_journal_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_receipt_journal
  ON property.stock_receipt (gl_journal_id) WHERE gl_journal_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS property.stock_receipt_line (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id    uuid NOT NULL REFERENCES property.stock_receipt(id) ON DELETE CASCADE,
  line_no       int NOT NULL,
  stock_item_id uuid NOT NULL REFERENCES property.stock_item(id),
  quantity      numeric NOT NULL,
  unit_cost     numeric NOT NULL,
  po_line_id    uuid REFERENCES property.purchase_order_line(id) ON DELETE SET NULL,
  /* What the invoice eventually said, for the stock cost file (F264). NULL means
     no invoice has been matched to this receipt line yet, which is a different
     thing from an invoice that agreed with it. */
  invoiced_unit_cost numeric,
  invoiced_at   timestamptz,
  ap_invoice_id uuid REFERENCES property.ap_invoice(id) ON DELETE SET NULL,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_receipt_line_qty_chk CHECK (quantity > 0),
  CONSTRAINT stock_receipt_line_cost_chk CHECK (unit_cost >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_receipt_line_no ON property.stock_receipt_line (receipt_id, line_no);
CREATE INDEX IF NOT EXISTS idx_stock_receipt_line_item ON property.stock_receipt_line (stock_item_id);
/* The stock cost file reads the lines where the two figures disagree, so the
   variance query does not scan every receipt a council has ever taken. */
CREATE INDEX IF NOT EXISTS idx_stock_receipt_line_variance
  ON property.stock_receipt_line (receipt_id) WHERE invoiced_unit_cost IS NOT NULL;

/* ---------------------------------------------------------------------------
 * 9. THE STOCKTAKE (F260, F261, F262).
 *
 * A sheet is GENERATED over the items a council chose to count, by location,
 * category or bin, with the on-hand figure captured at the moment the sheet was
 * made. That snapshot is what makes the variance mean anything: comparing a
 * count taken on Tuesday with the quantity on Thursday measures the issues in
 * between rather than the discrepancy.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.stocktake (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stocktake_number text UNIQUE NOT NULL,
  name          text,
  location_id   uuid REFERENCES property.stock_location(id),
  category_id   uuid REFERENCES property.stock_category(id),
  bin_filter    text,
  count_date    date NOT NULL DEFAULT current_date,
  state         text NOT NULL DEFAULT 'open',
  line_count    int NOT NULL DEFAULT 0,
  counted_lines int NOT NULL DEFAULT 0,
  variance_value numeric NOT NULL DEFAULT 0,
  gl_journal_id uuid REFERENCES property.gl_journal(id) ON DELETE SET NULL,
  posted_at     timestamptz,
  posted_by     uuid REFERENCES platform.app_user(id),
  note          text,
  created_by    uuid,
  updated_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stocktake_state_chk CHECK (state IN ('open','counted','posted','cancelled')),
  CONSTRAINT stocktake_posted_chk CHECK (state <> 'posted' OR gl_journal_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_stocktake_journal
  ON property.stocktake (gl_journal_id) WHERE gl_journal_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS property.stocktake_line (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stocktake_id  uuid NOT NULL REFERENCES property.stocktake(id) ON DELETE CASCADE,
  stock_item_id uuid NOT NULL REFERENCES property.stock_item(id),
  location_id   uuid NOT NULL REFERENCES property.stock_location(id),
  bin           text,
  -- What the system thought, captured when the sheet was generated.
  expected_quantity numeric NOT NULL DEFAULT 0,
  unit_cost     numeric NOT NULL DEFAULT 0,
  /* What was counted, and in WHICH UNIT (F262). Both are kept: the counter
     weighed 12.4 kg and the system turned that into 3,100 bolts, and a variance
     nobody can check against the sheet is a variance nobody will accept. */
  counted_quantity numeric,
  counted_in_unit_id uuid REFERENCES property.stock_unit(id),
  counted_raw   numeric,
  counted_by    text,
  counted_at    timestamptz,
  variance_quantity numeric,
  variance_value numeric,
  note          text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_stocktake_line
  ON property.stocktake_line (stocktake_id, stock_item_id, location_id);
CREATE INDEX IF NOT EXISTS idx_stocktake_line_take ON property.stocktake_line (stocktake_id);

/* ---------------------------------------------------------------------------
 * 10. THE TRANSFER (F268). Two movements, one document, no journal.
 *
 * Moving stock from the depot tank to a tanker trailer changes nothing on the
 * balance sheet: the same council owns the same diesel, valued the same way. So a
 * transfer posts NO journal, and saying that out loud matters, because the
 * obvious implementation posts one to itself and leaves a council reconciling a
 * pair of entries that cancel.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.stock_transfer (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_number text UNIQUE NOT NULL,
  from_location_id uuid NOT NULL REFERENCES property.stock_location(id),
  to_location_id   uuid NOT NULL REFERENCES property.stock_location(id),
  transfer_date date NOT NULL DEFAULT current_date,
  stock_item_id uuid NOT NULL REFERENCES property.stock_item(id),
  quantity      numeric NOT NULL,
  unit_cost     numeric NOT NULL DEFAULT 0,
  value         numeric NOT NULL DEFAULT 0,
  moved_by      text,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_transfer_qty_chk CHECK (quantity > 0),
  CONSTRAINT stock_transfer_places_chk CHECK (from_location_id <> to_location_id)
);
CREATE INDEX IF NOT EXISTS idx_stock_transfer_item ON property.stock_transfer (stock_item_id, transfer_date DESC);

/* ---------------------------------------------------------------------------
 * 11. THE FUEL IMPORT (F266, F267, F269).
 *
 * A batch, validated before anything is posted, with every row kept whatever
 * happens to it. The row's own state is the record of the decision: `matched`
 * resolved to a machine, `unmatched` did not, `mapped` was resolved by a person,
 * `excluded` was deliberately left out, `posted` became a movement.
 *
 * `plant_ref_map` is what makes the second import easier than the first: a
 * council's fuel system calls the grader "GRADER1" and the plant register calls
 * it P00001, and mapping it once should be enough.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.fuel_import (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_number text UNIQUE NOT NULL,
  source_system text,
  file_name     text,
  location_id   uuid NOT NULL REFERENCES property.stock_location(id),
  stock_item_id uuid NOT NULL REFERENCES property.stock_item(id),
  state         text NOT NULL DEFAULT 'validating',
  row_count     int NOT NULL DEFAULT 0,
  matched_count int NOT NULL DEFAULT 0,
  unmatched_count int NOT NULL DEFAULT 0,
  excluded_count int NOT NULL DEFAULT 0,
  posted_count  int NOT NULL DEFAULT 0,
  total_litres  numeric NOT NULL DEFAULT 0,
  total_value   numeric NOT NULL DEFAULT 0,
  gl_journal_id uuid REFERENCES property.gl_journal(id) ON DELETE SET NULL,
  posted_at     timestamptz,
  posted_by     uuid REFERENCES platform.app_user(id),
  note          text,
  created_by    uuid,
  updated_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fuel_import_state_chk CHECK (state IN ('validating','ready','posted','cancelled')),
  CONSTRAINT fuel_import_posted_chk CHECK (state <> 'posted' OR gl_journal_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fuel_import_journal
  ON property.fuel_import (gl_journal_id) WHERE gl_journal_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS property.fuel_import_row (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id     uuid NOT NULL REFERENCES property.fuel_import(id) ON DELETE CASCADE,
  row_no        int NOT NULL,
  -- Exactly what the file said, kept whatever is made of it.
  raw_plant_ref text,
  raw_date      text,
  raw_litres    text,
  raw_odometer  text,
  raw_docket    text,
  raw_line      text,
  -- And what it was resolved to.
  plant_id      uuid REFERENCES property.plant(id) ON DELETE SET NULL,
  issue_date    date,
  litres        numeric,
  odometer      numeric,
  state         text NOT NULL DEFAULT 'unmatched',
  refusal       text,
  movement_id   uuid REFERENCES property.stock_movement(id) ON DELETE SET NULL,
  plant_fuel_id uuid REFERENCES property.plant_fuel(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fuel_import_row_state_chk CHECK (state IN ('matched','unmatched','mapped','excluded','posted','failed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fuel_import_row_no ON property.fuel_import_row (import_id, row_no);
CREATE INDEX IF NOT EXISTS idx_fuel_import_row_state ON property.fuel_import_row (import_id, state);

CREATE TABLE IF NOT EXISTS property.plant_ref_map (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_system text,
  external_ref  text NOT NULL,
  plant_id      uuid NOT NULL REFERENCES property.plant(id) ON DELETE CASCADE,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_plant_ref_map
  ON property.plant_ref_map (COALESCE(lower(source_system), ''), lower(external_ref));

/* ---------------------------------------------------------------------------
 * 12. SETTINGS. The three accounts the module posts to, and the two numbers
 *     that decide what the dashboard warns about.
 * ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS property.stock_settings (
  id            int PRIMARY KEY DEFAULT 1,
  /* The asset account the store's value sits in. Everything in this module
     either puts value into it or takes value out of it, which is what makes the
     valuation reconcile to the ledger (F263). */
  inventory_account_id uuid REFERENCES property.gl_account(id),
  -- Where a stocktake variance and a write-off go (F261).
  write_off_account_id uuid REFERENCES property.gl_account(id),
  -- Where a receipt's value comes FROM when it is not reclassified off a bill.
  accrual_account_id   uuid REFERENCES property.gl_account(id),
  -- How many days a held issue may wait for its invoice before it is reported.
  held_issue_days int NOT NULL DEFAULT 30,
  -- A variance above this share of the line's value is reported separately on
  -- the stock cost file rather than buried in the list.
  variance_warn_percent numeric NOT NULL DEFAULT 5,
  updated_by    uuid REFERENCES platform.app_user(id),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_settings_singleton_chk CHECK (id = 1),
  CONSTRAINT stock_settings_variance_chk CHECK (variance_warn_percent >= 0)
);
INSERT INTO property.stock_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

/* --- 13. The movement document links, added once the documents exist -------- */
ALTER TABLE property.stock_movement
  DROP CONSTRAINT IF EXISTS stock_movement_issue_fk,
  DROP CONSTRAINT IF EXISTS stock_movement_receipt_fk,
  DROP CONSTRAINT IF EXISTS stock_movement_stocktake_fk,
  DROP CONSTRAINT IF EXISTS stock_movement_transfer_fk,
  DROP CONSTRAINT IF EXISTS stock_movement_fuel_import_fk;
ALTER TABLE property.stock_movement
  ADD CONSTRAINT stock_movement_issue_fk FOREIGN KEY (issue_id)
      REFERENCES property.stock_issue(id) ON DELETE SET NULL,
  ADD CONSTRAINT stock_movement_receipt_fk FOREIGN KEY (receipt_id)
      REFERENCES property.stock_receipt(id) ON DELETE SET NULL,
  ADD CONSTRAINT stock_movement_stocktake_fk FOREIGN KEY (stocktake_id)
      REFERENCES property.stocktake(id) ON DELETE SET NULL,
  ADD CONSTRAINT stock_movement_transfer_fk FOREIGN KEY (transfer_id)
      REFERENCES property.stock_transfer(id) ON DELETE SET NULL,
  ADD CONSTRAINT stock_movement_fuel_import_fk FOREIGN KEY (fuel_import_id)
      REFERENCES property.fuel_import(id) ON DELETE SET NULL;

/* --- 14. A stores issue can be coded to a stock item on a purchase order ----
 * So that a purchase order for stock says which stock item each line is, and a
 * receipt against it can be matched without anybody retyping the description.
 */
ALTER TABLE property.purchase_order_line
  ADD COLUMN IF NOT EXISTS stock_item_id uuid REFERENCES property.stock_item(id) ON DELETE SET NULL;
ALTER TABLE property.purchase_requisition_line
  ADD COLUMN IF NOT EXISTS stock_item_id uuid REFERENCES property.stock_item(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_po_line_stock_item
  ON property.purchase_order_line (stock_item_id) WHERE stock_item_id IS NOT NULL;

/* ---------------------------------------------------------------------------
 * 15. TIMESTAMPS AND THE AUDIT TRAIL (N61).
 *
 * The requirement asks for a FIXED audit trail of every manual adjustment, every
 * zero-value clearance, every negative issue and every parameter change such as
 * an item's minimum level. All four are here, and so is everything else.
 *
 * `stock_movement` and `fuel_import_row` are the two deliberate omissions from
 * the TIMESTAMP loop, and only from that one: a movement is one row per event
 * that already happened and is never updated, and an import row's own state
 * column is its history. Both are still AUDITED, because the audit trail is
 * exactly what N61 is about.
 * ------------------------------------------------------------------------- */
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_unit','stock_unit_conversion','stock_category','stock_location',
                           'stock_item','stock_item_location','stock_issue','stock_issue_line',
                           'stock_receipt','stock_receipt_line','stocktake','stocktake_line',
                           'stock_transfer','fuel_import','plant_ref_map','stock_settings']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_' || t || '_ts') THEN
      EXECUTE format(
        'CREATE TRIGGER trg_%s_ts BEFORE INSERT OR UPDATE ON property.%I '
        || 'FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t, t);
    END IF;
  END LOOP;
END $$;

DROP TRIGGER IF EXISTS trg_audit_stock_unit ON property.stock_unit;
CREATE TRIGGER trg_audit_stock_unit AFTER INSERT OR UPDATE OR DELETE ON property.stock_unit
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_stock_unit_conversion ON property.stock_unit_conversion;
CREATE TRIGGER trg_audit_stock_unit_conversion AFTER INSERT OR UPDATE OR DELETE ON property.stock_unit_conversion
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_stock_category ON property.stock_category;
CREATE TRIGGER trg_audit_stock_category AFTER INSERT OR UPDATE OR DELETE ON property.stock_category
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_stock_location ON property.stock_location;
CREATE TRIGGER trg_audit_stock_location AFTER INSERT OR UPDATE OR DELETE ON property.stock_location
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_stock_item ON property.stock_item;
CREATE TRIGGER trg_audit_stock_item AFTER INSERT OR UPDATE OR DELETE ON property.stock_item
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_stock_item_location ON property.stock_item_location;
CREATE TRIGGER trg_audit_stock_item_location AFTER INSERT OR UPDATE OR DELETE ON property.stock_item_location
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_stock_movement ON property.stock_movement;
CREATE TRIGGER trg_audit_stock_movement AFTER INSERT OR UPDATE OR DELETE ON property.stock_movement
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_stock_issue ON property.stock_issue;
CREATE TRIGGER trg_audit_stock_issue AFTER INSERT OR UPDATE OR DELETE ON property.stock_issue
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_stock_issue_line ON property.stock_issue_line;
CREATE TRIGGER trg_audit_stock_issue_line AFTER INSERT OR UPDATE OR DELETE ON property.stock_issue_line
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_stock_receipt ON property.stock_receipt;
CREATE TRIGGER trg_audit_stock_receipt AFTER INSERT OR UPDATE OR DELETE ON property.stock_receipt
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_stock_receipt_line ON property.stock_receipt_line;
CREATE TRIGGER trg_audit_stock_receipt_line AFTER INSERT OR UPDATE OR DELETE ON property.stock_receipt_line
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_stocktake ON property.stocktake;
CREATE TRIGGER trg_audit_stocktake AFTER INSERT OR UPDATE OR DELETE ON property.stocktake
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_stocktake_line ON property.stocktake_line;
CREATE TRIGGER trg_audit_stocktake_line AFTER INSERT OR UPDATE OR DELETE ON property.stocktake_line
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_stock_transfer ON property.stock_transfer;
CREATE TRIGGER trg_audit_stock_transfer AFTER INSERT OR UPDATE OR DELETE ON property.stock_transfer
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_fuel_import ON property.fuel_import;
CREATE TRIGGER trg_audit_fuel_import AFTER INSERT OR UPDATE OR DELETE ON property.fuel_import
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_fuel_import_row ON property.fuel_import_row;
CREATE TRIGGER trg_audit_fuel_import_row AFTER INSERT OR UPDATE OR DELETE ON property.fuel_import_row
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_plant_ref_map ON property.plant_ref_map;
CREATE TRIGGER trg_audit_plant_ref_map AFTER INSERT OR UPDATE OR DELETE ON property.plant_ref_map
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_stock_settings ON property.stock_settings;
CREATE TRIGGER trg_audit_stock_settings AFTER INSERT OR UPDATE OR DELETE ON property.stock_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();
