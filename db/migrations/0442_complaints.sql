/* =============================================================================
 * 0442 COMPLAINTS, COMPLIMENTS AND SUGGESTIONS (CRM-02)
 *
 * A register of its own, apart from service requests. A service request asks
 * the council to DO something (fill a pothole); a complaint is about how the
 * council did or did not do it, and is handled to a different standard: it is
 * acknowledged within a set time, investigated, given an outcome with findings
 * and a remedy, can be reviewed internally, and can be referred to an oversight
 * body. Mixing the two was how "Asbestos Complaint" came to be a request type.
 *
 *   complaint                 the register: complaints, compliments, suggestions
 *   complaint_category        classification, configurable per council, each
 *                             one able to make its complaints RESTRICTED
 *   complaint_stage           the lifecycle, names configurable, the two
 *                             optional stages can be switched off
 *   complaint_settings        acknowledge and resolve timeframes, on the
 *                             business-hours calendar from 0441
 *   complaint_external_body   the oversight bodies a complaint can go to
 *   complaint_access          named managers who may see a restricted one
 *   complaint_note            the conversation, internal or shared with the
 *                             customer
 *   complaint_action          improvement actions with an owner and a due date
 *   complaint_stage_history   every stage change
 *   complaint_event           acknowledgement and resolution breaches, once each
 *
 * RESTRICTED: a complaint about a staff member, or about privacy, is visible
 * only to a holder of complaints.restricted, to the officer handling it, and to
 * the managers named on it. The rule is one SQL function, asked by the
 * register, the detail, the documents and the search, so it cannot be true in
 * one place and false in another.
 * ===========================================================================*/

CREATE TABLE IF NOT EXISTS property.complaint_category (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           text NOT NULL UNIQUE,
  name           text NOT NULL,
  description    text,
  applies_to     text[] NOT NULL DEFAULT '{complaint}',
  is_restricted  boolean NOT NULL DEFAULT false,
  is_public      boolean NOT NULL DEFAULT true,
  org_unit_id    uuid REFERENCES property.sr_org_unit(id) ON DELETE SET NULL,
  action_group_id uuid REFERENCES property.sr_action_group(id) ON DELETE SET NULL,
  is_active      boolean NOT NULL DEFAULT true,
  sort_order     int NOT NULL DEFAULT 100,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.complaint_stage (
  code        text PRIMARY KEY CHECK (code IN ('received','acknowledged','investigation','outcome','closed','internal_review','referred')),
  name        text NOT NULL,
  public_name text NOT NULL,
  sort_order  int NOT NULL,
  is_optional boolean NOT NULL DEFAULT false,
  is_active   boolean NOT NULL DEFAULT true
);
INSERT INTO property.complaint_stage (code, name, public_name, sort_order, is_optional) VALUES
  ('received',        'Received',                    'Received',                  10, false),
  ('acknowledged',    'Acknowledged',                'Acknowledged',              20, false),
  ('investigation',   'Under investigation',         'Being looked into',         30, false),
  ('outcome',         'Outcome decided',             'Outcome decided',           40, false),
  ('internal_review', 'Internal review',             'Being reviewed',            50, true),
  ('referred',        'Referred to external body',   'Referred to another body',  60, true),
  ('closed',          'Closed',                      'Closed',                    70, false)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.complaint_settings (
  id                 smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  calendar_id        uuid REFERENCES property.sla_calendar(id) ON DELETE SET NULL,
  ack_amount         numeric NOT NULL DEFAULT 2 CHECK (ack_amount >= 0),
  ack_unit           text NOT NULL DEFAULT 'business_days' CHECK (ack_unit IN ('business_hours','business_days','calendar_hours','calendar_days')),
  resolve_amount     numeric NOT NULL DEFAULT 20 CHECK (resolve_amount >= 0),
  resolve_unit       text NOT NULL DEFAULT 'business_days' CHECK (resolve_unit IN ('business_hours','business_days','calendar_hours','calendar_days')),
  review_amount      numeric NOT NULL DEFAULT 20 CHECK (review_amount >= 0),
  review_unit        text NOT NULL DEFAULT 'business_days' CHECK (review_unit IN ('business_hours','business_days','calendar_hours','calendar_days')),
  auto_acknowledge   boolean NOT NULL DEFAULT true,
  breach_emails      text[] NOT NULL DEFAULT '{}',
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid
);
INSERT INTO property.complaint_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.complaint_external_body (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL UNIQUE,
  jurisdiction text,
  email        text,
  website      text,
  is_active    boolean NOT NULL DEFAULT true,
  sort_order   int NOT NULL DEFAULT 100
);

CREATE TABLE IF NOT EXISTS property.complaint (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_number   text NOT NULL UNIQUE,
  kind               text NOT NULL DEFAULT 'complaint' CHECK (kind IN ('complaint','compliment','suggestion')),
  category_id        uuid REFERENCES property.complaint_category(id) ON DELETE SET NULL,
  subject            text NOT NULL,
  description        text,
  customer_id        uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  property_id        uuid REFERENCES property.property(id) ON DELETE SET NULL,
  service_request_id uuid REFERENCES property.service_request(id) ON DELETE SET NULL,
  staff_user_id      uuid,
  staff_name         text,
  org_unit_id        uuid REFERENCES property.sr_org_unit(id) ON DELETE SET NULL,
  action_group_id    uuid REFERENCES property.sr_action_group(id) ON DELETE SET NULL,
  officer_user_id    uuid,
  stage              text NOT NULL DEFAULT 'received' REFERENCES property.complaint_stage(code),
  channel            text NOT NULL DEFAULT 'staff' CHECK (channel IN ('app','portal','phone','email','counter','letter','staff','webform')),
  lodged_by          text NOT NULL DEFAULT 'staff' CHECK (lodged_by IN ('customer','staff')),
  is_restricted      boolean NOT NULL DEFAULT false,
  received_at        timestamptz NOT NULL DEFAULT now(),
  ack_due_at         timestamptz,
  acknowledged_at    timestamptz,
  due_at             timestamptz,
  closed_at          timestamptz,
  calendar_id        uuid REFERENCES property.sla_calendar(id) ON DELETE SET NULL,
  outcome            text CHECK (outcome IN ('upheld','partly_upheld','not_upheld','resolved','withdrawn','noted')),
  findings           text,
  remedy             text,
  root_cause         text,
  outcome_at         timestamptz,
  outcome_sent_at    timestamptz,
  parent_id          uuid REFERENCES property.complaint(id) ON DELETE SET NULL,
  is_review          boolean NOT NULL DEFAULT false,
  referred_body_id   uuid REFERENCES property.complaint_external_body(id) ON DELETE SET NULL,
  referred_at        timestamptz,
  referral_note      text,
  contact_name       text,
  contact_email      citext,
  contact_phone      text,
  deleted_at         timestamptz,
  created_by         uuid,
  updated_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_complaint_customer ON property.complaint (customer_id);
CREATE INDEX IF NOT EXISTS idx_complaint_open_due ON property.complaint (due_at) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_complaint_parent ON property.complaint (parent_id);
CREATE INDEX IF NOT EXISTS idx_complaint_sr ON property.complaint (service_request_id);

CREATE TABLE IF NOT EXISTS property.complaint_access (
  complaint_id uuid NOT NULL REFERENCES property.complaint(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL,
  granted_by   uuid,
  granted_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (complaint_id, user_id)
);

CREATE TABLE IF NOT EXISTS property.complaint_note (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id   uuid NOT NULL REFERENCES property.complaint(id) ON DELETE CASCADE,
  body           text NOT NULL,
  is_internal    boolean NOT NULL DEFAULT true,
  author_kind    text NOT NULL DEFAULT 'staff' CHECK (author_kind IN ('staff','customer','system')),
  author_user_id uuid,
  author_name    text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_complaint_note ON property.complaint_note (complaint_id, created_at);

CREATE TABLE IF NOT EXISTS property.complaint_action (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id   uuid NOT NULL REFERENCES property.complaint(id) ON DELETE CASCADE,
  description    text NOT NULL,
  owner_user_id  uuid,
  owner_name     text,
  due_date       date,
  done_at        timestamptz,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.complaint_stage_history (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES property.complaint(id) ON DELETE CASCADE,
  from_stage   text,
  to_stage     text NOT NULL,
  note         text,
  changed_by   uuid,
  changed_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_complaint_stage_history ON property.complaint_stage_history (complaint_id, changed_at);

CREATE TABLE IF NOT EXISTS property.complaint_event (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES property.complaint(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('ack_breach','resolve_breach')),
  due_at       timestamptz NOT NULL,
  fired_at     timestamptz NOT NULL DEFAULT now(),
  recipients   text[] NOT NULL DEFAULT '{}',
  UNIQUE (complaint_id, kind, due_at)
);

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('COMPLAINT_REFERENCE', 'Complaints and feedback', 'CF-', 1, 5)
ON CONFLICT (code) DO NOTHING;

/** May this user read this complaint? Unrestricted: anyone with
 *  complaints.view (the route checks that). Restricted: a holder of
 *  complaints.restricted, the officer handling it, or a named manager. */
CREATE OR REPLACE FUNCTION property.complaint_can_read(cid uuid, uid uuid, has_restricted boolean)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM property.complaint c
     WHERE c.id = cid AND c.deleted_at IS NULL
       AND (NOT c.is_restricted OR has_restricted OR c.officer_user_id = uid
            OR EXISTS (SELECT 1 FROM property.complaint_access a WHERE a.complaint_id = c.id AND a.user_id = uid)));
$$;

-- Starter classification. Councils change these; nothing here names a council.
INSERT INTO property.complaint_category (code, name, description, applies_to, is_restricted, sort_order) VALUES
  ('service_delivery', 'Service delivery', 'How a council service was delivered, or not delivered.', '{complaint,compliment,suggestion}', false, 10),
  ('staff_conduct',    'Staff conduct',    'The behaviour or conduct of a member of council staff.',   '{complaint,compliment}', true, 20),
  ('decision_policy',  'Decision or policy', 'A council decision, or a policy the council applies.',  '{complaint,suggestion}', false, 30),
  ('privacy',          'Privacy',          'How the council collected, used or disclosed personal information.', '{complaint}', true, 40),
  ('fees_charges',     'Fees and charges', 'A fee, charge, rate or fine.',                              '{complaint,suggestion}', false, 50),
  ('communication',    'Communication',    'How the council communicated, or failed to.',               '{complaint,compliment,suggestion}', false, 60),
  ('facilities',       'Facilities and places', 'Parks, buildings, roads and other council places.',   '{complaint,compliment,suggestion}', false, 70),
  ('other',            'Something else',   'Anything that does not fit above.',                         '{complaint,compliment,suggestion}', false, 90)
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.complaint_external_body (name, jurisdiction, website, sort_order) VALUES
  ('NSW Ombudsman', 'NSW', 'https://www.ombo.nsw.gov.au', 10),
  ('Information and Privacy Commission NSW', 'NSW', 'https://www.ipc.nsw.gov.au', 20),
  ('Office of Local Government NSW', 'NSW', 'https://www.olg.nsw.gov.au', 30),
  ('Victorian Ombudsman', 'VIC', 'https://www.ombudsman.vic.gov.au', 40),
  ('Office of the Victorian Information Commissioner', 'VIC', 'https://ovic.vic.gov.au', 50),
  ('Local Government Inspectorate (Victoria)', 'VIC', 'https://www.lgi.vic.gov.au', 60),
  ('Ombudsman Western Australia', 'WA', 'https://www.ombudsman.wa.gov.au', 70)
ON CONFLICT (name) DO NOTHING;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['complaint_category','complaint_stage','complaint_settings','complaint_external_body','complaint','complaint_access','complaint_note','complaint_action','complaint_stage_history','complaint_event'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
