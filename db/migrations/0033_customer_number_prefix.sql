-- =============================================================================
-- 0033_customer_number_prefix.sql
-- Customer numbers were inconsistent: the seeded sample customers read
-- "C000001"/"C000002" but the live number generator had an EMPTY prefix, so
-- every customer created at runtime came out as "000001", "000002", … with no
-- leading "C". This normalises everything onto the "C" prefix:
--   1. the generator now prefixes new customers with "C",
--   2. any existing customer whose number is plain digits (no prefix) is
--      renumbered into the C-series, continuing past the highest existing
--      C-number so we never trip the unique constraint,
--   3. the generator's next value is advanced past the highest C-number.
-- Safe to run on a fresh install too: with nothing to renumber, steps 2–3 are
-- no-ops and only the prefix is set.
-- =============================================================================

-- 1. Prefix new customers with "C".
UPDATE meta.sequence_generator
   SET prefix = 'C', updated_at = now()
 WHERE code = 'CUSTOMER_NUMBER'
   AND (prefix IS NULL OR prefix = '');

-- 2. Renumber any prefix-less (pure digit) customer numbers into the C-series.
DO $$
DECLARE
  v_max bigint;
BEGIN
  -- highest number already used in the C-series (0 if none yet)
  SELECT COALESCE(MAX(substring(customer_number FROM '^C0*([0-9]+)$')::bigint), 0)
    INTO v_max
    FROM property.customer
   WHERE customer_number ~ '^C[0-9]+$';

  WITH to_fix AS (
    SELECT id,
           v_max + ROW_NUMBER() OVER (ORDER BY created_at NULLS FIRST, customer_number) AS n
      FROM property.customer
     WHERE customer_number ~ '^[0-9]+$'      -- pure digits, i.e. no prefix
  )
  UPDATE property.customer c
     SET customer_number = 'C' || lpad(to_fix.n::text, 6, '0')
    FROM to_fix
   WHERE c.id = to_fix.id;
END $$;

-- 3. Advance the generator so the next customer follows the highest C-number.
UPDATE meta.sequence_generator sg
   SET next_value = GREATEST(
         sg.next_value,
         (SELECT COALESCE(MAX(substring(customer_number FROM '^C0*([0-9]+)$')::bigint), 0) + 1
            FROM property.customer
           WHERE customer_number ~ '^C[0-9]+$')),
       updated_at = now()
 WHERE sg.code = 'CUSTOMER_NUMBER';
