/* =============================================================================
 * 0425 SEVERAL SPACES IN ONE BOOKING (BR-21)
 *
 * The main hall and the foyer for a wedding, or three fields for a carnival on
 * different days, were three bookings with three references, three invoices
 * and three payments. A hire can now be made as one booking of several spaces:
 * each space keeps its own times, its own clash check and its own conditions,
 * and the whole is one reference, one invoice and one payment. Cancelling one
 * space credits that space's share off the one invoice.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.venue_booking_cart (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_number   text UNIQUE NOT NULL,
  customer_id   uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  event_name    text,
  status        text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','cancelled')),
  invoice_id    uuid REFERENCES property.ar_invoice(id) ON DELETE SET NULL,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  approved_at   timestamptz
);
ALTER TABLE property.venue_booking ADD COLUMN IF NOT EXISTS cart_id uuid REFERENCES property.venue_booking_cart(id) ON DELETE SET NULL;
ALTER TABLE property.venue_booking ADD COLUMN IF NOT EXISTS cart_share numeric(12,2);
CREATE INDEX IF NOT EXISTS idx_venue_booking_cart ON property.venue_booking (cart_id) WHERE cart_id IS NOT NULL;
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES ('VENUE_CART_NUMBER', 'Venue multi-space booking number', 'VC', 1, 5) ON CONFLICT (code) DO NOTHING;
DROP TRIGGER IF EXISTS trg_audit_venue_booking_cart ON property.venue_booking_cart;
CREATE TRIGGER trg_audit_venue_booking_cart AFTER INSERT OR UPDATE OR DELETE ON property.venue_booking_cart FOR EACH ROW EXECUTE FUNCTION audit.log_change();
