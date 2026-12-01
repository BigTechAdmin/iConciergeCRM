-- =============================================================================
-- 0063_customer_contacts.sql  —  Related contacts on a customer.
--
-- A customer often has other people the council needs to deal with: a managing
-- agent, a power-of-attorney, a solicitor, a company contact person, or simply a
-- secondary contact. These hang off the customer without being customers in their
-- own right.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.customer_contact (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   uuid NOT NULL REFERENCES property.customer(id) ON DELETE CASCADE,
  kind          text NOT NULL DEFAULT 'additional',   -- agent | power_of_attorney | solicitor | company_contact | next_of_kin | additional
  name          text NOT NULL,
  relationship  text,
  phone         text,
  email         text,
  notes         text,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_customer_contact_customer ON property.customer_contact (customer_id);
CREATE TRIGGER trg_customercontact_ts BEFORE INSERT OR UPDATE ON property.customer_contact FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
