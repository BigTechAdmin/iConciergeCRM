/* =============================================================================
 * 0450 EMAIL IN: SHARED MAILBOXES TO REQUESTS AND COMPLAINTS (CRM-09)
 *
 *   inbound_mailbox   a shared mailbox read through Microsoft Graph (the app
 *                     registration in the email settings, with its mail access
 *                     limited to these mailboxes by an Exchange application
 *                     access policy). Its purpose: requests, or complaints.
 *                     A new request is given the mailbox's default type and goes
 *                     to the triage queue, which suggests the right one.
 *   inbound_email_settings  the protections: the largest attachment kept, the
 *                     file types never kept, and how many emails one sender may
 *                     send in an hour before the rest are treated as a loop
 *   inbound_email     every email read, once (the internet message id is
 *                     unique), with what became of it: a new request, added to a
 *                     request, a new complaint, added to a complaint, or set
 *                     aside as an automatic reply, a loop, or an error, and why
 * ===========================================================================*/
CREATE TABLE IF NOT EXISTS property.inbound_mailbox (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  address          text NOT NULL UNIQUE,
  purpose          text NOT NULL DEFAULT 'requests' CHECK (purpose IN ('requests','complaints')),
  default_type_id  uuid REFERENCES property.sr_request_type(id) ON DELETE SET NULL,
  is_active        boolean NOT NULL DEFAULT true,
  last_polled_at   timestamptz,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.inbound_email_settings (
  id                   smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  max_attachment_mb    int NOT NULL DEFAULT 10 CHECK (max_attachment_mb BETWEEN 1 AND 15),
  blocked_extensions   text[] NOT NULL DEFAULT ARRAY['exe','bat','cmd','com','scr','js','jse','vbs','vbe','ps1','msi','msp','dll','jar','hta','lnk','reg','iso','img','cab','apk'],
  loop_limit_per_hour  int NOT NULL DEFAULT 10 CHECK (loop_limit_per_hour BETWEEN 1 AND 200),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.inbound_email_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.inbound_email (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mailbox_id           uuid REFERENCES property.inbound_mailbox(id) ON DELETE SET NULL,
  graph_id             text,
  internet_message_id  text NOT NULL UNIQUE,
  from_address         text,
  from_name            text,
  subject              text,
  received_at          timestamptz,
  outcome              text NOT NULL CHECK (outcome IN ('request_created','request_updated','complaint_created','complaint_updated','auto_reply','loop','error')),
  reason               text,
  customer_id          uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  request_id           uuid REFERENCES property.service_request(id) ON DELETE SET NULL,
  complaint_id         uuid,
  attachments_kept     int NOT NULL DEFAULT 0,
  attachments_refused  jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_inbound_email_from ON property.inbound_email (lower(from_address), created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inbound_email_created ON property.inbound_email (created_at DESC);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['inbound_mailbox','inbound_email_settings','inbound_email'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
