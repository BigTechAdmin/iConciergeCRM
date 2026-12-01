-- 0296_reset_resident_two_factor.sql
-- Idempotent.
--
-- =============================================================================
-- THE WAY BACK IN, WHICH A SECOND FACTOR IS NOT SAFE TO HAVE WITHOUT
--
-- 0295 gave a resident a second factor they can turn on themselves. This adds
-- the only thing that makes that safe to offer: somebody who can turn it off
-- again when the phone is gone and the recovery codes are gone with it.
--
-- Without it the feature is a trapdoor. A resident enrols, loses the phone,
-- cannot produce a code, cannot produce a recovery code, and there is no door
-- left: the account holds their rates, their requests and their property
-- claims, and nobody in the council can reach it either. A council would be
-- right to refuse to switch a feature on that can do that.
--
-- It is a CUSTOMER-record action rather than a self-service one on purpose. The
-- officer doing it is looking at the person in front of them, or on the phone,
-- against the record the council already holds, which is the identity check
-- that the resident app itself cannot perform. The endpoint behind it sits
-- under `customers.edit`, writes a `portal_account_event` so the reset is on
-- the record, and raises a communication so the resident is TOLD it happened:
-- switching off somebody else's protection must never be quiet.
--
-- Appended rather than written as a replacement list. The last migration to
-- touch this menu (0147) replaced the whole array, and the live array has since
-- drifted from it in both directions — `book_appointment` is there and is not
-- in 0147, `merge` is in 0147 and is not there. A replacement would silently
-- undo whichever drift was correct. Appending only what is missing cannot.
-- =============================================================================
UPDATE meta.grid_view
   SET row_actions = row_actions || '[
         {"code":"reset_portal_mfa", "label":"Reset Two-Factor Sign-in", "icon":"key"}
       ]'::jsonb
 WHERE code='ALL_CUSTOMERS'
   AND NOT (row_actions @> '[{"code":"reset_portal_mfa"}]'::jsonb);
