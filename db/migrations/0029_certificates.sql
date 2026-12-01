-- =============================================================================
-- 0029_certificates.sql
-- Property certificates a council issues against a property. Covers the full
-- NSW conveyancing set (extensible — a council can add more types):
--   • Section 10.7(2) Planning Certificate            (EP&A Act 1979)
--   • Section 10.7(2) & (5) Planning Certificate       (EP&A Act 1979)
--   • Section 603 Rates & Charges Certificate          (Local Government Act 1993)
--   • Section 735A Outstanding Notices Certificate     (Local Government Act 1993)
--   • Section 121ZP Outstanding Health & Building Notices (EP&A Act 1979)
--   • Section 88G Positive Covenant Certificate        (Conveyancing Act 1919)
--   • Building Information Certificate                 (EP&A Act, Part 6)
--   • Swimming Pool Certificate of Compliance          (Swimming Pools Act 1992)
--
-- Each issued certificate keeps a point-in-time SNAPSHOT of the property/owners/
-- notations so the certificate reflects what was true on the day it was issued.
-- =============================================================================

-- Numbering
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
    ('CERTIFICATE_NUMBER', 'Certificate Number', 'CERT', 1, 6)
ON CONFLICT (code) DO NOTHING;

-- Certificate types (council-editable lookup)
INSERT INTO meta.lookup_set (code, name, is_system) VALUES
    ('CERTIFICATE_TYPE', 'Certificate Type', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls
JOIN (VALUES
    ('S10_7_2',      'Section 10.7(2) Planning Certificate',              10),
    ('S10_7_2_5',    'Section 10.7(2) & (5) Planning Certificate',        20),
    ('S603',         'Section 603 Rates & Charges Certificate',           30),
    ('S735A',        'Section 735A Outstanding Notices Certificate',      40),
    ('S121ZP',       'Section 121ZP Outstanding Health & Building Notices',50),
    ('S88G',         'Section 88G Positive Covenant Certificate',         60),
    ('BUILDING_INFO','Building Information Certificate',                   70),
    ('POOL',         'Swimming Pool Certificate of Compliance',           80)
) AS v(code,label,ord) ON ls.code='CERTIFICATE_TYPE'
WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id=ls.id AND lv.code=v.code);

CREATE TABLE IF NOT EXISTS property.certificate (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id         uuid NOT NULL REFERENCES property.property(id) ON DELETE CASCADE,
  certificate_type_id uuid NOT NULL REFERENCES meta.lookup_value(id),
  certificate_number  text UNIQUE,
  applicant_name      text,
  applicant_reference text,
  fee                 numeric,
  status              text NOT NULL DEFAULT 'issued',    -- draft | issued | cancelled
  issued_at           timestamptz NOT NULL DEFAULT now(),
  issued_by           uuid,
  snapshot            jsonb NOT NULL DEFAULT '{}'::jsonb, -- property/owners/notations at issue time
  notes               text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT certificate_status_chk CHECK (status IN ('draft','issued','cancelled'))
);
CREATE INDEX IF NOT EXISTS idx_certificate_property ON property.certificate (property_id, issued_at DESC);

DROP TRIGGER IF EXISTS trg_audit_certificate ON property.certificate;
CREATE TRIGGER trg_audit_certificate AFTER INSERT OR UPDATE OR DELETE
  ON property.certificate FOR EACH ROW EXECUTE FUNCTION audit.log_change();
