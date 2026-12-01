-- =============================================================================
-- 0486: Animals and other services (build 21d). Each item sits in the module
-- that already owns its subject.
--
--   animal_request          (Animals) a change of owner, a change of address,
--                           and a microchip to record or verify, from the
--                           owner in the resident app; a change of owner is
--                           accepted in the app by the new owner
--   waste_assisted_service  (Waste) an assisted (carry-out) bin service for a
--                           household that cannot take its bins to the kerb,
--                           approved for a period and reviewed
--   MOBILITY_BAY            (Permits & Approvals) a mobility parking bay
--                           outside a home, as an approval type, loaded
--                           switched off with no fee
--
-- An annual permit (a cat not desexed, a dangerous or restricted dog) is
-- renewed by the owner in the app through the Animals module's own renewal,
-- and paid through the existing animal payment; no table is needed for that.
-- The preschool waitlist is a venue program with a waitlist, which already
-- exists. The settings below are the council's to set and confirm.
-- =============================================================================

INSERT INTO property.info_rule (code, label) VALUES
  ('animal_permit_renew_days', 'Days before an annual animal permit expires that the owner can renew it in the app'),
  ('assisted_bin_review_months', 'Months an assisted bin service runs before it is reviewed')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.animal_request (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number      text NOT NULL UNIQUE,
  animal_id           uuid NOT NULL REFERENCES property.animal(id) ON DELETE CASCADE,
  customer_id         uuid REFERENCES property.customer(id),
  kind                text NOT NULL,
  new_owner_email     text,
  new_owner_customer_id uuid REFERENCES property.customer(id),
  new_property_id     uuid REFERENCES property.property(id),
  new_address         text,
  microchip_number    text,
  microchip_implanter text,
  microchip_implanted_on date,
  note                text,
  status              text NOT NULL DEFAULT 'lodged',
  decision_note       text,
  done_by             uuid,
  done_at             timestamptz,
  lodged_in_app       boolean NOT NULL DEFAULT false,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT animal_request_kind_chk CHECK (kind IN ('change_owner','change_address','microchip')),
  CONSTRAINT animal_request_status_chk CHECK (status IN ('lodged','awaiting_new_owner','completed','declined','withdrawn')),
  CONSTRAINT animal_request_owner_chk CHECK (kind <> 'change_owner' OR coalesce(trim(new_owner_email), '') <> '' OR new_owner_customer_id IS NOT NULL),
  CONSTRAINT animal_request_address_chk CHECK (kind <> 'change_address' OR new_property_id IS NOT NULL OR coalesce(trim(new_address), '') <> ''),
  CONSTRAINT animal_request_chip_chk CHECK (kind <> 'microchip' OR coalesce(trim(microchip_number), '') <> ''),
  CONSTRAINT animal_request_declined_chk CHECK (status <> 'declined' OR coalesce(trim(decision_note), '') <> '')
);
CREATE INDEX IF NOT EXISTS ix_animal_request_animal ON property.animal_request (animal_id);
CREATE INDEX IF NOT EXISTS ix_animal_request_customer ON property.animal_request (customer_id);
CREATE INDEX IF NOT EXISTS ix_animal_request_new_owner ON property.animal_request (new_owner_customer_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_animal_request_open ON property.animal_request (animal_id, kind) WHERE status IN ('lodged','awaiting_new_owner');

CREATE TABLE IF NOT EXISTS property.waste_assisted_service (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number   text NOT NULL UNIQUE,
  property_id      uuid NOT NULL REFERENCES property.property(id),
  customer_id      uuid REFERENCES property.customer(id),
  applicant_name   text NOT NULL,
  reason           text NOT NULL,
  no_one_else      boolean NOT NULL DEFAULT false,
  bin_location     text,
  status           text NOT NULL DEFAULT 'lodged',
  starts_on        date,
  review_on        date,
  decision_note    text,
  decided_by       uuid,
  lodged_in_app    boolean NOT NULL DEFAULT false,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT waste_assisted_status_chk CHECK (status IN ('lodged','approved','declined','ended','withdrawn')),
  CONSTRAINT waste_assisted_declined_chk CHECK (status NOT IN ('declined','ended') OR coalesce(trim(decision_note), '') <> ''),
  CONSTRAINT waste_assisted_approved_chk CHECK (status <> 'approved' OR (starts_on IS NOT NULL AND review_on IS NOT NULL AND review_on > starts_on))
);
CREATE INDEX IF NOT EXISTS ix_waste_assisted_property ON property.waste_assisted_service (property_id);
CREATE INDEX IF NOT EXISTS ix_waste_assisted_customer ON property.waste_assisted_service (customer_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_waste_assisted_open ON property.waste_assisted_service (property_id) WHERE status IN ('lodged','approved');

-- ---- A mobility parking bay outside a home (Permits & Approvals) -------------------
INSERT INTO property.permit_type (code, name, category, description, default_fee, term_months, requires_inspection, requires_property, statutory_reference, is_active, sort_order,
                                  asks_location, description_label, description_hint, details_heading)
VALUES ('MOBILITY_BAY', 'Mobility parking bay outside a home', 'parking',
        'A marked mobility parking space on the street outside the home of a person who holds a mobility parking permit and has no off-street parking. The council considers it, usually with advice from its local traffic committee.',
        0, 0, true, true, 'Road Transport Act 2013; the council''s mobility parking policy', false, 300,
        false, 'Why the bay is needed', 'For example, the distance the person can walk and why parking further away is not possible', 'About the person and the parking')
ON CONFLICT (code) DO NOTHING;
DO $$ DECLARE t uuid; BEGIN
  SELECT id INTO t FROM property.permit_type WHERE code='MOBILITY_BAY';
  IF t IS NOT NULL AND NOT EXISTS (SELECT 1 FROM property.permit_type_field WHERE permit_type_id=t) THEN
    INSERT INTO property.permit_type_field (permit_type_id, code, label, field_type, options, required, help_text, sort_order, show_public) VALUES
      (t, 'mobility_permit_number', 'Mobility parking permit number', 'text', '[]'::jsonb, true, 'The permit held by the person the bay is for.', 10, true),
      (t, 'permit_expiry', 'Mobility permit expiry date', 'date', '[]'::jsonb, true, NULL, 20, true),
      (t, 'off_street', 'Is there a driveway, garage or other off-street parking at the home?', 'select', '["No","Yes, but it cannot be used"]'::jsonb, true, NULL, 30, true),
      (t, 'vehicle_registration', 'Registration of the vehicle used', 'text', '[]'::jsonb, true, NULL, 40, true),
      (t, 'driver_or_passenger', 'Is the permit holder the driver or a passenger?', 'select', '["Driver","Passenger"]'::jsonb, true, NULL, 50, true);
  END IF;
END $$;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['animal_request','waste_assisted_service'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('ANIMAL_REQUEST', 'Animal change request number', 'AQ', 1, 6),
  ('ASSISTED_BIN', 'Assisted bin service number', 'AB', 1, 6)
ON CONFLICT (code) DO NOTHING;
