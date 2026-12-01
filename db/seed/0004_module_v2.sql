-- =============================================================================
-- SEED 0004_module_v2.sql
-- Numbering scheme for parcel transactions, strata flags on title types, and
-- sample customer/owner + rates links so the cross-module relationships show.
-- =============================================================================

-- ---- Configurable numbering for subdivision/consolidation transactions ------
INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
    ('PROPERTY_TRANSACTION', 'Subdivision / Consolidation Number', 'PT', 1000, 6)
ON CONFLICT (code) DO NOTHING;

-- ---- Mark the Strata Plan title type as strata (company vs strata) ----------
UPDATE property.title_type SET is_strata = true, strata_kind = 'S' WHERE code = 'SP';

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- ---- Sample customers (Customer module stub) --------------------------------
INSERT INTO property.customer (customer_number, full_name, kind, email) VALUES
    ('C000001', 'Jean, Gloria',       'person',       'gloria@example.com'),
    ('C000002', 'Beardy Holdings Pty Ltd', 'organisation', 'accounts@beardyholdings.example')
ON CONFLICT (customer_number) DO NOTHING;

-- ---- Link an owner + a rate assessment to a couple of properties ------------
INSERT INTO property.property_role (property_id, customer_id, role, ownership_share)
SELECT p.id, c.id, 'owner', 1.0
FROM property.property p
JOIN property.customer c ON c.customer_number = 'C000001'
WHERE p.formatted_address ILIKE '158 Beardy%'
ON CONFLICT DO NOTHING;

INSERT INTO property.property_role (property_id, customer_id, role, ownership_share)
SELECT p.id, c.id, 'ratepayer', 1.0
FROM property.property p
JOIN property.customer c ON c.customer_number = 'C000002'
WHERE p.formatted_address ILIKE '2 Worth%'
ON CONFLICT DO NOTHING;

INSERT INTO property.rate_assessment (assessment_number, property_id, rateable_value, rating_category, balance)
SELECT 'A' || lpad((row_number() OVER (ORDER BY p.formatted_address))::text, 7, '0'),
       p.id, 450000, 'Residential', 0
FROM property.property p
WHERE p.formatted_address ILIKE '158 Beardy%'
ON CONFLICT (assessment_number) DO NOTHING;

-- @demo-end
