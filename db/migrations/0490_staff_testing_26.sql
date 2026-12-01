-- =============================================================================
-- 0490: Staff testing, 16 November (build 26).
--
-- THE NOTICEBOARD NEVER SHOWS THE NOTES FOR THE CREW. An iWasteless listing's
-- description was taken from the booking's notes first, so "Please park in the
-- laneway" (written for the collection crew) appeared to every resident signed
-- in to the app. From build 26 the listing describes the items being given away
-- and nothing else. This corrects the listings already published: where a
-- listing's description is word for word the booking's notes, it is replaced by
-- the items on the booking, or "Household items" when there are none.
--
-- Data only, idempotent (a second run finds nothing to change), touches no
-- listing whose description differs from the notes.
-- =============================================================================
UPDATE property.waste_noticeboard nb
   SET description = COALESCE(
         (SELECT string_agg(i.quantity || '× ' || i.description, ', ' ORDER BY i.description)
            FROM property.waste_booking_item i WHERE i.booking_id = nb.booking_id),
         'Household items')
  FROM property.waste_booking b
 WHERE b.id = nb.booking_id
   AND b.description IS NOT NULL AND btrim(b.description) <> ''
   AND nb.description = b.description;
