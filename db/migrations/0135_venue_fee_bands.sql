-- Band the Fee Categories by Business Hours vs After Hours, and let each category
-- carry its own application + insurance fees (overriding the venue's). This mirrors
-- iConcierge's "Venue Hire Fee - Business Hours" / "Supervision Fee - Business Hours"
-- itemised breakdown.

ALTER TABLE property.venue_fee_category
  ADD COLUMN IF NOT EXISTS after_hours_rate             numeric(12,2) NOT NULL DEFAULT 0,  -- 0 = no after-hours rate (single band)
  ADD COLUMN IF NOT EXISTS after_hours_supervision_rate numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS application_fee              numeric(12,2) NOT NULL DEFAULT 0,  -- 0 = inherit the venue's application fee
  ADD COLUMN IF NOT EXISTS insurance_fee                numeric(12,2) NOT NULL DEFAULT 0;  -- 0 = inherit the venue's insurance fee

-- Council-wide "business hours" window used to band hire + supervision (local time,
-- weekdays Mon–Fri). Outside this window (and on weekends) counts as after-hours.
ALTER TABLE property.venue_settings
  ADD COLUMN IF NOT EXISTS business_start_hour int NOT NULL DEFAULT 8,
  ADD COLUMN IF NOT EXISTS business_end_hour   int NOT NULL DEFAULT 18;

-- Give the seeded categories after-hours rates + their own application/insurance
-- fees so the banded breakdown shows out of the box.
UPDATE property.venue_fee_category
   SET after_hours_rate = 75.60, after_hours_supervision_rate = 29.90, application_fee = 70.35, insurance_fee = 51.45
 WHERE code = 'CASUAL_VENUE';
UPDATE property.venue_fee_category
   SET after_hours_rate = 126.00, after_hours_supervision_rate = 45.00, application_fee = 90.00, insurance_fee = 51.45
 WHERE code = 'COMMERCIAL_VENUE';
