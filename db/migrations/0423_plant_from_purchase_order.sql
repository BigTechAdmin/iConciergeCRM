/* =============================================================================
 * 0423 A MACHINE STARTED FROM ITS PURCHASE ORDER (WP10.18)
 *
 * A new machine was keyed into the plant register by hand from the purchase
 * order that bought it. A purchase order line can now start the plant record:
 * a machine being commissioned, with the description, the registration, the
 * cost, the order date as its acquisition date and the line's cost centre, and
 * the line points at it so the bill is costed to it. The asset register keeps
 * the capital value; the acquisition figures here say where to capitalise from.
 * ========================================================================== */
ALTER TABLE property.plant ADD COLUMN IF NOT EXISTS purchase_order_line_id uuid REFERENCES property.purchase_order_line(id) ON DELETE SET NULL;
ALTER TABLE property.plant ADD COLUMN IF NOT EXISTS acquisition_cost numeric(14,2);
ALTER TABLE property.plant ADD COLUMN IF NOT EXISTS acquisition_date date;
CREATE UNIQUE INDEX IF NOT EXISTS uq_plant_po_line ON property.plant (purchase_order_line_id) WHERE purchase_order_line_id IS NOT NULL;
