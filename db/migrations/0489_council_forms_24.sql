-- =============================================================================
-- 0489: The rest of a council's published forms (build 24), each in the module
-- that already owns its subject. No new module.
--
--   personal_info_request   (Privacy & Erasure) a person asks what the council
--                           holds about them, asks for it to be corrected, asks
--                           whether the council holds information about them,
--                           or asks for their name and address to be withheld
--                           from the council's public registers
--   fire_safety_time_request (Pool & Fire Safety) an owner asks for more time
--                           to lodge an annual fire safety statement, or for a
--                           penalty notice to be stayed while the work is done
--   permit_inspection        (Permits & Approvals) the holder of an approval
--                           asks for the final inspection in the app; a pass
--                           issues a certificate of compliance
--   rate_dispute             (Rates) a resident applies to change the rating
--                           category of their land; an approval changes it
--   rate_rebate_application  (Rates) a resident applies for one of the
--                           voluntary rebates the council offers in the app (a
--                           seniors health card rebate, a community
--                           organisation subsidy, or its own)
--   waste_bin_request        (Waste) a household asks for an extra bin, a
--                           larger or smaller bin, or to give an extra bin back
--   nature_strip_assistance  (Job Costing) a household that cannot keep its
--                           nature strip mown asks the council to do it for the
--                           year; an approval puts the property on a recurring
--                           mowing run
--   New approval types, loaded switched off with no fee: standing plant,
--   driveway line marking, parklet, shipping container on a road, out of hours
--   work, and private works in the road reserve.
--   A home-based food business as a kind of food premises.
--   A heritage adviser, switched off, for appointments.
--
-- Fees, periods and charges are the council's to set and confirm before use.
-- =============================================================================

INSERT INTO property.info_rule (code, label) VALUES
  ('pi_request_days', 'Days the council aims to answer a personal information request in'),
  ('fire_extension_max_days', 'Longest extension of time, in days, an officer can grant for an annual fire safety statement'),
  ('rating_category_days', 'Days the council aims to decide a rating category application in'),
  ('waste_extra_bin_annual', 'Annual charge for each additional bin'),
  ('waste_bin_delivery_fee', 'Fee to deliver or swap a bin'),
  ('nature_strip_interval_days', 'Days between nature strip mows for an approved household')
ON CONFLICT (code) DO NOTHING;

-- ---- Personal information requests (Privacy & Erasure) ----------------------------
CREATE TABLE IF NOT EXISTS property.personal_info_request (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number   text NOT NULL UNIQUE,
  customer_id      uuid REFERENCES property.customer(id),
  applicant_name   text NOT NULL,
  kind             text NOT NULL,
  detail           text NOT NULL,
  wanted_change    text,
  registers        text,
  status           text NOT NULL DEFAULT 'lodged',
  due_on           date,
  response         text,
  decision_note    text,
  lodged_in_app    boolean NOT NULL DEFAULT false,
  decided_by       uuid,
  decided_at       timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT personal_info_kind_chk CHECK (kind IN ('access','alteration','holds','suppression')),
  CONSTRAINT personal_info_status_chk CHECK (status IN ('lodged','in_progress','completed','declined','withdrawn')),
  CONSTRAINT personal_info_alter_chk CHECK (kind <> 'alteration' OR coalesce(trim(wanted_change), '') <> ''),
  CONSTRAINT personal_info_decline_chk CHECK (status <> 'declined' OR coalesce(trim(decision_note), '') <> '')
);
CREATE INDEX IF NOT EXISTS ix_personal_info_customer ON property.personal_info_request (customer_id);
ALTER TABLE property.customer ADD COLUMN IF NOT EXISTS register_suppressed boolean NOT NULL DEFAULT false;
ALTER TABLE property.customer ADD COLUMN IF NOT EXISTS register_suppressed_at timestamptz;
ALTER TABLE property.customer ADD COLUMN IF NOT EXISTS register_suppressed_note text;

-- ---- More time for a fire safety statement, or a stay (Pool & Fire Safety) ---------
CREATE TABLE IF NOT EXISTS property.fire_safety_time_request (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number   text NOT NULL UNIQUE,
  building_id      uuid NOT NULL REFERENCES property.fire_safety_building(id) ON DELETE CASCADE,
  customer_id      uuid REFERENCES property.customer(id),
  kind             text NOT NULL,
  infringement_id  uuid REFERENCES property.infringement(id),
  reason           text NOT NULL,
  works            text,
  until_date       date NOT NULL,
  granted_until    date,
  status           text NOT NULL DEFAULT 'lodged',
  decision_note    text,
  lodged_in_app    boolean NOT NULL DEFAULT false,
  decided_by       uuid,
  decided_at       timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fire_time_kind_chk CHECK (kind IN ('extension','stay')),
  CONSTRAINT fire_time_stay_chk CHECK (kind <> 'stay' OR infringement_id IS NOT NULL),
  CONSTRAINT fire_time_status_chk CHECK (status IN ('lodged','granted','declined','withdrawn')),
  CONSTRAINT fire_time_decline_chk CHECK (status <> 'declined' OR coalesce(trim(decision_note), '') <> '')
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_fire_time_open ON property.fire_safety_time_request (building_id, kind) WHERE status = 'lodged';
ALTER TABLE property.fire_safety_building ADD COLUMN IF NOT EXISTS due_extended_to date;
ALTER TABLE property.infringement ADD COLUMN IF NOT EXISTS stayed_until date;

/* An extension moves the due date until a statement is accepted: the next
   statement's own due date (a year on) is later than any extension, so it takes
   over by itself. */
CREATE OR REPLACE FUNCTION property.fire_safety_next_due(p_building uuid)
RETURNS date LANGUAGE sql STABLE AS $$
  SELECT CASE
           WHEN b.status <> 'active' THEN NULL
           ELSE GREATEST(
             CASE
               WHEN (SELECT max(s.statement_date) FROM property.fire_safety_statement s
                      WHERE s.building_id = b.id AND s.kind = 'annual'
                        AND s.accepted_at IS NOT NULL) IS NOT NULL
                 THEN ((SELECT max(s.statement_date) FROM property.fire_safety_statement s
                         WHERE s.building_id = b.id AND s.kind = 'annual'
                           AND s.accepted_at IS NOT NULL)
                       + ((SELECT st.statement_months FROM property.pool_fire_settings st WHERE st.id = 1)
                          * INTERVAL '1 month'))::date
               ELSE (COALESCE(b.schedule_dated, current_date)
                     + ((SELECT st.statement_months FROM property.pool_fire_settings st WHERE st.id = 1)
                        * INTERVAL '1 month'))::date
             END,
             b.due_extended_to)
         END
    FROM property.fire_safety_building b
   WHERE b.id = p_building
$$;

-- ---- The final inspection asked for in the app (Permits & Approvals) ---------------
ALTER TABLE property.permit_inspection ADD COLUMN IF NOT EXISTS requested_by_customer uuid REFERENCES property.customer(id);
ALTER TABLE property.permit_inspection ADD COLUMN IF NOT EXISTS requested_at timestamptz;
ALTER TABLE property.permit_inspection ADD COLUMN IF NOT EXISTS request_note text;
ALTER TABLE property.permit_inspection ADD COLUMN IF NOT EXISTS preferred_date date;
ALTER TABLE property.permit_inspection ADD COLUMN IF NOT EXISTS certificate_number text;
ALTER TABLE property.permit_inspection ADD COLUMN IF NOT EXISTS certificate_issued_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS ux_permit_inspection_cert ON property.permit_inspection (certificate_number) WHERE certificate_number IS NOT NULL;

-- ---- A rating category application from the app (Rates) ---------------------------
ALTER TABLE property.rate_dispute ADD COLUMN IF NOT EXISTS reference_number text;
ALTER TABLE property.rate_dispute ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES property.customer(id);
ALTER TABLE property.rate_dispute ADD COLUMN IF NOT EXISTS requested_category_id uuid REFERENCES property.rating_category(id);
ALTER TABLE property.rate_dispute ADD COLUMN IF NOT EXISTS previous_category_id uuid REFERENCES property.rating_category(id);
ALTER TABLE property.rate_dispute ADD COLUMN IF NOT EXISTS effective_from date;
ALTER TABLE property.rate_dispute ADD COLUMN IF NOT EXISTS due_on date;
ALTER TABLE property.rate_dispute ADD COLUMN IF NOT EXISTS lodged_in_app boolean NOT NULL DEFAULT false;
ALTER TABLE property.rate_dispute ADD COLUMN IF NOT EXISTS decided_by uuid;
CREATE UNIQUE INDEX IF NOT EXISTS ux_rate_dispute_reference ON property.rate_dispute (reference_number) WHERE reference_number IS NOT NULL;

-- ---- Voluntary rebates offered in the app (Rates) ----------------------------------
ALTER TABLE property.rate_rebate ADD COLUMN IF NOT EXISTS offered_in_app boolean NOT NULL DEFAULT false;
ALTER TABLE property.rate_rebate ADD COLUMN IF NOT EXISTS evidence_kind text NOT NULL DEFAULT 'none';
ALTER TABLE property.rate_rebate ADD COLUMN IF NOT EXISTS app_description text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rate_rebate_evidence_chk') THEN
    ALTER TABLE property.rate_rebate ADD CONSTRAINT rate_rebate_evidence_chk CHECK (evidence_kind IN ('none','card','organisation'));
  END IF;
END $$;
INSERT INTO property.rate_rebate (code, name, rebate_type, calc_basis, percent, pro_rata, is_active, jurisdiction, notes, offered_in_app, evidence_kind, app_description)
VALUES
  ('SENIORS_HEALTH_CARD', 'Commonwealth Seniors Health Card holder rebate', 'senior', 'percentage', 0, true, false, 'NSW',
   'A voluntary rebate some councils give to holders of a Commonwealth Seniors Health Card who live in the property. Set the percentage or amount, then switch it on and offer it in the app.', false, 'card',
   'For a holder of a Commonwealth Seniors Health Card who owns and lives in the property.'),
  ('COMMUNITY_ORG', 'Community organisation rate subsidy', 'special', 'percentage', 0, true, false, 'NSW',
   'A voluntary subsidy for a not-for-profit community organisation that owns or leases rateable land. Set the percentage or amount, then switch it on and offer it in the app.', false, 'organisation',
   'For a not-for-profit community organisation that pays the rates on the land it uses.')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.rate_rebate_application (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_number text NOT NULL UNIQUE,
  rebate_id        uuid NOT NULL REFERENCES property.rate_rebate(id),
  assessment_id    uuid NOT NULL REFERENCES property.rate_assessment(id),
  customer_id      uuid REFERENCES property.customer(id),
  applicant_name   text NOT NULL,
  card_number      text,
  card_expiry      date,
  organisation_name text,
  organisation_abn text,
  organisation_purpose text,
  declared         boolean NOT NULL DEFAULT false,
  status           text NOT NULL DEFAULT 'lodged',
  decision_note    text,
  lodged_in_app    boolean NOT NULL DEFAULT false,
  decided_by       uuid,
  decided_at       timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_rebate_app_status_chk CHECK (status IN ('lodged','approved','declined','withdrawn')),
  CONSTRAINT rate_rebate_app_decline_chk CHECK (status <> 'declined' OR coalesce(trim(decision_note), '') <> '')
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_rate_rebate_app_open ON property.rate_rebate_application (assessment_id, rebate_id) WHERE status = 'lodged';

-- ---- Bins for a property (Waste) ---------------------------------------------------
CREATE TABLE IF NOT EXISTS property.waste_bin_request (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number   text NOT NULL UNIQUE,
  property_id      uuid NOT NULL REFERENCES property.property(id) ON DELETE CASCADE,
  customer_id      uuid REFERENCES property.customer(id),
  applicant_name   text NOT NULL,
  kind             text NOT NULL,
  bin_type_id      uuid NOT NULL REFERENCES property.waste_bin_type(id),
  size_litres      integer,
  quantity         integer NOT NULL DEFAULT 1,
  reason           text,
  status           text NOT NULL DEFAULT 'lodged',
  annual_charge    numeric(12,2),
  delivery_fee     numeric(12,2),
  invoice_id       uuid,
  delivered_on     date,
  decision_note    text,
  lodged_in_app    boolean NOT NULL DEFAULT false,
  decided_by       uuid,
  decided_at       timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT waste_bin_req_kind_chk CHECK (kind IN ('additional','larger','smaller','return_additional')),
  CONSTRAINT waste_bin_req_status_chk CHECK (status IN ('lodged','approved','delivered','declined','withdrawn')),
  CONSTRAINT waste_bin_req_qty_chk CHECK (quantity BETWEEN 1 AND 10),
  CONSTRAINT waste_bin_req_size_chk CHECK (size_litres IS NULL OR size_litres BETWEEN 40 AND 1500),
  CONSTRAINT waste_bin_req_decline_chk CHECK (status <> 'declined' OR coalesce(trim(decision_note), '') <> '')
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_waste_bin_req_open ON property.waste_bin_request (property_id, bin_type_id) WHERE status IN ('lodged','approved');
CREATE TABLE IF NOT EXISTS property.waste_property_bin (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id      uuid NOT NULL REFERENCES property.property(id) ON DELETE CASCADE,
  bin_type_id      uuid NOT NULL REFERENCES property.waste_bin_type(id),
  size_litres      integer,
  extra_quantity   integer NOT NULL DEFAULT 0,
  annual_charge    numeric(12,2),
  from_date        date NOT NULL DEFAULT current_date,
  request_id       uuid REFERENCES property.waste_bin_request(id),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT waste_property_bin_unique UNIQUE (property_id, bin_type_id),
  CONSTRAINT waste_property_bin_qty_chk CHECK (extra_quantity BETWEEN 0 AND 20)
);

-- ---- Nature strip mowing help (Job Costing) ----------------------------------------
CREATE TABLE IF NOT EXISTS property.nature_strip_assistance (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number   text NOT NULL UNIQUE,
  property_id      uuid NOT NULL REFERENCES property.property(id) ON DELETE CASCADE,
  customer_id      uuid REFERENCES property.customer(id),
  applicant_name   text NOT NULL,
  reason           text NOT NULL,
  lives_there      boolean NOT NULL DEFAULT false,
  year_ends_on     date NOT NULL,
  status           text NOT NULL DEFAULT 'lodged',
  evidence_sighted boolean NOT NULL DEFAULT false,
  job_schedule_id  uuid REFERENCES property.job_schedule(id) ON DELETE SET NULL,
  decision_note    text,
  lodged_in_app    boolean NOT NULL DEFAULT false,
  decided_by       uuid,
  decided_at       timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT nature_strip_status_chk CHECK (status IN ('lodged','approved','declined','ended','withdrawn')),
  CONSTRAINT nature_strip_decline_chk CHECK (status NOT IN ('declined','ended') OR coalesce(trim(decision_note), '') <> '')
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_nature_strip_open ON property.nature_strip_assistance (property_id, year_ends_on) WHERE status IN ('lodged','approved');

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['personal_info_request','fire_safety_time_request','rate_rebate_application','waste_bin_request','waste_property_bin','nature_strip_assistance'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('PERSONAL_INFO', 'Personal information request number', 'PI', 1, 6),
  ('FIRE_TIME', 'Fire safety time request number', 'FT', 1, 6),
  ('COMPLIANCE_CERT', 'Certificate of compliance number', 'CC', 1, 6),
  ('RATING_CATEGORY_APP', 'Rating category application number', 'RC', 1, 6),
  ('REBATE_APP', 'Rate rebate application number', 'RR', 1, 6),
  ('BIN_REQUEST', 'Bin service request number', 'BR', 1, 6),
  ('NATURE_STRIP', 'Nature strip assistance number', 'NS', 1, 6)
ON CONFLICT (code) DO NOTHING;

-- ---- A home-based food business (Food & Health) ------------------------------------
ALTER TABLE property.premises DROP CONSTRAINT IF EXISTS premises_kind_chk;
ALTER TABLE property.premises ADD CONSTRAINT premises_kind_chk CHECK (premises_kind IN
  ('food_retail', 'food_temporary', 'mobile_food', 'food_home', 'skin_penetration',
   'hairdresser_beauty', 'public_pool', 'cooling_tower', 'mortuary',
   'caravan_park', 'boarding_house', 'other'));

-- ---- A heritage adviser for appointments, switched off ----------------------------
INSERT INTO property.appointment_host (name, title, is_active, sort_order)
SELECT 'Heritage adviser', 'Free heritage advice on a home or a proposal', false, 500
 WHERE NOT EXISTS (SELECT 1 FROM property.appointment_host WHERE name = 'Heritage adviser');

-- ---- New approval types, switched off with no fee (Permits & Approvals) ------------
INSERT INTO property.permit_type (code, name, category, description, default_fee, term_months, requires_inspection, requires_property, statutory_reference, is_active, sort_order,
                                  asks_location, location_label, location_hint, description_label, description_hint, details_heading)
VALUES
  ('STANDING_PLANT', 'Standing plant on a road or footpath (crane, concrete pump)', 'roads',
   'A crane, concrete pump, cherry picker or other plant standing on a road or footpath for a short time, with traffic control where needed.',
   0, 0, false, false, 'Roads Act 1993, s138', false, 310, true, 'Where the plant will stand', 'The street and the side, for example outside 12 Example Street', 'What the plant is for', 'For example, a concrete pour for a new slab', 'About the plant and the day'),
  ('DRIVEWAY_LINES', 'Driveway line marking', 'parking',
   'White lines painted on the road either side of a driveway so that vehicles do not park across it. The council checks the driveway and paints the lines.',
   0, 0, true, true, NULL, false, 320, false, NULL, NULL, 'Why the lines are needed', 'For example, vehicles regularly park across the driveway', 'About the driveway'),
  ('PARKLET', 'Parklet (outdoor seating in a parking space)', 'trade',
   'A platform with seating built into one or more kerbside parking spaces outside a business, for its customers or the public.',
   0, 12, true, false, 'Roads Act 1993, s125 and s138', false, 330, true, 'Where the parklet will go', 'The street and the business it is outside', 'The parklet', 'Its size, the number of seats, and who will use it', 'About the parklet'),
  ('SHIPPING_CONTAINER', 'Shipping or storage container on a road or footpath', 'roads',
   'A shipping container, storage pod or removal container placed on a road or footpath for a short time.',
   0, 0, false, false, 'Roads Act 1993, s138', false, 340, true, 'Where the container will be placed', 'The street and the side, for example outside 12 Example Street', 'What the container is for', 'For example, storage during renovations', 'About the container'),
  ('OUT_OF_HOURS', 'Work outside the permitted hours', 'building',
   'Building, demolition or road work outside the hours set in the consent or the council''s standard hours, such as a concrete pour that has to start early.',
   0, 0, false, false, NULL, false, 350, true, 'Where the work will be done', 'The address of the site', 'The work', 'What will be done, why it cannot be done in the permitted hours, and how neighbours will be told', 'About the work'),
  ('ROAD_WORKS', 'Private works in the road reserve (kerb, gutter, footpath, drainage)', 'roads',
   'Work by a private applicant on council land in front of a property: a new or rebuilt kerb and gutter, footpath, kerb outlet or stormwater connection, built to the council''s specification and inspected before it is accepted.',
   0, 0, true, true, 'Roads Act 1993, s138', false, 360, false, NULL, NULL, 'The works', 'What will be built, its length, and who will build it', 'About the works')
ON CONFLICT (code) DO NOTHING;

DO $$
DECLARE t uuid;
BEGIN
  SELECT id INTO t FROM property.permit_type WHERE code='STANDING_PLANT';
  IF t IS NOT NULL AND NOT EXISTS (SELECT 1 FROM property.permit_type_field WHERE permit_type_id=t) THEN
    INSERT INTO property.permit_type_field (permit_type_id, code, label, field_type, options, required, help_text, sort_order, show_public) VALUES
      (t, 'plant_type', 'Kind of plant', 'select', '["Mobile crane","Concrete pump","Cherry picker or elevated work platform","Other"]'::jsonb, true, NULL, 10, true),
      (t, 'work_date', 'Date', 'date', '[]'::jsonb, true, NULL, 20, true),
      (t, 'hours', 'Hours the plant will stand', 'text', '[]'::jsonb, true, 'For example, 7am to 1pm', 30, true),
      (t, 'traffic_control', 'Will traffic or pedestrians be controlled?', 'select', '["Yes, with a traffic control plan","No, the road and footpath stay open"]'::jsonb, true, NULL, 40, true),
      (t, 'insurance', 'Public liability insurer and policy number', 'text', '[]'::jsonb, true, NULL, 50, true);
  END IF;
  SELECT id INTO t FROM property.permit_type WHERE code='DRIVEWAY_LINES';
  IF t IS NOT NULL AND NOT EXISTS (SELECT 1 FROM property.permit_type_field WHERE permit_type_id=t) THEN
    INSERT INTO property.permit_type_field (permit_type_id, code, label, field_type, options, required, help_text, sort_order, show_public) VALUES
      (t, 'approved_crossing', 'Is the driveway crossing an approved one?', 'select', '["Yes","No","Not sure"]'::jsonb, true, NULL, 10, true),
      (t, 'driveway_width', 'Width of the driveway at the kerb, in metres', 'number', '[]'::jsonb, false, NULL, 20, true);
  END IF;
  SELECT id INTO t FROM property.permit_type WHERE code='PARKLET';
  IF t IS NOT NULL AND NOT EXISTS (SELECT 1 FROM property.permit_type_field WHERE permit_type_id=t) THEN
    INSERT INTO property.permit_type_field (permit_type_id, code, label, field_type, options, required, help_text, sort_order, show_public) VALUES
      (t, 'business_name', 'Business the parklet is outside', 'text', '[]'::jsonb, true, NULL, 10, true),
      (t, 'spaces', 'Number of parking spaces used', 'number', '[]'::jsonb, true, NULL, 20, true),
      (t, 'seats', 'Number of seats', 'number', '[]'::jsonb, true, NULL, 30, true),
      (t, 'public_use', 'Who can use it', 'select', '["Customers of the business","Anyone"]'::jsonb, true, NULL, 40, true),
      (t, 'insurance', 'Public liability insurer and policy number', 'text', '[]'::jsonb, true, NULL, 50, true);
  END IF;
  SELECT id INTO t FROM property.permit_type WHERE code='SHIPPING_CONTAINER';
  IF t IS NOT NULL AND NOT EXISTS (SELECT 1 FROM property.permit_type_field WHERE permit_type_id=t) THEN
    INSERT INTO property.permit_type_field (permit_type_id, code, label, field_type, options, required, help_text, sort_order, show_public) VALUES
      (t, 'from_date', 'From', 'date', '[]'::jsonb, true, NULL, 10, true),
      (t, 'to_date', 'To', 'date', '[]'::jsonb, true, NULL, 20, true),
      (t, 'container_size', 'Container size', 'select', '["Storage pod","6 metre (20 foot)","12 metre (40 foot)","Other"]'::jsonb, true, NULL, 30, true),
      (t, 'on_footpath', 'Will it be on the footpath?', 'select', '["No, on the road","Yes, on the footpath"]'::jsonb, true, NULL, 40, true),
      (t, 'insurance', 'Public liability insurer and policy number', 'text', '[]'::jsonb, true, NULL, 50, true);
  END IF;
  SELECT id INTO t FROM property.permit_type WHERE code='OUT_OF_HOURS';
  IF t IS NOT NULL AND NOT EXISTS (SELECT 1 FROM property.permit_type_field WHERE permit_type_id=t) THEN
    INSERT INTO property.permit_type_field (permit_type_id, code, label, field_type, options, required, help_text, sort_order, show_public) VALUES
      (t, 'consent_number', 'Development consent or approval number, if any', 'text', '[]'::jsonb, false, NULL, 10, true),
      (t, 'work_date', 'Date', 'date', '[]'::jsonb, true, NULL, 20, true),
      (t, 'hours', 'Hours of the work', 'text', '[]'::jsonb, true, 'For example, 5am to 7am', 30, true),
      (t, 'neighbours_told', 'How will neighbours be told?', 'textarea', '[]'::jsonb, true, NULL, 40, true);
  END IF;
  SELECT id INTO t FROM property.permit_type WHERE code='ROAD_WORKS';
  IF t IS NOT NULL AND NOT EXISTS (SELECT 1 FROM property.permit_type_field WHERE permit_type_id=t) THEN
    INSERT INTO property.permit_type_field (permit_type_id, code, label, field_type, options, required, help_text, sort_order, show_public) VALUES
      (t, 'works_kind', 'Kind of works', 'select', '["Kerb and gutter","Footpath","Kerb outlet or stormwater connection","More than one of these"]'::jsonb, true, NULL, 10, true),
      (t, 'contractor', 'Contractor doing the work', 'text', '[]'::jsonb, true, NULL, 20, true),
      (t, 'start_date', 'Expected start', 'date', '[]'::jsonb, true, NULL, 30, true),
      (t, 'insurance', 'Contractor''s public liability insurer and policy number', 'text', '[]'::jsonb, true, NULL, 40, true);
  END IF;
END $$;
