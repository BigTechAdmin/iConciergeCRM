/* =============================================================================
 * 0452 THE RESIDENT ASSISTANT (CRM-15)
 *
 *   assistant_conversation  one chat with a signed-in resident: what it is
 *                           waiting for (a request to confirm, an address), and
 *                           whether the resident asked for a person
 *   assistant_message       every message both ways, with what the assistant
 *                           understood and the council content it answered
 *                           from. This is the full log the guardrails ask for.
 *
 * The assistant answers only from the council's own content: published help
 * articles, the resident's own properties and bin days, and the request
 * catalogue. It never discusses rates or account balances in chat.
 * ===========================================================================*/
CREATE TABLE IF NOT EXISTS property.assistant_conversation (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id            uuid REFERENCES property.customer(id) ON DELETE CASCADE,
  channel                text NOT NULL DEFAULT 'app' CHECK (channel IN ('app','portal','voice')),
  state                  jsonb NOT NULL DEFAULT '{}'::jsonb,
  handoff_requested_at   timestamptz,
  handoff_handled_at     timestamptz,
  handoff_handled_by     uuid,
  handoff_note           text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_assistant_conversation_customer ON property.assistant_conversation (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_assistant_conversation_handoff ON property.assistant_conversation (handoff_requested_at) WHERE handoff_requested_at IS NOT NULL AND handoff_handled_at IS NULL;

CREATE TABLE IF NOT EXISTS property.assistant_message (
  id               bigserial PRIMARY KEY,
  conversation_id  uuid NOT NULL REFERENCES property.assistant_conversation(id) ON DELETE CASCADE,
  role             text NOT NULL CHECK (role IN ('resident','assistant','staff')),
  text             text NOT NULL,
  intent           text,
  sources          jsonb NOT NULL DEFAULT '[]'::jsonb,
  request_id       uuid,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_assistant_message_conv ON property.assistant_message (conversation_id, id);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['assistant_conversation'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
-- assistant_message is itself the log (append only in practice); auditing each
-- line again would double every message.
