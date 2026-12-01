-- Wire Fee Categories into the adopted Fees & Charges schedule. Each rate on a
-- fee category can be driven from a fee item (its amount comes from the adopted
-- fee schedule for the current financial year, GST handled centrally) instead of
-- the manual rate. A NULL link means "use the manual rate on the category".

ALTER TABLE property.venue_fee_category
  ADD COLUMN IF NOT EXISTS hire_fee_id                     uuid REFERENCES property.fee(id),
  ADD COLUMN IF NOT EXISTS after_hours_fee_id              uuid REFERENCES property.fee(id),
  ADD COLUMN IF NOT EXISTS supervision_fee_id              uuid REFERENCES property.fee(id),
  ADD COLUMN IF NOT EXISTS after_hours_supervision_fee_id  uuid REFERENCES property.fee(id),
  ADD COLUMN IF NOT EXISTS application_fee_id              uuid REFERENCES property.fee(id),
  ADD COLUMN IF NOT EXISTS insurance_fee_id                uuid REFERENCES property.fee(id);
