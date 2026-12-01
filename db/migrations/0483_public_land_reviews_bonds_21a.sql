-- =============================================================================
-- 0483: Activities on public land and roads, reviews of determination, and
-- bond refund claims (build 21a).
--
-- From the review of a council's published forms (17 November). Each paper form
-- that had no home in the system becomes a permit type with its own questions,
-- wording and statutory reference, so a resident applies for it in the app and
-- an officer decides it on the same register as every other approval. They are
-- loaded SWITCHED OFF: the council sets the fee and conditions and switches each
-- one on (Permits & Approvals, Configure Permit Types). Nothing here asserts a
-- fee.
--
--   permit_review        a request for a review of a determination (a refused
--                        approval, or conditions the applicant disagrees with),
--                        decided by an officer who did not make the original
--                        decision: upheld, varied or overturned
--   permit_review_rule   the council's review period and review fee, confirmed
--                        before use
--   bond_claim           a resident's claim for the refund of a bond the council
--                        holds for them (Trust Register). The council confirms the
--                        bank account by calling the resident back, so no bank
--                        details are typed into the app.
-- =============================================================================

-- ---- The permit types ---------------------------------------------------------
INSERT INTO property.permit_type (code, name, category, description, default_fee, term_months, requires_inspection, requires_property, statutory_reference, is_active, sort_order,
                                  asks_location, location_label, location_hint, description_label, description_hint, details_heading)
VALUES
  ('AMUSEMENT_DEVICE', 'Amusement devices (rides, jumping castles)', 'events', 'Operating an amusement device on public or council land for an event.', 0, NULL, true, false, 's68 Local Government Act 1993', false, 300,
    true, 'Where the device will be set up', 'The park, reserve or street, and where in it', 'About the event', 'The event the devices are for and who it is open to', 'The devices'),
  ('TEMP_STRUCTURE', 'Temporary structures (marquees, stages, tents)', 'events', 'Putting up a temporary structure on public or council land.', 0, NULL, true, false, 's68 Local Government Act 1993', false, 301,
    true, 'Where the structure will stand', 'The park, reserve or street, and where in it', 'What it is for', 'The event or purpose', 'The structure'),
  ('CLOTHING_BIN', 'Clothing donation bins in a public place', 'trade', 'Placing charity clothing bins on a footpath or council land.', 0, 12, false, false, 's125 Roads Act 1993 / s68 Local Government Act 1993', false, 302,
    true, 'Where each bin will be placed', 'Street address and which side of the footpath', 'About the charity', 'Who the bins are for and how donations are used', 'The bins'),
  ('GROUND_ANCHOR', 'Temporary ground anchors under a public road', 'roads', 'Installing temporary ground anchors beneath a council road during construction.', 0, NULL, true, true, 's138 Roads Act 1993', false, 303,
    true, 'Which road the anchors go under', 'The street and the length of frontage affected', 'The works', 'What is being built and why anchors are needed', 'The anchors'),
  ('CTMP', 'Construction traffic management plan', 'roads', 'Approval of how construction traffic, deliveries and trucks will be managed around a building site.', 0, NULL, false, true, 's138 Roads Act 1993', false, 304,
    true, 'Streets used by construction traffic', 'The approach and departure routes', 'The project', 'What is being built', 'Traffic'),
  ('OPEN_SPACE_ACCESS', 'Construction vehicle access or occupation of a park', 'parks', 'Driving construction vehicles across, or occupying part of, a park or reserve.', 0, NULL, true, false, 's68 Local Government Act 1993 / Crown Land Management Act 2016', false, 305,
    true, 'Which park or reserve', 'And which part of it, for example the north lawn', 'Why access is needed', 'The works on the neighbouring land', 'Access and protection'),
  ('VERGE_GARDEN', 'Verge garden', 'environment', 'Planting a garden on the nature strip outside a property.', 0, NULL, false, true, 's138 Roads Act 1993', false, 306,
    false, NULL, NULL, 'Your garden', 'What you would like to plant', 'The garden'),
  ('ENCROACHMENT', 'Formalise an existing encroachment on council land', 'building', 'Regularising a fence, wall, structure or garden that already sits on council land.', 0, NULL, true, true, 's138 Roads Act 1993 / Local Government Act 1993', false, 307,
    false, NULL, NULL, 'The encroachment', 'What it is and how long it has been there', 'The encroachment'),
  ('GREYWATER', 'Install a greywater treatment or diversion system', 'water', 'Installing a system that reuses household greywater.', 0, NULL, true, true, 's68 Local Government Act 1993', false, 308,
    false, NULL, NULL, 'The system', 'What it will be used for, for example garden irrigation', 'The system'),
  ('WATERCRAFT_STORAGE', 'Dinghy and watercraft storage', 'parks', 'A storage spot for a dinghy, kayak or paddle board on council racks.', 0, 12, false, false, 'Local Government Act 1993', false, 309,
    true, 'Which storage area', 'The beach or reserve where you would like a spot', 'The craft', 'What you will store', 'The craft'),
  ('HORIZ_BANNER', 'Horizontal banner on a council banner site', 'signage', 'Displaying a community event banner on a council banner site.', 0, NULL, false, false, 'Local Government Act 1993', false, 310,
    true, 'Which banner site', 'The site you would like', 'The event', 'What the banner promotes', 'The banner'),
  ('ROAD_LEASE', 'Lease or licence to occupy a council roadway', 'roads', 'Occupying part of an unused council road, for example for parking or a garden.', 0, NULL, true, true, 's153 Roads Act 1993', false, 311,
    false, NULL, NULL, 'What you would use it for', 'How the area would be used', 'The area'),
  ('LEGAL_TRANSACTION', 'Council consent to a covenant, easement or minor legal transaction', 'building', 'Council''s signature or consent for a positive covenant (for example for on-site detention), an easement, or a release or variation.', 0, NULL, false, true, 's88B and s88E Conveyancing Act 1919', false, 312,
    false, NULL, NULL, 'What is needed', 'The instrument and why council''s consent is needed', 'The transaction'),
  ('TREE_COUNCIL_SOLAR', 'Prune a council tree to keep existing sunlight', 'environment', 'Asking the council to prune a street or park tree that has grown to block sunlight a property already had.', 0, NULL, true, true, 'Council tree management policy', false, 313,
    true, 'Where the tree is', 'The street or park, and which tree', 'What is affected', 'The rooms, garden or solar panels now shaded', 'The tree'),
  ('TREE_COUNCIL_VIEW', 'Prune a council tree to keep an existing view', 'environment', 'Asking the council to prune a street or park tree that has grown into a view a property already had.', 0, NULL, true, true, 'Council tree management policy', false, 314,
    true, 'Where the tree is', 'The street or park, and which tree', 'The view', 'The view and where it is seen from', 'The tree'),
  ('EVENT_BINS', 'Special event bins', 'events', 'Paid delivery and collection of general waste and recycling bins for an event.', 0, NULL, false, false, 'Local Government Act 1993', false, 315,
    true, 'Where the bins are to be delivered', 'The address or reserve, and where to leave them', 'The event', 'The event name and the number of people expected', 'The bins'),
  ('OTHER_ACTIVITY', 'Other activity on public land (s68)', 'events', 'An activity on public or council land that needs approval and is not listed elsewhere.', 0, NULL, false, false, 's68 Local Government Act 1993', false, 399,
    true, 'Where', 'The street, park or reserve', 'The activity', 'What you would like to do', 'The activity')
ON CONFLICT (code) DO NOTHING;

-- Questions for each type (only where the type was inserted by this migration and has none yet).
DO $$
DECLARE r record; t uuid;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('AMUSEMENT_DEVICE', 'device_type', 'Kind of device', 'select', '["Jumping castle","Inflatable slide","Mechanical ride","Climbing wall","Other"]', true, NULL, 1),
    ('AMUSEMENT_DEVICE', 'plant_registration', 'SafeWork NSW plant registration number', 'text', '[]', true, 'Every amusement device must be registered with SafeWork NSW.', 2),
    ('AMUSEMENT_DEVICE', 'operator', 'Operator', 'text', '[]', true, NULL, 3),
    ('AMUSEMENT_DEVICE', 'event_date', 'Event date', 'date', '[]', true, NULL, 4),
    ('AMUSEMENT_DEVICE', 'insurance_expiry', 'Public liability insurance expiry', 'date', '[]', true, 'At least $20 million cover, noting the council as an interested party.', 5),
    ('TEMP_STRUCTURE', 'structure_type', 'Kind of structure', 'select', '["Marquee","Stage","Tent","Grandstand or seating","Other"]', true, NULL, 1),
    ('TEMP_STRUCTURE', 'floor_area', 'Floor area (square metres)', 'number', '[]', true, NULL, 2),
    ('TEMP_STRUCTURE', 'people', 'Most people inside at once', 'number', '[]', true, NULL, 3),
    ('TEMP_STRUCTURE', 'erect_date', 'Put up on', 'date', '[]', true, NULL, 4),
    ('TEMP_STRUCTURE', 'remove_date', 'Taken down by', 'date', '[]', true, NULL, 5),
    ('TEMP_STRUCTURE', 'engineer_certified', 'A structural engineer has certified it', 'checkbox', '[]', false, 'Needed for structures over 100 square metres.', 6),
    ('CLOTHING_BIN', 'charity', 'Charity', 'text', '[]', true, NULL, 1),
    ('CLOTHING_BIN', 'cfn', 'Charitable fundraising authority number', 'text', '[]', true, NULL, 2),
    ('CLOTHING_BIN', 'bins', 'Number of bins', 'number', '[]', true, NULL, 3),
    ('CLOTHING_BIN', 'emptied', 'How often they are emptied', 'select', '["Daily","Twice a week","Weekly"]', true, NULL, 4),
    ('CLOTHING_BIN', 'overflow_phone', 'Phone for overflowing bins', 'text', '[]', true, 'Printed on each bin.', 5),
    ('GROUND_ANCHOR', 'consent_number', 'Development consent or CDC number', 'text', '[]', true, NULL, 1),
    ('GROUND_ANCHOR', 'anchors', 'Number of anchors', 'number', '[]', true, NULL, 2),
    ('GROUND_ANCHOR', 'depth', 'Depth below the road surface (metres)', 'number', '[]', true, NULL, 3),
    ('GROUND_ANCHOR', 'destress_date', 'Date the anchors will be de-stressed', 'date', '[]', true, NULL, 4),
    ('GROUND_ANCHOR', 'engineer_design', 'Designed by a structural engineer', 'checkbox', '[]', true, NULL, 5),
    ('CTMP', 'consent_number', 'Development consent or CDC number', 'text', '[]', true, NULL, 1),
    ('CTMP', 'start_date', 'Works start', 'date', '[]', true, NULL, 2),
    ('CTMP', 'end_date', 'Works finish', 'date', '[]', true, NULL, 3),
    ('CTMP', 'largest_vehicle', 'Largest vehicle', 'select', '["Utility or van","Small rigid truck","Medium rigid truck","Heavy rigid truck","Semi-trailer","Truck and dog","Mobile crane"]', true, NULL, 4),
    ('CTMP', 'movements', 'Truck movements on the busiest day', 'number', '[]', true, NULL, 5),
    ('CTMP', 'prepared_by', 'Prepared by (TfNSW accredited person)', 'text', '[]', true, NULL, 6),
    ('CTMP', 'needs_works_zone', 'A works zone is also needed', 'checkbox', '[]', false, NULL, 7),
    ('OPEN_SPACE_ACCESS', 'purpose', 'What it is for', 'select', '["Vehicle access across the park","Storing materials","Setting up a crane","Site sheds","Other"]', true, NULL, 1),
    ('OPEN_SPACE_ACCESS', 'start_date', 'From', 'date', '[]', true, NULL, 2),
    ('OPEN_SPACE_ACCESS', 'end_date', 'To', 'date', '[]', true, NULL, 3),
    ('OPEN_SPACE_ACCESS', 'area', 'Area occupied (square metres)', 'number', '[]', true, NULL, 4),
    ('OPEN_SPACE_ACCESS', 'ground_protection', 'Ground protection matting will be laid', 'checkbox', '[]', true, NULL, 5),
    ('VERGE_GARDEN', 'area', 'Garden area (square metres)', 'number', '[]', true, NULL, 1),
    ('VERGE_GARDEN', 'plants', 'Plants', 'textarea', '[]', true, 'Low growing plants, no more than 50 centimetres high near driveways and corners.', 2),
    ('VERGE_GARDEN', 'clear_path', 'A clear path at least 1.2 metres wide will be kept for walkers', 'checkbox', '[]', true, NULL, 3),
    ('VERGE_GARDEN', 'dial_before_you_dig', 'Before You Dig Australia reference', 'text', '[]', true, NULL, 4),
    ('ENCROACHMENT', 'what', 'What encroaches', 'select', '["Fence","Retaining wall","Part of a building","Garden","Driveway","Other"]', true, NULL, 1),
    ('ENCROACHMENT', 'area', 'Area on council land (square metres)', 'number', '[]', true, NULL, 2),
    ('ENCROACHMENT', 'since', 'Year it was built', 'number', '[]', false, NULL, 3),
    ('ENCROACHMENT', 'survey', 'A registered surveyor has marked the boundary', 'checkbox', '[]', true, NULL, 4),
    ('GREYWATER', 'system_kind', 'Kind of system', 'select', '["Diversion device","Treatment system"]', true, NULL, 1),
    ('GREYWATER', 'accreditation', 'NSW Health accreditation number (treatment systems)', 'text', '[]', false, NULL, 2),
    ('GREYWATER', 'plumber_licence', 'Licensed plumber''s licence number', 'text', '[]', true, NULL, 3),
    ('GREYWATER', 'irrigation_area', 'Irrigation area (square metres)', 'number', '[]', true, NULL, 4),
    ('WATERCRAFT_STORAGE', 'craft', 'Craft', 'select', '["Dinghy","Kayak","Paddle board","Canoe","Other"]', true, NULL, 1),
    ('WATERCRAFT_STORAGE', 'length', 'Length (metres)', 'number', '[]', true, NULL, 2),
    ('WATERCRAFT_STORAGE', 'identifying', 'Colour or identifying marks', 'text', '[]', true, 'So rangers can match the craft to the permit.', 3),
    ('HORIZ_BANNER', 'organisation', 'Organisation', 'text', '[]', true, NULL, 1),
    ('HORIZ_BANNER', 'from_date', 'Display from', 'date', '[]', true, NULL, 2),
    ('HORIZ_BANNER', 'to_date', 'Display to', 'date', '[]', true, 'Usually no more than two weeks.', 3),
    ('HORIZ_BANNER', 'not_for_profit', 'The event is not for profit', 'checkbox', '[]', true, NULL, 4),
    ('ROAD_LEASE', 'use', 'Use', 'select', '["Parking","Garden","Storage","Access","Other"]', true, NULL, 1),
    ('ROAD_LEASE', 'area', 'Area (square metres)', 'number', '[]', true, NULL, 2),
    ('ROAD_LEASE', 'term_years', 'Term wanted (years)', 'number', '[]', true, NULL, 3),
    ('LEGAL_TRANSACTION', 'instrument', 'Instrument', 'select', '["Positive covenant for on-site detention, single dwelling","Positive covenant for on-site detention, multi-dwelling","Positive covenant for a structure on council property","Easement","Release or variation","Other"]', true, NULL, 1),
    ('LEGAL_TRANSACTION', 'consent_number', 'Development consent number, if any', 'text', '[]', false, NULL, 2),
    ('LEGAL_TRANSACTION', 'solicitor', 'Solicitor or conveyancer', 'text', '[]', true, NULL, 3),
    ('LEGAL_TRANSACTION', 'solicitor_email', 'Their email', 'text', '[]', true, NULL, 4),
    ('TREE_COUNCIL_SOLAR', 'species', 'Tree species, if known', 'text', '[]', false, NULL, 1),
    ('TREE_COUNCIL_SOLAR', 'affected', 'What is shaded', 'select', '["Living area windows","Solar panels","Garden","Other"]', true, NULL, 2),
    ('TREE_COUNCIL_SOLAR', 'since_when', 'When the shading began', 'text', '[]', true, NULL, 3),
    ('TREE_COUNCIL_VIEW', 'species', 'Tree species, if known', 'text', '[]', false, NULL, 1),
    ('TREE_COUNCIL_VIEW', 'view_years', 'How long the view has existed (years)', 'number', '[]', true, NULL, 2),
    ('TREE_COUNCIL_VIEW', 'pay_costs', 'I agree to pay the pruning costs if approved', 'checkbox', '[]', true, 'View pruning is usually at the applicant''s cost.', 3),
    ('EVENT_BINS', 'event_date', 'Event date', 'date', '[]', true, NULL, 1),
    ('EVENT_BINS', 'general_bins', 'General waste bins', 'number', '[]', true, NULL, 2),
    ('EVENT_BINS', 'recycling_bins', 'Recycling bins', 'number', '[]', true, NULL, 3),
    ('EVENT_BINS', 'people', 'People expected', 'number', '[]', false, NULL, 4),
    ('OTHER_ACTIVITY', 'start_date', 'From', 'date', '[]', true, NULL, 1),
    ('OTHER_ACTIVITY', 'end_date', 'To', 'date', '[]', true, NULL, 2)
  ) AS v(code, fcode, label, ftype, opts, req, help, ord)
  LOOP
    SELECT id INTO t FROM property.permit_type WHERE code = r.code;
    IF t IS NOT NULL THEN
      INSERT INTO property.permit_type_field (permit_type_id, code, label, field_type, options, required, help_text, sort_order, show_public)
      VALUES (t, r.fcode, r.label, r.ftype, r.opts::jsonb, r.req, r.help, r.ord, true)
      ON CONFLICT (permit_type_id, code) DO NOTHING;
    END IF;
  END LOOP;
END $$;

-- ---- Reviews of determination ---------------------------------------------------
CREATE TABLE IF NOT EXISTS property.permit_review_rule (
  code          text PRIMARY KEY,
  label         text NOT NULL,
  amount        numeric(12,2),
  confirmed_at  timestamptz,
  confirmed_by  uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT permit_review_rule_amount_chk CHECK (amount IS NULL OR amount >= 0)
);
INSERT INTO property.permit_review_rule (code, label) VALUES
  ('review_days', 'Days after a determination within which a review can be asked for'),
  ('review_fee', 'Fee for a review of determination')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.permit_review (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_number   text NOT NULL UNIQUE,
  permit_id       uuid NOT NULL REFERENCES property.permit(id),
  customer_id     uuid REFERENCES property.customer(id),
  requested_by_name text NOT NULL,
  about           text NOT NULL,
  grounds         text NOT NULL,
  status          text NOT NULL DEFAULT 'lodged',
  decision_note   text,
  decided_by      uuid,
  decided_on      date,
  original_decider uuid,
  fee_invoice_id  uuid REFERENCES property.ar_invoice(id),
  lodged_in_app   boolean NOT NULL DEFAULT false,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT permit_review_about_chk CHECK (about IN ('refusal','conditions')),
  CONSTRAINT permit_review_status_chk CHECK (status IN ('lodged','upheld','varied','overturned','withdrawn')),
  CONSTRAINT permit_review_decided_chk CHECK (status IN ('lodged','withdrawn') OR coalesce(trim(decision_note), '') <> '')
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_permit_review_open ON property.permit_review (permit_id) WHERE status = 'lodged';
CREATE INDEX IF NOT EXISTS ix_permit_review_customer ON property.permit_review (customer_id);

-- ---- Bond refund claims ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.bond_claim (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_number      text NOT NULL UNIQUE,
  holding_id        uuid NOT NULL REFERENCES property.trust_holding(id),
  customer_id       uuid REFERENCES property.customer(id),
  works_completed_on date,
  note              text,
  status            text NOT NULL DEFAULT 'lodged',
  decision_note     text,
  refund_id         uuid REFERENCES property.trust_refund(id),
  inspection_on     date,
  lodged_in_app     boolean NOT NULL DEFAULT false,
  decided_by        uuid,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bond_claim_status_chk CHECK (status IN ('lodged','inspecting','refund_raised','declined','withdrawn')),
  CONSTRAINT bond_claim_declined_chk CHECK (status <> 'declined' OR coalesce(trim(decision_note), '') <> '')
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bond_claim_open ON property.bond_claim (holding_id) WHERE status IN ('lodged','inspecting');
CREATE INDEX IF NOT EXISTS ix_bond_claim_customer ON property.bond_claim (customer_id);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['permit_review_rule','permit_review','bond_claim'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('PERMIT_REVIEW', 'Review of determination number', 'RV', 1, 6),
  ('BOND_CLAIM', 'Bond refund claim number', 'BC', 1, 6)
ON CONFLICT (code) DO NOTHING;
