-- =============================================================================
-- 0492  UTILITIES, REGISTRY & ENTERPRISES: ONE-OFF APPLICATIONS (build 29,
-- 20 November 2026).
--
-- The council's forms include one-off applications and notices that are not a
-- licence, an account, a booking or a membership: a change to a telephone
-- service, a notice of moving out, relocating solar panels, a contractor's
-- certificate that work is ready to test, a fuel return. They are the new
-- 'request' kind: decided, actioned and marked done, with no term and no
-- billing run. Nothing is deleted or changed for the kinds already there.
-- =============================================================================
ALTER TABLE property.csvc_type DROP CONSTRAINT IF EXISTS csvc_type_kind_chk;
ALTER TABLE property.csvc_type ADD CONSTRAINT csvc_type_kind_chk CHECK (kind IN ('licence','account','booking','membership','request'));
