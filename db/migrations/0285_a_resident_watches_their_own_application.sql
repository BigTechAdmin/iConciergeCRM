-- =============================================================================
-- A RESIDENT WATCHES THEIR OWN DEVELOPMENT APPLICATION.
--
-- LGERP does not lodge development applications and will not. In NSW they are
-- lodged on the NSW Planning Portal, which is the state's system, and a council
-- product that offered a second front door would be offering a lodgement the
-- state would never receive. What a council CAN do, and what every council is
-- asked for, is the part after lodgement: where has it got to, what is it
-- waiting on, and what do I owe.
--
-- Two small things are needed for that, and no new table.
--
-- 1. WHERE TO LODGE. The app has to be able to send a resident to the right
--    place, and "the right place" is a URL that belongs to the state rather than
--    to us. It is a per-council setting, not a constant, because the Planning
--    Portal's own addresses have moved before and a council must be able to
--    correct it without waiting for a release. The default is the current
--    public address.
--
-- 2. HOW A RESIDENT IS LINKED TO AN APPLICATION THEY LODGED ELSEWHERE. The
--    portal ingest creates the application from the state's payload and has no
--    customer to attach it to, so a resident who lodged on the Planning Portal
--    would see nothing in their council's app. property.da_party already models
--    everybody connected to an application and already carries customer_id, so
--    the link is a party row rather than a new table. What is added is a record
--    of HOW that party arrived, because a party an officer typed in and a party
--    a resident claimed through the app are different evidence and an officer
--    looking at the file is entitled to know which one they are looking at.
-- =============================================================================

ALTER TABLE property.planning_portal_config
  ADD COLUMN IF NOT EXISTS lodgement_url text;

UPDATE property.planning_portal_config
   SET lodgement_url = 'https://www.planningportal.nsw.gov.au/'
 WHERE id = 1 AND (lodgement_url IS NULL OR btrim(lodgement_url) = '');

-- How a party came to be on the application. 'staff' is every row that existed
-- before this migration, which is true: until now an officer was the only thing
-- that could create one.
ALTER TABLE property.da_party
  ADD COLUMN IF NOT EXISTS added_via text NOT NULL DEFAULT 'staff';

ALTER TABLE property.da_party
  DROP CONSTRAINT IF EXISTS da_party_added_via_chk;
ALTER TABLE property.da_party
  ADD CONSTRAINT da_party_added_via_chk CHECK (added_via IN ('staff', 'resident_app', 'portal'));

-- A resident may claim one application once. Without this, a double tap on a
-- slow connection makes two identical party rows and the officer's file grows a
-- duplicate for every retry.
CREATE UNIQUE INDEX IF NOT EXISTS uq_da_party_resident_claim
  ON property.da_party (application_id, customer_id)
  WHERE added_via = 'resident_app' AND customer_id IS NOT NULL;
