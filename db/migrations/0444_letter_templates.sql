/* =============================================================================
 * 0444 LETTERS AND TEMPLATED EMAILS FROM A RECORD (CRM-05)
 *
 * Templates existed for development applications and for notifications, and
 * nothing produced a letter from a service request, a complaint or a customer.
 *
 *   letter_template          one template: which kind of record it is for,
 *                            its subject and its body with merge fields
 *   letter_template_version  every saved version, so "what did the template
 *                            say when this letter went" has an answer
 *   letter_sent              each item produced: which version, which record,
 *                            by email or as a PDF, and where the copy is
 *
 * The body is rich text, sanitised on save. Merge fields are {{group.field}};
 * the list of fields per kind of record is in letters.service.ts, so the screen
 * and the renderer read one list.
 * ===========================================================================*/
CREATE TABLE IF NOT EXISTS property.letter_template (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  name        text NOT NULL,
  entity      text NOT NULL CHECK (entity IN ('service_request','complaint','customer')),
  purpose     text,
  subject     text NOT NULL DEFAULT '',
  body_html   text NOT NULL DEFAULT '',
  version     int NOT NULL DEFAULT 1,
  is_locked   boolean NOT NULL DEFAULT false,
  is_active   boolean NOT NULL DEFAULT true,
  created_by  uuid,
  updated_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property.letter_template_version (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES property.letter_template(id) ON DELETE CASCADE,
  version     int NOT NULL,
  subject     text NOT NULL,
  body_html   text NOT NULL,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (template_id, version)
);

CREATE TABLE IF NOT EXISTS property.letter_sent (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id      uuid REFERENCES property.letter_template(id) ON DELETE SET NULL,
  template_version int,
  entity           text NOT NULL,
  record_id        uuid NOT NULL,
  customer_id      uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  channel          text NOT NULL CHECK (channel IN ('email','pdf')),
  to_address       text,
  subject          text NOT NULL,
  was_edited       boolean NOT NULL DEFAULT false,
  communication_id uuid,
  attachment_id    uuid,
  sent_by          uuid,
  sent_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_letter_sent_record ON property.letter_sent (entity, record_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_letter_sent_customer ON property.letter_sent (customer_id);

-- Starter templates. Wording a council will change; nothing names a council.
INSERT INTO property.letter_template (code, name, entity, purpose, subject, body_html) VALUES
  ('complaint_ack', 'Complaint acknowledgement', 'complaint', 'Acknowledge a complaint',
   'Your complaint {{complaint.reference}}',
   '<p>{{today}}</p><p>Dear {{customer.salutation}}</p><p>Thank you for contacting {{council.name}}. We have received your complaint about <strong>{{complaint.subject}}</strong> and your reference is <strong>{{complaint.reference}}</strong>.</p><p>We aim to respond by {{complaint.dueDate}}. If we need more information we will contact you.</p><p>Yours sincerely</p><p>{{officer.name}}<br>{{council.name}}</p>'),
  ('complaint_outcome', 'Complaint outcome', 'complaint', 'Tell the customer the outcome',
   'Outcome of your complaint {{complaint.reference}}',
   '<p>{{today}}</p><p>Dear {{customer.salutation}}</p><p>We have finished looking into your complaint {{complaint.reference}} about {{complaint.subject}}.</p><p><strong>Outcome:</strong> {{complaint.outcome}}</p><p>{{complaint.findings}}</p><p>{{complaint.remedy}}</p><p>If you are not satisfied with this outcome you can ask us to review it.</p><p>Yours sincerely</p><p>{{officer.name}}<br>{{council.name}}</p>'),
  ('request_ack', 'Service request acknowledgement', 'service_request', 'Acknowledge a request',
   'Your request {{request.reference}}',
   '<p>{{today}}</p><p>Dear {{customer.salutation}}</p><p>Thank you for your {{request.type}} request at {{request.location}}. Your reference is <strong>{{request.reference}}</strong>.</p><p>We aim to complete it by {{request.dueDate}}.</p><p>Yours sincerely</p><p>{{officer.name}}<br>{{council.name}}</p>'),
  ('request_update', 'Service request update', 'service_request', 'Update the customer',
   'Update on your request {{request.reference}}',
   '<p>{{today}}</p><p>Dear {{customer.salutation}}</p><p>Your request {{request.reference}} ({{request.type}}) is now <strong>{{request.status}}</strong>.</p><p>Yours sincerely</p><p>{{officer.name}}<br>{{council.name}}</p>'),
  ('customer_general', 'General letter', 'customer', 'A general letter to a customer',
   'A letter from {{council.name}}',
   '<p>{{today}}</p><p>{{customer.fullName}}<br>{{customer.postalAddress}}</p><p>Dear {{customer.salutation}}</p><p></p><p>Yours sincerely</p><p>{{officer.name}}<br>{{council.name}}</p>')
ON CONFLICT (code) DO NOTHING;
INSERT INTO property.letter_template_version (template_id, version, subject, body_html)
SELECT id, version, subject, body_html FROM property.letter_template t
 WHERE NOT EXISTS (SELECT 1 FROM property.letter_template_version v WHERE v.template_id=t.id AND v.version=t.version);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['letter_template','letter_template_version','letter_sent'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
