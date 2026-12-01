-- =============================================================================
-- 0030_documents_and_templates.sql
--   1. Editable certificate content — officers can add their own wording /
--      matters to a certificate before (and after) it's issued.
--   2. Document templates — councils upload/create a library of documents
--      (letters, notices, forms) with merge fields, then generate one against a
--      property, edit it, and save it.
-- =============================================================================

-- ---- 1. Editable certificate content ---------------------------------------
ALTER TABLE property.certificate ADD COLUMN IF NOT EXISTS additional_text text;

-- ---- 2. Document templates (the library) -----------------------------------
CREATE TABLE IF NOT EXISTS property.document_template (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  category    text,
  body        text NOT NULL DEFAULT '',   -- text/HTML with {{merge_fields}}
  is_active   boolean NOT NULL DEFAULT true,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ---- Generated / editable documents against a property ---------------------
CREATE TABLE IF NOT EXISTS property.document (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id  uuid NOT NULL REFERENCES property.property(id) ON DELETE CASCADE,
  template_id  uuid REFERENCES property.document_template(id),
  title        text,
  category     text,
  body         text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'draft',   -- draft | final
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT document_status_chk CHECK (status IN ('draft','final'))
);
CREATE INDEX IF NOT EXISTS idx_document_property ON property.document (property_id, updated_at DESC);

DROP TRIGGER IF EXISTS trg_audit_doctemplate ON property.document_template;
DROP TRIGGER IF EXISTS trg_audit_document    ON property.document;
CREATE TRIGGER trg_audit_doctemplate AFTER INSERT OR UPDATE OR DELETE ON property.document_template FOR EACH ROW EXECUTE FUNCTION audit.log_change();
CREATE TRIGGER trg_audit_document    AFTER INSERT OR UPDATE OR DELETE ON property.document          FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---- Starter templates (councils edit/replace these) -----------------------
INSERT INTO property.document_template (name, category, body) VALUES
  ('General correspondence', 'Letter',
   E'{{today}}\n\n{{owners}}\n{{propertyAddress}}\n\nDear Property Owner\n\nRe: {{propertyAddress}} (Property {{propertyNumber}})\n\n[ Type your letter here. ]\n\nYours faithfully\n\n{{councilName}}'),
  ('Notice of outstanding matter', 'Notice',
   E'NOTICE\n\n{{today}}\n\nProperty: {{propertyAddress}}\nProperty No.: {{propertyNumber}}\nTitle(s): {{titles}}\nOwner(s): {{owners}}\n\nThe Council wishes to advise of the following matter affecting the above property:\n\n[ Describe the matter and any required action and timeframe. ]\n\nIssued by {{councilName}}'),
  ('Property information letter', 'Letter',
   E'{{today}}\n\nRe: Property information — {{propertyAddress}}\n\nProperty No.: {{propertyNumber}}\nZoning: {{zoning}}\nTitle(s): {{titles}}\nOwner(s): {{owners}}\n\n[ Add the information being provided. ]\n\n{{councilName}}')
ON CONFLICT DO NOTHING;
