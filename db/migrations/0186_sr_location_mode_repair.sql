-- =============================================================================
-- 0186_sr_location_mode_repair.sql
--
-- `sr_request_type.location_mode` has exactly three meanings — 'required',
-- 'optional' and 'none' — and every reader in the system tests for them by
-- name. The councillor request catalogue was seeded with 'address' instead,
-- meaning "an address applies here". Nothing rejected it, because the column is
-- plain text; it simply fell through every comparison and behaved as though the
-- council had said nothing at all.
--
-- Two consequences, both of which this repairs. The stored value is normalised
-- so the column only ever holds one of the three known modes, and a CHECK
-- constraint keeps it that way — a future catalogue with a typo in it now fails
-- loudly at load rather than quietly disabling a rule.
--
-- 'address' becomes 'optional' rather than 'required'. It is what those types
-- have actually been doing since they were seeded, so nothing that a councillor
-- could lodge yesterday stops being lodgeable today; what changes is that the
-- form now knows to OFFER them a location field, which it previously had no way
-- to discover.
--
-- A value that is one of the three but for its case or some stray whitespace is
-- repaired to the mode it plainly means, and only then does anything genuinely
-- unrecognised fall back to 'optional'. This column has been plain text for the
-- whole life of the product and councils edit their catalogue by hand, so
-- 'Required' and ' none ' are exactly the shapes a real database carries — and
-- reading 'Required' as 'optional' would quietly take a mandatory location field
-- off a form, which is the opposite of what the council configured. Only a value
-- that means nothing at all is guessed at.
--
-- Idempotent.
-- =============================================================================

UPDATE property.sr_request_type
   SET location_mode = lower(btrim(location_mode))
 WHERE location_mode IS NOT NULL
   AND location_mode <> lower(btrim(location_mode))
   AND lower(btrim(location_mode)) IN ('required', 'optional', 'none');

UPDATE property.sr_request_type
   SET location_mode = 'optional'
 WHERE location_mode IS NULL
    OR location_mode NOT IN ('required', 'optional', 'none');

ALTER TABLE property.sr_request_type
  DROP CONSTRAINT IF EXISTS sr_request_type_location_mode_ck;
ALTER TABLE property.sr_request_type
  ADD CONSTRAINT sr_request_type_location_mode_ck
  CHECK (location_mode IN ('required', 'optional', 'none'));
