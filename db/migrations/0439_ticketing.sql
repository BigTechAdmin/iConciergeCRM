/* =============================================================================
 * 0439 TICKETING (BR-T0 to BR-T9), part of Venues and Events
 *
 *  ticket_event          an event tickets are sold for: when, where, the seat
 *                        map if seating is allocated, sales window, capacity,
 *                        the refund policy, status
 *  ticket_type           adult, concession, child, group: price, capacity, how
 *                        many people one ticket admits (BR-T1)
 *  ticket_price_window   an early-bird price for a time, optionally for the
 *                        first so many sold (BR-T8)
 *  ticket_seat_map       a venue's seating, section, row and seat (BR-T6)
 *  ticket_seat
 *  ticket_event_seat     each seat's state for one event: available, held for
 *                        an order being paid, sold or blocked
 *  ticket_order          one purchase, by channel: online, the resident app,
 *                        phone, the counter or the door (BR-T2); its invoice
 *                        and payment go through receivables like any other sale
 *  ticket                one admission, with its own QR code (BR-T3)
 *  ticket_refund_policy  how much comes back how close to the event, an admin
 *                        fee, and whether a credit can be taken instead (BR-T4)
 *  ticket_credit         a credit a customer holds, and where it was used
 *  ticket_season         a season (any N events in a period) or a bundle (a
 *                        fixed set of events) (BR-T9)
 *  ticket_season_pass    one pass sold
 *  ticket_external_*     events and sales pulled from another ticketing
 *                        platform, matched to customers (BR-T0)
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.ticketing_settings (
  id                     int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled                boolean NOT NULL DEFAULT false,
  revenue_account_code   text,
  box_office_debtor_id   uuid,
  hold_minutes           int NOT NULL DEFAULT 15 CHECK (hold_minutes BETWEEN 2 AND 120),
  max_per_order          int NOT NULL DEFAULT 20 CHECK (max_per_order BETWEEN 1 AND 500),
  apple_pass_type_id     text,
  apple_team_id          text,
  apple_certificate      text,       -- sealed: pass type certificate and key, PEM
  apple_wwdr             text,       -- Apple's intermediate certificate, PEM (public)
  google_issuer_id       text,
  google_service_account text,       -- sealed: service account JSON
  external_platform      text,
  external_base_url      text,
  external_auth_header   text NOT NULL DEFAULT 'Authorization',
  external_auth_type     text NOT NULL DEFAULT 'bearer' CHECK (external_auth_type IN ('bearer','api_key','basic')),
  external_secret        text,       -- sealed
  external_events_path   text,
  external_sales_path    text,
  external_field_map     jsonb NOT NULL DEFAULT '{"items":"items","eventId":"id","eventTitle":"name","eventStart":"startDate","eventVenue":"venue","saleId":"id","saleEventId":"eventId","buyerName":"buyerName","buyerEmail":"buyerEmail","quantity":"quantity","amount":"total","purchasedAt":"createdAt"}'::jsonb,
  external_last_sync     timestamptz,
  updated_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.ticketing_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.ticket_refund_policy (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                  text NOT NULL UNIQUE,
  rules                 jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{"daysBefore":14,"refundPct":100}, ...] most generous first
  admin_fee             numeric(10,2) NOT NULL DEFAULT 0 CHECK (admin_fee >= 0),
  allow_credit          boolean NOT NULL DEFAULT true,
  credit_months         int NOT NULL DEFAULT 12 CHECK (credit_months BETWEEN 1 AND 60),
  is_default            boolean NOT NULL DEFAULT false,
  created_at            timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.ticket_refund_policy (name, rules, admin_fee, allow_credit, credit_months, is_default)
VALUES ('Standard (proposal for the council to set)', '[{"daysBefore":14,"refundPct":100},{"daysBefore":2,"refundPct":50},{"daysBefore":0,"refundPct":0}]'::jsonb, 0, true, 12, true)
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.ticket_seat_map (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  venue_id    uuid,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.ticket_seat (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  map_id      uuid NOT NULL REFERENCES property.ticket_seat_map(id) ON DELETE CASCADE,
  section     text NOT NULL,
  row_label   text NOT NULL,
  seat_number int NOT NULL,
  x           int NOT NULL,
  y           int NOT NULL,
  kind        text NOT NULL DEFAULT 'standard' CHECK (kind IN ('standard','accessible','companion','restricted')),
  UNIQUE (map_id, section, row_label, seat_number)
);

CREATE TABLE IF NOT EXISTS property.ticket_event (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_number     text NOT NULL UNIQUE,
  title            text NOT NULL,
  description      text,
  venue_id         uuid,
  venue_name       text,
  seat_map_id      uuid REFERENCES property.ticket_seat_map(id),
  starts_at        timestamptz NOT NULL,
  ends_at          timestamptz,
  doors_at         timestamptz,
  sales_open_at    timestamptz,
  sales_close_at   timestamptz,
  capacity         int CHECK (capacity IS NULL OR capacity > 0),
  online           boolean NOT NULL DEFAULT true,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','on_sale','sales_closed','cancelled','completed')),
  refund_policy_id uuid REFERENCES property.ticket_refund_policy(id),
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ticket_event_time_chk CHECK (ends_at IS NULL OR ends_at >= starts_at)
);
CREATE TABLE IF NOT EXISTS property.ticket_type (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          uuid NOT NULL REFERENCES property.ticket_event(id) ON DELETE CASCADE,
  name              text NOT NULL,
  price             numeric(10,2) NOT NULL CHECK (price >= 0),
  capacity          int CHECK (capacity IS NULL OR capacity > 0),
  admits            int NOT NULL DEFAULT 1 CHECK (admits BETWEEN 1 AND 50),
  needs_concession  boolean NOT NULL DEFAULT false,
  sort_order        int NOT NULL DEFAULT 0,
  is_active         boolean NOT NULL DEFAULT true,
  UNIQUE (event_id, name)
);
CREATE TABLE IF NOT EXISTS property.ticket_price_window (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_type_id  uuid NOT NULL REFERENCES property.ticket_type(id) ON DELETE CASCADE,
  label           text NOT NULL DEFAULT 'Early bird',
  price           numeric(10,2) NOT NULL CHECK (price >= 0),
  starts_at       timestamptz NOT NULL,
  ends_at         timestamptz NOT NULL,
  quantity_limit  int CHECK (quantity_limit IS NULL OR quantity_limit > 0),
  CONSTRAINT ticket_window_time_chk CHECK (ends_at > starts_at)
);
CREATE TABLE IF NOT EXISTS property.ticket_season (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL UNIQUE,
  description  text,
  kind         text NOT NULL CHECK (kind IN ('season','bundle')),
  price        numeric(10,2) NOT NULL CHECK (price >= 0),
  starts_on    date,
  ends_on      date,
  event_ids    uuid[] NOT NULL DEFAULT '{}',
  max_events   int CHECK (max_events IS NULL OR max_events > 0),
  capacity     int CHECK (capacity IS NULL OR capacity > 0),
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.ticket_order (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number            text NOT NULL UNIQUE,
  event_id                uuid REFERENCES property.ticket_event(id),
  season_id               uuid REFERENCES property.ticket_season(id),
  customer_id             uuid,
  buyer_name              text,
  buyer_email             text,
  buyer_phone             text,
  channel                 text NOT NULL CHECK (channel IN ('online','app','phone','counter','door')),
  status                  text NOT NULL DEFAULT 'held' CHECK (status IN ('held','paid','cancelled','expired','refunded','part_refunded')),
  hold_expires_at         timestamptz,
  subtotal                numeric(12,2) NOT NULL DEFAULT 0,
  credit_used             numeric(12,2) NOT NULL DEFAULT 0,
  total                   numeric(12,2) NOT NULL DEFAULT 0,
  invoice_id              uuid,
  payment_transaction_id  uuid,
  payment_method          text,
  paid_at                 timestamptz,
  created_by              uuid,
  created_at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ticket_order_customer ON property.ticket_order(customer_id);
CREATE INDEX IF NOT EXISTS idx_ticket_order_event ON property.ticket_order(event_id);
CREATE TABLE IF NOT EXISTS property.ticket_season_pass (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pass_number  text NOT NULL UNIQUE,
  season_id    uuid NOT NULL REFERENCES property.ticket_season(id),
  order_id     uuid NOT NULL REFERENCES property.ticket_order(id),
  customer_id  uuid,
  holder_name  text,
  status       text NOT NULL DEFAULT 'held' CHECK (status IN ('held','active','refunded','cancelled')),
  events_used  int NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.ticket (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_number   text NOT NULL UNIQUE,
  order_id        uuid NOT NULL REFERENCES property.ticket_order(id) ON DELETE CASCADE,
  event_id        uuid NOT NULL REFERENCES property.ticket_event(id),
  ticket_type_id  uuid REFERENCES property.ticket_type(id),
  type_name       text NOT NULL,
  seat_id         uuid REFERENCES property.ticket_seat(id),
  seat_label      text,
  window_id       uuid REFERENCES property.ticket_price_window(id),
  price_paid      numeric(10,2) NOT NULL DEFAULT 0,
  admits          int NOT NULL DEFAULT 1,
  season_pass_id  uuid REFERENCES property.ticket_season_pass(id),
  holder_name     text,
  qr_token        text NOT NULL UNIQUE,
  status          text NOT NULL DEFAULT 'held' CHECK (status IN ('held','valid','checked_in','refunded','credited','cancelled')),
  checked_in_at   timestamptz,
  checked_in_by   uuid,
  check_in_method text CHECK (check_in_method IN ('scan','list','paper')),
  refunded_amount numeric(10,2) NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ticket_event ON property.ticket(event_id, status);
CREATE INDEX IF NOT EXISTS idx_ticket_order ON property.ticket(order_id);
CREATE TABLE IF NOT EXISTS property.ticket_event_seat (
  event_id         uuid NOT NULL REFERENCES property.ticket_event(id) ON DELETE CASCADE,
  seat_id          uuid NOT NULL REFERENCES property.ticket_seat(id) ON DELETE CASCADE,
  status           text NOT NULL DEFAULT 'available' CHECK (status IN ('available','held','sold','blocked')),
  order_id         uuid REFERENCES property.ticket_order(id) ON DELETE SET NULL,
  hold_expires_at  timestamptz,
  ticket_id        uuid REFERENCES property.ticket(id) ON DELETE SET NULL,
  PRIMARY KEY (event_id, seat_id)
);
CREATE TABLE IF NOT EXISTS property.ticket_credit (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id       uuid NOT NULL,
  amount            numeric(10,2) NOT NULL CHECK (amount > 0),
  remaining         numeric(10,2) NOT NULL CHECK (remaining >= 0),
  source_ticket_id  uuid REFERENCES property.ticket(id),
  reason            text,
  expires_on        date NOT NULL,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ticket_credit_remaining_chk CHECK (remaining <= amount)
);
CREATE INDEX IF NOT EXISTS idx_ticket_credit_customer ON property.ticket_credit(customer_id);
CREATE TABLE IF NOT EXISTS property.ticket_credit_use (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_id  uuid NOT NULL REFERENCES property.ticket_credit(id),
  order_id   uuid NOT NULL REFERENCES property.ticket_order(id),
  amount     numeric(10,2) NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.ticket_external_event (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform     text NOT NULL,
  external_id  text NOT NULL,
  title        text,
  starts_at    timestamptz,
  venue        text,
  synced_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform, external_id)
);
CREATE TABLE IF NOT EXISTS property.ticket_external_sale (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform           text NOT NULL,
  external_id        text NOT NULL,
  external_event_id  text,
  buyer_name         text,
  buyer_email        text,
  customer_id        uuid,
  quantity           int NOT NULL DEFAULT 1,
  amount             numeric(12,2) NOT NULL DEFAULT 0,
  purchased_at       timestamptz,
  synced_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform, external_id)
);
CREATE INDEX IF NOT EXISTS idx_ticket_external_sale_customer ON property.ticket_external_sale(customer_id);

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('TICKET_EVENT_NUMBER', 'Ticketed event', 'TE', 1, 5),
  ('TICKET_ORDER_NUMBER', 'Ticket order', 'TO', 1, 6),
  ('TICKET_NUMBER', 'Ticket', 'TK', 1, 7),
  ('TICKET_PASS_NUMBER', 'Season pass', 'SP', 1, 5)
ON CONFLICT (code) DO NOTHING;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['ticket_refund_policy','ticket_seat_map','ticket_event','ticket_type','ticket_price_window','ticket_season','ticket_order','ticket_season_pass','ticket','ticket_credit','ticket_credit_use'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
