-- =============================================================================
-- 0153_parking_reference.sql — the parking permit CATALOGUE and the documents a
-- council accepts as proof. Reference data: every install gets all of it.
--
-- =============================================================================
-- WHAT IS REFERENCE AND WHAT IS NOT
-- =============================================================================
-- Reference here means "the shape of the scheme", and it is safe to ship because
-- none of it issues anything:
--
--   • the PERMIT TYPES a council might run (resident, visitor, carer), with
--     their parking rules set to the commonest NSW answers;
--   • the DOCUMENT KINDS a council accepts as proof of an address, which is a
--     list every council draws from the same pool;
--   • the FEE TIERS, with the shape (first permit, second permit, concession)
--     and NO AMOUNTS, because a council's fees are adopted in its own fee
--     schedule and an amount shipped here would be a number nobody adopted.
--
-- What is NOT here, and is in the demonstration seed beside this instead:
--
--   • the AREAS and the STREETS in them. A parking area is drawn around one
--     council's parking problem and shipping somebody else's would be
--     meaningless at best.
--   • anything that makes a permit issuable. With no areas, a council installs
--     this and nothing can be applied for until it draws its own.
--
-- =============================================================================
-- THE FEES ARE DELIBERATELY ZERO, AND THE SCREEN SAYS SO
-- =============================================================================
-- A metropolitan NSW council commonly charges something like $81 for a
-- household's first resident permit and $219 for its second, with concession
-- rates well under both. Those are one council's adopted fees for one year and
-- they are not any other council's. So what ships is the four TIERS at zero,
-- which is the structure a council needs and a price nobody can accidentally
-- charge: a $0 permit is obviously unconfigured, while an $81 permit a council
-- never adopted would be collected.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. THE PERMIT TYPES
-- ---------------------------------------------------------------------------
/* RESIDENT_PARK and TEMP_PARK already exist in the permit catalogue (seed 0100
 * onwards). Two more are added here, because every council running a resident
 * scheme runs a visitor scheme beside it and most run some form of carer
 * permit, and a council that had to invent them would invent them differently
 * each time.
 *
 * `term_months` is left to the PARKING configuration rather than set here: the
 * generic permit type's term and the parking type's months_valid would be two
 * numbers for one fact, and the parking one is the one the issue path reads. */
INSERT INTO property.permit_type (code, name, category, description, default_fee, term_months,
                                  requires_property, asks_location, is_active, sort_order)
SELECT v.code, v.name, v.category, v.description, 0, v.term, true, false, true, v.sort
  FROM (VALUES
    ('VISITOR_PARK', 'Resident visitor parking permit', 'Parking',
     'A book of single-day passes a resident activates for a visitor, a tradesperson or a carer. Each pass covers one day in the resident''s own parking area. There is nothing to display: a parking officer checks the registration number.',
     12, 20),
    ('CARER_PARK', 'Health carer parking permit', 'Parking',
     'For a resident who receives health care at home, covering the vehicles of the registered professionals or approved providers who attend them. Usable only while care is being provided.',
     12, 21)
  ) AS v(code, name, category, description, term, sort)
 WHERE NOT EXISTS (SELECT 1 FROM property.permit_type t WHERE t.code = v.code);

-- ---------------------------------------------------------------------------
-- 2. THE PARKING CONFIGURATION OF EACH
-- ---------------------------------------------------------------------------
/* The commonest NSW answers, chosen so a council that changes nothing has a
 * working and defensible scheme, and every one of them is a row it can edit.
 *
 * max_per_household is 2 for a resident permit, which is the number most NSW
 * councils land on and price for. It is SET rather than left
 * null, because null means unlimited and a parking scheme with no household cap
 * is not a scheme.
 *
 * offstreet_rule is 'disclose' rather than 'refuse'. Refusing on any off-street
 * space is a real policy and councils do apply it in named streets, but as a
 * default it would refuse most of the state: a garage somebody cannot fit a
 * modern car into is still a space. So the council is told the answer and
 * decides, and a council that wants the strict rule sets it per area.
 *
 * accept_rates_record is true for resident and visitor permits, which is the
 * whole point of running this inside the property register, and FALSE for a
 * carer permit: there the real evidence is the health provider's letter, and
 * the rates record does not speak to it. */
INSERT INTO property.parking_type
  (permit_type_id, kind, needs_vehicle, max_vehicles, passes_per_book, months_valid,
   max_per_household, offstreet_rule, min_lease_months, allow_company_vehicle,
   max_tonnes, exclude_trailers, accept_rates_record, documents_required,
   require_posted_code, eligibility_text)
SELECT t.id, v.kind, v.needs_vehicle, v.max_vehicles, v.passes, v.months,
       v.max_household, v.offstreet, v.lease, v.company,
       v.tonnes, v.trailers, v.rates, v.docs, false, v.eligibility
  FROM (VALUES
    ('RESIDENT_PARK', 'resident', true, 1, NULL::integer, 12, 2, 'disclose', 6, true,
     3.0, true, true, 1,
     'A permit is issued to a person who lives at the property, for one vehicle, and is valid only in the parking area shown on it and where the signs say so. A tenant''s lease has to have at least six months left to run. It is not valid on a caravan, a box trailer, a boat trailer or a vehicle over 3 tonnes. If a parking space at the property becomes available to you, or you stop living there, the permit must not be used.'),
    ('VISITOR_PARK', 'visitor', false, 1, 25, 12, 25, 'disclose', 6, true,
     3.0, true, true, 1,
     'A book of single-day passes for the resident''s own visitors, guests, tradespeople or carers. Each pass covers one day, and you activate it in the app for the day and the vehicle. There is nothing to print and nothing to display: a parking officer checks the registration number. Passes are counted per financial year.'),
    ('CARER_PARK', 'carer', true, 3, NULL::integer, 12, 1, 'ignore', NULL::integer, true,
     3.0, true, false, 1,
     'For a resident who receives health care at home. The permit covers up to three nominated vehicles belonging to the registered professionals or approved providers who attend, and may be used only while care is being provided. A current letter on the provider''s own letterhead naming the resident, each professional and each vehicle is required.'),
    ('TEMP_PARK', 'other', true, 1, NULL::integer, 1, NULL::integer, 'ignore', NULL::integer, true,
     NULL::numeric, false, true, 1,
     'A short-term permit for a contractor or a temporary need, issued for one month unless the council says otherwise.')
  ) AS v(code, kind, needs_vehicle, max_vehicles, passes, months, max_household, offstreet, lease,
         company, tonnes, trailers, rates, docs, eligibility)
  JOIN property.permit_type t ON t.code = v.code
ON CONFLICT (permit_type_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3. THE FEE TIERS, with the shape and no amounts
-- ---------------------------------------------------------------------------
/* Four rows for a resident permit, because the price of a parking permit depends
 * on which of the household's it is and on the concession, and a permit type can
 * only carry one number. The LABELS are the useful part of this seed: they are
 * what the resident is shown on the application, and "Second resident parking
 * permit for this household" beside an unexpected number is an explanation while
 * "Permit fee" is a complaint.
 *
 * The amounts are 0 and are meant to be. A council sets them in Parking under
 * the permit type, or points each tier at a fee in its own adopted fee schedule,
 * which is the better answer because the fee register is where a council's
 * revenue account and its annual adoption already live. */
INSERT INTO property.parking_fee (permit_type_id, from_seq, concession, amount, label)
SELECT t.id, v.seq, v.conc, 0, v.label
  FROM (VALUES
    ('RESIDENT_PARK', 1, false, 'First resident parking permit for this household'),
    ('RESIDENT_PARK', 2, false, 'Second and later resident parking permit for this household'),
    ('RESIDENT_PARK', 1, true,  'First resident parking permit for this household, concession'),
    ('RESIDENT_PARK', 2, true,  'Second and later resident parking permit for this household, concession'),
    ('VISITOR_PARK',  1, false, 'Book of visitor parking day passes'),
    ('VISITOR_PARK',  1, true,  'Book of visitor parking day passes, concession'),
    ('CARER_PARK',    1, false, 'Health carer parking permit'),
    ('CARER_PARK',    1, true,  'Health carer parking permit, concession')
  ) AS v(code, seq, conc, label)
  JOIN property.permit_type t ON t.code = v.code
ON CONFLICT (permit_type_id, from_seq, concession) WHERE book_passes IS NULL AND purpose = 'permit' DO NOTHING;

-- ---------------------------------------------------------------------------
-- 4. WHAT PROVES AN ADDRESS
-- ---------------------------------------------------------------------------
/* =============================================================================
 * THE LIST EVERY NSW COUNCIL DRAWS FROM, with what each one is actually capable
 * of proving, which is not the same as what a council asks for.
 *
 * `proves` is the column that makes the rules expressible. A lease proves a
 * TENANCY and its end date is what a minimum-lease rule reads; a driver's
 * licence proves an ADDRESS and says nothing about tenure; a registration
 * certificate proves a VEHICLE. A council requiring "one proof of address" and
 * being handed a lease has been handed something stronger and something
 * different, and only a typed list can tell.
 *
 * `max_age_months` is where a council's "current" becomes enforceable. Three
 * months on a utility bill and a bank statement is the common answer and it is
 * set; a driver's licence and a registration certificate have their own expiry
 * and no age rule, so theirs is null rather than a guess.
 *
 * ---- THE RATES NOTICE IS IN THE LIST AND MOSTLY WILL NOT BE USED ----------
 * It is here because councils accept it and a council switching this module on
 * will look for it. In practice an owner-occupier never reaches a document at
 * all, because the rates RECORD answers before anything is uploaded, which is
 * exactly what a council's own published page describes doing by hand: we will
 * verify your rates information, so there is no need to attach it.
 * ========================================================================= */
INSERT INTO property.parking_document_kind
  (code, name, proves, max_age_months, must_name_applicant, guidance, seq)
SELECT v.code, v.name, v.proves, v.max_age, v.must_name, v.guidance, v.seq
  FROM (VALUES
    ('LICENCE', 'Driver licence', 'address', NULL::integer, true,
     'The address on the licence has to be the property the permit is for. A licence showing an old address proves the old address.', 10),
    ('RATES_NOTICE', 'Council rates notice', 'address', 15, true,
     'Only needed where the council''s own rates record does not already name the applicant. Where it does, no document is asked for.', 20),
    ('LEASE', 'Residential tenancy agreement', 'tenancy', NULL::integer, true,
     'The whole agreement, showing the address, the applicant''s name and the dates. A council with a minimum lease rule reads the end date, so an agreement with no end date needs a letter from the agent instead.', 30),
    ('AGENT_LETTER', 'Letter from the landlord or managing agent', 'tenancy', 3, true,
     'For a periodic or rolling tenancy, where the agreement has no end date. On the agent''s own letterhead, naming the applicant and the address.', 40),
    ('UTILITY', 'Electricity, gas or water account', 'address', 3, true,
     'Recent, in the applicant''s name, at the property. The account itself rather than a payment receipt.', 50),
    ('PHONE_ACCOUNT', 'Telephone or internet account', 'address', 3, true,
     'Recent, in the applicant''s name, at the property. A mobile account showing a billing address counts.', 60),
    ('BANK_STATEMENT', 'Bank statement', 'address', 3, true,
     'Recent, showing the applicant''s name and the property address. The transactions are not needed and can be blacked out.', 70),
    ('HOME_INSURANCE', 'Home and contents insurance', 'address', 15, true,
     'The current certificate of insurance for the property, in the applicant''s name.', 80),
    ('OWNER_LETTER', 'Letter from the property owner', 'address', 3, false,
     'Where the applicant lives at a property they do not own and are not the tenant on the lease: a current letter from the owner stating that the applicant permanently resides there.', 90),
    ('VEHICLE_REGO', 'Vehicle registration certificate', 'vehicle', NULL::integer, true,
     'The current certificate for the vehicle the permit is for. Some councils also accept the garaging address on it as proof of address; others do not, which is why this one proves a vehicle here and a council adds it to the accepted list for a type if it wants it to do more.', 100),
    ('COMPANY_LETTER', 'Letter authorising use of a company vehicle', 'company', 3, true,
     'On the company''s own letterhead, naming the applicant and the vehicle, and authorising the applicant to use it. Needed where the vehicle is registered to a company rather than a person.', 110),
    ('CONCESSION_CARD', 'Pensioner concession card', 'concession', NULL::integer, true,
     'A current Commonwealth pensioner concession card, where the council offers a concession fee.', 120),
    ('CARER_LETTER', 'Letter from the health care provider', 'care', 3, false,
     'On the provider''s own letterhead, naming the resident, each professional or provider who attends, and each vehicle''s registration number, make, model and year. A carer permit cannot be assessed without it.', 130)
  ) AS v(code, name, proves, max_age, must_name, guidance, seq)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 5. WHICH KINDS EACH TYPE ACCEPTS
-- ---------------------------------------------------------------------------
/* Only where a type is NARROWER than "any active kind", because no rows for a
 * type means any, and a council that does not care should not have to maintain
 * a join table to start issuing permits.
 *
 * Two types are narrower, and in both cases for a reason worth stating:
 *
 *   CARER_PARK requires the provider's letter. It is not one of several things
 *   the council will accept; the permit cannot be assessed without it, and
 *   `is_required` is how the application screen knows to insist.
 *
 *   RESIDENT_PARK deliberately does NOT list the vehicle registration
 *   certificate as proof of an address. Published schemes commonly accept a
 *   registration for a visitor permit and not for a resident one, which looks
 *   inconsistent until
 *   you notice why: a registration certificate proves where a car is garaged,
 *   and a resident permit is about where a PERSON lives. The council can add it
 *   if it disagrees; what ships is the narrower reading. */
INSERT INTO property.parking_type_document (permit_type_id, document_kind_id, is_required)
SELECT t.id, k.id, v.required
  FROM (VALUES
    ('CARER_PARK', 'CARER_LETTER', true),
    ('CARER_PARK', 'LICENCE', false),
    ('CARER_PARK', 'RATES_NOTICE', false),
    ('CARER_PARK', 'LEASE', false),
    ('CARER_PARK', 'UTILITY', false),
    ('CARER_PARK', 'CONCESSION_CARD', false),
    ('RESIDENT_PARK', 'LICENCE', false),
    ('RESIDENT_PARK', 'LEASE', false),
    ('RESIDENT_PARK', 'AGENT_LETTER', false),
    ('RESIDENT_PARK', 'UTILITY', false),
    ('RESIDENT_PARK', 'PHONE_ACCOUNT', false),
    ('RESIDENT_PARK', 'BANK_STATEMENT', false),
    ('RESIDENT_PARK', 'HOME_INSURANCE', false),
    ('RESIDENT_PARK', 'OWNER_LETTER', false),
    ('RESIDENT_PARK', 'COMPANY_LETTER', false),
    ('RESIDENT_PARK', 'CONCESSION_CARD', false)
  ) AS v(type_code, kind_code, required)
  JOIN property.permit_type t ON t.code = v.type_code
  JOIN property.parking_document_kind k ON k.code = v.kind_code
ON CONFLICT (permit_type_id, document_kind_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 6. THE RANGER'S ROLE
-- ---------------------------------------------------------------------------
/* =============================================================================
 * A ROLE THAT EXISTS IN ORDER TO HOLD ONE PERMISSION.
 *
 * A parking officer needs exactly one thing from this product: type a plate, be
 * told whether it is covered here. Without a role for it the only way to give
 * them that is permits.view, which hands them every permit application in the
 * council — including the carer permits, which carry a letter from a health
 * provider naming a resident's own care arrangements.
 *
 * So the role holds parking.enforce and nothing else, and the lookup itself
 * returns no name, no address and no household. See
 * apps/api/src/parking/parking.controller.ts.
 *
 * Added only if it does not exist, and the permission is appended to it rather
 * than replacing what somebody may have granted since.
 * ========================================================================= */
INSERT INTO platform.app_role (code, name, description, permissions)
SELECT 'parking_officer', 'Parking officer (enforcement)',
       'Checks a registration number against a parking permit, and nothing else. Deliberately holds no access to the permit register, to applications, or to residents'' uploaded documents: the plate check answers the enforcement question and returns no name, address or household.',
       ARRAY['parking.enforce']
 WHERE NOT EXISTS (SELECT 1 FROM platform.app_role r WHERE r.code = 'parking_officer');

/* And the officers who DO administer the scheme get the check as well, because
   somebody at the counter fielding "am I covered" calls needs the same answer
   the officer in the street is reading. Appended, never replacing. */
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'parking.enforce')
 WHERE code IN ('permits_officer', 'customer_service', 'ranger')
   AND NOT ('parking.enforce' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));
