/* =============================================================================
 * 0448 OUTBOUND WEBHOOKS (CRM-16)
 *
 *   webhook_subscription  an integration client the council has subscribed:
 *                         its https address, the events it wants, and the
 *                         secret that signs what is sent (sealed in the secret
 *                         store, so no audit trigger; the screen audits by hand)
 *   webhook_delivery      one row per event per subscriber: what was sent, how
 *                         many tries, the last answer, and when to try again.
 *                         This is the delivery log.
 *
 * THE EVENTS ARE WRITTEN BY THE DATABASE, in the transaction that made the
 * change, so an import, a screen, the resident app and the contact centre all
 * raise them the same way and none can forget to.
 *
 * WHAT IS SENT is the record's id, its reference and what changed, never a
 * resident's name, address, email or phone. A subscriber that needs more asks
 * the API for it with its own credentials, which is where access is decided.
 * ===========================================================================*/
CREATE TABLE IF NOT EXISTS property.webhook_subscription (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  url         text NOT NULL,
  events      text[] NOT NULL DEFAULT '{}',
  secret      text,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid
);

CREATE TABLE IF NOT EXISTS property.webhook_delivery (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id  uuid NOT NULL REFERENCES property.webhook_subscription(id) ON DELETE CASCADE,
  event            text NOT NULL,
  entity           text NOT NULL,
  record_id        uuid,
  payload          jsonb NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','failed','gave_up')),
  attempts         int NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  last_attempt_at  timestamptz,
  last_status      int,
  last_error       text,
  delivered_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_webhook_delivery_due ON property.webhook_delivery (next_attempt_at) WHERE status IN ('pending','failed');
CREATE INDEX IF NOT EXISTS idx_webhook_delivery_sub ON property.webhook_delivery (subscription_id, created_at DESC);

/** Queue one event for every active subscriber that wants it. */
CREATE OR REPLACE FUNCTION property.webhook_raise(ev text, ent text, rid uuid, data jsonb) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO property.webhook_delivery (subscription_id, event, entity, record_id, payload)
  SELECT s.id, ev, ent, rid,
         jsonb_build_object('id', gen_random_uuid(), 'event', ev, 'occurredAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                            'entity', ent, 'recordId', rid, 'data', COALESCE(data, '{}'::jsonb))
    FROM property.webhook_subscription s
   WHERE s.is_active AND (ev = ANY (s.events) OR '*' = ANY (s.events));
$$;

CREATE OR REPLACE FUNCTION property.webhook_on_request() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE st record; old_st record; d jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM property.webhook_subscription WHERE is_active) THEN RETURN NEW; END IF;
  IF NEW.is_draft THEN RETURN NEW; END IF;
  SELECT code, name, is_final INTO st FROM property.sr_status WHERE id = NEW.status_id;
  d := jsonb_build_object('reference', NEW.reference_number, 'typeId', NEW.type_id,
         'typeName', (SELECT name FROM property.sr_request_type WHERE id = NEW.type_id),
         'status', st.code, 'statusName', st.name, 'priority', NEW.priority, 'dueDate', NEW.due_date);
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD.is_draft AND NOT NEW.is_draft) THEN
    PERFORM property.webhook_raise('request.created', 'service_request', NEW.id, d);
  ELSIF NEW.status_id IS DISTINCT FROM OLD.status_id THEN
    SELECT code, is_final INTO old_st FROM property.sr_status WHERE id = OLD.status_id;
    PERFORM property.webhook_raise('request.status_changed', 'service_request', NEW.id, d || jsonb_build_object('previousStatus', old_st.code));
    IF COALESCE(st.is_final, false) AND NOT COALESCE(old_st.is_final, false) THEN
      PERFORM property.webhook_raise('request.finalised', 'service_request', NEW.id, d);
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_webhook_request ON property.service_request;
CREATE TRIGGER trg_webhook_request AFTER INSERT OR UPDATE OF status_id, is_draft ON property.service_request
  FOR EACH ROW EXECUTE FUNCTION property.webhook_on_request();

CREATE OR REPLACE FUNCTION property.webhook_on_complaint() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM property.webhook_subscription WHERE is_active) THEN RETURN NEW; END IF;
  -- A restricted complaint (staff conduct, privacy) is announced without its
  -- category, so a subscriber learns only that one was lodged.
  PERFORM property.webhook_raise('complaint.created', 'complaint', NEW.id,
    jsonb_build_object('reference', NEW.reference_number, 'kind', NEW.kind,
      'category', CASE WHEN NEW.is_restricted THEN NULL ELSE (SELECT code FROM property.complaint_category WHERE id = NEW.category_id) END));
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_webhook_complaint ON property.complaint;
CREATE TRIGGER trg_webhook_complaint AFTER INSERT ON property.complaint
  FOR EACH ROW EXECUTE FUNCTION property.webhook_on_complaint();

CREATE OR REPLACE FUNCTION property.webhook_on_customer() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE changed text[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM property.webhook_subscription WHERE is_active) THEN RETURN NEW; END IF;
  -- Which fields changed, by name only: never the values.
  SELECT array_agg(n.key ORDER BY n.key) INTO changed
    FROM jsonb_each(to_jsonb(NEW)) n JOIN jsonb_each(to_jsonb(OLD)) o USING (key)
   WHERE n.value IS DISTINCT FROM o.value AND n.key NOT IN ('updated_at','updated_by','row_version','search_text');
  IF changed IS NULL THEN RETURN NEW; END IF;
  PERFORM property.webhook_raise('customer.updated', 'customer', NEW.id,
    jsonb_build_object('customerNumber', NEW.customer_number, 'changedFields', to_jsonb(changed)));
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_webhook_customer ON property.customer;
CREATE TRIGGER trg_webhook_customer AFTER UPDATE ON property.customer
  FOR EACH ROW EXECUTE FUNCTION property.webhook_on_customer();

-- The subscription holds a sealed secret: audited by hand, like cc_config.
DROP TRIGGER IF EXISTS trg_audit_webhook_delivery ON property.webhook_delivery;
