/* =============================================================================
 * 0380 RECEIPT AND INVOICE GROUPS AND TEMPLATES (M08 WP07.11)
 *
 * A group is how a council sorts what it bills and receipts (facility hire,
 * private works, regulatory charges): its own wording printed above and below
 * the lines of every invoice and receipt in it, and its own payment terms.
 * A template is a ready-made invoice in a group: its description and its
 * lines, each either picked from the fees and charges schedule (so the price
 * is this year's adopted fee when the invoice is raised, not the price on the
 * day the template was written) or typed.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.ar_invoice_group (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL UNIQUE,
  name          text NOT NULL,
  header_text   text,
  footer_text   text,
  terms_days    int CHECK (terms_days IS NULL OR terms_days >= 0),
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.ar_invoice_template (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id      uuid REFERENCES property.ar_invoice_group(id) ON DELETE SET NULL,
  name          text NOT NULL,
  description   text,
  lines         jsonb NOT NULL DEFAULT '[]',
  is_active     boolean NOT NULL DEFAULT true,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE property.ar_invoice ADD COLUMN IF NOT EXISTS group_id uuid REFERENCES property.ar_invoice_group(id) ON DELETE SET NULL;
ALTER TABLE property.ar_invoice ADD COLUMN IF NOT EXISTS template_id uuid REFERENCES property.ar_invoice_template(id) ON DELETE SET NULL;
DROP TRIGGER IF EXISTS trg_ar_invoice_group_ts ON property.ar_invoice_group;
CREATE TRIGGER trg_ar_invoice_group_ts BEFORE INSERT OR UPDATE ON property.ar_invoice_group FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_ar_invoice_template_ts ON property.ar_invoice_template;
CREATE TRIGGER trg_ar_invoice_template_ts BEFORE INSERT OR UPDATE ON property.ar_invoice_template FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
DROP TRIGGER IF EXISTS trg_audit_ar_invoice_group ON property.ar_invoice_group;
CREATE TRIGGER trg_audit_ar_invoice_group AFTER INSERT OR UPDATE OR DELETE ON property.ar_invoice_group FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_ar_invoice_template ON property.ar_invoice_template;
CREATE TRIGGER trg_audit_ar_invoice_template AFTER INSERT OR UPDATE OR DELETE ON property.ar_invoice_template FOR EACH ROW EXECUTE FUNCTION audit.log_change();
