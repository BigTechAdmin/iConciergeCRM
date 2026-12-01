/* =============================================================================
 * 0397 VENUE HIRE: TERMS BY HIRER TYPE, PRICING RULES, RESOURCES, CLOSURES,
 * CHANGE RULES AND DIRECT CONFIRMATION (M18 BR-01 to BR-04, BR-06, BR-07,
 * BR-17)
 *
 * TERMS. A terms document belongs to a venue and a hirer type (fee category),
 * to a venue for every hirer type, or to every venue. The most specific current
 * version is the one a hirer is shown, and the version they accepted is kept on
 * the booking with when, by whom and from where.
 *
 * PRICING RULES. Adjustments the quote applies by itself: a percentage on the
 * hours that fall on certain days, after a certain time or in a peak period; a
 * discount by hirer type; a minimum hire; a half or full day package price. Each
 * shows on the quote and the invoice as its own line with its reason.
 *
 * RESOURCES. Microphones, chairs, marquees, a technician: held by a venue or in
 * a shared pool, with a quantity and a price per booking, hour or day. A booking
 * cannot take more than there are across bookings that overlap.
 *
 * CLOSURES. A venue (or every venue) closed for a period, planned or reactive.
 * Applying it cancels every booking it touches with no cancellation fee, refunds
 * what was paid, releases the bond and tells each hirer.
 *
 * CHANGE RULES. What a hirer may change, how much notice it needs, what it
 * costs and whether it is approved by itself or reviewed by staff.
 *
 * DIRECT CONFIRMATION. Rules naming a venue, hirer type, kind of event and
 * number of people under which a booking is confirmed without an officer.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.venue_terms (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id         uuid REFERENCES property.venue(id) ON DELETE CASCADE,
  fee_category_id  uuid REFERENCES property.venue_fee_category(id) ON DELETE CASCADE,
  title            text NOT NULL,
  body             text NOT NULL,
  version          int NOT NULL DEFAULT 1,
  is_current       boolean NOT NULL DEFAULT true,
  effective_from   date NOT NULL DEFAULT current_date,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_venue_terms ON property.venue_terms (venue_id, fee_category_id) WHERE is_current;

CREATE TABLE IF NOT EXISTS property.venue_booking_terms (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id    uuid NOT NULL REFERENCES property.venue_booking(id) ON DELETE CASCADE,
  terms_id      uuid NOT NULL REFERENCES property.venue_terms(id),
  version       int NOT NULL,
  title         text NOT NULL,
  accepted_at   timestamptz NOT NULL DEFAULT now(),
  accepted_by_user uuid,
  accepted_by_customer uuid,
  accepted_ip   text,
  UNIQUE (booking_id, terms_id)
);

CREATE TABLE IF NOT EXISTS property.venue_pricing_rule (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id         uuid REFERENCES property.venue(id) ON DELETE CASCADE,
  fee_category_id  uuid REFERENCES property.venue_fee_category(id) ON DELETE CASCADE,
  name             text NOT NULL,
  kind             text NOT NULL,
  days_of_week     int[],
  time_from        time,
  time_to          time,
  date_from        date,
  date_to          date,
  percent          numeric(7,2),
  amount           numeric(12,2),
  hours            numeric(6,2),
  is_active        boolean NOT NULL DEFAULT true,
  sort_order       int NOT NULL DEFAULT 100,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (kind IN ('surcharge','discount','minimum','package'))
);

CREATE TABLE IF NOT EXISTS property.venue_resource (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id          uuid REFERENCES property.venue(id) ON DELETE CASCADE,
  name              text NOT NULL,
  category          text NOT NULL DEFAULT 'equipment',
  quantity          int NOT NULL DEFAULT 1 CHECK (quantity >= 0),
  unit_price        numeric(12,2) NOT NULL DEFAULT 0,
  price_basis       text NOT NULL DEFAULT 'booking',
  taxable           boolean NOT NULL DEFAULT true,
  setup_minutes     int NOT NULL DEFAULT 0,
  packdown_minutes  int NOT NULL DEFAULT 0,
  staff_only        boolean NOT NULL DEFAULT false,
  is_active         boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (category IN ('equipment','furniture','av','catering_equipment','marquee','staff','other')),
  CHECK (price_basis IN ('booking','hour','day'))
);
CREATE TABLE IF NOT EXISTS property.venue_booking_resource (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id   uuid NOT NULL REFERENCES property.venue_booking(id) ON DELETE CASCADE,
  resource_id  uuid NOT NULL REFERENCES property.venue_resource(id),
  quantity     int NOT NULL CHECK (quantity > 0),
  note         text,
  UNIQUE (booking_id, resource_id)
);
CREATE INDEX IF NOT EXISTS idx_venue_booking_resource ON property.venue_booking_resource (resource_id);

CREATE TABLE IF NOT EXISTS property.venue_closure (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id    uuid REFERENCES property.venue(id) ON DELETE CASCADE,
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz NOT NULL,
  kind        text NOT NULL DEFAULT 'planned' CHECK (kind IN ('planned','reactive')),
  reason      text NOT NULL,
  applied_at  timestamptz,
  applied_by  uuid,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE TABLE IF NOT EXISTS property.venue_closure_booking (
  closure_id   uuid NOT NULL REFERENCES property.venue_closure(id) ON DELETE CASCADE,
  booking_id   uuid NOT NULL REFERENCES property.venue_booking(id) ON DELETE CASCADE,
  outcome      text NOT NULL,
  refunded     numeric(12,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (closure_id, booking_id)
);

CREATE TABLE IF NOT EXISTS property.venue_change_rule (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id          uuid REFERENCES property.venue(id) ON DELETE CASCADE,
  change_type       text NOT NULL,
  fee_amount        numeric(12,2) NOT NULL DEFAULT 0,
  min_notice_days   int NOT NULL DEFAULT 0,
  auto_approve      boolean NOT NULL DEFAULT false,
  is_active         boolean NOT NULL DEFAULT true,
  CHECK (change_type IN ('date_time','venue','attendees','details')),
  UNIQUE (venue_id, change_type)
);
CREATE TABLE IF NOT EXISTS property.venue_change_request (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id     uuid NOT NULL REFERENCES property.venue_booking(id) ON DELETE CASCADE,
  change_type    text NOT NULL,
  requested      jsonb NOT NULL,
  fee_amount     numeric(12,2) NOT NULL DEFAULT 0,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','declined')),
  fee_invoice_id uuid,
  requested_by_customer uuid,
  requested_by_user uuid,
  requested_at   timestamptz NOT NULL DEFAULT now(),
  decided_by     uuid,
  decided_at     timestamptz,
  decision_note  text
);
CREATE INDEX IF NOT EXISTS idx_venue_change_request ON property.venue_change_request (booking_id);

CREATE TABLE IF NOT EXISTS property.venue_approval_rule (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id         uuid REFERENCES property.venue(id) ON DELETE CASCADE,
  fee_category_id  uuid REFERENCES property.venue_fee_category(id) ON DELETE CASCADE,
  event_type       text,
  max_attendees    int,
  confirm_directly boolean NOT NULL DEFAULT true,
  note             text,
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now()
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['venue_terms','venue_booking_terms','venue_pricing_rule','venue_resource','venue_booking_resource','venue_closure','venue_closure_booking','venue_change_rule','venue_change_request','venue_approval_rule'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
