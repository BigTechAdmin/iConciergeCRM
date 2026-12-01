-- Credit-card surcharge (percentage) applied to venue-booking card payments,
-- matching iConcierge's "0.7% credit card surcharge applies to all transactions
-- made by a credit card". Council-configurable under Venue Bookings → Settings.
ALTER TABLE property.venue_settings
  ADD COLUMN IF NOT EXISTS card_surcharge_pct numeric(5,3) NOT NULL DEFAULT 0.7;
