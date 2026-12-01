-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- SEED 0003_sample_data.sql
-- Suburbs, streets, and properties (each with a parcel + title) mirroring the
-- iConcierge "All Properties" screenshot. Custom-field values (parking area,
-- bin day, collection zone) are written into property.custom_data as lookup
-- codes; the API resolves their labels from meta.lookup_value.
-- =============================================================================

-- ---- Suburbs ---------------------------------------------------------------
INSERT INTO property.suburb (name, postcode, state) VALUES
    ('Armidale','2350','NSW'),
    ('Burnt Pine','2350','NSW'),
    ('Camden','2570','NSW'),
    ('Chullora','2190','NSW'),
    ('Elizabeth Hills','2171','NSW'),
    ('Greenacre','2190','NSW')
ON CONFLICT (name, postcode, state) DO NOTHING;

-- ---- Streets ---------------------------------------------------------------
INSERT INTO property.street (name, street_type_id, suburb_id)
SELECT s.name, (SELECT id FROM property.street_type WHERE code = s.st_code),
       (SELECT id FROM property.suburb WHERE name = s.suburb)
FROM (VALUES
    ('Beardy','ST','Armidale'),
    ('Kentucky','ST','Armidale'),
    ('Rusden','ST','Armidale'),
    ('New Farm','RD','Burnt Pine'),
    ('Taylors','RD','Burnt Pine'),
    ('John','ST','Camden'),
    ('Liverpool','RD','Chullora'),
    ('Worth','ST','Chullora'),
    ('Poplar','AVE','Elizabeth Hills'),
    ('Amarina','AVE','Greenacre')
) AS s(name, st_code, suburb)
ON CONFLICT (name, street_type_id, suburb_id) DO NOTHING;

-- ---- Properties + parcels + links (via a loop to wire relationships) -------
DO $$
DECLARE
    r            record;
    v_prop_id    uuid;
    v_parcel_id  uuid;
    v_street_id  uuid;
    v_class_id   uuid;
    v_dp_type    uuid;
    v_user       uuid;
BEGIN
    SELECT id INTO v_dp_type FROM property.title_type WHERE code='DP';
    SELECT id INTO v_user FROM platform.app_user WHERE username='system';

    FOR r IN
        SELECT * FROM (VALUES
            -- house, street_name, suburb, class_code, parking, bin_day, zone, lot, plan, lpi
            ('158','Beardy','Armidale','E1',   NULL,    'WED','Z1','12','758394','101001'),
            ('47', 'Kentucky','Armidale','R1',  NULL,    'TUE','Z1','3', '245113','101002'),
            ('135','Rusden','Armidale','R1',    NULL,    'WED','Z1','7', '245114','101003'),
            ('5',  'New Farm','Burnt Pine','RURAL',NULL,  'MON','AREA1','21','755001','101004'),
            ('39', 'Taylors','Burnt Pine','RURAL',NULL,   'MON','AREA1','8','755002','101005'),
            ('40', 'John','Camden','E1',        'AREA_A','MON','MON_AREA','1','1121001','101006'),
            (NULL, 'Liverpool','Chullora','E4', NULL,    'WED','Z2','100','9012','101007'),
            ('2',  'Worth','Chullora','SP2',    NULL,    'WED','Z2','1','SP12345','101008'),
            ('9',  'Poplar','Elizabeth Hills','R2',NULL, 'TUE','Z3','15','270450','101009'),
            ('1',  'Amarina','Greenacre','E4',  NULL,    'THU','Z3','44','88123','101010')
        ) AS t(house, street_name, suburb, class_code, parking, bin_day, zone, lot, plan, lpi)
    LOOP
        SELECT s.id INTO v_street_id
          FROM property.street s
          JOIN property.suburb su ON su.id = s.suburb_id
         WHERE s.name = r.street_name AND su.name = r.suburb
         LIMIT 1;

        SELECT lv.id INTO v_class_id
          FROM meta.lookup_value lv
          JOIN meta.lookup_set ls ON ls.id = lv.lookup_set_id AND ls.code='PROPERTY_CLASSIFICATION'
         WHERE lv.code = r.class_code;

        -- Parcel with configurable title (formatted_title filled by trigger)
        INSERT INTO property.parcel
            (parcel_number, parcel_type_id, title_type_id, title_fields, lpi_lot_id, jurisdiction, land_area, created_by, updated_by)
        VALUES
            (meta.next_sequence_value('PARCEL_NUMBER'),
             (SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id AND ls.code='PARCEL_TYPE' WHERE lv.code='FREEHOLD'),
             v_dp_type,
             jsonb_build_object('lot', r.lot, 'plan', r.plan),
             r.lpi, 'NSW', 650, v_user, v_user)
        RETURNING id INTO v_parcel_id;

        -- Property with structured address + custom_data (parking/bin/zone)
        INSERT INTO property.property
            (property_number, house_number_from, street_id, formatted_address, classification_id,
             custom_data, created_by, updated_by)
        VALUES
            (meta.next_sequence_value('PROPERTY_NUMBER'),
             r.house, v_street_id,
             btrim(concat_ws(' ', r.house, r.street_name,
                    (SELECT abbreviation FROM property.street_type st JOIN property.street s2 ON s2.street_type_id=st.id WHERE s2.id=v_street_id LIMIT 1),
                    r.suburb)),
             v_class_id,
             jsonb_strip_nulls(jsonb_build_object(
                 'resident_parking_area', r.parking,
                 'bin_collection_day',    r.bin_day,
                 'collection_zone',       r.zone,
                 'rates_balance',         0
             )),
             v_user, v_user)
        RETURNING id INTO v_prop_id;

        INSERT INTO property.property_parcel (property_id, parcel_id, relationship)
        VALUES (v_prop_id, v_parcel_id, 'primary');
    END LOOP;
END $$;

-- ---- One attribute + one improvement to exercise those tables --------------
INSERT INTO property.property_attribute (property_id, attribute_value_id, message, print_on_certificate, start_date)
SELECT p.id,
       (SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id AND ls.code='PROPERTY_ATTRIBUTE' WHERE lv.code='FLOOD'),
       'Property is within the 1% AEP flood planning area.', true, current_date
FROM property.property p
WHERE p.formatted_address ILIKE '5 New Farm%'
LIMIT 1;

INSERT INTO property.improvement (property_id, improvement_type_id, construction_material_id, condition_id, year_built, floor_area)
SELECT p.id,
       (SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id AND ls.code='IMPROVEMENT_TYPE' WHERE lv.code='DWELLING'),
       (SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id AND ls.code='CONSTRUCTION_MATERIAL' WHERE lv.code='BRICK'),
       (SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id AND ls.code='IMPROVEMENT_CONDITION' WHERE lv.code='GOOD'),
       1998, 180
FROM property.property p
WHERE p.formatted_address ILIKE '47 Kentucky%'
LIMIT 1;
-- @demo-end
