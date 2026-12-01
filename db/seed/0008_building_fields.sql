-- =============================================================================
-- 0008_building_fields.sql
-- Building lookups: fuller improvement/building types, building use, and NCC
-- occupancy classes. All editable via Configure Fields / the lookup editor.
-- =============================================================================
INSERT INTO meta.lookup_set (code, name, is_system) VALUES
  ('BUILDING_USE','Building Use',true),
  ('NCC_CLASS','NCC / Occupancy Class',true)
ON CONFLICT (code) DO NOTHING;

-- fuller set of improvement / building types
INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord
  FROM meta.lookup_set ls
  JOIN (VALUES
    ('DWELLING','House / Dwelling',10),('UNIT','Apartment / Unit Block',20),('TOWNHOUSE','Townhouse',30),
    ('GARAGE','Garage',40),('CARPORT','Carport',50),('SHED','Shed / Outbuilding',60),('POOL','Swimming Pool',70),
    ('COMMERCIAL','Commercial Building',80),('RETAIL','Retail',90),('OFFICE','Office',100),
    ('INDUSTRIAL','Industrial Building',110),('WAREHOUSE','Warehouse',120),('PUBLIC','Public Building',130),
    ('COMMUNITY','Community Facility',140),('FARM','Farm Building',150)
  ) AS v(code, label, ord) ON ls.code = 'IMPROVEMENT_TYPE'
 WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id = ls.id AND lv.code = v.code);

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord
  FROM meta.lookup_set ls
  JOIN (VALUES
    ('RES','Residential',10),('COM','Commercial',20),('RET','Retail',30),('OFF','Office',40),
    ('IND','Industrial',50),('MIX','Mixed Use',60),('PUB','Public',70),('COMM','Community',80),('RUR','Rural',90),('STO','Storage',100)
  ) AS v(code, label, ord) ON ls.code = 'BUILDING_USE'
 WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id = ls.id AND lv.code = v.code);

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord
  FROM meta.lookup_set ls
  JOIN (VALUES
    ('1A','Class 1a — Dwelling',10),('1B','Class 1b — Boarding/Guest House',20),('2','Class 2 — Apartments',30),
    ('3','Class 3 — Residential (hotel/hostel)',40),('4','Class 4 — Dwelling in a non-residential building',50),
    ('5','Class 5 — Office',60),('6','Class 6 — Shop / Retail',70),('7A','Class 7a — Carpark',80),('7B','Class 7b — Storage',90),
    ('8','Class 8 — Factory / Laboratory',100),('9A','Class 9a — Health',110),('9B','Class 9b — Assembly',120),
    ('9C','Class 9c — Aged Care',130),('10A','Class 10a — Non-habitable (shed/garage)',140),('10B','Class 10b — Structure (fence/pool)',150)
  ) AS v(code, label, ord) ON ls.code = 'NCC_CLASS'
 WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id = ls.id AND lv.code = v.code);
