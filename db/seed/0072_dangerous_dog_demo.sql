-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0072 — Dangerous dog demo: one declared dog against a property so the
-- property action menu (View dangerous dog) opens with life in it.
-- Idempotent (guarded).
-- =============================================================================
INSERT INTO property.dangerous_dog (property_id, is_dangerous, dog_name, breed, colour, microchip_number, registration_tag, declaration_type, notes)
SELECT p.id, true, 'Rex', 'American Staffordshire Terrier', 'Brindle', '956000012345678', 'DD-0041', 'dangerous', 'Declared dangerous following a reported attack; must be muzzled in public.'
FROM property.property p
WHERE p.formatted_address IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM property.dangerous_dog)
ORDER BY p.created_at
LIMIT 1;
-- @demo-end
