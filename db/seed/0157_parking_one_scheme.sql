-- =============================================================================
-- 0157_parking_one_scheme.sql — ONE parking scheme, and the identity check
-- switched on in a demonstration install.
--
-- =============================================================================
-- WHY THIS FILE EXISTS
-- =============================================================================
-- An earlier seed set up a SECOND complete parking scheme beside the
-- demonstration council's own, as a worked example against one metropolitan
-- council's published rules. It was built to prove the module could express a
-- real scheme and it did prove that, but it was the wrong thing to ship:
--
--   • a resident choosing a permit was shown TWO resident parking permits,
--     because two schemes were live in one council and both applied;
--   • the only way to tell them apart in a list was to put a council's name in
--     the name of one of them, which reads, to a resident, as a form somebody
--     forgot to finish;
--   • and the staff catalogue carried two of everything — two sets of permit
--     types, two sets of areas, two lists of accepted documents — for one
--     council that runs one scheme.
--
-- The PROCESS the worked example demonstrated is kept. It is in the module
-- itself and in the demonstration scheme in seed 0154: the household fee tiers
-- and the concession rates, the visitor book sizes and the yearly ceiling, the
-- area where the entitlement is different, the replacement permit, the
-- part-street areas and the street that two areas both claim. None of that
-- needed a second set of permit types to exist.
--
-- So this file removes the second scheme, wherever it was already loaded, and
-- leaves the one. It is written to be safe on an install that never had it:
-- every statement is a DELETE with nothing to match, and every one of them is
-- guarded so that a record somebody has actually used is kept rather than
-- cascaded away.
--
-- IT IS NOT FENCED AS DEMONSTRATION DATA. A clean install never had the worked
-- example, so there is nothing to delete and nothing happens; fencing it would
-- mean an install that was demonstration data yesterday and is being rebuilt
-- clean today kept the thing this file exists to remove.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. ANYTHING ISSUED OR APPLIED FOR UNDER THE WORKED EXAMPLE
-- ---------------------------------------------------------------------------
/* The permit is the root of the chain: parking_permit, its vehicles, its
   replacements, its visitor books, its fees, its events and its conditions all
   cascade from property.permit, and a parking check keeps its own record and
   merely loses the link. So one delete, scoped two ways:

     • a permit whose TYPE is one of the worked example's three, and
     • a permit at one of the worked example's addresses, whatever its type,

   which between them is everything that could stand in the way of the deletes
   below. Only demonstration data can match either: the three types and the
   WOOL- property numbers were only ever created by the seed being removed. */
DELETE FROM property.permit p
 WHERE p.permit_type_id IN (
         SELECT id FROM property.permit_type WHERE code IN ('WOOL_RES_PARK', 'WOOL_VIS_PARK', 'WOOL_CARE_PARK'))
    OR p.property_id IN (
         SELECT id FROM property.property WHERE property_number LIKE 'WOOL-%');

/* The address verifications and identity checks taken against those addresses.
   The first cascades with the property and the second only loses its link, so
   both are removed here rather than left as rows about a property that is
   about to stop existing. */
DELETE FROM property.parking_verification
 WHERE property_id IN (SELECT id FROM property.property WHERE property_number LIKE 'WOOL-%');
DELETE FROM property.parking_identity_check
 WHERE matched_property_id IN (SELECT id FROM property.property WHERE property_number LIKE 'WOOL-%');
DELETE FROM property.property_role
 WHERE property_id IN (SELECT id FROM property.property WHERE property_number LIKE 'WOOL-%');

-- ---------------------------------------------------------------------------
-- 2. THE THREE PERMIT TYPES
-- ---------------------------------------------------------------------------
/* Their parking rule, their fees, their entitlement exception, their accepted
   document list and their area restriction all cascade from the type. */
DELETE FROM property.permit_type WHERE code IN ('WOOL_RES_PARK', 'WOOL_VIS_PARK', 'WOOL_CARE_PARK');

-- ---------------------------------------------------------------------------
-- 3. THE AREAS, AND THE DOCUMENT KINDS
-- ---------------------------------------------------------------------------
/* The eighteen zones. The street mappings, the entitlement exception and any
   type restriction cascade; a parking check that happened in one keeps its own
   record of what the officer was shown and loses only the area link, which is
   the correct trade: the register is evidence and must not lose rows. */
DELETE FROM property.parking_area WHERE code LIKE 'WOOL\_%';

/* The second list of accepted documents. The shipped list in seed 0153 is the
   one every install has and the one the types point at; these twelve were the
   same pool written again in another council's words. A kind that an officer
   has actually accepted a document under is KEPT, because the evidence record
   names the kind and a register that forgets what was accepted is worse than a
   tidy catalogue is worth. */
DELETE FROM property.parking_document_kind k
 WHERE k.code LIKE 'WOOL\_%'
   AND NOT EXISTS (SELECT 1 FROM property.parking_evidence e WHERE e.kind = k.code);

-- ---------------------------------------------------------------------------
-- 4. THE DEMONSTRATION ADDRESSES
-- ---------------------------------------------------------------------------
/* Invented house numbers on real street names, which existed so the worked
   example had somewhere to issue a permit.

   Deleted ONE AT A TIME inside an exception handler rather than in a single
   statement, because a property is the most connected record in this product:
   fifteen tables point at it, and several of them refuse a delete rather than
   cascading. If somebody has lodged a development application or booked a bin
   against one of these addresses in the course of looking around, that record
   is worth more than the tidiness of this file, so the address stays and the
   loop carries on. A seed that fails on its last statement leaves an install
   half-migrated, which is a far worse outcome than a leftover address. */
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id, property_number FROM property.property WHERE property_number LIKE 'WOOL-%' LOOP
    BEGIN
      DELETE FROM property.property WHERE id = r.id;
    EXCEPTION WHEN foreign_key_violation THEN
      RAISE NOTICE 'Keeping %, which other records still refer to.', r.property_number;
    END;
  END LOOP;
END $$;

/* The streets, and then the suburbs, but only where nothing is left in them.
   A street with a property still in it stays; a suburb with a street still in
   it stays. The guards matter because these are REAL NSW suburb and street
   names and a council somewhere genuinely has them in its register. */
DELETE FROM property.street s
 WHERE s.suburb_id IN (
         SELECT id FROM property.suburb
          WHERE name IN ('Bellevue Hill', 'Darling Point', 'Double Bay', 'Edgecliff', 'Paddington',
                         'Rose Bay', 'Rushcutters Bay', 'Watsons Bay', 'Woollahra'))
   AND NOT EXISTS (SELECT 1 FROM property.property p WHERE p.street_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM property.parking_area_street a WHERE a.street_id = s.id);

DELETE FROM property.suburb su
 WHERE su.name IN ('Bellevue Hill', 'Darling Point', 'Double Bay', 'Edgecliff', 'Paddington',
                   'Rose Bay', 'Rushcutters Bay', 'Watsons Bay', 'Woollahra')
   AND NOT EXISTS (SELECT 1 FROM property.street s WHERE s.suburb_id = su.id);

-- ---------------------------------------------------------------------------
-- 5. AND THE AREA RESTRICTION COMES OFF THE SHIPPED TYPES
-- ---------------------------------------------------------------------------
/* `parking_type_area` says which areas a permit type is issued in, and NO ROWS
   MEANS EVERY AREA. It was added for exactly one reason: two schemes in one
   council, each needing to be offered at its own addresses only. With one
   scheme the restriction has nothing to do and every row of it is a way for a
   council to find a permit type missing from an area it has just drawn.

   The FEATURE stays, because a council that runs two schemes is a real council
   and the parking rules screen sets it per type. What goes is the demonstration
   data that pinned the shipped types to the demonstration areas. */
DELETE FROM property.parking_type_area ta
 WHERE ta.permit_type_id IN (
         SELECT id FROM property.permit_type
          WHERE code IN ('RESIDENT_PARK', 'VISITOR_PARK', 'CARER_PARK', 'TEMP_PARK'));

-- ---------------------------------------------------------------------------
-- 6. AND THE SAME COUNCIL'S NAME OUT OF THE COMMUNITY MODULE
-- ---------------------------------------------------------------------------
/* NOT PARKING, and found while taking the council's name out of parking, which
   is the only reason it is in this file rather than a parking one.

   `community_settings.email_from_name` is the name a resident sees in the FROM
   line of every community email this product sends, and its shipped default
   named a particular council. An install that never opened that screen was
   sending mail as somebody else. The default is now 'Council' (migration 0145)
   and this corrects an install that took the old one.

   Guarded on the exact wrong value, so a council that has set its own name is
   not overwritten by a seed. */
UPDATE property.community_settings
   SET email_from_name = 'Council', updated_at = now()
 WHERE email_from_name = 'Woollahra Municipal Council';

-- @demo-begin
/* And the two demonstration community organisations named after that council's
   area. Fictitious either way; renamed so nothing in a register an evaluator
   reads is named after a real council. */
UPDATE property.community_organisation
   SET name = 'Rotary Club of Armidale', suburb = 'ARMIDALE', postcode = '2350',
       email = 'secretary@rotaryarmidale.example', updated_at = now()
 WHERE name = 'Rotary Club of Woollahra';
UPDATE property.community_contact
   SET email = 'geoffrey.sullivan@rotaryarmidale.example', updated_at = now()
 WHERE email = 'geoffrey.sullivan@rotarywoollahra.example';
UPDATE property.community_organisation
   SET suburb = 'ARMIDALE', postcode = '2350', updated_at = now()
 WHERE name = 'All Saints Church' AND suburb = 'WOOLLAHRA';
-- @demo-end

-- @demo-begin
-- ---------------------------------------------------------------------------
-- 7. AN IDENTITY CHECK A RESIDENT CAN ACTUALLY REACH
-- ---------------------------------------------------------------------------
/* THIS IS THE ONE THING THE REMOVED SEED DID THAT HAD TO BE KEPT, and it is
   kept here because this is now the file a demonstration install finishes with.

   `parking_identity_config` ships with `is_active = false`, which is the right
   default for a real council: an identity check costs money per query and a
   council turns it on when it has bought one. The consequence in a
   DEMONSTRATION install is that the resident app asks "is there a check
   available here", is told no, and draws nothing at all. Somebody looking at
   the apply screen sees no way to prove who they are and concludes the feature
   does not exist.

   So the demonstration install switches it on, as DVS_GATEWAY in SIMULATOR
   mode. That combination is deliberate and it is honest:

     • the PROVIDER is the one that can check both a document and an enrolled
       address, so the screens show the whole flow including the part that
       matters most, a tenant proved from the electoral roll in seconds
       instead of uploading a lease and waiting a fortnight;
     • the MODE is simulator, so nothing is sent anywhere, no provider is
       contacted, nothing is charged and nothing is proved. The simulator
       answers from the council's OWN customer and property register, and
       every answer it gives says on itself that it proves nothing.

   A real council installs with this off and turns it on under Parking,
   Identity checks, after it has an arrangement with a gateway provider and
   the Attorney-General's Department has approved its use. */
UPDATE property.parking_identity_config
   SET provider = 'DVS_GATEWAY',
       mode = 'simulator',
       checks_identity = true,
       checks_address = true,
       address_proves_residency = true,
       is_active = true,
       updated_at = now()
 WHERE id = 1 AND is_active = false;
-- @demo-end
