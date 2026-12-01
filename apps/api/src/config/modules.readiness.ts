import { Injectable, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { MigrationReadinessService, ReadinessItem, ReadinessState } from '../migration/migration.readiness';
import { ModulesService } from './modules.service';
import { MODULE_SWITCHES, qual } from './modules.catalogue';

/* =============================================================================
 * "SWITCHED ON, AND NOTHING BEHIND IT."
 *
 * WHAT THIS ANSWERS, AND WHY NOTHING ELSE DID.
 *
 * A council loads all thirty-six wizard templates, works through the go-live
 * checklist until every line is green, and goes live with a resident app whose
 * "Book a Venue" tile lists nothing, whose bin-day calendar is blank, and whose
 * "Have Your Say" page is empty. Nothing was broken. Nothing was missed by the
 * loaders. The checklist was right about every question it asked.
 *
 * It simply never asked this one: the templates carry the data a council brings
 * OUT of its old system, and a module like venue bookings is not data a council
 * brings — it is a register the council builds, in a screen made for it. Both
 * halves are correct and nobody owns the gap between them, which is how a
 * council finds out about it from a resident.
 *
 * ---------------------------------------------------------------------------
 * THE RULE THAT DECIDES ok / warn / fail
 *
 * There are always two ways to fix an empty module, and which one is right is
 * the council's business, not this file's:
 *
 *   FILL IT IN      — they do run halls, and have not keyed them yet.
 *   SWITCH IT OFF   — they do not run halls at all, and the module should never
 *                     have been on.
 *
 * So every sentence below offers BOTH, and the switch screen is named as often
 * as the register is. A checklist that only ever says "add some data" pushes a
 * council into keying a register it does not want.
 *
 * `fail` is reserved for the modules a RESIDENT can see. That is not severity
 * inflation: an empty staff register is an officer opening a screen and finding
 * nothing, which is a day's work outstanding, while an empty resident module is
 * the council publishing a service to the public that it cannot deliver. The
 * readiness vocabulary says fail means "a council should not go live like
 * this", and a council should not go live advertising a hall-booking service
 * with no halls in it.
 *
 * ---------------------------------------------------------------------------
 * WHAT IS DELIBERATELY NOT HERE
 *
 * A register that FILLS WITH USE is not a configuration gap. Service requests,
 * bookings, permits, applications, community contacts and knowledge-base
 * articles are all empty on day one at every council that ever went live, and
 * an item saying so would be noise of the kind that teaches people to scroll
 * past this page. What is checked is the handful of registers a module cannot
 * function without, that a council must build itself, and that nothing else on
 * the checklist looks at.
 *
 * Nor is anything here checked when its module is OFF. A council that does not
 * run a driving range should see no line about one, and `effective()` is asked
 * rather than the raw switches, so a module that is off because its dependency
 * is off is off here too.
 * ===========================================================================*/

/**
 * One thing a module cannot work without.
 *
 * `needs` is the set of module keys that make the check relevant. ANY of them
 * being on is enough, because a register shared by the staff and resident sides
 * — venues, collection rounds — has to be set up if either side offers it.
 */
type ModuleCheck = {
  key: string;
  label: string;
  /** Qualified module keys ("resident:venue_bookings"). Any one on = relevant. */
  needs: readonly string[];
  /** Counts what is configured. One indexed count, nothing loaded into memory. */
  sql: string;
  /** What a person meets when the count is zero. Written for the reader. */
  whenEmpty: string;
  /** Where it is built. */
  fixHref: string;
  /** What the register is called where it is built, for the sentence. */
  where: string;
  /** Said when there IS something, so a green line still carries the number. */
  whenPresent: (n: number) => string;
  /** Override the state when empty. Default: fail if a resident module needs
   *  it, warn otherwise. */
  emptyState?: ReadinessState;
  /**
   * An INVERTED check: what is counted is the problem, so zero is the good
   * answer. `after` names the check that must have found something first,
   * because "every venue has its opening hours" over a council with no venues
   * is true, vacuous, and sits on the page directly under "this council has no
   * venues" looking like a contradiction. The same goes for "every property is
   * on a collection round" when there are no rounds: one fault, one line.
   */
  inverted?: { after: string; whenNone: string };
};

const FIX_MODULES = '#/admin/modules';

const CHECKS: readonly ModuleCheck[] = [
  {
    key: 'modules.venues',
    label: 'Venues and fields to book',
    needs: [qual('resident', 'venue_bookings'), qual('staff', 'venue')],
    sql: `SELECT count(*)::int AS n FROM property.venue WHERE is_active`,
    where: 'Venues & Fields → Master Venues & Fields',
    fixHref: '#/venues',
    whenEmpty: 'Venue bookings are switched on and this council has no venues. A resident who opens "Book a Venue" is shown an empty list, '
      + 'and an officer taking a booking over the counter has nothing to book. Add the halls, fields and meeting rooms the council hires out '
      + 'in Venues & Fields → Master Venues & Fields — each one needs its opening hours and its fees before it can be booked — '
      + 'or switch Venues off in Administration → Modules if this council does not hire anything out.',
    whenPresent: (n) => `${n} venue${n === 1 ? ' is' : 's are'} set up and can be booked, in Venues & Fields → Master Venues & Fields.`,
  },
  {
    key: 'modules.venue_hours',
    label: 'Opening hours and fees on those venues',
    needs: [qual('resident', 'venue_bookings'), qual('staff', 'venue')],
    /* A venue with no hours cannot be booked at all: the availability search
       has nothing to offer, so the venue is in the list and every date is
       refused. That reads to a resident as a council that will not take their
       booking rather than as a register half built. */
    sql: `SELECT count(*)::int AS n FROM property.venue v
           WHERE v.is_active AND NOT EXISTS (SELECT 1 FROM property.venue_hours h WHERE h.venue_id = v.id)`,
    where: 'Venues & Fields → Incomplete Hours or Fees',
    fixHref: '#/venues',
    whenEmpty: '',
    whenPresent: (n) => `${n} venue${n === 1 ? ' has' : 's have'} no opening hours, so every date a resident tries is refused and the venue cannot be booked at all. `
      + 'Venues & Fields → Incomplete Hours or Fees lists them.',
    inverted: { after: 'modules.venues', whenNone: 'Every venue has its opening hours.' },
  },
  {
    key: 'modules.collection_zones',
    label: 'Kerbside collection rounds',
    needs: [qual('staff', 'waste'), qual('resident', 'properties')],
    sql: `SELECT count(*)::int AS n FROM property.waste_zone WHERE is_active`,
    where: 'Waste → Kerbside Collections → Rounds',
    fixHref: '#/waste/kerbside',
    whenEmpty: 'There are no collection rounds, so no property has a bin day. The bin calendar in the resident app is blank for everybody, '
      + '"which bin goes out this week" cannot be answered, and the collection reminders have nothing to send. '
      + 'Set the rounds up in Waste → Kerbside Collections — a round is a weekday and a fortnightly cycle — then assign properties to them by street or by suburb.',
    whenPresent: (n) => `${n} collection round${n === 1 ? ' is' : 's are'} set up, so a property can be given a bin day in Waste → Kerbside Collections.`,
  },
  {
    key: 'modules.collection_coverage',
    label: 'Properties on a collection round',
    needs: [qual('staff', 'waste'), qual('resident', 'properties')],
    /* Inverted like the venue hours above: what is counted is the PROBLEM, so
       zero is the good answer. Only meaningful once rounds exist, which the
       builder below enforces rather than reporting both lines as failures. */
    sql: `SELECT count(*)::int AS n FROM property.property p
           WHERE p.status = 'active'
             AND NOT EXISTS (SELECT 1 FROM property.waste_property_service s WHERE s.property_id = p.id)`,
    where: 'Waste → Kerbside Collections → Assign',
    fixHref: '#/waste/kerbside',
    whenEmpty: '',
    whenPresent: (n) => `${n.toLocaleString()} propert${n === 1 ? 'y is' : 'ies are'} not on any collection round, so the app shows their owners no bin day. `
      + 'Waste → Kerbside Collections → Assign can put a whole street or a whole suburb on a round at once.',
    inverted: { after: 'modules.collection_zones', whenNone: 'Every active property is on a collection round.' },
  },
  {
    key: 'modules.councillors',
    label: 'Elected members',
    needs: [qual('staff', 'governance'), qual('resident', 'councillor_requests')],
    sql: `SELECT count(*)::int AS n FROM property.councillor WHERE is_active`,
    where: 'Council Meetings → Elected Members',
    fixHref: '#/governance/councillors',
    whenEmpty: 'The elected members register is empty. Nobody can be recorded as attending a meeting, moving a resolution or declaring an interest, '
      + 'no councillor can be given the Councillor Requests channel in the app, and a business paper has nobody to be entitled to it. '
      + 'Add the current council in Council Meetings → Elected Members, or switch Council Meetings off in Administration → Modules.',
    whenPresent: (n) => `${n} elected member${n === 1 ? ' is' : 's are'} on the register, so a meeting, a resolution and a declared interest all have somebody to belong to.`,
  },
  {
    key: 'modules.committees',
    label: 'Committees',
    needs: [qual('staff', 'governance')],
    sql: `SELECT count(*)::int AS n FROM property.committee WHERE is_active`,
    where: 'Council Meetings → Committees',
    fixHref: '#/governance/committees',
    whenEmpty: 'There are no committees, so every meeting is a meeting of the whole council. That is a workable state for a council that holds no committee meetings and the wrong one for everybody else: '
      + 'who may read a confidential business paper is decided by committee membership, so until the committees exist that entitlement cannot be narrower than "every serving councillor". '
      + 'Set them up in Council Meetings → Committees.',
    whenPresent: (n) => `${n} committee${n === 1 ? ' is' : 's are'} set up, which is what decides who may read a confidential business paper.`,
  },
  {
    key: 'modules.consultations',
    label: 'Consultations to have a say on',
    needs: [qual('resident', 'consultations')],
    sql: `SELECT count(*)::int AS n FROM property.engagement_project`,
    where: 'Community Engagement → Consultations',
    fixHref: '#/community/consultations',
    whenEmpty: 'The "Have Your Say" page is switched on in the resident app and there is nothing on it. A resident who opens it is told there are no consultations, '
      + 'which reads as a council that does not consult. Publish one in Community Engagement → Consultations, '
      + 'or switch Have Your Say off in Administration → Modules until there is something to ask about.',
    whenPresent: (n) => `${n} consultation${n === 1 ? ' is' : 's are'} in the register for residents to have their say on.`,
  },
  {
    key: 'modules.contribution_plans',
    label: 'Developer contributions plans',
    needs: [qual('staff', 'planning')],
    sql: `SELECT count(*)::int AS n FROM property.contribution_plan WHERE is_active`,
    where: 'Contributions → Contribution Plans',
    fixHref: '#/contributions',
    whenEmpty: 'There is no contributions plan, so a condition of consent requiring a s7.11 or s7.12 contribution has no rate to calculate against and no plan to hold the money for. '
      + 'Load the council\'s adopted plans, their rates and their works schedules in Contributions → Contribution Plans. '
      + 'A council that levies no contributions can leave this; nothing else depends on it.',
    whenPresent: (n) => `${n} contributions plan${n === 1 ? ' is' : 's are'} adopted, so a condition of consent has a rate to be calculated against.`,
    emptyState: 'warn',
  },
  {
    key: 'modules.asset_plans',
    label: 'Asset management plans',
    needs: [qual('staff', 'assets')],
    sql: `SELECT count(*)::int AS n FROM property.asset_management_plan`,
    where: 'Assets → Asset Management Plans',
    fixHref: '#/assets/plans',
    whenEmpty: 'The asset register is in use and no asset management plan has been recorded. Special Schedule 7 reports the cost to bring assets to a satisfactory standard against the plan for each class, '
      + 'so until the plans are entered that schedule is reporting against nothing. Add them in Assets → Asset Management Plans.',
    whenPresent: (n) => `${n} asset management plan${n === 1 ? ' is' : 's are'} recorded, which is what Special Schedule 7 reports the renewal gap against.`,
    emptyState: 'warn',
  },
  {
    key: 'modules.job_types',
    label: 'Job types to code work to',
    needs: [qual('staff', 'jobs')],
    sql: `SELECT count(*)::int AS n FROM property.job_type WHERE is_active`,
    where: 'Job Costing → Job Types',
    fixHref: '#/jobs',
    whenEmpty: 'Job costing is switched on and there are no job types. A job type is what carries the default coding and what '
      + 'restricts the activity codes a job may use, so without one every job has to be coded by hand and nothing stops a cost '
      + 'being filed against the wrong activity. Set the types up in Job Costing → Job Types: a council usually has a handful '
      + '(roadworks, drainage, parks, private works, a contract schedule), and they are worth getting right once. '
      + 'A council that does not cost work to jobs can switch Job Costing off in Administration → Modules.',
    whenPresent: (n) => `${n} job type${n === 1 ? ' is' : 's are'} set up, so a new job arrives with its coding and its allowed activity codes.`,
  },
  /* PLANT GETS TWO LINES: is there a fleet in the register at all, and can what
     is in it actually be charged out. A plant group is deliberately NOT checked:
     group_id is nullable and a group only carries defaults, so a line about one
     would be the kind of noise this file's header argues against. */
  {
    key: 'modules.plant',
    label: 'Plant and vehicles in the register',
    needs: [qual('staff', 'plant')],
    sql: `SELECT count(*)::int AS n FROM property.plant WHERE status <> 'disposed'`,
    where: 'Plant and Fleet → Register',
    fixHref: '#/plant',
    whenEmpty: 'Plant and Fleet is switched on and the register is empty. A machine has to be in the register before a timesheet can book an '
      + 'operator to it, before a service can fall due on it, and before a drum of fuel can be issued against it, so every screen in the module '
      + 'has nothing on it and no works cost carries any plant in it. Add the fleet in Plant and Fleet → Register: hired plant belongs here too, '
      + 'with the hire rate as its charge-out rate and no asset behind it. '
      + 'A council that runs no plant of its own and hires nothing can switch Plant and Fleet off in Administration → Modules.',
    whenPresent: (n) => `${n} machine${n === 1 ? ' is' : 's are'} in the plant register, each with its own maintenance job to carry what it costs.`,
  },
  {
    key: 'modules.plant_rates',
    /* THE CHECK THAT EARNS ITS PLACE. A machine with no rate effective today is
       not a cosmetic gap: the recovery REFUSES to post its usage and names the
       machine instead of guessing, so the shortfall is silent until somebody
       reads the works costs at the end of the month and cannot say by how much
       they are short. Counted the other way round, so zero is the good answer. */
    label: 'Plant with no charge-out rate',
    needs: [qual('staff', 'plant')],
    sql: `SELECT count(*)::int AS n
            FROM property.plant p
           WHERE p.status = 'active'
             AND NOT EXISTS (
                   SELECT 1 FROM property.plant_rate r
                    WHERE r.plant_id = p.id
                      AND r.effective_from <= current_date
                      AND (r.effective_to IS NULL OR r.effective_to >= current_date))`,
    where: 'Plant and Fleet → the machine → Charge-out rates',
    fixHref: '#/plant',
    whenEmpty: 'Not reached: this check counts the problem, so the sentence used when there is none is in `inverted` below.',
    whenPresent: (n) => `${n} active machine${n === 1 ? ' has' : 's have'} no charge-out rate effective today. The recovery will not invent a rate: `
      + `it leaves those lines unposted and reports the machine by name, so the works costs on every job ${n === 1 ? 'that machine' : 'those machines'} `
      + `worked on are short by the whole charge-out. Set the rate in Plant and Fleet, on the machine, under Charge-out rates, with the date it takes `
      + `effect from. A machine that should not be charged out at all belongs in the workshop or decommissioned rather than on a rate of zero.`,
    inverted: { after: 'modules.plant', whenNone: 'Every active machine has a charge-out rate effective today, so a timesheet or a usage batch can be recovered to the job it worked on.' },
  },
  /* STORES GETS TWO LINES, for the same reason plant does: is there a catalogue
     at all, and can what is in it actually be posted. A stock location is
     deliberately NOT checked, because the reference seed always leaves one main
     store behind and a line about it could never say anything. */
  {
    key: 'modules.stock_items',
    label: 'Items in the stock catalogue',
    needs: [qual('staff', 'stores')],
    sql: `SELECT count(*)::int AS n FROM property.stock_item WHERE archived_at IS NULL`,
    where: 'Stores and Inventory → Catalogue',
    fixHref: '#/stores',
    whenEmpty: 'Stores and Inventory is switched on and the catalogue is empty. Nothing can be receipted in, nothing can be issued to a job and a stocktake '
      + 'would have no sheet to print, so every screen in the module has nothing on it. Load the catalogue in Stores and Inventory → Catalogue: an item needs '
      + 'a name, a unit and a category, and the quantity it already has on hand goes in as its first receipt so the value lands in the inventory account at the '
      + 'same moment the quantity does. '
      + 'A council that holds no stock and buys materials straight onto the job can switch Stores and Inventory off in Administration → Modules.',
    whenPresent: (n) => `${n} item${n === 1 ? ' is' : 's are'} in the stock catalogue, so a receipt has somewhere to arrive and a job has something to be issued.`,
  },
  {
    key: 'modules.stock_accounts',
    /* THE CHECK THAT EARNS ITS PLACE. The inventory account is what the value of
       the store sits in, and every receipt and every issue posts against it. It
       is not a cosmetic gap: both of them REFUSE outright without it, so the
       store looks like it is working right up to the moment somebody tries to
       post the first docket. Counted the other way round, so zero is the good
       answer, and it reads as a single missing setting rather than a count. */
    label: 'Stores accounts not set',
    needs: [qual('staff', 'stores')],
    sql: `SELECT (CASE WHEN EXISTS (
                   SELECT 1 FROM property.stock_settings
                    WHERE id = 1 AND inventory_account_id IS NOT NULL AND write_off_account_id IS NOT NULL)
                 THEN 0 ELSE 1 END)::int AS n`,
    where: 'Stores and Inventory → Settings',
    fixHref: '#/stores',
    whenEmpty: 'Not reached: this check counts the problem, so the sentence used when there is none is in `inverted` below.',
    whenPresent: () => 'The stores inventory account or the write-off account is not set. The inventory account is where the value of the store sits on the balance sheet, '
      + 'and the write-off account is where a stocktake variance goes, so until both are named a receipt, an issue and a stocktake all refuse to post and say so. '
      + 'Set them in Stores and Inventory → Settings. A standard install already points them at 1500 Stores Inventory and 5420 Stores Write-offs & Adjustments, '
      + 'so this is normally only seen where a council has rebuilt its chart of accounts.',
    inverted: { after: 'modules.stock_items', whenNone: 'The inventory and write-off accounts are set, so a receipt, an issue and a stocktake variance each have somewhere to post.' },
  },
  /* CONTRACTS GETS TWO LINES, on the same argument as plant and stores: is there
     anything in the register, and can what is in it actually be managed. A
     contract with no TYPE is the gap that matters, because the type is what
     carries the planning checklist and the closure checklist, and a contract
     with neither cannot be closed properly and nobody finds out until closure. */
  {
    key: 'modules.contracts',
    label: 'Contracts being managed',
    needs: [qual('staff', 'contracts')],
    sql: `SELECT count(*)::int AS n FROM property.procurement_contract WHERE closed_at IS NULL`,
    where: 'Contracts → Register',
    fixHref: '#/contracts',
    whenEmpty: 'Contract Management is switched on and there is no open contract. Nothing in the module has anything on it: no milestone can fall due, no variation can be raised, no retention is being tracked and no contractor compliance is being checked, '
      + 'because all of those hang off a contract. Contracts a council is already part way through go in with the value they were AWARDED at and their variations recorded as approved, because the awarded value is what every future variation is measured from. '
      + 'A council that keeps its contracts in a spreadsheet can switch Contract Management off in Administration → Modules; the statutory contracts register stays where it is, in Procurement, and stays publishable.',
    whenPresent: (n) => `${n} contract${n === 1 ? ' is' : 's are'} being managed, so milestones, variations, retentions and contractor compliance all have something to hang off.`,
  },
  {
    key: 'modules.contract_types',
    /* THE CHECK THAT EARNS ITS PLACE. A contract with no type has no planning
       checklist and no closure checklist, so nothing tells an officer what has
       to be true before execution and nothing stops the contract being closed
       with a retention still held. Counted the other way round, so zero is the
       good answer. */
    label: 'Contracts with no type',
    needs: [qual('staff', 'contracts')],
    sql: `SELECT count(*)::int AS n FROM property.procurement_contract
           WHERE closed_at IS NULL AND contract_type_id IS NULL`,
    where: 'Contracts → the contract → Classify it',
    fixHref: '#/contracts',
    whenEmpty: 'Not reached: this check counts the problem, so the sentence used when there is none is in `inverted` below.',
    whenPresent: (n) => `${n} open contract${n === 1 ? ' has' : 's have'} no type. The type is what carries the planning checklist and the closure checklist, so `
      + `${n === 1 ? 'that contract has' : 'those contracts have'} nothing saying what had to be true before execution and nothing stopping ${n === 1 ? 'it' : 'them'} being closed with a retention still held or a performance score never recorded. `
      + 'Classify each one in Contracts → the contract, then use "Present the checklist" to bring the type\'s items onto it. The checklists that ship cover construction, professional services, supply, services, maintenance, plant hire, ICT, grant funded and leases.',
    inverted: { after: 'modules.contracts', whenNone: 'Every open contract is classified, so each one carries the planning checklist and the closure checklist its kind requires.' },
  },
  {
    key: 'modules.cemeteries',
    label: 'Cemeteries with plots in them',
    needs: [qual('staff', 'registers')],
    sql: `SELECT count(*)::int AS n FROM property.cemetery cm
           WHERE cm.is_active
             AND EXISTS (SELECT 1 FROM property.cemetery_plot p WHERE p.cemetery_id = cm.id)`,
    where: 'Registers \u2192 Cemetery \u2192 Cemeteries and sections',
    fixHref: '#/registers',
    whenEmpty: 'Registers is switched on and no cemetery has a single plot in it. Nothing in the cemetery register has anything to hang off: no right of burial can be granted, '
      + 'no interment can be recorded and the plot search a family rings about answers nothing, because all three are about a plot. '
      + 'Set the cemeteries and their sections up in Registers \u2192 Cemetery, then use the plot range to create a row of numbered plots at a time rather than typing three hundred of them. '
      + 'A council that runs no cemetery can switch Registers off in Administration \u2192 Modules, and the leases and the legal documents go with it.',
    whenPresent: (n) => `${n} cemeter${n === 1 ? 'y has' : 'ies have'} plots in the register, so a right of burial has something to be granted over and an interment has somewhere to be recorded.`,
  },
  {
    /* INVERTED: what is counted is the PROBLEM. A plot with no coordinates is
       invisible on the map the requirement asks for, and a council finds that
       out when somebody opens the map rather than when they load the plots. */
    key: 'modules.plots_unmapped',
    label: 'Plots with no position on the map',
    needs: [qual('staff', 'registers')],
    sql: `SELECT count(*)::int AS n FROM property.cemetery_plot
           WHERE latitude IS NULL OR longitude IS NULL`,
    where: 'Registers \u2192 Cemetery \u2192 the plot',
    fixHref: '#/registers',
    whenEmpty: '',
    whenPresent: (n) => `${n} plot${n === 1 ? ' has' : 's have'} no latitude and longitude, so ${n === 1 ? 'it does' : 'they do'} not appear on the cemetery map and can only be found by section, row and number. `
      + 'That is how most councils work from a paper plan and it is not a fault: the coordinates can be entered on each plot as the ground is surveyed, and the map draws whatever has them.',
    inverted: { after: 'modules.cemeteries', whenNone: 'Every plot in the register has a position, so the cemetery map draws all of them.' },
  },
  {
    /* THE ONE THING THAT STOPS A NOTICE BEING ISSUABLE, counted directly.
       An offence with no penalty for the current year cannot be issued under:
       the amount on a notice is the amount that applied on the day of the
       offence, so an offence whose fee has no figure for this year refuses at
       the kerb, in front of somebody, rather than at set-up time. */
    key: 'modules.offences_priced',
    label: 'Offences a notice can actually be issued under',
    needs: [qual('staff', 'infringements')],
    sql: `SELECT count(*)::int AS n FROM property.offence o
           WHERE o.is_active
             AND EXISTS (
               SELECT 1 FROM property.fee_schedule fs
                 JOIN property.financial_year fy ON fy.id = fs.financial_year_id
                WHERE fs.fee_id = o.penalty_fee_id
                  AND fy.start_date <= current_date AND fy.end_date >= current_date
                  AND COALESCE(fs.amount_inc_gst, fs.amount) > 0)`,
    where: 'Infringements \u2192 Offences, and Fees & Charges for the amount',
    fixHref: '#/infringements',
    whenEmpty: 'Infringements is switched on and not one offence has a penalty amount for this financial year, so no notice can be issued under any of them. '
      + 'The amounts are set by regulation rather than adopted by the council, and this product deliberately ships the catalogue with none of them filled in: a stale statutory penalty '
      + 'is worse than an empty one, because a notice issued at the wrong amount is unenforceable and nobody finds out until it is challenged. '
      + 'Put this financial year\u2019s figures against each offence from the current regulation, in Fees & Charges, before the first notice is written.',
    whenPresent: (n) => `${n} offence${n === 1 ? '' : 's'} carr${n === 1 ? 'ies' : 'y'} a penalty amount for this financial year, so a notice can be issued under ${n === 1 ? 'it' : 'them'}.`,
  },
  {
    /* THE ONE THING THAT STOPS AN ORDER BEING GIVEN, counted directly. An order
       cannot be given from a catalogue row nobody at the council has confirmed
       against the Act, and a row cannot be confirmed without a provision on it.
       So this counts the rows that are actually usable and says so on the
       Modules screen, rather than letting an officer find out when they are
       standing in front of somebody. Same shape as the offences check above and
       for a stronger reason: a stale penalty amount is unenforceable, and a
       stale citation is an order set aside with the council paying costs. */
    key: 'modules.order_types_confirmed',
    label: 'Order types an order can actually be given under',
    needs: [qual('staff', 'orders')],
    sql: `SELECT count(*)::int AS n FROM property.order_type t
           WHERE t.is_active AND t.confirmed_at IS NOT NULL AND btrim(COALESCE(t.provision, '')) <> ''`,
    where: 'Orders & Notices → Order Types',
    fixHref: '#/orders',
    whenEmpty: 'Orders & Notices is switched on and not one order type has been confirmed, so no order can be given yet. '
      + 'Every order names the provision it is given under, and an order naming the wrong provision can be set aside, so this product ships the catalogue unconfirmed and most of it with no provision at all: '
      + 'provisions are renumbered by amending Acts, and the only person who can say what the Act now says is somebody at the council reading it. '
      + 'Open Order Types, enter the provision from the Act as in force against each kind of order this council gives, and confirm the row. It is one tick each and it is done once.',
    whenPresent: (n) => `${n} order type${n === 1 ? ' has' : 's have'} been confirmed against the Act, so an order can be given under ${n === 1 ? 'it' : 'them'}.`,
  },
  {
    /* THE ONE THING THAT STOPS AN INSPECTION PROGRAM EXISTING AT ALL: premises
       that will actually become due. A premises is due when its risk class
       carries a frequency, and this product ships one class with NO frequency on
       purpose, for the premises a council looks at on request rather than on a
       cycle. A register entirely in that class is a module switched on, fully
       keyed, and a worklist that is empty for ever, which is exactly the fault
       this file was written for and the hardest kind to notice: nothing is
       overdue, because nothing is ever due.

       It counts premises rather than classes because the class is not the
       problem. A council can have four classes correctly set up and have put
       every premises in the wrong one, and the only honest question is whether
       anything on this register is going to come up. */
    key: 'modules.premises_on_program',
    label: 'Premises that will actually become due for inspection',
    needs: [qual('staff', 'health')],
    sql: `SELECT count(*)::int AS n
            FROM property.premises p
            LEFT JOIN property.premises_risk_class rc ON rc.id = p.risk_class_id
           WHERE p.status <> 'closed'
             AND (p.inspection_months_override IS NOT NULL OR rc.inspection_months IS NOT NULL)`,
    where: 'Food & Health Inspections → Premises, and Risk Classes for the frequency',
    fixHref: '#/health',
    whenEmpty: 'Food and Health Inspections is switched on and not one premises will ever become due for inspection, so the worklist will stay empty and nothing will ever be overdue. '
      + 'A premises becomes due from its risk class’s frequency, or from an override on the premises itself, and this product ships one class deliberately WITHOUT a frequency for the premises a council looks at on request rather than on a cycle. '
      + 'A register where every premises sits in that class looks complete and produces no work. '
      + 'Open Risk Classes and set the months against each class this council works to, then check that each premises is in the right one. '
      + 'If this council does not inspect premises at all, switch the module off instead: a register nobody is asked to visit is worse than no register.',
    whenPresent: (n) => `${n} premises will become due for inspection on ${n === 1 ? 'its' : 'their'} own frequency, so the program produces work.`,
  },
  {
    /* THE ONE THING THAT STOPS A VISIT BEING CHARGED FOR, counted directly.
       Same shape as the offences and the animal registration categories above,
       and for the same reason: every fee in this module is the council's OWN
       adopted fee and the product ships all three with no figure, because an
       amount built into a product is one nobody adopted. An unpriced fee
       refuses at the moment an officer has come back from a kitchen and pressed
       "charge the visit", which is the worst moment to find out.

       It counts the fees that are usable rather than the ones that exist, which
       is why the predicate is about the SCHEDULE and this financial year. A
       council that priced its fees last year and has not rolled them over is in
       exactly the state this is watching for. */
    key: 'modules.health_fees_priced',
    label: 'Health fees a visit can actually be charged against',
    needs: [qual('staff', 'health')],
    sql: `SELECT count(*)::int AS n FROM property.fee f
           WHERE f.module_code = 'health' AND f.is_active
             AND EXISTS (
               SELECT 1 FROM property.fee_schedule fs
                 JOIN property.financial_year fy ON fy.id = fs.financial_year_id
                WHERE fs.fee_id = f.id
                  AND fy.start_date <= current_date AND fy.end_date >= current_date
                  AND COALESCE(fs.amount_inc_gst, fs.amount) IS NOT NULL)`,
    where: 'Fees & Charges → Environmental Health & Food',
    fixHref: '#/fees',
    whenEmpty: 'Food and Health Inspections is switched on and not one of its fees has a figure for this financial year, so no re-inspection and no rating review inspection can be charged. '
      + 'A re-inspection fee and a rating review fee are the council’s own adopted fees rather than figures set by regulation, so this product ships all of them empty: an amount built into a product is an amount nobody adopted. '
      + 'The rating review fee is the one to get in first, because the module refuses to record a rating review inspection against an unpaid charge and a business that has asked for one is waiting. '
      + 'Put this year’s figures against them in Fees & Charges, under Environmental Health & Food. '
      + 'If this council does not charge for a re-inspection at all, that is a real choice: enter nil, which is how a council shows the decision was deliberate rather than forgotten.',
    whenPresent: (n) => `${n} health fee${n === 1 ? ' carries' : 's carry'} a figure for this financial year, so a visit can be charged against ${n === 1 ? 'it' : 'them'}. A nil figure counts: a council that does not charge for a re-inspection enters nil deliberately.`,
  },
  {
    /* THE ONE THING THAT STOPS A POOL PROGRAMME FROM BEING THE COUNCIL'S OWN.
       The classes ship with the months the published programmes agree on, but
       they ship UNCONFIRMED, and a confirmation is a person at the council
       saying "I read our adopted programme and this row matches it". The
       confirmation deliberately does NOT gate the inspections — a programme that
       produced no work until somebody ticked a box would be the silent failure
       this file was written for — so what it gates is the ASSERTION: the annual
       report figures under s 428 of the Local Government Act are counted off
       confirmed classes alone.

       It is counted here because the figure goes into a STATUTORY ANNUAL REPORT,
       and a council that reports "we inspected 140 premises with more than two
       dwellings" needs that 140 counted off a class somebody read the Act
       against. The published programmes this module was built from disagree with
       each other about whether the threshold is "more than two" or "two or
       more", which is every duplex in the area. */
    key: 'modules.pool_classes_confirmed',
    label: 'Pool classes the annual report figures can be counted off',
    needs: [qual('staff', 'poolfire')],
    sql: `SELECT count(*)::int AS n FROM property.pool_class c
           WHERE c.is_active AND c.confirmed_at IS NOT NULL
             AND btrim(COALESCE(c.statutory_basis, '')) <> ''`,
    where: 'Pool & Fire Safety → Pool Classes',
    fixHref: '#/poolfire',
    whenEmpty: 'Pool & Fire Safety is switched on and not one pool class has been confirmed against this council’s own adopted inspection programme. '
      + 'The pools are still inspected and the register still works: what is missing is the figure the annual report needs. '
      + 'The Local Government Act has a council report how many inspections involved tourist and visitor accommodation and how many involved premises with more than two dwellings, and this product counts those off the classes a council has confirmed rather than off the ones it shipped. '
      + 'That is deliberate. The published council programmes this module was built from disagree with each other about whether the multi-dwelling threshold is "more than two dwellings" or "two or more", which is every duplex in the area, and about whether a caravan park is tourist and visitor accommodation at all. '
      + 'Open Pool Classes, enter the provision your adopted programme relies on against each class, and confirm the row. It is one tick each, done once, and correcting a provision later clears it.',
    whenPresent: (n) => `${n} pool class${n === 1 ? ' has' : 'es have'} been confirmed against the council’s own adopted programme, so the annual report figures can be counted off ${n === 1 ? 'it' : 'them'}.`,
  },
  {
    /* THE ONE THING THAT STOPS A FIRE SAFETY STATEMENT BEING ACCEPTED, counted
       directly. A statement certifies that each essential measure can perform
       to a standard no less than the one the SCHEDULE specifies, so a building
       whose measures nobody has keyed has nothing for a statement to be assessed
       against, and the module refuses to accept one.

       This is the readiness check most likely to bite on the day a council goes
       live, because the buildings are easy to load and the schedules are not:
       each one has to be read off the consent, the certificate or the order that
       created it. A register of buildings with no schedules behind them looks
       complete, accepts nothing, and leaves a council unable to sign off a
       statement an owner lodged perfectly. */
    key: 'modules.fire_schedules_keyed',
    label: 'Buildings whose fire safety schedule has been keyed',
    needs: [qual('staff', 'poolfire')],
    sql: `SELECT count(*)::int AS n FROM property.fire_safety_building b
           WHERE b.status = 'active'
             AND EXISTS (SELECT 1 FROM property.fire_safety_measure m WHERE m.building_id = b.id)`,
    where: 'Pool & Fire Safety → Fire Safety Register, then the Schedule tab on a building',
    fixHref: '#/firesafety',
    whenEmpty: 'Pool & Fire Safety is switched on and not one building has its fire safety schedule keyed, so no fire safety statement can be accepted for any of them. '
      + 'A statement certifies that each essential measure can perform to a standard no less than the one the schedule specifies: a building with no measures recorded has nothing for a statement to be assessed against, and the module refuses to accept one rather than pretending otherwise. '
      + 'This is the step most likely to be missed at go-live, because the buildings load easily and the schedules do not: each one has to be read off the development consent, the complying development certificate, the construction certificate or the fire safety order that created it. '
      + 'A register of buildings with no schedules behind it looks complete, accepts nothing, and leaves the council unable to sign off a statement an owner lodged perfectly. '
      + 'If this council does not keep a fire safety register at all, switch the module off instead.',
    whenPresent: (n) => `${n} building${n === 1 ? ' has' : 's have'} a fire safety schedule keyed against ${n === 1 ? 'it' : 'them'}, so a statement for ${n === 1 ? 'it' : 'them'} can be assessed and accepted.`,
  },
  {
    /* THE ONE THING THAT STOPS A REGISTRATION BEING TAKEN. Same shape as the
       offences check above and for the same reason: a companion animal
       registration fee is set by the Regulation, part of what is collected is
       remitted to the Companion Animals Fund, and the product ships the
       categories with no figures. An unpriced category refuses at the counter
       in front of somebody rather than at set-up time.

       It counts a figure of NIL as priced, deliberately, because two categories
       ARE nil: a working dog on rural land and an assistance animal are exempt
       under the Act. A check that treated nil as unset would nag a council for
       ever about two exemptions it had entered correctly. */
    key: 'modules.animal_fees_priced',
    label: 'Registration categories an animal can actually be registered under',
    needs: [qual('staff', 'animals')],
    sql: `SELECT count(*)::int AS n FROM property.fee f
           WHERE f.module_code = 'animals' AND f.is_active AND f.is_statutory
             AND EXISTS (
               SELECT 1 FROM property.fee_schedule fs
                 JOIN property.financial_year fy ON fy.id = fs.financial_year_id
                WHERE fs.fee_id = f.id
                  AND fy.start_date <= current_date AND fy.end_date >= current_date
                  AND fs.amount IS NOT NULL)`,
    where: 'Fees & Charges \u2192 Companion Animals',
    fixHref: '#/fees',
    whenEmpty: 'Companion Animals is switched on and not one registration category has a figure for this financial year, so no animal can be registered. '
      + 'A registration fee is set by the Companion Animals Regulation rather than adopted by the council, and part of what the council collects is remitted to the Companion Animals Fund, '
      + 'so this product deliberately ships the categories with none of the figures filled in. '
      + 'Put this year\u2019s figures against each category from the current regulation, in Fees & Charges, including the two that are NIL: a working dog on rural land and an assistance animal are exempt under the Act, '
      + 'and entering their nil figure is how a council proves the exemption was deliberate.',
    whenPresent: (n) => `${n} registration categor${n === 1 ? 'y carries' : 'ies carry'} a figure for this financial year, so an animal can be registered under ${n === 1 ? 'it' : 'them'}. A nil figure counts: two categories are exempt under the Act.`,
  },
  {
    /* THE POUND'S CLOCK, AND THE ONE READINESS CHECK THAT IS AN ALARM RATHER
       THAN A SET-UP TASK. An animal held past its statutory period is an animal
       the council is holding with no lawful basis and no decision recorded, and
       it is the single worst state this module can be in. It is `inverted`: the
       good news is nil. */
    key: 'modules.animals_past_holding',
    label: 'Animals held past their statutory holding period',
    needs: [qual('staff', 'animals')],
    sql: `SELECT count(*)::int AS n FROM property.animal_impound
           WHERE outcome IS NULL AND holding_until IS NOT NULL AND holding_until < current_date`,
    where: 'Companion Animals \u2192 The Pound',
    fixHref: '#/companion-animals',
    whenEmpty: 'No animal is being held past its statutory holding period, which is the state this check wants to be in: every animal in the pound is either still inside the time the Act gives its owner to claim it, or has an outcome recorded against it.',
    whenPresent: (n) => `${n} animal${n === 1 ? ' is' : 's are'} still in the pound with ${n === 1 ? 'its' : 'their'} holding period already run out and no outcome recorded. `
      + 'The period is the time the Companion Animals Act gives an owner to claim the animal, so once it has passed the council is holding an animal with nothing on the record saying what it has decided to do. '
      + 'Reclaim, rehome, transfer or record the outcome against each one.',
    inverted: { after: 'modules.animals', whenNone: 'No animal is being held past its statutory period, so every animal in the pound is either inside its holding time or has an outcome recorded.' },
  },
  {
    key: 'modules.animals',
    label: 'Animals on the register',
    needs: [qual('staff', 'animals')],
    sql: `SELECT count(*)::int AS n FROM property.animal WHERE status = 'active'`,
    where: 'Companion Animals \u2192 The Register',
    fixHref: '#/companion-animals',
    whenEmpty: 'Companion Animals is switched on and there is no animal on the register. Nothing can be registered, no annual permit can be renewed, no declaration can be made and a dog arriving at the pound cannot be matched to an owner, '
      + 'because all four hang off the animal. A council\u2019s existing register is usually a file it can load: every animal needs its microchip number, its species, whether it is desexed, and the owner it belongs to, '
      + 'because the microchip number is what identifies an animal at a pound door and desexing is what decides the fee.',
    whenPresent: (n) => `${n} animal${n === 1 ? ' is' : 's are'} on the register, so registrations, permits, declarations and the pound all have something to work against.`,
  },
  {
    key: 'modules.leases',
    label: 'Leases and licences on the register',
    needs: [qual('staff', 'registers')],
    sql: `SELECT count(*)::int AS n FROM property.lease_agreement
           WHERE state IN ('draft','current','holdover')`,
    where: 'Registers \u2192 Leases and licences',
    fixHref: '#/registers',
    whenEmpty: 'Registers is switched on and there is no lease or licence on the register. Nothing can be invoiced, no rent review can be computed, no option date can fall due and no insurance certificate is being chased, '
      + 'because all of those hang off a lease. A council\'s halls, sportsgrounds, kiosks, grazing licences, telecommunications leases and community tenancies all belong here, '
      + 'and each one needs the term, the rent as a charge with a frequency, and the period already invoiced, so the first invoice run picks up where the old system stopped.',
    whenPresent: (n) => `${n} lease${n === 1 ? ' or licence is' : 's or licences are'} on the register, so rent can be invoiced and the end, option and obligation dates can be watched.`,
  },
  {
    /* INVERTED. The one that actually costs a council money, and the reason it
       is on the go-live checklist rather than on a report: a lease loaded with
       no rent schedule is invoiced for nothing, every quarter, silently. */
    key: 'modules.leases_no_charge',
    label: 'Current leases with no rent schedule',
    needs: [qual('staff', 'registers')],
    sql: `SELECT count(*)::int AS n FROM property.lease_agreement l
           WHERE l.state IN ('current','holdover')
             AND NOT EXISTS (SELECT 1 FROM property.lease_charge ch
                              WHERE ch.lease_id = l.id AND ch.is_active AND ch.superseded_by IS NULL)`,
    where: 'Registers \u2192 Leases \u2192 the lease \u2192 Charges',
    fixHref: '#/registers',
    whenEmpty: '',
    whenPresent: (n) => `${n} current lease${n === 1 ? ' or licence has' : 's or licences have'} no charge on the schedule, so the invoice generator will raise nothing for ${n === 1 ? 'it' : 'them'} and will go on raising nothing every quarter without saying so. `
      + 'The rent goes on the lease as a charge with an amount and a frequency, and the period already invoiced goes on it too, so the first run after go-live picks up where the old system stopped rather than billing the tenant from the start of the lease.',
    inverted: { after: 'modules.leases', whenNone: 'Every current lease and licence has a rent schedule, so the invoice generator has something to raise.' },
  },
  {
    key: 'modules.water_schemes',
    label: 'Water supply schemes',
    needs: [qual('staff', 'water')],
    sql: `SELECT count(*)::int AS n FROM property.water_scheme WHERE is_active`,
    where: 'Water Billing → Schemes and Tariffs',
    fixHref: '#/water',
    whenEmpty: 'Water billing is switched on and this council has no supply scheme. A water account has to belong to one, so no account can be opened, '
      + 'no meter can be read against an account and no quarter can be billed. Set the schemes up in Water Billing → Schemes and Tariffs: '
      + 'a scheme is a billing cycle and a fund, and a bulk scheme is marked as one so it is billed without an allocation. '
      + 'A council that does not supply water can switch Water Billing off in Administration → Modules.',
    whenPresent: (n) => `${n} water scheme${n === 1 ? ' is' : 's are'} set up, so an account has a scheme to belong to and a cycle to be billed on.`,
  },
  {
    key: 'modules.water_tariffs',
    label: 'A confirmed tariff for the current year',
    needs: [qual('staff', 'water')],
    /* Inverted: what is counted is the PROBLEM. A scheme whose current-year
       tariff is unconfirmed cannot be billed at all, and without this line the
       refusal arrives at the moment an officer presses the billing run with a
       quarter's revenue waiting on it. */
    sql: `SELECT count(*)::int AS n FROM property.water_scheme s
           WHERE s.is_active AND NOT EXISTS (
             SELECT 1 FROM property.water_tariff t
               JOIN property.financial_year fy ON fy.id = t.financial_year_id
              WHERE t.scheme_id = s.id AND fy.is_current AND t.confirmed_at IS NOT NULL)`,
    where: 'Water Billing → Schemes and Tariffs',
    fixHref: '#/water',
    whenEmpty: '',
    whenPresent: (n) => `${n} water scheme${n === 1 ? ' has' : 's have'} no confirmed tariff for the current year, so a billing run refuses rather than bills. `
      + 'The access charge, the allocation, the excess rate, the revenue account and the charge codes are confirmed together in Water Billing → Schemes and Tariffs.',
    inverted: { after: 'modules.water_schemes', whenNone: 'Every water scheme has a confirmed tariff for the current year.' },
  },
];

@Injectable()
export class ModuleReadinessService implements OnModuleInit {
  constructor(
    private readonly tenant: TenantService,
    private readonly modules: ModulesService,
    private readonly readiness: MigrationReadinessService,
  ) {}

  /**
   * Put the module checks on the go-live checklist.
   *
   * Registered from here, through the migration module's public seam, for the
   * same reason the records checks are registered from the disposal module: the
   * knowledge is the module CATALOGUE, which lives here, and the migration
   * module goes on knowing nothing about which modules exist.
   */
  onModuleInit(): void {
    this.readiness.registerGroup({
      key: 'modules',
      label: 'Modules that are switched on',
      /* Before the records group, which is last on purpose: sentencing is only
         meaningful once the rest of the council is in, and "this module has
         nothing behind it" is part of the rest. */
      order: 50,
      build: (council) => this.items(council),
    });
  }

  async items(council: string): Promise<ReadinessItem[]> {
    const on = await this.modules.effective(council);
    const relevant = CHECKS.filter((c) => c.needs.some((k) => on[k] !== false));

    /* NOTHING AT ALL IS A SENTENCE TOO. A council with every one of these
       modules switched off is a perfectly good state and must not produce a
       silently empty group, which reads as a page that failed to load. */
    if (!relevant.length) {
      return [{
        key: 'modules.none', label: 'Modules needing their own registers', state: 'skip',
        detail: 'None of the modules that need a register built before they can work are switched on for this council. '
          + 'Administration → Modules is where that is decided.',
        fixHref: FIX_MODULES,
      }];
    }

    const items: ReadinessItem[] = [];
    /** What each check counted, so an inverted check can ask whether the thing
     *  it is inverted against exists at all. */
    const found: Record<string, number> = {};
    for (const c of relevant) {
      /* ONE BROKEN CHECK MUST NOT TAKE THE PAGE DOWN, and a build whose schema
         does not have one of these tables is a real case — the checklist is
         read on installs that predate a module. `skip` with the reason, which
         is the rule the whole of this page follows. */
      let n: number;
      try {
        n = Number((await this.tenant.query<any>(council, c.sql))[0]?.n ?? 0);
      } catch (e: any) {
        items.push({
          key: c.key, label: c.label, state: 'skip',
          detail: `This could not be checked on this install: ${String(e?.message || e).slice(0, 160)}`,
        });
        continue;
      }

      found[c.key] = n;

      /* An INVERTED check counts the problem, so zero is the good answer — and
         it is only asked at all once the thing it is inverted against exists.
         See the type: one fault, one line. */
      if (c.inverted) {
        if (!(found[c.inverted.after] > 0)) continue;
        items.push({
          key: c.key, label: c.label, count: n,
          state: n === 0 ? 'ok' : 'warn',
          detail: n === 0 ? c.inverted.whenNone : c.whenPresent(n),
          ...(n === 0 ? {} : { fixHref: c.fixHref }),
        });
        continue;
      }

      if (n > 0) {
        items.push({ key: c.key, label: c.label, state: 'ok', count: n, detail: c.whenPresent(n) });
        continue;
      }
      /* A resident can see it → fail. See the header: this is the council
         publishing a service it cannot deliver, not an officer with work to do. */
      const residentFacing = c.needs.some((k) => k.startsWith('resident:') && on[k] !== false);
      items.push({
        key: c.key, label: c.label, count: 0,
        state: c.emptyState ?? (residentFacing ? 'fail' : 'warn'),
        detail: c.whenEmpty,
        fixHref: c.fixHref,
      });
    }
    return items;
  }
}
