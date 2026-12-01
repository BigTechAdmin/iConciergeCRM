-- =============================================================================
-- 0119_venue_payments.sql
--   1. Drop the legacy 'event_type' venue custom field. Event type is now a
--      first-class, module-managed lookup on the booking itself (venue_event_type
--      + venue_booking.event_type), so the old per-venue custom field asked for
--      the same thing twice. Preserve any captured values by copying them onto
--      the booking's event_type before removing the field.
--   2. Link a payment transaction to the AR invoice it settles, so a staff-taken
--      venue-hire payment ties the receipt register back to Accounts Receivable.
-- =============================================================================

-- 1a. Carry any already-captured "Type of event" answers onto the booking.
UPDATE property.venue_booking b
   SET event_type = (b.intake_data ->> 'event_type')
 WHERE (b.event_type IS NULL OR b.event_type = '')
   AND b.intake_data ? 'event_type'
   AND COALESCE(b.intake_data ->> 'event_type', '') <> '';

-- 1b. Strip the redundant key out of stored intake data and drop the field def.
UPDATE property.venue_booking
   SET intake_data = intake_data - 'event_type'
 WHERE intake_data ? 'event_type';

DELETE FROM property.venue_field WHERE field_key = 'event_type';

-- 2. AR invoice link on the payments register.
ALTER TABLE property.payment_transaction
  ADD COLUMN IF NOT EXISTS ar_invoice_id uuid REFERENCES property.ar_invoice(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_payment_ar_invoice ON property.payment_transaction (ar_invoice_id);
