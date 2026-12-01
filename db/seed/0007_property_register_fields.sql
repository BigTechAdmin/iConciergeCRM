-- =============================================================================
-- 0007_property_register_fields.sql
-- Register / land / location fields for the Property module (data-driven, so
-- they render in the form + grid and can be edited/hidden via Configure Fields).
-- Covers: Section, Portion, Community/Crown refs, Ward, Riding, Locality, LGA,
-- Parish, County, State, Country, Postal/Alternate address, Frontage, Depth,
-- Land classification, Occupancy status.
-- =============================================================================

-- ---- Lookup sets -----------------------------------------------------------
INSERT INTO meta.lookup_set (code, name, is_system) VALUES
  ('WARD','Ward',true),
  ('LAND_CLASSIFICATION','Land Classification',true),
  ('OWNERSHIP_TYPE','Ownership Type',true),
  ('OCCUPANCY_STATUS','Occupancy Status',true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord
  FROM meta.lookup_set ls
  JOIN (VALUES
    ('WARD','N','North Ward',10),('WARD','S','South Ward',20),('WARD','E','East Ward',30),('WARD','W','West Ward',40),('WARD','C','Central Ward',50),
    ('LAND_CLASSIFICATION','RES','Residential',10),('LAND_CLASSIFICATION','COM','Commercial',20),('LAND_CLASSIFICATION','IND','Industrial',30),
    ('LAND_CLASSIFICATION','RUR','Rural',40),('LAND_CLASSIFICATION','VAC','Vacant Land',50),('LAND_CLASSIFICATION','SPU','Special Use',60),('LAND_CLASSIFICATION','COMM','Community',70),
    ('OWNERSHIP_TYPE','SOLE','Sole Owner',10),('OWNERSHIP_TYPE','JOINT','Joint Tenants',20),('OWNERSHIP_TYPE','TIC','Tenants in Common',30),
    ('OWNERSHIP_TYPE','COMPANY','Company',40),('OWNERSHIP_TYPE','TRUST','Trust',50),('OWNERSHIP_TYPE','GOVT','Government',60),
    ('OWNERSHIP_TYPE','ABORIGINAL','Aboriginal Land',70),('OWNERSHIP_TYPE','OC','Owners Corporation',80),('OWNERSHIP_TYPE','COMMTITLE','Community Title',90),
    ('OCCUPANCY_STATUS','OWNER','Owner Occupied',10),('OCCUPANCY_STATUS','TENANT','Tenanted',20),('OCCUPANCY_STATUS','VACANT','Vacant',30),
    ('OCCUPANCY_STATUS','CONSTRUCT','Under Construction',40),('OCCUPANCY_STATUS','COMMLEASE','Commercial Lease',50)
  ) AS v(set, code, label, ord) ON ls.code = v.set
 WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id = ls.id AND lv.code = v.code);

-- ---- Plain (text/number) fields --------------------------------------------
INSERT INTO meta.field_definition (entity_id, code, data_type_code, storage_kind, is_custom, is_system, form_label, query_label, field_group, display_order)
SELECT e.id, v.code, v.dt, 'jsonb', false, false, v.label, v.label, v.grp, v.ord
  FROM meta.entity_definition e
  JOIN (VALUES
    ('section','string','Section','Title & Identifiers',210),
    ('portion','string','Portion','Title & Identifiers',215),
    ('community_title_no','string','Community Title No.','Title & Identifiers',220),
    ('crown_land_ref','string','Crown Land Reference','Title & Identifiers',225),
    ('locality','string','Locality','Location',305),
    ('lga','string','LGA','Location',310),
    ('parish','string','Parish','Location',315),
    ('county','string','County','Location',320),
    ('riding','string','Riding','Location',325),
    ('state','string','State','Location',330),
    ('country','string','Country','Location',335),
    ('postal_address','string','Postal Address','Location',340),
    ('alternate_address','string','Alternate Address','Location',345),
    ('frontage','decimal','Frontage (m)','Land',405),
    ('depth','decimal','Depth (m)','Land',410)
  ) AS v(code, dt, label, grp, ord) ON true
 WHERE e.code = 'property'
ON CONFLICT (entity_id, code) DO NOTHING;

-- ---- Lookup fields ---------------------------------------------------------
INSERT INTO meta.field_definition (entity_id, code, data_type_code, storage_kind, lookup_set_id, is_custom, is_system, form_label, query_label, field_group, display_order)
SELECT e.id, v.code, 'lookup', 'jsonb', ls.id, false, false, v.label, v.label, v.grp, v.ord
  FROM meta.entity_definition e
  JOIN (VALUES
    ('ward','WARD','Ward','Location',300),
    ('land_classification','LAND_CLASSIFICATION','Land Classification','Land',415),
    ('occupancy_status','OCCUPANCY_STATUS','Occupancy Status','Occupancy',350)
  ) AS v(code, setcode, label, grp, ord) ON true
  JOIN meta.lookup_set ls ON ls.code = v.setcode
 WHERE e.code = 'property'
ON CONFLICT (entity_id, code) DO NOTHING;

-- default State / Country for new records
UPDATE meta.field_definition SET initial_value = 'NSW'
  WHERE code = 'state' AND entity_id = (SELECT id FROM meta.entity_definition WHERE code='property') AND initial_value IS NULL;
UPDATE meta.field_definition SET initial_value = 'Australia'
  WHERE code = 'country' AND entity_id = (SELECT id FROM meta.entity_definition WHERE code='property') AND initial_value IS NULL;
