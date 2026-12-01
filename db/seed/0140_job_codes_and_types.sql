-- =============================================================================
-- 0140_job_codes_and_types.sql
--
-- THE ACTIVITY AND ELEMENT CODES A NSW COUNCIL COSTS WORK TO, AND THE JOB TYPES
-- THAT DECIDE WHICH OF THEM EACH JOB MAY USE.
--
-- Reference data, not demonstration data: these are the codes a council owns and
-- edits, and an install that started with none would refuse nothing but would
-- offer nothing either. Every row is `ON CONFLICT DO NOTHING`, so a council that
-- has already set up its own keeps them.
--
-- ===================== WHERE THESE PARTICULAR CODES COME FROM ================
--
-- The ACTIVITY codes are the maintenance activities a NSW council's road and
-- parks programmes are built from, and they are the activities a Road
-- Maintenance Council Contract schedule is written in terms of: an agency's
-- schedule names the road, the chainage and the activity, and the claim is the
-- cost of that activity converted into the schedule's own unit. So the unit is
-- on the code, because that is where it belongs: square metres of patching,
-- kilometres of line marking, each for a sign.
--
-- The ELEMENT codes are the four cost elements every council's job report splits
-- a job into, and they are deliberately the same four the product derives from a
-- journal's source (labour, plant, materials, other, in JobCostingService's
-- COST_TYPE_SQL). A council can add more; these are the ones the reports know.
--
-- ========================= WHY THE LISTS ARE NOT LONGER =====================
--
-- A council's activity catalogue is council business and is usually a hundred
-- codes long by the second year. Shipping a hundred guesses would be a vendor
-- deciding how a council describes its own work, and every one a council did not
-- want would have to be found and switched off. These are the activities that
-- appear on nearly every NSW council's schedule, which is the defensible subset:
-- enough to code real work on day one, few enough that a council reads all of
-- them before adding its own.
-- =============================================================================

-- --- The cost elements -------------------------------------------------------
INSERT INTO property.job_code (code, name, kind, unit, description, sort_order)
SELECT v.code, v.name, 'element', v.unit, v.descr, v.ord
  FROM (VALUES
    ('LAB', 'Labour',    NULL,   'Wages, on-costs and higher duties of the council''s own staff on the job.', 10),
    ('PLT', 'Plant',     NULL,   'Plant and vehicle hire recovered at the council''s own charge-out rates.', 20),
    ('MAT', 'Materials', NULL,   'Materials, parts and stores issued to the job, and goods bought for it.', 30),
    ('CON', 'Contractor', NULL,  'Work done on the job by somebody else under a contract or a purchase order.', 40),
    ('OHD', 'Overhead',  NULL,   'Allocated overhead, where a council recovers it to jobs rather than to accounts.', 50)
  ) AS v(code, name, unit, descr, ord)
 WHERE NOT EXISTS (SELECT 1 FROM property.job_code x WHERE x.kind='element' AND lower(x.code) = lower(v.code));

-- --- The activities ----------------------------------------------------------
INSERT INTO property.job_code (code, name, kind, unit, description, sort_order)
SELECT v.code, v.name, 'activity', v.unit, v.descr, v.ord
  FROM (VALUES
    -- Sealed roads
    ('PATCH',   'Pavement patching',        'm2',   'Heavy and light patching of a sealed pavement.', 100),
    ('RESEAL',  'Resealing',                'm2',   'Bitumen reseal of an existing sealed surface.', 110),
    ('SHOULD',  'Shoulder maintenance',     'km',   'Grading, resheeting and sealing of road shoulders.', 120),
    ('LINEM',   'Line marking',             'km',   'Longitudinal and transverse pavement marking.', 130),
    ('GUARD',   'Guardrail and barriers',   'm',    'Repair and replacement of safety barriers and guardrail.', 140),
    ('SIGNS',   'Signs and delineation',    'each', 'Regulatory, warning and guide signs, posts and guide markers.', 150),
    -- Unsealed roads
    ('GRADE',   'Unsealed road grading',    'km',   'Routine maintenance grading of an unsealed road.', 200),
    ('RESHEET', 'Unsealed resheeting',      'm3',   'Placing gravel or other pavement material on an unsealed road.', 210),
    -- Drainage and roadside
    ('DRAIN',   'Drainage maintenance',     'm',    'Pits, pipes, kerb inlets, headwalls and open drains.', 300),
    ('CULVERT', 'Culvert maintenance',      'each', 'Cleaning, repair and replacement of cross drainage culverts.', 310),
    ('SLASH',   'Roadside slashing',        'km',   'Mowing and slashing of the road reserve.', 320),
    ('VEGET',   'Vegetation management',    'km',   'Tree and shrub work in the road reserve, including sight lines.', 330),
    -- Structures and urban
    ('BRIDGE',  'Bridge maintenance',       'each', 'Inspection-driven repair of a bridge or major culvert.', 400),
    ('FOOTPATH','Footpath maintenance',     'm2',   'Repair and replacement of footpaths and shared paths.', 410),
    ('KERB',    'Kerb and gutter',          'm',    'Repair and replacement of kerb and gutter.', 420),
    -- Everything else a works crew is booked to
    ('PARKS',   'Parks and reserves',       'each', 'Maintenance of parks, reserves, playgrounds and sportsgrounds.', 500),
    ('BUILD',   'Building maintenance',     'each', 'Reactive and planned maintenance of a council building.', 510),
    ('EMERG',   'Emergency and natural disaster', NULL, 'Work done in response to an event, kept separate because it is claimed separately.', 520),
    ('PRIVATE', 'Private works',            NULL,   'Work done for a customer and recovered from them with a margin.', 530),
    ('TRAFFIC', 'Traffic control',          'day',  'Traffic control provided to the council''s own work or to somebody else''s.', 540)
  ) AS v(code, name, unit, descr, ord)
 WHERE NOT EXISTS (SELECT 1 FROM property.job_code x WHERE x.kind='activity' AND lower(x.code) = lower(v.code));

-- --- The job types -----------------------------------------------------------
-- The coding defaults are left NULL on purpose, with ONE exception. A default
-- expense account is a decision about a council's own chart of accounts, and a
-- guess at it would send real costs to an account somebody has to find and move.
-- The exception is PRIVATE WORKS, which cannot function without an income
-- account at all: the service refuses to save a private works type without one,
-- so the type is seeded pointing at the sundry income account 0024 creates, and
-- a council that uses a different one changes it in one place.
INSERT INTO property.job_type (code, name, description, is_private_works, is_contract_claim,
                               recovery_account_id, default_margin_percent, sort_order)
SELECT v.code, v.name, v.descr, v.priv, v.claim,
       CASE WHEN v.priv THEN (SELECT id FROM property.gl_account WHERE code = '4400') END,
       v.margin, v.ord
  FROM (VALUES
    ('ROADS',   'Roads and bridges',   'Maintenance and renewal of the sealed and unsealed road network and its structures.', false, false, 0::numeric, 10),
    ('DRAIN',   'Drainage',            'Stormwater drainage maintenance and renewal.', false, false, 0::numeric, 20),
    ('PARKS',   'Parks and open space','Parks, reserves, playgrounds and sportsgrounds.', false, false, 0::numeric, 30),
    ('BUILD',   'Buildings',           'Maintenance and renewal of council buildings.', false, false, 0::numeric, 40),
    ('PLANT',   'Plant and fleet',     'Work done on the council''s own plant and vehicles, so a repair can be costed to the machine.', false, false, 0::numeric, 50),
    ('PRIVATE', 'Private works',       'Work done for a customer and recovered from them with a margin on the cost.', true, false, 15::numeric, 60),
    ('CONTRACT','Agency contract works','Work claimed from a state agency against an approved schedule of roads, activities and unit rates.', false, true, 0::numeric, 70),
    ('EMERG',   'Emergency works',     'Work done in response to a storm, a flood or a declared natural disaster, kept separate because it is claimed separately.', false, false, 0::numeric, 80)
  ) AS v(code, name, descr, priv, claim, margin, ord)
 WHERE NOT EXISTS (SELECT 1 FROM property.job_type x WHERE lower(x.code) = lower(v.code));

/* --- Which activity codes each type offers (F200) ---------------------------
 *
 * The restriction is only worth having where it says something. Three types get
 * a list: roads, drainage and private works. The others are left OPEN, which the
 * service reads as "every active code", because a council's buildings and parks
 * crews cost work to a wider spread of activities than a vendor can guess and a
 * restriction that refuses real work is worse than none.
 *
 * Every element code is offered on every type, so this restricts WHAT WAS DONE
 * and not WHAT IT COST — which is the distinction the two kinds exist for.
 * ------------------------------------------------------------------------- */
INSERT INTO property.job_type_code (job_type_id, job_code_id)
SELECT t.id, c.id
  FROM property.job_type t
  JOIN property.job_code c ON (
       (lower(t.code) = 'roads'   AND c.kind = 'activity' AND upper(c.code) IN
          ('PATCH','RESEAL','SHOULD','LINEM','GUARD','SIGNS','GRADE','RESHEET','SLASH','VEGET','BRIDGE','FOOTPATH','KERB','TRAFFIC','EMERG'))
    OR (lower(t.code) = 'drain'   AND c.kind = 'activity' AND upper(c.code) IN
          ('DRAIN','CULVERT','KERB','FOOTPATH','TRAFFIC','EMERG'))
    OR (lower(t.code) = 'private' AND c.kind = 'activity' AND upper(c.code) IN
          ('PRIVATE','TRAFFIC','PATCH','DRAIN','CULVERT','FOOTPATH','KERB'))
    OR (lower(t.code) IN ('roads','drain','private') AND c.kind = 'element')
  )
ON CONFLICT DO NOTHING;
