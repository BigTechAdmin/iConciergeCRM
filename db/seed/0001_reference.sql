-- =============================================================================
-- SEED 0001_reference.sql
-- Council instance, lookup lists, street register scaffolding, title types.
-- All values are DATA -- an administrator can add/edit/remove any of these at
-- runtime; none of it is compiled into the application.
-- =============================================================================

-- ---- Council instance ------------------------------------------------------
INSERT INTO platform.council (code, name, jurisdiction, timezone, settings)
VALUES ('DEMO', 'Demo Regional Council', 'NSW', 'Australia/Sydney',
  jsonb_build_object('gis', jsonb_build_object(
    'enabled', false, 'provider', 'register', 'url', '',
    'notes', 'Property addresses are held in the Streets/Suburbs register, populated from the council GIS via import/sync. Set provider/url to connect a live GIS address service.')))
ON CONFLICT (code) DO NOTHING;

-- ---- A system user to own seed rows / audit --------------------------------
INSERT INTO platform.app_user (username, email, display_name, is_service_account)
VALUES ('system', 'system@council.local', 'System', true)
ON CONFLICT (username) DO NOTHING;

-- ---- Lookup sets -----------------------------------------------------------
INSERT INTO meta.lookup_set (code, name, is_system) VALUES
    ('PROPERTY_CLASSIFICATION', 'Property Classification (Zoning)', true),
    ('PARCEL_TYPE',             'Parcel Type', true),
    ('PARCEL_INDICATOR',        'Parcel Indicator', true),
    ('CONSTRUCTION_MATERIAL',   'Construction Material', true),
    ('LINING_MATERIAL',         'Lining Material', true),
    ('CEILING_MATERIAL',        'Ceiling Material', true),
    ('QUALITY_OF_STYLE',        'Quality of Style', true),
    ('IMPROVEMENT_CONDITION',   'Improvement Condition', true),
    ('IMPROVEMENT_TYPE',        'Improvement Type', true),
    ('IMPROVEMENT_CLASSIFICATION','Improvement Classification', true),
    ('IMPROVEMENT_SUB_TYPE',    'Improvement Sub Type', true),
    ('PROPERTY_ATTRIBUTE',      'Property Attribute', true),
    ('RESIDENT_PARKING_AREA',   'Resident Parking Area', false),
    ('BIN_COLLECTION_DAY',      'Bin Collection Day', false),
    ('COLLECTION_ZONE',         'Collection Zone', false)
ON CONFLICT (code) DO NOTHING;

-- helper to insert values against a set by code
-- (repeated inline INSERT ... SELECT keeps this file dependency-free)
INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord
FROM meta.lookup_set ls
JOIN (VALUES
    ('PROPERTY_CLASSIFICATION','E1','E1 - Local Centre',10),
    ('PROPERTY_CLASSIFICATION','R1','R1 - General Residential',20),
    ('PROPERTY_CLASSIFICATION','RURAL','Rural',30),
    ('PROPERTY_CLASSIFICATION','E4','E4 - General Industrial',40),
    ('PROPERTY_CLASSIFICATION','SP2','SP2 - Infrastructure',50),
    ('PROPERTY_CLASSIFICATION','R2','R2 - Low Density Residential',60),
    ('PARCEL_TYPE','FREEHOLD','Freehold',10),
    ('PARCEL_TYPE','STRATA','Strata',20),
    ('PARCEL_TYPE','CROWN','Crown Land',30),
    ('PARCEL_TYPE','ROAD','Road Reserve',40),
    ('PARCEL_INDICATOR','STD','Standard',10),
    ('PARCEL_INDICATOR','PART','Part Lot',20),
    ('CONSTRUCTION_MATERIAL','BRICK','Brick',10),
    ('CONSTRUCTION_MATERIAL','TIMBER','Timber',20),
    ('CONSTRUCTION_MATERIAL','FIBRO','Fibro / Fibre Cement',30),
    ('CONSTRUCTION_MATERIAL','CONCRETE','Concrete',40),
    ('CONSTRUCTION_MATERIAL','STEEL','Steel',50),
    ('LINING_MATERIAL','PLASTER','Plasterboard',10),
    ('LINING_MATERIAL','TIMBER','Timber',20),
    ('CEILING_MATERIAL','PLASTER','Plasterboard',10),
    ('CEILING_MATERIAL','TIMBER','Timber',20),
    ('QUALITY_OF_STYLE','STD','Standard',10),
    ('QUALITY_OF_STYLE','HIGH','High',20),
    ('IMPROVEMENT_CONDITION','GOOD','Good',10),
    ('IMPROVEMENT_CONDITION','FAIR','Fair',20),
    ('IMPROVEMENT_CONDITION','POOR','Poor',30),
    ('IMPROVEMENT_TYPE','DWELLING','Dwelling',10),
    ('IMPROVEMENT_TYPE','COMMERCIAL','Commercial Building',20),
    ('IMPROVEMENT_TYPE','SHED','Shed / Outbuilding',30),
    ('IMPROVEMENT_CLASSIFICATION','RES','Residential',10),
    ('IMPROVEMENT_CLASSIFICATION','COM','Commercial',20),
    ('IMPROVEMENT_SUB_TYPE','DETACHED','Detached',10),
    ('IMPROVEMENT_SUB_TYPE','ATTACHED','Attached',20),
    ('PROPERTY_ATTRIBUTE','FLOOD','Flood Affected',10),
    ('PROPERTY_ATTRIBUTE','HERITAGE','Heritage Listed',20),
    ('PROPERTY_ATTRIBUTE','BUSHFIRE','Bush Fire Prone',30),
    ('RESIDENT_PARKING_AREA','AREA_A','Area A',10),
    ('RESIDENT_PARKING_AREA','AREA_B','Area B',20),
    ('BIN_COLLECTION_DAY','MON','Monday',10),
    ('BIN_COLLECTION_DAY','TUE','Tuesday',20),
    ('BIN_COLLECTION_DAY','WED','Wednesday',30),
    ('BIN_COLLECTION_DAY','THU','Thursday',40),
    ('BIN_COLLECTION_DAY','FRI','Friday',50),
    ('COLLECTION_ZONE','Z1','Zone 1 - North LGA',10),
    ('COLLECTION_ZONE','Z2','Zone 2 - South LGA',20),
    ('COLLECTION_ZONE','Z3','Zone 3 - Mid LGA',30),
    ('COLLECTION_ZONE','AREA1','Area 1',40),
    ('COLLECTION_ZONE','MON_AREA','Monday Collection Area',50)
) AS v(set_code, code, label, ord) ON v.set_code = ls.code
ON CONFLICT (lookup_set_id, code) DO NOTHING;

-- ---- Street register component types ---------------------------------------
INSERT INTO property.street_type (code, name, abbreviation) VALUES
    ('ST','Street','St'), ('RD','Road','Rd'), ('AVE','Avenue','Ave'),
    ('LANE','Lane','Lane'), ('PL','Place','Pl'), ('CRES','Crescent','Cres')
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.level_type (code, name, abbreviation) VALUES
    ('L','Level','L'), ('G','Ground','G'), ('B','Basement','B')
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.unit_type (code, name, abbreviation) VALUES
    ('U','Unit','Unit'), ('SHOP','Shop','Shop'), ('SE','Suite','Suite')
ON CONFLICT (code) DO NOTHING;

-- ---- Title types with configurable component fields ------------------------
INSERT INTO property.title_type (code, name, jurisdiction, format_template, is_strata, strata_kind, type_number, kind) VALUES
    ('DP','Deposited Plan','NSW','Lot {lot} {section} DP {plan}', false, NULL, 1, 'torrens'),
    ('SP','Strata Plan','NSW','Lot {lot} SP {plan}', true, 'S', 2, 'strata'),
    ('COMPANY','Company Title','NSW','Lot {lot} CT {plan}', true, 'C', 3, 'company'),
    ('PART_STRATA','Part-Strata (Strata on Strata)','NSW','Lot {lot} SP {plan}', true, 'S', 4, 'part_strata'),
    ('CROWN','Crown Land','NSW','{portion} {parish} Parish', false, NULL, 9, 'crown')
ON CONFLICT (code) DO NOTHING;

INSERT INTO property.title_type_field (title_type_id, code, label, display_order, is_required)
SELECT tt.id, f.code, f.label, f.ord, f.req
FROM property.title_type tt
JOIN (VALUES
    ('DP','lot','Lot Number',10,true),
    ('DP','section','Section',20,false),
    ('DP','plan','Deposited Plan Number',30,true),
    ('SP','lot','Lot Number',10,true),
    ('SP','plan','Strata Plan Number',20,true),
    ('CROWN','portion','Portion',10,true),
    ('CROWN','parish','Parish',20,true)
) AS f(tt_code, code, label, ord, req) ON f.tt_code = tt.code
ON CONFLICT (title_type_id, code) DO NOTHING;

-- ---- LPI / other-jurisdiction import formats (config-driven mapping) -------
INSERT INTO imports.source_format (code, name, jurisdiction, kind, delimiter, has_header, match_key_field) VALUES
    ('NSW_LPI_PIPE','NSW LPI Title Particulars (pipe-delimited)','NSW','title_particular','|',false,'lot_id'),
    ('NSW_LPI_TRANSFER','NSW LPI Property Transfers','NSW','property_transfer','|',false,'lot_id'),
    ('GENERIC_TITLE_CSV','Generic Title Particulars (CSV)','OTHER','title_particular',',',true,'lot_id')
ON CONFLICT (code) DO NOTHING;

-- Config-driven column mapping for the generic title CSV import.
INSERT INTO imports.field_mapping (source_format_id, source_field, target_entity, target_field, target_is_custom)
SELECT sf.id, m.sf, m.te, m.tf, false
FROM imports.source_format sf
JOIN (VALUES
  ('lot_id','parcel','lpi_lot_id'),
  ('lot','parcel','title.lot'),
  ('plan','parcel','title.plan'),
  ('area','parcel','land_area'),
  ('owner_name','owner','name'),
  ('classification','property','classification')
) AS m(sf, te, tf) ON true
WHERE sf.code = 'GENERIC_TITLE_CSV'
ON CONFLICT (source_format_id, source_field, target_entity, target_field) DO NOTHING;
