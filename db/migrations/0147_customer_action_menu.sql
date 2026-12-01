-- =============================================================================
-- 0147_customer_action_menu.sql — customer action-menu parity + improvements.
--
-- Brings the staff Customer action menu to parity with (and beyond) the legacy
-- product: flag a customer as a Councillor / Mayor, set up a direct debit against
-- the customer (bank details stored MASKED — never the full account number),
-- and configure the SMS sender. Also refreshes the customer grid's row-action
-- menu so Send SMS, Direct Debit, Hardship, Generate Password and Councillors are
-- all live rather than "coming soon". Council-agnostic and idempotent.
-- =============================================================================

-- --- Councillor / Mayor flags on the customer --------------------------------
ALTER TABLE property.customer
  ADD COLUMN IF NOT EXISTS is_councillor boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_mayor      boolean NOT NULL DEFAULT false;

-- --- Direct debit set up against a customer ----------------------------------
-- Only the LAST 3 digits of the account number are retained (account_masked);
-- the full number is never stored, mirroring the card-handling rule.
CREATE TABLE IF NOT EXISTS property.customer_direct_debit (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id     uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  property_id     uuid REFERENCES property.property(id) ON DELETE SET NULL,
  bank_name       text,
  account_holder  text,
  bsb             text,                       -- BSB is not secret; kept as entered
  account_masked  text,                       -- e.g. '••• 456'
  frequency       text NOT NULL DEFAULT 'monthly',  -- weekly | fortnightly | monthly | quarterly | annual
  amount          numeric(12,2),              -- null = full balance / instalment amount
  status          text NOT NULL DEFAULT 'active',   -- active | cancelled
  created_by      uuid,
  updated_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_dd_freq_chk CHECK (frequency IN ('weekly','fortnightly','monthly','quarterly','annual')),
  CONSTRAINT customer_dd_status_chk CHECK (status IN ('active','cancelled'))
);
CREATE INDEX IF NOT EXISTS idx_customer_dd_customer ON property.customer_direct_debit (customer_id);

-- --- Messaging (SMS) settings — single row per council ------------------------
CREATE TABLE IF NOT EXISTS property.messaging_settings (
  id            int PRIMARY KEY DEFAULT 1,
  sms_sender_id text NOT NULL DEFAULT 'Council',
  gateway_mode  text NOT NULL DEFAULT 'simulator',   -- simulator | live
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT messaging_settings_singleton CHECK (id = 1),
  CONSTRAINT messaging_settings_mode_chk CHECK (gateway_mode IN ('simulator','live'))
);
INSERT INTO property.messaging_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- --- Timestamps + audit ------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_customer_dd_ts') THEN
    CREATE TRIGGER trg_customer_dd_ts BEFORE INSERT OR UPDATE ON property.customer_direct_debit FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_audit_customer_dd') THEN
    CREATE TRIGGER trg_audit_customer_dd AFTER INSERT OR UPDATE OR DELETE ON property.customer_direct_debit FOR EACH ROW EXECUTE FUNCTION audit.log_change();
  END IF;
END $$;

-- --- Refresh the customer grid row-action menu -------------------------------
-- Applies to existing databases too (the seed uses ON CONFLICT DO NOTHING, so a
-- straight UPDATE is how we roll the menu forward).
UPDATE meta.grid_view SET row_actions = '[
    {"code":"view",                  "label":"360° View",                      "icon":"eye"},
    {"code":"edit",                  "label":"Edit",                           "icon":"pencil"},
    {"code":"delete",                "label":"Delete",                         "icon":"trash"},
    {"code":"properties",            "label":"Show Property Information",       "icon":"home"},
    {"code":"merge",                 "label":"Merge duplicate…",               "icon":"users"},
    {"code":"ai_service_request",    "label":"AI Service Request",             "icon":"sparkle"},
    {"code":"create_service_request","label":"Create Service Request",         "icon":"plus"},
    {"code":"show_service_requests", "label":"Show Service Requests",          "icon":"bell"},
    {"code":"create_venue_booking",  "label":"Create a Venue Booking",         "icon":"home"},
    {"code":"show_venue_bookings",   "label":"Show Venue Bookings",            "icon":"search"},
    {"code":"book_waste",            "label":"Book a Waste Collection",        "icon":"truck"},
    {"code":"show_waste_bookings",   "label":"Show Waste Collection Bookings", "icon":"search"},
    {"code":"direct_debit",          "label":"Direct Debit",                   "icon":"dollar"},
    {"code":"hardship",              "label":"Hardship Application",           "icon":"dollar"},
    {"code":"show_payments",         "label":"Show Customer Payments",         "icon":"dollar"},
    {"code":"send_sms",              "label":"Send SMS",                       "icon":"mail"},
    {"code":"show_communications",   "label":"Show Customer Communications",   "icon":"mail"},
    {"code":"generate_password",     "label":"Generate Password",              "icon":"key"},
    {"code":"councillors",           "label":"Councillors",                    "icon":"users"}
  ]'::jsonb
 WHERE code='ALL_CUSTOMERS';
