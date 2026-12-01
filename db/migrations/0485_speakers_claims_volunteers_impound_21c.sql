-- =============================================================================
-- 0485: Having your say and dealing with the council (build 21c). Each item
-- sits in the module that already owns its subject.
--
--   meeting types           a local planning panel and a local traffic
--                           committee, beside the council and its committees
--   gov_speaker             (Governance) registering to address a public
--                           meeting on an agenda item, or in the public forum
--   council_claim           (Organisation, beside the Risk Register) a claim
--                           against the council for damage, loss or injury
--   volunteer_program,
--   volunteer_application   (Community Engagement) volunteering with the
--                           council; an accepted application joins the
--                           volunteer register the brigades already use
--   plaque_nomination       (Community Engagement) nominating a person, place
--                           or event for a commemorative plaque
--   impounded_item          (Orders & Notices, beside the ranger registers)
--                           articles and vehicles the council has impounded,
--                           claimed by their owner and released on payment
--   vehicle_surrender       (Orders & Notices) an owner signing an unwanted
--                           vehicle over to the council for collection
--
-- The speaking cut-off, the number of speakers on an item and the impounding
-- fees are the council's to set and confirm (property.info_rule, from 0484).
-- =============================================================================

INSERT INTO property.meeting_type (code, name, category, notice_rule, is_public, sort_order)
SELECT v.code, v.name, 'committee', 'ordinary', true, v.sort_order
FROM (VALUES ('LPP', 'Local Planning Panel', 35), ('TRAFFIC', 'Local Traffic Committee', 36)) AS v(code, name, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM property.meeting_type mt WHERE mt.code = v.code);

INSERT INTO property.info_rule (code, label) VALUES
  ('speaker_close_hours', 'Hours before a meeting starts that speaker registrations close'),
  ('speaker_max_per_item', 'Speakers for and against an item, each'),
  ('impound_release_fee', 'Release fee for an impounded article'),
  ('impound_vehicle_release_fee', 'Release fee for an impounded vehicle'),
  ('impound_storage_daily', 'Storage charge per day after the first day')
ON CONFLICT (code) DO NOTHING;

-- ---- Speaking at a meeting (Governance) ----------------------------------------
CREATE TABLE IF NOT EXISTS property.gov_speaker (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  speaker_number   text NOT NULL UNIQUE,
  meeting_id       uuid NOT NULL REFERENCES property.gov_meeting(id) ON DELETE CASCADE,
  agenda_item_id   uuid REFERENCES property.agenda_item(id) ON DELETE SET NULL,
  customer_id      uuid REFERENCES property.customer(id),
  speaker_name     text NOT NULL,
  organisation     text,
  position         text NOT NULL DEFAULT 'neutral',
  summary          text NOT NULL,
  attend_online    boolean NOT NULL DEFAULT false,
  status           text NOT NULL DEFAULT 'registered',
  decision_note    text,
  decided_by       uuid,
  registered_in_app boolean NOT NULL DEFAULT false,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_speaker_position_chk CHECK (position IN ('for','against','neutral')),
  CONSTRAINT gov_speaker_status_chk CHECK (status IN ('registered','confirmed','declined','withdrawn','spoke','did_not_attend')),
  CONSTRAINT gov_speaker_declined_chk CHECK (status <> 'declined' OR coalesce(trim(decision_note), '') <> '')
);
CREATE INDEX IF NOT EXISTS ix_gov_speaker_meeting ON property.gov_speaker (meeting_id);
CREATE INDEX IF NOT EXISTS ix_gov_speaker_customer ON property.gov_speaker (customer_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_gov_speaker_once ON property.gov_speaker (meeting_id, coalesce(agenda_item_id, '00000000-0000-0000-0000-000000000000'::uuid), customer_id)
  WHERE customer_id IS NOT NULL AND status IN ('registered','confirmed');

-- ---- Claims against the council (Organisation) ----------------------------------
CREATE TABLE IF NOT EXISTS property.council_claim (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_number     text NOT NULL UNIQUE,
  kind             text NOT NULL,
  customer_id      uuid REFERENCES property.customer(id),
  claimant_name    text NOT NULL,
  incident_on      date NOT NULL,
  location         text NOT NULL,
  property_id      uuid REFERENCES property.property(id),
  description      text NOT NULL,
  amount_claimed   numeric(12,2),
  status           text NOT NULL DEFAULT 'lodged',
  insurer_reference text,
  decision_note    text,
  amount_accepted  numeric(12,2),
  decided_by       uuid,
  decided_on       date,
  risk_id          uuid REFERENCES property.risk(id) ON DELETE SET NULL,
  lodged_in_app    boolean NOT NULL DEFAULT false,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT council_claim_kind_chk CHECK (kind IN ('property_damage','vehicle_damage','personal_injury','other')),
  CONSTRAINT council_claim_status_chk CHECK (status IN ('lodged','investigating','with_insurer','accepted','part_accepted','denied','withdrawn')),
  CONSTRAINT council_claim_amount_chk CHECK (amount_claimed IS NULL OR amount_claimed >= 0),
  CONSTRAINT council_claim_decided_chk CHECK (status NOT IN ('accepted','part_accepted','denied') OR coalesce(trim(decision_note), '') <> ''),
  CONSTRAINT council_claim_accepted_chk CHECK (status NOT IN ('accepted','part_accepted') OR amount_accepted IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ix_council_claim_customer ON property.council_claim (customer_id);

-- ---- Volunteering and plaques (Community Engagement) ----------------------------
CREATE TABLE IF NOT EXISTS property.volunteer_program (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL UNIQUE,
  name             text NOT NULL,
  description      text,
  checks_needed    text,
  is_active        boolean NOT NULL DEFAULT false,
  sort_order       int NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.volunteer_program (code, name, description, checks_needed, sort_order) VALUES
  ('BUSHCARE', 'Bushcare and landcare', 'Weeding, planting and caring for bushland reserves with a council supervisor.', NULL, 10),
  ('LIBRARY', 'Library volunteers', 'Home library delivery, reading programs and helping at library events.', 'Working with Children Check for children''s programs', 20),
  ('EVENTS', 'Community events', 'Helping at council festivals, markets and civic events.', NULL, 30),
  ('SENIORS', 'Seniors and community transport', 'Companionship visits and helping with community outings.', 'National police check', 40),
  ('BRIGADE', 'Bushfire brigade', 'Joining a local volunteer bushfire brigade.', 'National police check; the brigade arranges training', 50)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.volunteer_application (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_number text NOT NULL UNIQUE,
  program_id       uuid NOT NULL REFERENCES property.volunteer_program(id),
  customer_id      uuid REFERENCES property.customer(id),
  first_name       text NOT NULL,
  last_name        text NOT NULL,
  email            text,
  phone            text,
  availability     text,
  experience       text,
  checks_held      text,
  status           text NOT NULL DEFAULT 'lodged',
  decision_note    text,
  volunteer_id     uuid REFERENCES property.volunteer(id),
  decided_by       uuid,
  lodged_in_app    boolean NOT NULL DEFAULT false,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT volunteer_application_status_chk CHECK (status IN ('lodged','accepted','declined','withdrawn')),
  CONSTRAINT volunteer_application_declined_chk CHECK (status <> 'declined' OR coalesce(trim(decision_note), '') <> '')
);
CREATE INDEX IF NOT EXISTS ix_volunteer_application_customer ON property.volunteer_application (customer_id);

CREATE TABLE IF NOT EXISTS property.plaque_nomination (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nomination_number text NOT NULL UNIQUE,
  kind             text NOT NULL,
  customer_id      uuid REFERENCES property.customer(id),
  nominator_name   text NOT NULL,
  honouring        text NOT NULL,
  proposed_location text,
  citation         text NOT NULL,
  connection       text,
  status           text NOT NULL DEFAULT 'lodged',
  decision_note    text,
  decided_by       uuid,
  installed_on     date,
  lodged_in_app    boolean NOT NULL DEFAULT false,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plaque_nomination_kind_chk CHECK (kind IN ('person','place','event')),
  CONSTRAINT plaque_nomination_status_chk CHECK (status IN ('lodged','assessing','approved','declined','installed','withdrawn')),
  CONSTRAINT plaque_nomination_declined_chk CHECK (status <> 'declined' OR coalesce(trim(decision_note), '') <> '')
);
CREATE INDEX IF NOT EXISTS ix_plaque_nomination_customer ON property.plaque_nomination (customer_id);

-- ---- Impounded articles and vehicles, and surrendered vehicles (Orders & Notices)
CREATE TABLE IF NOT EXISTS property.impounded_item (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  impound_number   text NOT NULL UNIQUE,
  kind             text NOT NULL,
  description      text NOT NULL,
  registration     text,
  found_location   text NOT NULL,
  impounded_on     date NOT NULL DEFAULT current_date,
  held_at          text,
  owner_customer_id uuid REFERENCES property.customer(id),
  owner_notified_on date,
  dispose_after    date,
  status           text NOT NULL DEFAULT 'held',
  claim_detail     text,
  claimed_by_customer_id uuid REFERENCES property.customer(id),
  claimed_at       timestamptz,
  fee_invoice_id   uuid REFERENCES property.ar_invoice(id),
  released_on      date,
  released_by      uuid,
  outcome_note     text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT impounded_item_kind_chk CHECK (kind IN ('article','vehicle','shopping_trolley','sign','other')),
  CONSTRAINT impounded_item_status_chk CHECK (status IN ('held','claimed','awaiting_payment','released','disposed','sold')),
  CONSTRAINT impounded_item_vehicle_chk CHECK (kind <> 'vehicle' OR coalesce(trim(registration), '') <> '' OR coalesce(trim(description), '') <> ''),
  CONSTRAINT impounded_item_outcome_chk CHECK (status NOT IN ('disposed','sold') OR coalesce(trim(outcome_note), '') <> '')
);
CREATE INDEX IF NOT EXISTS ix_impounded_item_owner ON property.impounded_item (owner_customer_id);
CREATE INDEX IF NOT EXISTS ix_impounded_item_claimant ON property.impounded_item (claimed_by_customer_id);

CREATE TABLE IF NOT EXISTS property.vehicle_surrender (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  surrender_number text NOT NULL UNIQUE,
  customer_id      uuid REFERENCES property.customer(id),
  owner_name       text NOT NULL,
  registration     text,
  make_model       text NOT NULL,
  vin              text,
  location         text NOT NULL,
  is_registered_owner boolean NOT NULL,
  notes            text,
  status           text NOT NULL DEFAULT 'lodged',
  collection_on    date,
  decision_note    text,
  decided_by       uuid,
  lodged_in_app    boolean NOT NULL DEFAULT false,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vehicle_surrender_owner_chk CHECK (is_registered_owner),
  CONSTRAINT vehicle_surrender_status_chk CHECK (status IN ('lodged','accepted','collected','declined','withdrawn')),
  CONSTRAINT vehicle_surrender_declined_chk CHECK (status <> 'declined' OR coalesce(trim(decision_note), '') <> '')
);
CREATE INDEX IF NOT EXISTS ix_vehicle_surrender_customer ON property.vehicle_surrender (customer_id);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['gov_speaker','council_claim','volunteer_program','volunteer_application','plaque_nomination','impounded_item','vehicle_surrender'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('GOV_SPEAKER', 'Speaker registration number', 'SP', 1, 6),
  ('COUNCIL_CLAIM', 'Claim against the council number', 'CL', 1, 6),
  ('VOLUNTEER_APP', 'Volunteer application number', 'VA', 1, 6),
  ('PLAQUE_NOMINATION', 'Plaque nomination number', 'PN', 1, 6),
  ('IMPOUND_ITEM', 'Impounded item number', 'IM', 1, 6),
  ('VEHICLE_SURRENDER', 'Vehicle surrender number', 'VS', 1, 6)
ON CONFLICT (code) DO NOTHING;
