-- =============================================================================
-- 0006_standard_attributes.sql
-- Populate an extensive list of STANDARD property attributes (planning /
-- environmental / rating / compliance flags a NSW council typically records
-- against a property). These are the "standard" set; users can still define
-- their own on the fly (the list is data in the PROPERTY_ATTRIBUTE lookup set,
-- fully extensible). Runs after 0001 (which creates the set + Flood/Heritage/
-- Bushfire) on fresh installs, and applies once on existing databases.
-- =============================================================================
INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord
  FROM meta.lookup_set ls
  JOIN (VALUES
    ('HERITAGE_CA',        'Heritage Conservation Area',           40),
    ('DRAFT_HERITAGE',     'Draft Heritage Item',                  50),
    ('ABORIGINAL_HERITAGE','Aboriginal Heritage Site',             60),
    ('ACID_SULFATE',       'Acid Sulfate Soils',                   70),
    ('CONTAMINATED',       'Contaminated Land',                    80),
    ('LANDSLIP',           'Land Slip Risk',                       90),
    ('MINE_SUBSIDENCE',    'Mine Subsidence District',            100),
    ('COASTAL_HAZARD',     'Coastal Hazard / Erosion',            110),
    ('SALINITY',           'Salinity Affected',                   120),
    ('OVERLAND_FLOW',      'Overland Flow Path',                  130),
    ('RIPARIAN',           'Riparian Land / Watercourse',         140),
    ('BIODIVERSITY',       'Biodiversity / Critical Habitat',     150),
    ('TPO',                'Tree Preservation Order',             160),
    ('NOXIOUS_WEEDS',      'Noxious Weeds Notice',                170),
    ('EASEMENT',           'Easement Affected',                   180),
    ('ROW',                'Right of Way',                        190),
    ('SEWER_MAIN',         'Sewer Main Present',                  200),
    ('WATER_MAIN',         'Water Main Present',                  210),
    ('BUILDING_LINE',      'Building Line Restriction',           220),
    ('FORESHORE',          'Foreshore Building Line',             230),
    ('ROAD_WIDENING',      'Road Widening Reservation',           240),
    ('AIRPORT_NOISE',      'Airport Noise (ANEF)',                250),
    ('ONSITE_SEWAGE',      'Onsite Sewage Management (Septic)',   260),
    ('POOL',               'Swimming Pool Registered',            270),
    ('BOARDING_HOUSE',     'Boarding House',                      280),
    ('STRA',               'Short-term Rental Accommodation',     290),
    ('FOOD_PREMISES',      'Food Premises',                       300),
    ('DANGEROUS_DOG',      'Dangerous Dog Registered',            310),
    ('COMPANION_ANIMAL',   'Companion Animal Registered',         320),
    ('DA_ACTIVE',          'Development Consent Active',           330),
    ('OUTSTANDING_NOTICE', 'Outstanding Notice / Order',          340),
    ('UNAUTHORISED',       'Unauthorised Structure',              350),
    ('VPA',                'Voluntary Planning Agreement',        360),
    ('CONTRIBUTIONS',      'Development Contributions (s7.11/7.12)',370),
    ('BAL',                'Bushfire Attack Level Assessed',      380),
    ('NATIVE_TITLE',       'Native Title',                        390),
    ('CROWN_LAND',         'Crown Land',                          400),
    ('COMMUNITY_TITLE',    'Community Title Scheme',              410),
    ('STRATA_SCHEME',      'Strata Scheme',                       420),
    ('MIXED_USE',          'Mixed Use Development',               430),
    ('PENSIONER',          'Pensioner Concession',                440),
    ('CHARITABLE',         'Charitable / Exempt Rating',          450),
    ('RATES_ARREARS',      'Rates Arrears / Debt Recovery',       460),
    ('SECTION_149',        'Planning Certificate Notation',       470)
  ) AS v(code, label, ord) ON ls.code = 'PROPERTY_ATTRIBUTE'
 WHERE NOT EXISTS (
   SELECT 1 FROM meta.lookup_value lv WHERE lv.lookup_set_id = ls.id AND lv.code = v.code
 );
