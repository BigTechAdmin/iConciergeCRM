-- =============================================================================
-- 0306  THE OPENING BALANCE IS A KIND OF MOVEMENT, AND IT HAS TO BE ABLE TO SAY SO
-- =============================================================================
-- Migration 0303 built stock on hand as a LEDGER: `stock_item_location.on_hand`
-- and `value_on_hand` are a cache of `stock_movement`, and the Valuation screen
-- reconciles the two against the general ledger control account. Everything in
-- the module depends on the cache being rebuildable from the movements.
--
-- Which means the opening stock a council brings across at cutover cannot be
-- written onto the cache. It has to arrive as a movement, or the store's figures
-- are right on the day of go-live and unexplainable for ever after: the cache
-- would not rebuild from its own ledger, the Valuation screen would report a
-- drift equal to the entire opening stock, and nobody could tell that from a
-- real fault.
--
-- The eight kinds 0303 shipped were the eight things that happen to stock in
-- the ordinary running of a store. None of them is what happened here. The
-- closest was `adjustment`, and using it would have been a quiet lie with a
-- long tail: an adjustment dated go-live is indistinguishable on the movement
-- history from a stocktake adjustment somebody made in year three. A storeman
-- asking "why is there 140 tonnes of road base against this job code" is owed
-- "Opening balance at go-live", not "Stocktake adjustment".
--
-- So `opening` is a kind of its own. It behaves like a receipt for every
-- purpose the module already has — it is positive, it carries a value, the
-- cache sums it like any other row — and it is nameable on screen, which is the
-- whole point.
--
-- A NOTE ON THE SIGN. `opening` is deliberately NOT given the free sign that
-- `adjustment` has. A negative opening balance is a store that owes stock it
-- never had, and the migration loader refuses one in words; allowing it here
-- would mean the refusal was the only thing standing between a transposed
-- column and a negative valuation.
-- =============================================================================

ALTER TABLE property.stock_movement DROP CONSTRAINT IF EXISTS stock_movement_kind_chk;
ALTER TABLE property.stock_movement
  ADD CONSTRAINT stock_movement_kind_chk
  CHECK (kind IN ('opening', 'receipt', 'issue', 'return', 'adjustment',
                  'transfer_out', 'transfer_in', 'revalue', 'write_off'));

ALTER TABLE property.stock_movement DROP CONSTRAINT IF EXISTS stock_movement_sign_chk;
ALTER TABLE property.stock_movement
  ADD CONSTRAINT stock_movement_sign_chk
  CHECK (
    (kind IN ('opening', 'receipt', 'return', 'transfer_in') AND quantity > 0)
    OR (kind IN ('issue', 'transfer_out', 'write_off') AND quantity < 0)
    OR (kind IN ('adjustment', 'revalue'))
  );

-- And the source. A council's opening stock comes off a count, so `stocktake`
-- was already the honest answer and no new source is needed; `migration` is
-- added because the count is not always what it came from — a council moving
-- from a system that held a perpetual balance has no stocktake behind the
-- figure, and saying `stocktake` would invent one.
ALTER TABLE property.stock_movement DROP CONSTRAINT IF EXISTS stock_movement_source_chk;
ALTER TABLE property.stock_movement
  ADD CONSTRAINT stock_movement_source_chk
  CHECK (source IN ('manual', 'purchase', 'stores', 'stocktake', 'transfer',
                    'fuel_import', 'reversal', 'migration'));

-- The one index the opening movements are read through: `findExisting` on the
-- migration loader matches an item and a location to the opening movement
-- already there, so a re-run corrects the figure instead of adding to it.
CREATE INDEX IF NOT EXISTS idx_stock_movement_opening
  ON property.stock_movement (stock_item_id, location_id)
  WHERE kind = 'opening';
