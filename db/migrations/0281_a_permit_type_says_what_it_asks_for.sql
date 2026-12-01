/* ---------------------------------------------------------------------------
 * A PERMIT TYPE NOW SAYS WHAT IT ASKS FOR. THE APPLICATION FORM STOPS GUESSING.
 *
 * WHAT WAS WRONG. Every permit application, in the resident app and at the front
 * counter, asked the same two questions in the same words, and those words were
 * written into the screen rather than into the permit type:
 *
 *     "Location / description of works"
 *     "Where the permit applies (if not a property above)"
 *     "Briefly describe what you are applying for"
 *
 * A council runs companion animal registrations, footpath dining, skip bin
 * placement, busking, roadside trading and works zones through this one form. A
 * resident registering a dog was asked for a "description of works". That is not
 * a wording nicety: it is the product telling a resident it does not know what
 * they are doing, on the screen where they are being asked to pay a fee, and it
 * is the sort of thing an officer reads once and stops trusting the system over.
 *
 * WHY SIX COLUMNS AND NOT ONE LABEL. A single "what do we call the location box"
 * column would rename one control and leave the rest of the nonsense standing.
 * The form asks three separable things, and a permit type has a different answer
 * to each of them:
 *
 *   1. IS THERE A PLACE TO ASK ABOUT AT ALL? A companion animal registration is
 *      about an animal kept at the applicant's address; a mobility parking
 *      permit is about a person and no place whatsoever. Both were being asked
 *      "where the permit applies", and there was no answer either of them could
 *      truthfully give. So asks_location, and where it is false the free text
 *      location question is not drawn, in the app OR on the staff lodgement
 *      form. requires_property already decides whether one of the applicant's
 *      own properties must be attached, and it keeps that job: the two are
 *      different questions and a type can want neither, either or both.
 *
 *   2. WHAT IS THE PLACE QUESTION CALLED, AND WHAT DOES IT SAY UNDERNEATH?
 *      "Where the skip bin will stand" and "Which road is being closed" are the
 *      same column and not remotely the same question. The hint carries the
 *      example that actually gets a usable answer ("whether it goes on the road,
 *      the footpath or the nature strip"), which is the part an officer would
 *      otherwise ring the applicant about. So location_label and location_hint.
 *
 *   3. WHAT IS THE FREE TEXT QUESTION CALLED? "Briefly describe what you are
 *      applying for" is weak even where it is not wrong, and it is the question
 *      that decides whether an application can be assessed without a phone call.
 *      So description_label and description_hint.
 *
 *   And the block of the council's own configured fields is headed
 *   "Application details" on every type in the catalogue, which says nothing.
 *   details_heading lets it read "About your animal" or "About the works zone".
 *
 * THE DESCRIPTION BOX IS ALWAYS ASKED, and there is deliberately no
 * asks_description to match asks_location. It is the one place an applicant can
 * tell the council the thing the form did not think to ask. A type can rename it
 * to something nearly optional ("Anything the council should know"), and that is
 * as close to removing it as this product should get.
 *
 * NULL MEANS "NOT DECIDED", NOT "BLANK". Every wording column is nullable, and
 * the API resolves NULL against a per category fallback (see PermitsService,
 * WORDING_BY_CATEGORY) rather than storing that fallback here. That is what
 * keeps a permit type a council invents next year from being born with the very
 * "description of works" wording this migration exists to delete: an animals
 * type created tomorrow asks an animal question without anybody typing anything.
 * asks_location is nullable for the same reason and is NOT a plain boolean
 * default: false would change the shipped behaviour of every council's own types
 * on the morning of the upgrade, and true would be a decision this migration has
 * no business making on their behalf.
 *
 * THE BACKFILL, AND WHY IT IS HERE. A seed already recorded as applied is never
 * re read, so seed 0045's catalogue cannot be amended to carry this. The
 * defaults for the 54 shipped permit types are therefore applied here, where an
 * upgrading council reaches them. They are written as a FUNCTION rather than a
 * one off UPDATE because a fresh install runs every migration BEFORE the first
 * seed, so at this point in a new database property.permit_type is empty and
 * this backfill touches nothing at all: seed 0128 calls the same function again
 * once the catalogue exists. One definition, two call sites, no chance of the
 * fresh install and the upgrade disagreeing about what a skip bin permit asks.
 *
 * EVERY COLUMN IS FILLED ONLY WHERE IT IS NULL. A council that has already
 * reworded its skip bin permit keeps its wording, on this migration and on any
 * later re run of the function.
 *
 * -------------------------- permit_type_field.show_public ------------------
 *
 * The sibling module got this right and permits did not. property.sr_type_field
 * carries show_public, "asked in the resident/mobile app too", and the portal
 * filters on it. property.permit_type_field had no such column, so EVERY field a
 * council defined on a permit type was asked of residents, including the ones
 * written for the assessing officer or the inspector. A council that wanted to
 * record a risk rating against a permit had nowhere to put it except a question
 * on the resident's application form.
 *
 * DEFAULT true, so nothing changes for a single existing row. The portal returns
 * a field when show_public OR required, exactly as PortalService.typeFieldsFor
 * does for service requests and for venue hire, and for the reason recorded
 * there: the lodgement endpoint enforces every required field on the type
 * whatever this flag says, so a required field hidden from the form would
 * produce a permit type no resident could ever apply for.
 * ------------------------------------------------------------------------- */

-- ---- 1. The wording a permit type asks in ----------------------------------
ALTER TABLE property.permit_type
  ADD COLUMN IF NOT EXISTS asks_location     boolean,   -- NULL = not decided, resolved by category
  ADD COLUMN IF NOT EXISTS location_label    text,
  ADD COLUMN IF NOT EXISTS location_hint     text,
  ADD COLUMN IF NOT EXISTS description_label text,
  ADD COLUMN IF NOT EXISTS description_hint  text,
  ADD COLUMN IF NOT EXISTS details_heading   text;

COMMENT ON COLUMN property.permit_type.asks_location IS
  'Does this type ask for a place in free text at all? NULL = not decided, and PermitsService resolves it from the category (animals never asks; otherwise it asks unless a property is required). A companion animal registration and a mobility parking permit are false. Separate from requires_property, which decides whether one of the applicant''s own properties must be attached. Migration 0281.';
COMMENT ON COLUMN property.permit_type.location_label IS
  'What this type calls the free text place question ("Where the skip bin will stand"). NULL = use the category fallback. Migration 0281.';
COMMENT ON COLUMN property.permit_type.location_hint IS
  'The example under the place question, the part that saves the phone call ("Street address, and whether it goes on the road, the footpath or the nature strip"). Migration 0281.';
COMMENT ON COLUMN property.permit_type.description_label IS
  'What this type calls the free text description question ("What work is being done", "Anything the council should know about your animal"). Migration 0281.';
COMMENT ON COLUMN property.permit_type.description_hint IS
  'The example under the description question. Migration 0281.';
COMMENT ON COLUMN property.permit_type.details_heading IS
  'The heading over the council''s own configured fields on the application form, in this type''s own words ("About your animal") instead of "Application details". Migration 0281.';

-- ---- 2. A field a council keeps to itself ----------------------------------
ALTER TABLE property.permit_type_field
  ADD COLUMN IF NOT EXISTS show_public boolean NOT NULL DEFAULT true;  -- asked in the resident/mobile app too

COMMENT ON COLUMN property.permit_type_field.show_public IS
  'Asked in the resident/mobile app too. Cleared for a field meant for the assessing officer or the inspector. The portal returns a field when show_public OR required, the same rule as property.sr_type_field, because the lodgement endpoint enforces required fields whatever this says. Migration 0281.';

-- ---- 3. The wording the shipped catalogue asks in ---------------------------
/**
 * Fill in the default wording for the permit types this product ships, where a
 * council has not written its own.
 *
 * Called twice by design (see the header): here, for a council upgrading, whose
 * catalogue already exists; and by seed 0128, for a fresh install, whose
 * catalogue is created by seed 0045 long after every migration has run.
 *
 * Idempotent and non destructive in both directions. Each column is written only
 * where it is NULL, so a re run never touches a council's own words, and a type
 * that is not in this list (anything a council added itself) is not touched at
 * all: PermitsService resolves those from the category, which is a better answer
 * than a guess frozen into a migration.
 *
 * The wording is the question a NSW council officer would actually ask across
 * the counter. Where asks_location is false there is deliberately no location
 * label to go with it: the question is not asked, so there is nothing to call it.
 *
 * Returns the number of permit types it touched, so the seed can say what it did.
 */
CREATE OR REPLACE FUNCTION property.permit_type_default_wording()
RETURNS integer LANGUAGE plpgsql AS $fn$
DECLARE
  touched integer;
BEGIN
  WITH w(code, asks_location, location_label, location_hint, description_label, description_hint, details_heading) AS (VALUES
    -- Roads, footpaths and public land
    ('ROAD_OPENING', true, 'Where the opening will be made', 'Street address or the nearest cross street, and whether it is the road, the footpath or the nature strip',
       'What work is being done', 'The work, how deep it goes, and how long the surface will be open', 'About the works'),
    ('WORKS_ZONE', true, 'Where the works zone will be', 'The street frontage the zone will occupy, with the nearest cross street',
       'What the zone is for', 'The construction work it supports, and the hours and dates it is needed', 'About the works zone'),
    ('HOARDING', true, 'Where the hoarding or scaffold will stand', 'The street frontage it will occupy, and how much of the footpath it takes',
       'What the hoarding is for', 'The building work behind it, and how people on foot will get past', 'About the hoarding'),
    ('SKIP_BIN', true, 'Where the skip bin will stand', 'Street address, and whether it goes on the road, the footpath or the nature strip',
       'What the skip is for', 'What is going in the bin, and the dates it is needed', 'About the skip bin'),
    ('ROAD_CLOSURE', true, 'Which road is being closed', 'Road name and the section, from one cross street to the next',
       'Why the road is being closed', 'The event or the work, the times, and how traffic and pedestrians will get through', 'About the closure'),
    ('VEHICLE_CROSS', false, NULL, NULL,
       'What crossing you are proposing', 'The width, the surface, and whether an existing layback is being replaced', 'About the crossing'),
    -- Trade and footpath use
    ('OUTDOOR_DINING', false, NULL, NULL,
       'How the dining area will be set out', 'Tables, chairs, screens and umbrellas, and the width of footpath left clear', 'About the dining area'),
    ('FOOTPATH_TRADE', false, NULL, NULL,
       'What will be on the footpath', 'The goods, A-frame or display, its size, and the width of footpath left clear', 'About the display'),
    ('MOBILE_VENDING', true, 'Where you intend to trade', 'The streets, parks or events you will trade at',
       'What you sell, and how', 'The food or goods, the vehicle, and your trading hours', 'About the vending'),
    ('STREET_STALL', true, 'Where the stall will be set up', 'The street or public place, and the nearest cross street',
       'What the stall is for', 'The organisation, what is being collected or sold, and the dates', 'About the stall'),
    -- Health, food and public premises
    ('FOOD_BUSINESS', false, NULL, NULL,
       'About the food business', 'Trading name, the kind of food handled, how many seats, and your trading hours', 'About the business'),
    ('FOOD_TEMP', true, 'Where the stall will operate', 'The event or public place, and the dates',
       'What food will be sold', 'The food, how it is prepared on site, and how it is kept hot or cold', 'About the stall'),
    ('SKIN_PEN', false, NULL, NULL,
       'What procedures are carried out', 'Tattooing, piercing, beauty or other procedures, and how many treatment rooms', 'About the premises'),
    ('PUBLIC_POOL', false, NULL, NULL,
       'About the pool or spa', 'How many pools or spas, their size, and whether they are indoor or outdoor', 'About the pool'),
    ('COOLING_TOWER', false, NULL, NULL,
       'About the system', 'How many cooling towers or warm water systems, and where they sit on the building', 'About the system'),
    ('CARAVAN_PARK', false, NULL, NULL,
       'About the park', 'Long stay sites, short stay sites, camp sites, and the facilities provided', 'About the park'),
    ('BOARDING_HOUSE', false, NULL, NULL,
       'About the accommodation', 'How many rooms and beds, the shared facilities, and whether a manager lives on site', 'About the accommodation'),
    ('MORTUARY', false, NULL, NULL,
       'About the premises', 'The handling and storage proposed, and the rooms it happens in', 'About the premises'),
    -- Environment, water and waste
    ('OSSM_INSTALL', false, NULL, NULL,
       'What system you are installing', 'The system type and its capacity, and where the effluent will be applied on the land', 'About the system'),
    ('OSSM_OPERATE', false, NULL, NULL,
       'About the system you are operating', 'The system type, roughly how old it is, and who services it', 'About the system'),
    ('STORMWATER', false, NULL, NULL,
       'What connection you are proposing', 'Where the line will run, what it drains, and where it discharges', 'About the connection'),
    ('WATER_CARTER', true, 'Which standpipe you will draw from', 'The standpipe or filling point you intend to use',
       'What the water is for', 'The use, the volume you expect to take, and your vehicle and tank', 'About the water'),
    ('TRADE_WASTE', false, NULL, NULL,
       'What you will discharge', 'The waste, the volume per day, and the pre-treatment installed', 'About the discharge'),
    ('TREE_WORKS', false, NULL, NULL,
       'Which trees, and what work', 'Species and size, where they stand on the property, and whether you are removing or pruning', 'About the trees'),
    ('BURNING', true, 'Where the burn will take place', 'The property or place, and the nearest cross street',
       'What is being burnt, and why', 'The material, the size of the pile, and the dates you plan to burn', 'About the burn'),
    -- Building related approvals
    ('PLUMBING', false, NULL, NULL,
       'What plumbing work is proposed', 'The fixtures, the drainage, and the connections involved', 'About the work'),
    ('POOL_BARRIER', false, NULL, NULL,
       'About the pool and its barrier', 'Pool type, whether it is in ground, and the fencing and gates around it', 'About the pool'),
    ('DEMOLITION', false, NULL, NULL,
       'What is being demolished', 'The building or structure, the method, and how the waste will be removed', 'About the demolition'),
    ('MANUF_HOME', false, NULL, NULL,
       'About the home being installed', 'The make and size, and where it will sit on the land', 'About the home'),
    ('OCCUPY_ROAD_STRUCT', true, 'Where the structure will be', 'The road, and whether the structure is over it, on it or under it',
       'What structure you are proposing', 'The structure, its size, and how long it will stay there', 'About the structure'),
    -- Animals
    ('ANIMAL_REG', false, NULL, NULL,
       'Anything the council should know about your animal', 'Only if there is something to add, such as a transfer from another council or a change of address', 'About your animal'),
    ('DANGEROUS_DOG', false, NULL, NULL,
       'About the dog, and what happened', 'The breed, age and microchip number, and the behaviour or incident this is about', 'About the dog'),
    ('MULTIPLE_ANIMAL', false, NULL, NULL,
       'How many animals, and of what kind', 'The number and breed of each animal, and how and where they are housed', 'About the animals'),
    ('KEEP_LIVESTOCK', false, NULL, NULL,
       'What livestock you intend to keep', 'The animals and how many, their housing, and how manure and waste are managed', 'About the livestock'),
    -- Parking and traffic
    ('RESIDENT_PARK', false, NULL, NULL,
       'Which vehicle the permit is for', 'Registration, make and model, and who usually drives it', 'About the vehicle'),
    ('MOBILITY_PARK', false, NULL, NULL,
       'Anything the council should know', 'Anything that will help us assess your application', 'About your application'),
    ('TEMP_PARK', true, 'Where you need to park', 'The street and the section of it, with the nearest cross street',
       'Why the permit is needed', 'The work or the reason, the vehicles involved, and the dates', 'About the parking'),
    -- Events, filming and community
    ('PUBLIC_EVENT', true, 'Where the event will be held', 'The park, street or public place, and the area of it you will use',
       'About the event', 'What is planned, the times, and how many people you expect', 'About the event'),
    ('FILMING', true, 'Where you will be filming', 'The streets or public places, and the area you will use',
       'What you are filming', 'The production, the crew and vehicles, and your shooting times', 'About the shoot'),
    ('BUSKING', true, 'Where you would like to perform', 'The street or public place you have in mind',
       'About your act', 'What you perform, how long a set runs, and what equipment you bring', 'About your act'),
    ('FIREWORKS', true, 'Where the display will be', 'The property or public place, and the nearest cross street',
       'About the display', 'Who is firing it, the shells and their size, and the exclusion zone', 'About the display'),
    ('AMPLIFIED_NOISE', true, 'Where the sound will be', 'The place, and the nearest homes to it',
       'What is being amplified, and when', 'The music, speech or announcements, the hours, and how loud it will be', 'About the noise'),
    -- Parks and reserves (seed 0046)
    ('PT_PARK', true, 'Where you will be training', 'The park or reserve, and the part of it you use',
       'About your sessions', 'Group size, the equipment you bring, and your usual days and times', 'About the sessions'),
    ('GROUP_FITNESS', true, 'Where the sessions will be held', 'The park or reserve, and the part of it you use',
       'About the sessions', 'How many participants, the equipment you bring, and the days and times', 'About the sessions'),
    ('DOG_WALKING', true, 'Where you will be walking', 'The parks and reserves you use',
       'About your dog walking', 'How many dogs at once, and your usual days and times', 'About the walking'),
    ('PARK_PHOTO', true, 'Where you will be shooting', 'The reserve, and the part of it you will use',
       'What you are shooting', 'The shoot, the crew and vehicles, and your times', 'About the shoot'),
    ('PARK_STALL', true, 'Which park, and which site', 'The park or reserve, and the site or market bay',
       'What the stall sells', 'The goods or food, the size of the stall, and the dates', 'About the stall'),
    ('PARK_WEDDING', true, 'Where the ceremony will be', 'The reserve, and the spot in it you have in mind',
       'About the ceremony', 'The date and time, how many guests, and any chairs, arbour or marquee', 'About the ceremony'),
    ('PARK_HIRE', true, 'Which ground or reserve', 'The ground, and the fields or courts you need',
       'About the season', 'The club or association, the sport, and the days and times across the season', 'About the season'),
    -- Signage and advertising
    ('SIGNAGE', false, NULL, NULL,
       'What sign you are proposing', 'The sign type, its size, whether it is lit, and where it will be fixed', 'About the sign'),
    ('BANNER_POLE', true, 'Which poles you want to use', 'The street, and the run of poles you have in mind',
       'What the banner is for', 'The event or message, the banner size, and the dates it will be up', 'About the banner'),
    -- Cemetery
    ('BURIAL', true, 'Which cemetery, and which plot', 'The cemetery, and the section and plot number if you have it',
       'About the interment', 'Burial or ashes, the date and time sought, and the funeral director', 'About the interment'),
    ('MEMORIAL', true, 'Which cemetery, and which plot', 'The cemetery, and the section and plot number',
       'About the memorial', 'The material, the size, and the inscription', 'About the memorial'),
    ('EXHUMATION', true, 'Which cemetery, and which plot', 'The cemetery, and the section and plot number',
       'About the exhumation', 'Who is interred there, why the exhumation is sought, and where the remains will go', 'About the exhumation')
  )
  UPDATE property.permit_type t
     SET asks_location     = COALESCE(t.asks_location,     w.asks_location),
         location_label    = COALESCE(t.location_label,    w.location_label),
         location_hint     = COALESCE(t.location_hint,     w.location_hint),
         description_label = COALESCE(t.description_label, w.description_label),
         description_hint  = COALESCE(t.description_hint,  w.description_hint),
         details_heading   = COALESCE(t.details_heading,   w.details_heading)
    FROM w
   WHERE w.code = t.code
     AND (t.asks_location IS NULL OR t.location_label IS NULL OR t.location_hint IS NULL
          OR t.description_label IS NULL OR t.description_hint IS NULL OR t.details_heading IS NULL);
  GET DIAGNOSTICS touched = ROW_COUNT;
  RETURN touched;
END $fn$;

COMMENT ON FUNCTION property.permit_type_default_wording() IS
  'Fill in the default application form wording for the permit types this product ships, only where the council has not written its own. Called by migration 0281 (for an upgrading council, whose catalogue exists) and by seed 0128 (for a fresh install, whose catalogue is created by seed 0045 after every migration has run).';

SELECT property.permit_type_default_wording();
