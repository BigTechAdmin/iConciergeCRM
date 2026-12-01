-- =============================================================================
-- 0040_planning_extended.sql  —  planning depth-pass demo data.
--
-- Seeds the lodgement checklist templates (general + per-type), then backfills
-- the two demo applications with parties, a checklist, a demo inspection and a
-- neighbour parcel so the new tabs show real content out of the box. Idempotent.
-- =============================================================================

-- --- Lodgement-requirement templates -----------------------------------------
-- The statutory items a NSW application must include to be "assessment-ready"
-- (EP&A Regulation 2021 / the approved Planning Portal form). These materialise
-- onto each application at lodgement and — where required — must be satisfied
-- before the application can be determined. Councils extend the list per their
-- DCP; the seeded set is the statutory core.
--
-- General items (type_id NULL = every application type).
INSERT INTO property.da_checklist_template (type_id, label, is_required, sort_order)
SELECT NULL, x.label, x.req, x.ord FROM (VALUES
  ('Approved application form completed and signed',          true,  10),
  ('Applicable lodgement fee paid',                           true,  20),
  ('Owner''s consent provided (where required)',              true,  30),
  ('Estimated cost of works stated',                          true,  40),
  ('Site / location plan provided',                           true,  50),
  ('Political donations & gifts disclosure statement',        true,  60)
) AS x(label, req, ord)
WHERE NOT EXISTS (SELECT 1 FROM property.da_checklist_template WHERE type_id IS NULL);

-- Development application (DA) items.
INSERT INTO property.da_checklist_template (type_id, label, is_required, sort_order)
SELECT t.id, x.label, x.req, x.ord FROM property.da_application_type t, (VALUES
  ('Statement of Environmental Effects (SEE)',                true,  110),
  ('Architectural plans — floor plans, elevations & sections',true, 120),
  ('BASIX certificate (residential development)',             false, 130),
  ('Cost summary report (development over $500,000)',         false, 140)
) AS x(label, req, ord)
WHERE t.code='DA' AND NOT EXISTS (SELECT 1 FROM property.da_checklist_template WHERE type_id=t.id);

-- Modification (s4.55) items.
INSERT INTO property.da_checklist_template (type_id, label, is_required, sort_order)
SELECT t.id, x.label, x.req, x.ord FROM property.da_application_type t, (VALUES
  ('Description of the modification sought',                  true,  110),
  ('Amended plans clearly marked as modified',               true,  120)
) AS x(label, req, ord)
WHERE t.code='MOD' AND NOT EXISTS (SELECT 1 FROM property.da_checklist_template WHERE type_id=t.id);

-- Complying development (CDC) items.
INSERT INTO property.da_checklist_template (type_id, label, is_required, sort_order)
SELECT t.id, x.label, x.req, x.ord FROM property.da_application_type t, (VALUES
  ('Compliance with the relevant SEPP demonstrated',         true,  110),
  ('Certifier (PCA) details provided',                       true,  120),
  ('BASIX certificate (residential development)',            false, 130)
) AS x(label, req, ord)
WHERE t.code='CDC' AND NOT EXISTS (SELECT 1 FROM property.da_checklist_template WHERE type_id=t.id);

-- Construction certificate (CC) items.
INSERT INTO property.da_checklist_template (type_id, label, is_required, sort_order)
SELECT t.id, x.label, x.req, x.ord FROM property.da_application_type t, (VALUES
  ('Consistent with the development consent',                true,  110),
  ('Detailed construction plans & specifications',           true,  120),
  ('Long service levy paid',                                 false, 130)
) AS x(label, req, ord)
WHERE t.code='CC' AND NOT EXISTS (SELECT 1 FROM property.da_checklist_template WHERE type_id=t.id);

-- Occupation certificate (OC) items.
INSERT INTO property.da_checklist_template (type_id, label, is_required, sort_order)
SELECT t.id, x.label, x.req, x.ord FROM property.da_application_type t, (VALUES
  ('Construction certificate issued & works complete',       true,  110),
  ('Mandatory inspections satisfactorily completed',         true,  120)
) AS x(label, req, ord)
WHERE t.code='OC' AND NOT EXISTS (SELECT 1 FROM property.da_checklist_template WHERE type_id=t.id);

-- Subdivision-certificate items.
INSERT INTO property.da_checklist_template (type_id, label, is_required, sort_order)
SELECT t.id, x.label, x.req, x.ord FROM property.da_application_type t, (VALUES
  ('Plan of subdivision lodged',                             true,  110),
  ('s88B instrument (where applicable)',                     false, 120),
  ('Subdivision works completed / compliance certificates',  false, 130)
) AS x(label, req, ord)
WHERE t.code='SC' AND NOT EXISTS (SELECT 1 FROM property.da_checklist_template WHERE type_id=t.id);

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- --- Backfill the two demo applications --------------------------------------
DO $$
DECLARE app1 uuid; app2 uuid; cust uuid; neigh uuid; usr uuid;
BEGIN
  SELECT id INTO app1 FROM property.da_application WHERE application_number='DA-2026/0001';
  SELECT id INTO app2 FROM property.da_application WHERE application_number='SC-2026/0002';
  IF app1 IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM property.da_party WHERE application_id=app1) THEN RETURN; END IF;
  SELECT id INTO cust FROM property.customer WHERE full_name ILIKE '%Gloria%' LIMIT 1;
  SELECT id INTO usr  FROM platform.app_user WHERE username='gloria' LIMIT 1;

  -- parties on the DA: applicant (customer), a builder and a certifier
  INSERT INTO property.da_party (application_id, role, customer_id, name, is_primary, notify_preference) VALUES
    (app1, 'applicant', cust, 'Gloria Jean', true, 'email'),
    (app1, 'owner',     cust, 'Gloria Jean', true, 'email');
  INSERT INTO property.da_party (application_id, role, name, licence_number, notify_preference) VALUES
    (app1, 'builder',   'Armidale Building Co', 'BL-204418', 'email'),
    (app1, 'certifier', 'New England Certifiers', 'BDC1892',  'email');
  INSERT INTO property.da_party (application_id, role, customer_id, name, is_primary, notify_preference) VALUES
    (app2, 'applicant', cust, 'Gloria Jean', true, 'email');

  -- a neighbouring parcel on the DA (adjoining-owner notification backbone)
  SELECT id INTO neigh FROM property.property WHERE id <> (SELECT property_id FROM property.da_application WHERE id=app1) ORDER BY property_number LIMIT 1;
  IF neigh IS NOT NULL THEN
    INSERT INTO property.da_application_property (application_id, property_id, role)
      VALUES (app1, neigh, 'neighbour') ON CONFLICT DO NOTHING;
  END IF;

  -- a booked inspection on the DA
  INSERT INTO property.da_inspection (application_id, inspection_type, officer_id, officer_name, scheduled_date, notes)
    VALUES (app1, 'site', usr, 'Gloria Jean', current_date + 3, 'Initial site inspection.');

  -- materialise the DA lodgement requirements; mark the routine items provided
  INSERT INTO property.da_checklist_item (application_id, template_id, label, is_required, is_satisfied, sort_order)
    SELECT app1, tpl.id, tpl.label, tpl.is_required,
           (tpl.sort_order IN (10,20,30,40,50)),   -- form/fee/consent/cost/site-plan already in
           tpl.sort_order
      FROM property.da_checklist_template tpl
     WHERE tpl.is_active AND (tpl.type_id IS NULL OR tpl.type_id=(SELECT type_id FROM property.da_application WHERE id=app1));

  -- and the subdivision-certificate checklist for app2
  INSERT INTO property.da_checklist_item (application_id, template_id, label, is_required, is_satisfied, sort_order)
    SELECT app2, tpl.id, tpl.label, tpl.is_required, false, tpl.sort_order
      FROM property.da_checklist_template tpl
     WHERE tpl.is_active AND (tpl.type_id IS NULL OR tpl.type_id=(SELECT type_id FROM property.da_application WHERE id=app2));
END $$;

-- @demo-end
