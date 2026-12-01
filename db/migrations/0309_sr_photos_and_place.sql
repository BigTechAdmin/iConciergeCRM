-- =============================================================================
-- 0309_sr_photos_and_place.sql — more than one photograph, and where it was
-- taken.
--
-- =============================================================================
-- WHAT WAS WRONG
-- =============================================================================
-- Two things, and the second is the one residents feel.
--
-- ONE PHOTOGRAPH. `sr_attachment` has always held many rows, and staff have
-- always been able to add several. The RESIDENT path stored exactly one, because
-- the resident app holds a single `photo` and the lodgement endpoint stores a
-- single `image`. A resident wanting to show both the pothole and the street it
-- is in had to lodge the report and then comment on it.
--
-- NO POSITION. A request's coordinates were only ever READ, from the property
-- register, when the resident happened to pick a linked property. Nothing
-- captured where the problem actually was. So a report about a park, a laneway,
-- a drain or a stretch of kerb — which is most of them — carried a line of free
-- text and nothing a map, a crew or a hotspot report could use.
--
-- The resident's phone already knew. It wrote the position into the photograph
-- when they took it, and asking them to type an address afterwards is asking
-- for something they have already given us. That is the whole of the gap.
--
-- =============================================================================
-- THE POSITION IS RECORDED WITH ITS PROVENANCE, NOT JUST ITS VALUE
-- =============================================================================
-- `location_source` is not administrative tidiness. A coordinate is only as good
-- as where it came from, and the four origins are not interchangeable:
--
--   'photo'    read out of the photograph's own GPS tags. Usually the best
--              available, because the person was standing next to the problem.
--              Also the one that can be badly wrong in a specific way: a
--              photograph taken at home last week and uploaded today.
--   'device'   the resident pressed "use my location". Right now, where they
--              are now, which is not always where the problem is.
--   'property' derived from a property in the council's own register. Exact to
--              the parcel and no better, which for a pothole outside number 12
--              is exactly good enough.
--   'staff'    an officer placed it, usually after ringing the reporter. The
--              most authoritative of the four and the only one a person checked.
--
-- A crew sent to a coordinate deserves to know which of those it was, and a
-- hotspot report built from all four without distinguishing them would weight a
-- hundred parcel centroids against one real fix.
--
-- `location_accuracy_m` is carried for the same reason. A phone that never saw a
-- satellite writes a fix with a two-kilometre error, and a report placed from it
-- should be treated as "somewhere in the suburb", not as a pin.
--
-- =============================================================================
-- WHY THE PHOTOGRAPHS CARRY THEIR OWN POSITION TOO
-- =============================================================================
-- Each photograph gets its own coordinates and its own date, rather than only
-- the request getting one. It costs three columns and it answers the question an
-- officer actually asks about a report that looks wrong: were these five
-- pictures taken in the same place, at the same time, today?
--
-- Five photographs taken four hundred metres apart are a resident reporting a
-- street, not a pothole. One photograph dated two years ago is a picture of
-- something that has probably been fixed. Neither is visible if only the request
-- carries a position.
--
-- Idempotent and council-agnostic.
-- =============================================================================

-- --- Where the problem is ----------------------------------------------------
ALTER TABLE property.service_request
  -- numeric(9,6) is roughly a tenth of a metre, which is far finer than any
  -- source here deserves and keeps the column honest about being a coordinate
  -- rather than a float that drifts. Same type as property.venue uses.
  ADD COLUMN IF NOT EXISTS latitude            numeric(9,6),
  ADD COLUMN IF NOT EXISTS longitude           numeric(9,6),
  -- How it got there. See the note above: the value without the provenance is
  -- worth much less than it looks.
  ADD COLUMN IF NOT EXISTS location_source     text,
  -- The source's own estimate of how wrong it might be, in metres.
  ADD COLUMN IF NOT EXISTS location_accuracy_m numeric(8,1);

-- A coordinate is either both halves or neither. One half is a bug upstream and
-- would put a map pin on the equator.
ALTER TABLE property.service_request DROP CONSTRAINT IF EXISTS service_request_coords_chk;
ALTER TABLE property.service_request
  ADD CONSTRAINT service_request_coords_chk
  CHECK ((latitude IS NULL) = (longitude IS NULL));

ALTER TABLE property.service_request DROP CONSTRAINT IF EXISTS service_request_coord_range_chk;
ALTER TABLE property.service_request
  ADD CONSTRAINT service_request_coord_range_chk
  CHECK (latitude IS NULL OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180));

/* The closed list, so a fifth origin has to be added here by somebody who has
   read the note above and decided what it means for a crew and for a hotspot
   report. An open text column would quietly collect 'app', 'mobile' and
   'unknown' and the provenance would stop meaning anything. */
ALTER TABLE property.service_request DROP CONSTRAINT IF EXISTS service_request_loc_source_chk;
ALTER TABLE property.service_request
  ADD CONSTRAINT service_request_loc_source_chk
  CHECK (location_source IS NULL OR location_source IN ('photo','device','property','staff'));

COMMENT ON COLUMN property.service_request.location_source IS
  'Where the coordinates came from: photo (the photograph''s own GPS tags), device (the resident pressed "use my location"), property (derived from the council''s own register), staff (an officer placed it). A coordinate is only as good as its origin, and a hotspot report that treats a parcel centroid as a fix is measuring the register, not the street.';

CREATE INDEX IF NOT EXISTS idx_service_request_coords
  ON property.service_request (latitude, longitude)
  WHERE latitude IS NOT NULL AND deleted_at IS NULL;

-- --- The photographs themselves ----------------------------------------------
ALTER TABLE property.sr_attachment
  -- Display order, so "the close-up and then the wide shot" survives the round
  -- trip rather than coming back in whatever order the index felt like.
  ADD COLUMN IF NOT EXISTS seq         integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS latitude    numeric(9,6),
  ADD COLUMN IF NOT EXISTS longitude   numeric(9,6),
  -- The photograph's own date, from its GPS clock. A picture from two years ago
  -- is a picture of something that has probably already been fixed.
  ADD COLUMN IF NOT EXISTS taken_on    date;

ALTER TABLE property.sr_attachment DROP CONSTRAINT IF EXISTS sr_attachment_coords_chk;
ALTER TABLE property.sr_attachment
  ADD CONSTRAINT sr_attachment_coords_chk
  CHECK ((latitude IS NULL) = (longitude IS NULL));

CREATE INDEX IF NOT EXISTS idx_sr_attachment_request_seq
  ON property.sr_attachment (request_id, seq, created_at);

/* ---------------------------------------------------------------------------
 * THE PHOTOGRAPH LIMIT IS NOT A CONSTRAINT HERE, AND THAT IS DELIBERATE.
 *
 * "At most five photographs on a resident's report" cannot be a CHECK, because a
 * CHECK cannot count the other rows in the table. The honest options are a
 * trigger or the application, and the application is the right one: the limit is
 * a product decision about what a resident is offered, not an invariant of the
 * data. STAFF attach more than five to a single request routinely — an
 * inspection, a before and after, a contractor's photographs — and a trigger
 * enforcing the resident's limit on the whole table would stop them.
 *
 * So the cap lives in one constant in PortalService, applies to the resident
 * path only, and is asserted in db/snapreporttest.js. It is written down here so
 * that nobody reads the absence of a constraint as an oversight.
 * ------------------------------------------------------------------------- */

-- --- Backfill what can be known ----------------------------------------------
/* Requests already linked to a property get that property's coordinates, marked
   as coming from the register rather than from a phone. This is what makes the
   map and the hotspot view useful on day one instead of only for requests
   lodged after this upgrade: a council with ten years of history has ten years
   of requests against properties that are all geocoded already.

   Only genuine Points, and only where the request has no coordinates of its
   own, so a re-run changes nothing. */
UPDATE property.service_request sr
   SET latitude = round((p.geometry->'coordinates'->>1)::numeric, 6),
       longitude = round((p.geometry->'coordinates'->>0)::numeric, 6),
       location_source = 'property'
  FROM property.property p
 WHERE p.id = sr.property_id
   AND sr.latitude IS NULL
   AND p.geometry->>'type' = 'Point'
   AND (p.geometry->'coordinates'->>0) IS NOT NULL
   AND (p.geometry->'coordinates'->>1) IS NOT NULL
   AND ((p.geometry->'coordinates'->>1)::numeric BETWEEN -90 AND 90)
   AND ((p.geometry->'coordinates'->>0)::numeric BETWEEN -180 AND 180);

-- Existing attachments are all first, which is true and keeps the ordering
-- stable for a request that later gains a second photograph.
UPDATE property.sr_attachment SET seq = 1 WHERE seq IS NULL;
