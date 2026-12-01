-- =============================================================================
-- 0284_the_resident_finishes_it_themselves.sql
--
-- Two changes, both about a resident completing something in the app instead of
-- ringing the council.
--
-- 1. A PERMIT NOW KEEPS A HISTORY. A resident may edit their own permit
--    application while the fee is unpaid and the council has not yet decided it,
--    and an application somebody can change after an officer has read it is only
--    safe if the file says what changed. Permits were the one register in this
--    product with no event trail at all: venue bookings have had
--    property.venue_booking_event since migration 0149, and this is the same
--    table for the same reason, deliberately down to the column names so the two
--    timelines can be read by one pair of eyes.
--
-- 2. VENUE APPROVAL BECOMES A COUNCIL SETTING WITH A PER-VENUE OVERRIDE, which
--    is the pattern tentative holds already use (migration 0120): a council-wide
--    default, and a nullable column on the venue meaning "inherit it".
--
--    The council-wide default ships as FALSE: a resident books a hall and pays
--    for it in one sitting, with no staff member in the middle. That is the
--    process this product is built around.
--
--    Why every venue currently reading `true` is set to NULL rather than kept.
--    property.venue.requires_approval has been NOT NULL DEFAULT true since
--    migration 0113, and the resident booking path has never consulted it: it
--    approved every non-tentative resident booking on creation regardless, so
--    the only thing the column has ever changed is confirming a tentative hold.
--    A row reading `true` therefore records the column's default and not a
--    decision anybody made, and carrying it forward as an override would hand
--    every existing venue a behaviour nobody chose, on the very release that
--    starts honouring the flag. Rows reading `false` are kept: false was never
--    the default, so it is somebody's explicit answer, and it agrees with the
--    new council default anyway.
--
--    A council that genuinely wants a venue held for approval ticks it on that
--    venue, or sets the council-wide default, and from this release both
--    actually work.
-- =============================================================================

-- ---- 1. The permit's own history -------------------------------------------
CREATE TABLE IF NOT EXISTS property.permit_event (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permit_id     uuid NOT NULL REFERENCES property.permit(id) ON DELETE CASCADE,
  event_type    text NOT NULL,
  detail        text,
  -- NULL when the actor is the applicant rather than an officer: a resident has
  -- no row in platform.app_user, and `actor_name` carries who it was.
  actor_user_id uuid,
  actor_name    text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_permit_event_permit
  ON property.permit_event (permit_id, created_at DESC);

-- ---- 2. Venue approval: the council default ---------------------------------
ALTER TABLE property.venue_settings
  ADD COLUMN IF NOT EXISTS bookings_require_approval boolean NOT NULL DEFAULT false;

-- ---- 2b. Venue approval: the per-venue override (NULL = inherit) ------------
-- Guarded so re-running the migration on a council that has already taken it
-- cannot undo overrides they have set since. The UPDATE runs only while the
-- column is still NOT NULL, which is true exactly once.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema='property' AND table_name='venue'
       AND column_name='requires_approval' AND is_nullable='NO'
  ) THEN
    ALTER TABLE property.venue ALTER COLUMN requires_approval DROP DEFAULT;
    ALTER TABLE property.venue ALTER COLUMN requires_approval DROP NOT NULL;
    UPDATE property.venue SET requires_approval = NULL WHERE requires_approval = true;
  END IF;
END $$;

COMMENT ON COLUMN property.venue.requires_approval IS
  'Per-venue override: true = this venue must be approved by staff before the hirer can pay, false = the hirer books and pays straight away, NULL = inherit property.venue_settings.bookings_require_approval.';
COMMENT ON COLUMN property.venue_settings.bookings_require_approval IS
  'The council-wide process. false (shipped) = a resident books and pays in one sitting. true = every booking waits for staff approval before the fee can be paid. A venue may override it.';
