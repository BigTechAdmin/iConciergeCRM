/* =============================================================================
 * 0447 THE SURVEY AFTER A REQUEST IS FINISHED (CRM-10)
 *
 *   sr_survey_settings   on or off, how many finished requests to ask about
 *                        (sampling), how long the link lasts, and what counts
 *                        as a low score. One row per install.
 *   sr_survey_question   up to five questions: a 1 to 5 scale, yes or no, or a
 *                        comment. Scale questions make up the score.
 *   sr_survey_type_rule  per request type: leave it out (a sensitive type), or
 *                        sample it at its own rate
 *   sr_survey_key        the key that signs survey links, made here once so a
 *                        link sent before a restart still opens after it.
 *                        A secret, so no audit trigger, and no screen shows it.
 *   sr_survey            ONE row per finished request, whatever happened: sent,
 *                        answered, left out and why. The unique request id is
 *                        what makes "exactly one survey" true when a request is
 *                        finalised, reopened and finalised again.
 *   sr_survey_followup   a low score becomes a follow up for the team leader
 *
 * Only a request FINALISED from now on is asked about: a request imported or
 * loaded already finished is history, not a service just given.
 *
 * The row is written by the database, in the same transaction that finalises
 * the request, so no screen or import that closes a request can skip it. The
 * sweep sends it.
 * ===========================================================================*/
CREATE TABLE IF NOT EXISTS property.sr_survey_settings (
  id                 smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  is_enabled         boolean NOT NULL DEFAULT true,
  sample_percent     int NOT NULL DEFAULT 100 CHECK (sample_percent BETWEEN 0 AND 100),
  delay_minutes      int NOT NULL DEFAULT 0 CHECK (delay_minutes BETWEEN 0 AND 10080),
  expires_days       int NOT NULL DEFAULT 14 CHECK (expires_days BETWEEN 1 AND 90),
  low_score          numeric(3,1) NOT NULL DEFAULT 2 CHECK (low_score BETWEEN 1 AND 5),
  followup_days      int NOT NULL DEFAULT 2 CHECK (followup_days BETWEEN 0 AND 30),
  intro              text NOT NULL DEFAULT 'Thank you for letting us know. We would like to hear how we went. It takes less than a minute.',
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid
);
INSERT INTO property.sr_survey_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.sr_survey_question (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text UNIQUE NOT NULL,
  label       text NOT NULL,
  kind        text NOT NULL DEFAULT 'scale' CHECK (kind IN ('scale','yesno','text')),
  is_required boolean NOT NULL DEFAULT false,
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 100,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.sr_survey_question (code, label, kind, is_required, sort_order) VALUES
  ('satisfaction', 'Overall, how satisfied are you with how we handled your request?', 'scale', true, 10),
  ('timeliness',   'How satisfied are you with how long it took?', 'scale', false, 20),
  ('ease',         'How easy was it to tell us about the problem?', 'scale', false, 30),
  ('comments',     'Is there anything else you would like to tell us?', 'text', false, 40)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.sr_survey_type_rule (
  type_id        uuid PRIMARY KEY REFERENCES property.sr_request_type(id) ON DELETE CASCADE,
  is_excluded    boolean NOT NULL DEFAULT false,
  sample_percent int CHECK (sample_percent BETWEEN 0 AND 100),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.sr_survey_key (
  id  smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  key bytea NOT NULL DEFAULT gen_random_bytes(32)
);
INSERT INTO property.sr_survey_key (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.sr_survey (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id      uuid NOT NULL UNIQUE REFERENCES property.service_request(id) ON DELETE CASCADE,
  customer_id     uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  type_id         uuid,
  action_group_id uuid,
  officer_user_id uuid,
  status          text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','sent','responded','excluded','not_sampled','no_contact','expired','switched_off')),
  reason          text,
  nonce           text,
  send_after      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz,
  expires_at      timestamptz,
  responded_at    timestamptz,
  answers         jsonb,
  score           numeric(3,1),
  is_low          boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sr_survey_status ON property.sr_survey (status, send_after);
CREATE INDEX IF NOT EXISTS idx_sr_survey_customer ON property.sr_survey (customer_id);

CREATE TABLE IF NOT EXISTS property.sr_survey_followup (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id        uuid NOT NULL UNIQUE REFERENCES property.sr_survey(id) ON DELETE CASCADE,
  request_id       uuid NOT NULL REFERENCES property.service_request(id) ON DELETE CASCADE,
  action_group_id  uuid,
  assignee_user_id uuid,
  due_at           timestamptz,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
  note             text,
  done_at          timestamptz,
  done_by          uuid,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sr_survey_followup_open ON property.sr_survey_followup (status, due_at);

-- The team leader a low score goes to. A user, not an address: the leader's
-- own email is on their user record.
ALTER TABLE property.sr_action_group ADD COLUMN IF NOT EXISTS leader_user_id uuid;

/** Decide, once, whether a finished request gets a survey. */
CREATE OR REPLACE FUNCTION property.sr_survey_on_finalise() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  s property.sr_survey_settings%ROWTYPE;
  r property.sr_survey_type_rule%ROWTYPE;
  t record;
  st text := 'pending'; why text := NULL; pct int;
BEGIN
  IF NOT COALESCE((SELECT is_final FROM property.sr_status WHERE id = NEW.status_id), false) THEN RETURN NEW; END IF;
  IF COALESCE((SELECT is_final FROM property.sr_status WHERE id = OLD.status_id), false) THEN RETURN NEW; END IF;
  IF NEW.is_draft OR NEW.deleted_at IS NOT NULL THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM property.sr_survey WHERE request_id = NEW.id) THEN RETURN NEW; END IF;
  SELECT * INTO s FROM property.sr_survey_settings WHERE id = 1;
  SELECT * INTO r FROM property.sr_survey_type_rule WHERE type_id = NEW.type_id;
  SELECT COALESCE(kind, 'service') AS kind INTO t FROM property.sr_request_type WHERE id = NEW.type_id;
  pct := COALESCE(r.sample_percent, s.sample_percent, 100);
  IF s.id IS NULL OR NOT s.is_enabled THEN st := 'switched_off'; why := 'Surveys are switched off.';
  ELSIF COALESCE(r.is_excluded, false) THEN st := 'excluded'; why := 'This request type is left out of surveys.';
  ELSIF COALESCE(t.kind, 'service') <> 'service' THEN st := 'excluded'; why := 'Only service requests are surveyed.';
  ELSIF NEW.customer_id IS NULL OR COALESCE(NEW.is_anonymous, false) THEN st := 'no_contact'; why := 'No customer to ask.';
  ELSIF NEW.group_parent_id IS NOT NULL THEN st := 'excluded'; why := 'Reported again on another request; that request is surveyed.';
  ELSIF pct < 100 AND random() * 100 >= pct THEN st := 'not_sampled'; why := format('Not in the %s%% sample.', pct);
  END IF;
  INSERT INTO property.sr_survey (request_id, customer_id, type_id, action_group_id, officer_user_id, status, reason, send_after)
  VALUES (NEW.id, NEW.customer_id, NEW.type_id, NEW.action_group_id, NEW.officer_user_id, st, why,
          now() + make_interval(mins => COALESCE(s.delay_minutes, 0)))
  ON CONFLICT (request_id) DO NOTHING;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_sr_survey_on_finalise ON property.service_request;
CREATE TRIGGER trg_sr_survey_on_finalise AFTER UPDATE OF status_id ON property.service_request
  FOR EACH ROW EXECUTE FUNCTION property.sr_survey_on_finalise();

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['sr_survey_settings','sr_survey_question','sr_survey_type_rule','sr_survey','sr_survey_followup'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
