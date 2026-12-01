/* =============================================================================
 * 0446 THE CONTACT CENTRE: NICE CXone AND CALLS (CRM-01)
 *
 *   cc_config   the council's contact centre connection: which platform, its
 *               region and business unit, the API client (the secret sealed in
 *               the secret store), the queues to listen to, and the secret that
 *               signs the events the platform posts here. One row per install.
 *   cc_call     one row per call, keyed on the platform's own contact id, so an
 *               event delivered twice is the same call: who rang (ANI), which
 *               agent and queue took it, when it started and ended, the
 *               recording, the customer it was matched to, the one
 *               Communication it became, and the wrap-up note
 *   cc_call_request  the service requests raised from, or linked to, a call
 *
 * The provider is named, not assumed: a second platform (Genesys Cloud,
 * Microsoft Teams Phone) is a second adapter and a second value here, and no
 * screen changes.
 * ===========================================================================*/
CREATE TABLE IF NOT EXISTS property.cc_config (
  id             smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  provider       text NOT NULL DEFAULT 'nice_cxone' CHECK (provider IN ('nice_cxone','genesys_cloud','teams_phone','replay')),
  is_enabled     boolean NOT NULL DEFAULT false,
  region         text,
  business_unit  text,
  api_base       text,
  auth_url       text,
  client_id      text,
  client_secret  text,
  webhook_secret text,
  queues         text[] NOT NULL DEFAULT '{}',
  click_to_dial  boolean NOT NULL DEFAULT false,
  last_test_at   timestamptz,
  last_test_ok   boolean,
  last_test_note text,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid
);
INSERT INTO property.cc_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.cc_call (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider         text NOT NULL,
  contact_id       text NOT NULL,
  direction        text NOT NULL DEFAULT 'inbound' CHECK (direction IN ('inbound','outbound')),
  ani              text,
  ani_digits       text,
  dnis             text,
  agent_id         text,
  agent_name       text,
  user_id          uuid,
  queue            text,
  started_at       timestamptz,
  answered_at      timestamptz,
  ended_at         timestamptz,
  duration_s       int,
  recording_ref    text,
  customer_id      uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  match_kind       text CHECK (match_kind IN ('one','many','none')),
  communication_id uuid,
  wrap_up          text,
  status           text NOT NULL DEFAULT 'ringing' CHECK (status IN ('ringing','connected','ended')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, contact_id)
);
CREATE INDEX IF NOT EXISTS idx_cc_call_customer ON property.cc_call (customer_id);
CREATE INDEX IF NOT EXISTS idx_cc_call_started ON property.cc_call (started_at DESC);

CREATE TABLE IF NOT EXISTS property.cc_call_request (
  call_id    uuid NOT NULL REFERENCES property.cc_call(id) ON DELETE CASCADE,
  request_id uuid NOT NULL REFERENCES property.service_request(id) ON DELETE CASCADE,
  how        text NOT NULL DEFAULT 'linked' CHECK (how IN ('created','linked')),
  linked_at  timestamptz NOT NULL DEFAULT now(),
  linked_by  uuid,
  PRIMARY KEY (call_id, request_id)
);

/** The last nine digits of a phone number: enough to tell two Australian
 *  numbers apart whether written 0412 345 678, +61 412 345 678 or 61412345678. */
CREATE OR REPLACE FUNCTION property.phone_key(p text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN length(regexp_replace(COALESCE(p,''), '\D', '', 'g')) >= 8
              THEN right(regexp_replace(p, '\D', '', 'g'), 9) END;
$$;
CREATE INDEX IF NOT EXISTS idx_customer_phone_key ON property.customer (property.phone_key(phone)) WHERE phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customer_mobile_key ON property.customer (property.phone_key(mobile)) WHERE mobile IS NOT NULL;

-- A call is a communication kind already ('phone'); the call screen links it.
ALTER TABLE property.service_request ADD COLUMN IF NOT EXISTS channel text;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['cc_call','cc_call_request'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
-- cc_config holds two secrets, so, like every table that does, no audit trigger.
