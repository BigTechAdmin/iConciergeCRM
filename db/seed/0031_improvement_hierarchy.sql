-- =============================================================================
-- 0031_improvement_hierarchy.sql  —  building-improvement characteristic code
-- tables + type → classification → sub-type hierarchy.
--
-- The improvement lookup SETS (IMPROVEMENT_TYPE / _CLASSIFICATION / _SUB_TYPE,
-- LINING_MATERIAL, CEILING_MATERIAL, QUALITY_OF_STYLE, IMPROVEMENT_CONDITION,
-- CONSTRUCTION_MATERIAL) already exist with base values (0001_reference.sql,
-- 0008_building_fields.sql). This seed:
--   * fleshes out CLASSIFICATION and SUB_TYPE with a fuller code table, and
--   * wires parent_value_id so a classification hangs off a building type and a
--     sub-type hangs off a classification — giving cascading dropdowns
--     (Type ▸ Classification ▸ Sub-type) the way Authority does it.
-- Fully idempotent (re-runnable).
-- =============================================================================

-- --- Fuller classification code table ----------------------------------------
INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls JOIN (VALUES
  ('RES','Residential',10),('COM','Commercial',20),('IND','Industrial',30),
  ('RUR','Rural',40),('COMM','Community / Public',50),('ANC','Ancillary Structure',60)
) AS v(code,label,ord) ON ls.code='IMPROVEMENT_CLASSIFICATION'
WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id=ls.id AND lv.code=v.code);

-- --- Fuller sub-type code table -----------------------------------------------
INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls JOIN (VALUES
  ('DETACHED','Detached Dwelling',10),('ATTACHED','Attached / Semi-detached',20),
  ('DUPLEX','Duplex',30),('TOWNHOUSE','Townhouse',40),('UNIT','Home Unit / Apartment',50),
  ('RETAIL','Retail / Shop',60),('OFFICE','Office',70),('SHOWROOM','Showroom / Bulky Goods',80),
  ('FACTORY','Factory',90),('WAREHOUSE','Warehouse',100),
  ('BARN','Barn / Machinery Shed',110),('HALL','Hall / Assembly',120),
  ('GARAGE','Garage',130),('CARPORT','Carport',140),('POOL','Swimming Pool',150),('SHED_S','Garden Shed',160)
) AS v(code,label,ord) ON ls.code='IMPROVEMENT_SUB_TYPE'
WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id=ls.id AND lv.code=v.code);

-- --- Wire classification → parent building type ------------------------------
-- (classification value's parent is an IMPROVEMENT_TYPE value)
UPDATE meta.lookup_value cls SET parent_value_id = t.id
  FROM meta.lookup_value t
  JOIN meta.lookup_set tls ON tls.id=t.lookup_set_id AND tls.code='IMPROVEMENT_TYPE'
 WHERE cls.lookup_set_id = (SELECT id FROM meta.lookup_set WHERE code='IMPROVEMENT_CLASSIFICATION')
   AND (cls.code,t.code) IN (
   ('RES','DWELLING'),('COM','COMMERCIAL'),('IND','INDUSTRIAL'),
   ('COMM','COMMUNITY'),('ANC','SHED')
 ) AND cls.parent_value_id IS DISTINCT FROM t.id;

-- --- Wire sub-type → parent classification -----------------------------------
UPDATE meta.lookup_value st SET parent_value_id = cls.id
  FROM meta.lookup_value cls
  JOIN meta.lookup_set cls_ls ON cls_ls.id=cls.lookup_set_id AND cls_ls.code='IMPROVEMENT_CLASSIFICATION'
 WHERE st.lookup_set_id = (SELECT id FROM meta.lookup_set WHERE code='IMPROVEMENT_SUB_TYPE')
   AND (st.code,cls.code) IN (
   ('DETACHED','RES'),('ATTACHED','RES'),('DUPLEX','RES'),('TOWNHOUSE','RES'),('UNIT','RES'),
   ('RETAIL','COM'),('OFFICE','COM'),('SHOWROOM','COM'),
   ('FACTORY','IND'),('WAREHOUSE','IND'),
   ('BARN','RUR'),('HALL','COMM'),
   ('GARAGE','ANC'),('CARPORT','ANC'),('POOL','ANC'),('SHED_S','ANC')
 ) AND st.parent_value_id IS DISTINCT FROM cls.id;

-- --- A couple more lining/ceiling/quality codes for realism ------------------
INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls JOIN (VALUES
  ('GYPROCK','Gyprock',30),('VILLABOARD','Villaboard / FC Sheet',40),('BRICK','Face Brick',50)
) AS v(code,label,ord) ON ls.code='LINING_MATERIAL'
WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id=ls.id AND lv.code=v.code);

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls JOIN (VALUES
  ('GYPROCK','Gyprock',30),('CORNICE','Ornate / Cornice',40)
) AS v(code,label,ord) ON ls.code='CEILING_MATERIAL'
WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id=ls.id AND lv.code=v.code);

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls JOIN (VALUES
  ('LUX','Luxury',30),('BASIC','Basic',5)
) AS v(code,label,ord) ON ls.code='QUALITY_OF_STYLE'
WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id=ls.id AND lv.code=v.code);
