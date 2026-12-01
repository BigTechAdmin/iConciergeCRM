-- =============================================================================
-- 0095_record_classification.sql
--
-- A STARTING CLASSIFICATION MAP — AND NOTHING MORE THAN A STARTING POINT.
--
-- ============================ READ THIS FIRST ================================
--
-- Every row in this file is a PLACEHOLDER that a council's records manager is
-- expected to replace. LGERP has no opinion about what belongs in a records
-- classification scheme, and it would be dishonest to pretend otherwise:
--
--   • The record classes below are plain English descriptions of what the
--     register holds ("Property management", "Personnel"). They are NOT
--     thesaurus terms. A council using Content Manager, Objective, TechnologyOne
--     or a SharePoint records layer has its own function/activity thesaurus, and
--     these strings are placeholders shaped like the answer, not the answer.
--
--   • `disposal_class` IS DELIBERATELY LEFT NULL ON EVERY ROW. A disposal class
--     is a reference into a retention and disposal authority — a legal
--     instrument that says how long a council must keep a record and what
--     happens to it afterwards. Shipping invented authority references would be
--     worse than shipping none: they would look authoritative, they would be
--     copied into an EDRMS, and a council would end up destroying records on a
--     schedule LGERP made up. So the column stays empty and the administration
--     screen counts how many mappings still have no disposal class, which is the
--     list a records manager works through at implementation.
--
--   • The security markings below are the conservative reading — personnel,
--     WHS, hardship and customer files are marked confidential — because being
--     wrong in that direction costs somebody an access request and being wrong
--     in the other direction is a privacy breach.
--
-- Change all of it. That is the intended use.
--
-- ========================== WHY THERE IS A ROW AT ALL ========================
--
-- Classification is DERIVED from the register the officer is in and the kind of
-- document they said it was, never typed (see 0214_record_metadata.sql). That
-- only works if a lookup always finds something, so EVERY register gets a
-- `document_type IS NULL` FALLBACK ROW. Without one, a document type nobody has
-- mapped lands unclassified and silently, and the register looks finished.
--
-- The typed rows are the handful of document types LGERP itself passes or that a
-- cutover manifest routinely carries. They exist to show the shape of the thing
-- rather than to be complete.
--
-- Applied as a SEED rather than a migration because it is reference data a
-- council owns and edits, and because the two partial unique indexes it relies
-- on are created by migration 0214, which runs first. Idempotent: every insert
-- is ON CONFLICT DO NOTHING against those indexes, so re-running never disturbs
-- a council's own edits.
-- =============================================================================

-- --- 1. The fallback row for every register ----------------------------------
-- `document_type IS NULL` = "what applies when the document type is not one the
-- map names". ON CONFLICT names the PARTIAL index rather than a composite
-- UNIQUE, because in PostgreSQL NULL does not collide with itself and a plain
-- UNIQUE(register_code, document_type) would happily accept a second fallback
-- for the same register — the trap 0179, 0198 and 0214 all call out.
INSERT INTO platform.record_class_map
  (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
VALUES
  ('property',             NULL, 'Property management',            NULL, NULL,           'Property {ref}',        'Placeholder. Replace with your own classification term and disposal class.'),
  ('parcel',               NULL, 'Land and title',                 NULL, NULL,           'Parcel {ref}',          'Placeholder. Replace with your own classification term and disposal class.'),
  ('improvement',          NULL, 'Property management',            NULL, NULL,           'Property {ref}',        'Placeholder. Replace with your own classification term and disposal class.'),
  ('rate_assessment',      NULL, 'Rating and valuation',           NULL, NULL,           'Assessment {ref}',      'Placeholder. Replace with your own classification term and disposal class.'),
  ('hardship_application', NULL, 'Rating and valuation',           NULL, 'confidential', 'Customer {ref}',        'Financial hardship files carry income and medical evidence. Marked confidential deliberately.'),
  ('customer',             NULL, 'Customer relations',             NULL, 'confidential', 'Customer {ref}',        'A customer file holds whatever a resident has sent the council. Marked confidential deliberately.'),
  ('permit',               NULL, 'Regulatory approvals',           NULL, NULL,           'Permit {ref}',          'Placeholder. Replace with your own classification term and disposal class.'),
  ('planning_application', NULL, 'Development assessment',         NULL, NULL,           'Application {ref}',     'Placeholder. Replace with your own classification term and disposal class.'),
  ('asset',                NULL, 'Asset management',               NULL, NULL,           'Asset {ref}',           'Placeholder. Replace with your own classification term and disposal class.'),
  ('service_request',      NULL, 'Customer service requests',      NULL, NULL,           'Request {ref}',         'Placeholder. Replace with your own classification term and disposal class.'),
  ('waste_booking',        NULL, 'Waste management',               NULL, NULL,           'Booking {ref}',         'Placeholder. Replace with your own classification term and disposal class.'),
  ('venue_booking',        NULL, 'Community facilities',           NULL, NULL,           'Hire {ref}',            'Placeholder. Replace with your own classification term and disposal class.'),
  ('knowledge_base',       NULL, 'Information management',         NULL, NULL,           'Knowledge base',        'Placeholder. Replace with your own classification term and disposal class.'),
  ('hr_position',          NULL, 'Establishment and positions',    NULL, 'confidential', 'Position {ref}',        'Placeholder. Replace with your own classification term and disposal class.'),
  ('hr_employee',          NULL, 'Personnel',                      NULL, 'confidential', 'Employee {ref}',        'Personnel files. Marked confidential deliberately.'),
  ('hr_approval',          NULL, 'Personnel',                      NULL, 'confidential', 'Employee {ref}',        'Personnel files. Marked confidential deliberately.'),
  ('whs_incident',         NULL, 'Work health and safety',         NULL, 'confidential', 'Incident {ref}',        'Incident evidence names injured people. Marked confidential deliberately.'),
  ('timesheet',            NULL, 'Attendance and payroll',         NULL, 'confidential', 'Timesheet {ref}',       'Placeholder. Replace with your own classification term and disposal class.')
ON CONFLICT (register_code) WHERE document_type IS NULL DO NOTHING;

-- --- 2. A few typed rows, to show the shape -----------------------------------
-- The document types LGERP itself passes ('Certificate of currency'), plus the
-- ones a council's own document index routinely carries. `document_type` is
-- matched case-insensitively, so 'Certificate' also answers 'certificate'.
--
-- This list is deliberately SHORT. A long shipped list would read as the
-- product's opinion about a council's filing, which it is not, and a records
-- manager would have to unpick it before adding their own.
INSERT INTO platform.record_class_map
  (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
VALUES
  ('property', 'Certificate',                'Property certificates',       NULL, NULL,           'Property {ref}',    'Placeholder. Section 10.7 planning certificates and the like.'),
  ('property', 'Correspondence',             'Property correspondence',     NULL, NULL,           'Property {ref}',    'Placeholder.'),
  ('property', 'Photo',                      'Property management',         NULL, NULL,           'Property {ref}',    'Placeholder.'),
  ('rate_assessment', 'Notice',              'Rating notices',              NULL, NULL,           'Assessment {ref}',  'Placeholder.'),
  ('customer', 'Correspondence',             'Customer correspondence',     NULL, 'confidential', 'Customer {ref}',    'Placeholder.'),
  ('venue_booking', 'Certificate of currency', 'Community facilities',      NULL, NULL,           'Hire {ref}',        'The certificate of public liability insurance a hirer supplies.'),
  ('hr_employee', 'Contract',                'Personnel — employment',      NULL, 'confidential', 'Employee {ref}',    'Placeholder.'),
  ('hr_employee', 'Medical certificate',     'Personnel — health',          NULL, 'confidential', 'Employee {ref}',    'Health information about an identified employee. Marked confidential deliberately.'),
  ('whs_incident', 'Report',                 'Work health and safety',      NULL, 'confidential', 'Incident {ref}',    'Placeholder.')
ON CONFLICT (register_code, document_type) WHERE document_type IS NOT NULL DO NOTHING;
