/* =============================================================================
 * THE MODULE SWITCHES, AND WHAT THEY DEPEND ON.
 *
 * A council does not buy all of this. One runs its own waste service and has no
 * venues; one has no driving range and never will; one is not ready to put rates
 * in front of residents in year one. So every module can be switched off, for
 * the staff app and for the resident app separately, and this file is the one
 * place that says which modules exist, what each one covers, and what it needs
 * in order to work.
 *
 * ---------------------------------------------------------------------------
 * WHY THERE IS ONE CATALOGUE AND NOT TWO
 *
 * The obvious shape is a list in the API and a matching list in the staff web
 * app, kept in step by a parity test. The resident-app switches were built that
 * way and the result is a suite (db/residentmoduletest.js) whose whole job is to
 * catch somebody adding a key to two of the three places. That suite earns its
 * keep, and it is a tax that did not need to be levied: the catalogue is served
 * over the wire here, the screen draws whatever it is handed, and there is
 * nothing to keep in step.
 *
 * ---------------------------------------------------------------------------
 * WHY DEPENDENCIES ARE MODELLED AT ALL
 *
 * Because switching one module off breaks others, silently, and the person
 * switching it off is an administrator who cannot be expected to know that a
 * permit is a fee and a fee is a receipt. Switch off Fees and Charges and every
 * permit the council issues stops being payable; switch off Customers and a
 * service request has nobody to belong to. Those are not opinions about good
 * practice, they are facts about the schema, and a product that lets somebody
 * walk into them without a word is a product that will be blamed for the mess.
 *
 * So each row names what it NEEDS. Two things follow from that, and both matter:
 *
 *   1. THE WARNING. Before anything is saved, the screen says exactly what will
 *      go off with the switch being turned off, by name, on both apps.
 *
 *   2. THE EFFECTIVE STATE. A module whose dependency is off is OFF, computed
 *      here and enforced by the same code that enforces the switch itself. The
 *      warning is a courtesy; this is the guarantee. Without it, an administrator
 *      who dismissed the warning, or a council whose switches were set before
 *      this file existed, would be running a half-wired product and the register
 *      would be filling up with records nothing can process.
 *
 * It is deliberately NOT a refusal. Refusing the save would make the screen
 * argue with the person using it over a state they can reach in two presses
 * anyway, and would leave councils whose existing switches are already
 * incoherent unable to save anything at all. The product tells the truth about
 * the consequence and then does what it was told.
 *
 * ---------------------------------------------------------------------------
 * WHAT A STAFF KEY IS
 *
 * A staff key is a PERMISSION MODULE: the namespace in `@PermModule('venue')`
 * that already governs every route that module owns. That is not a convenience,
 * it is the reason the switch can be enforced at all. Any other key space (the
 * menu's, say) would need a second mapping from menu entry to routes, and a
 * route that fell through that mapping would be a module that looked switched
 * off and still answered. `covers` names the menu entries each key governs, so
 * the screen can say "Venues & Fields, Driving Range" rather than "venue".
 *
 * `admin` is not in this table and must never be: the switch screen is an
 * administration screen, so a council that switched Administration off could not
 * switch it back on.
 * ===========================================================================*/

export type Side = 'staff' | 'resident';

export type ModuleSwitch = {
  /** Unique within its side. A staff key is a permission module. */
  readonly key: string;
  readonly side: Side;
  /** What a person calls it. */
  readonly label: string;
  /** One line on the screen: what switching it off actually stops. */
  readonly blurb: string;
  /** Qualified keys ("staff:customers") this module cannot work without. */
  readonly needs: readonly string[];
  /** Menu entries this switch governs. Staff rows only; for the screen. */
  readonly covers?: readonly string[];
  /** Never switchable. Shown, said to be always on, and never offered a toggle. */
  readonly alwaysOn?: boolean;
  /**
   * What the RESIDENT sees this called, when that is not what the label says.
   *
   * The two names drifted apart honestly: this catalogue describes a service
   * ("Report a Problem") and the app titles a tile ("Service Requests"), and a
   * council can brand a tile besides ("iWasteless Noticeboard"). It stops being
   * honest at the moment an administrator has to act on it: somebody switching
   * off "Have Your Say" cannot tell which of the fourteen tiles on their own
   * phone is about to disappear, and somebody asked to take "Concierge" off the
   * home screen will not find a row called that. So the screen says both.
   *
   * Resident rows only. Left out when the two names already agree, and
   * db/residentmoduletest.js asserts that they do, against the home screen
   * itself — so a tile renamed next year is caught here rather than by an
   * administrator switching off the wrong thing.
   */
  readonly shownAs?: string;
};

/** A key as it is written in `needs` and returned to the clients. */
export const qual = (side: Side, key: string) => `${side}:${key}`;

export const MODULE_SWITCHES: readonly ModuleSwitch[] = [
  /* ---- STAFF -------------------------------------------------------------
     Ordered as the council thinks of them: the counter, then the work, then
     the back office, then the tools. */
  {
    key: 'customers', side: 'staff', label: 'Customers', alwaysOn: true,
    blurb: 'The register of people and organisations every other module attaches its records to.',
    needs: [], covers: ['Customers'],
  },
  {
    key: 'property', side: 'staff', label: 'Properties, Streets and Suburbs',
    blurb: 'The property register, the street and suburb registers, and the extracts raised from them.',
    needs: [qual('staff', 'customers')], covers: ['Properties', 'Streets', 'Suburbs'],
  },
  {
    key: 'requests', side: 'staff', label: 'Service Requests',
    blurb: 'Service requests and councillor requests, their types, workflows and statistics.',
    needs: [qual('staff', 'customers')],
    covers: ['Service Requests', 'Councillor Requests', 'Service Request Statistics'],
  },
  {
    key: 'complaints', side: 'staff', label: 'Complaints and Feedback',
    blurb: 'Complaints, compliments and suggestions as a register of their own: stages, business-day timeframes, restricted categories, internal review and referral to an external body.',
    /* Under Service Requests because the same customer service staff work it,
       and it reads the same customers. A council that handles complaints in
       another system switches this off; the resident app's Feedback and
       complaints goes with the Service Requests switch on the resident side. */
    needs: [qual('staff', 'requests')],
    covers: ['Complaints and Feedback'],
  },
  {
    key: 'correspondence', side: 'staff', label: 'Correspondence Templates',
    blurb: 'Letter and email templates with merge fields and versions, sent from a customer, request or complaint, with a PDF copy filed and logged.',
    needs: [qual('staff', 'customers')],
    covers: ['Correspondence Templates'],
  },
  {
    key: 'rates', side: 'staff', label: 'Rates',
    blurb: 'Rate assessments, levies, instalments, hardship and the rates run.',
    needs: [qual('staff', 'customers'), qual('staff', 'property'), qual('staff', 'finance')],
    covers: ['Rates'],
  },
  {
    key: 'jobs', side: 'staff', label: 'Job Costing',
    blurb: 'Jobs, work orders and activities, their budgets, private works recovery and agency contract claims.',
    /* It needs FINANCE because a job is a dimension on the general ledger and its
       actual cost IS the ledger, and customers because a private works job is
       recovered from one. A council that codes nothing to jobs switches this off
       and the dimension stops being offered; costs already coded to a job stay in
       the ledger, where they were always the same expense. */
    needs: [qual('staff', 'customers'), qual('staff', 'finance')],
    covers: ['Job Costing'],
  },
  {
    key: 'plant', side: 'staff', label: 'Plant and Fleet',
    blurb: 'The plant register, charge-out rates, meter readings, services, fuel, fuel tax credits and disposal.',
    /* It needs JOBS because a machine's cost is its maintenance job and a
       charge-out is a cost coded to the job it worked on, so plant without jobs
       would have nowhere to put either number. ASSETS is deliberately NOT
       required: F232 is explicit that hired plant has a plant number, a
       charge-out rate and a service regime and must never be a fixed asset, so
       a council that hires its fleet runs plant with assets switched off, and
       the asset link stays optional for the same reason. */
    needs: [qual('staff', 'finance'), qual('staff', 'jobs')],
    covers: ['Plant Management'],
  },
  {
    key: 'stores', side: 'staff', label: 'Stores and Inventory',
    blurb: 'The stock catalogue, locations and bins, receipts, issues to jobs, returns, stocktakes, transfers, the fuel import and the stock valuation.',
    /* It needs FINANCE because stock on hand is a balance sheet account and every
       receipt and issue moves value through it, and JOBS because the whole point
       of a store is that what goes out the door lands on a job rather than
       disappearing into materials. A council that holds no stock switches this
       off; the items and their movements stay where they are, and the value
       already in the inventory account stays in the ledger, because it was
       always an ordinary asset balance. */
    needs: [qual('staff', 'finance'), qual('staff', 'jobs')],
    covers: ['Inventory Management', 'Stores'],
  },
  {
    key: 'contracts', side: 'staff', label: 'Contract Management',
    blurb: 'Contract types and planning checklists, milestones and deliverables, variations and their approval, retentions and bank guarantees, the communication log, contractor compliance and performance, closure and lessons learned.',
    /* It needs PROCUREMENT because the contract record itself is the statutory
       contracts register, which procurement owns and publishes under GIPA, and
       FINANCE because a contract's financial position is purchase orders and
       supplier bills. A council that keeps its contracts in a spreadsheet
       switches this off and the register stays where it was, publishable: what
       goes away is the management of the contract, not the disclosure of it. */
    needs: [qual('staff', 'finance'), qual('staff', 'procurement')],
    covers: ['Contract Management', 'Contracts'],
  },
  {
    key: 'registers', side: 'staff', label: 'Registers',
    blurb: 'The cemetery register with its plots, rights of burial, interments and memorials; leases, licences and permissive occupancies with their rent schedules, options, rent reviews and obligations; and the legal document register with its action dates, original locations and version chains.',
    /* It needs CUSTOMERS because the holder of a right of burial, the lessee and
       the party to a deed are all in the customer register, PROPERTY because a
       lease is over council land and a deed is about a parcel, and FINANCE
       because a cemetery fee and a quarter's rent are invoiced through accounts
       receivable rather than through anything this module keeps. A council with
       no cemetery and no tenants switches this off and loses the menu, the
       routes and the four date watches in one act; what is already in the
       register stays in the database, and the register of interments is never
       deleted by anything. */
    needs: [qual('staff', 'customers'), qual('staff', 'property'), qual('staff', 'finance')],
    covers: ['Cemetery Management', 'Leases and Licences', 'Legal Documents', 'Registers'],
  },
  {
    key: 'water', side: 'staff', label: 'Water Billing',
    blurb: 'Water schemes and tariffs, meters, readings, consumption billing, leak alerts and the state return.',
    /* It needs FINANCE because a billing run posts a journal to the water fund,
       RATES because a water account hangs off a rate assessment and follows the
       ratepayer when the land is sold, and property and customers underneath
       both. A council with no water business switches this off and loses the
       menu, the routes and the alerts in one act. */
    needs: [qual('staff', 'customers'), qual('staff', 'property'), qual('staff', 'rates'), qual('staff', 'finance')],
    covers: ['Water Billing'],
  },
  {
    key: 'waste', side: 'staff', label: 'Waste Bookings',
    blurb: 'Bulky waste bookings, kerbside collection rounds and the waste noticeboard.',
    needs: [qual('staff', 'customers'), qual('staff', 'finance')], covers: ['Waste Bookings'],
  },
  {
    key: 'venue', side: 'staff', label: 'Venues and Fields',
    blurb: 'Venue and sports field hire, the booking calendar and the driving range.',
    needs: [qual('staff', 'customers'), qual('staff', 'finance')],
    covers: ['Venues & Fields', 'Driving Range'],
  },
  {
    key: 'permits', side: 'staff', label: 'Permits and Approvals',
    blurb: 'Permit applications, conditions, inspections, bonds and the permits a council issues.',
    needs: [qual('staff', 'customers'), qual('staff', 'finance')], covers: ['Permits & Approvals'],
  },
  {
    /* ---- PARKING IS ITS OWN MODULE ------------------------------------
       It shipped as a set of screens inside Permits & Approvals, on the
       argument that one switch could then never disagree with another. That
       was the wrong trade. A parking scheme is not shaped like a permit: it
       is drawn on streets, counted per dwelling, proved against the rates
       record, and read at the kerb by an officer who must never see the
       permit register. Councils buy it, staff it and switch it on
       separately from food premises approvals.

       It still NEEDS permits, because a parking permit IS a permit: it uses
       the permit number, the lifecycle, the fee ledger and the event
       history rather than carrying copies of them. The dependency says what
       is true — parking is built on permits — while the separate switch
       lets a council run permits without parking, which is the common
       case. */
    key: 'parking', side: 'staff', label: 'Parking Permits',
    blurb: 'Resident, visitor and carer parking permits: the areas and streets they cover, proving the applicant lives there, and the registration check an officer makes at the kerb.',
    needs: [qual('staff', 'customers'), qual('staff', 'property'), qual('staff', 'permits')],
    covers: ['Parking Permits'],
  },
  {
    /* INFRINGEMENTS IS ITS OWN SWITCH, not a corner of parking. A council
       issues penalty notices for unregistered dogs, illegal dumping and food
       premises as well as for parking, and the register is run by the
       regulatory team rather than by the people who issue permits. It needs
       FINANCE because the penalty is money the council is owed and is
       receipted through the one fee ledger, and CUSTOMERS because a notice is
       against a person or a company in the register. A council that does not
       issue notices switches this off and loses the menu and the routes; what
       has already been issued stays in the database. */
    /* COMPANION ANIMALS, beside infringements because the two are worked by the
       same people and because most of a council's animal enforcement ends in a
       penalty notice. It needs CUSTOMERS, because an animal belongs to somebody
       on the register, PROPERTY, because it is kept at an address and the
       declaration is reached from a property file, and FINANCE, because a
       registration, an annual permit and a pound release are all money through
       the one fee ledger.

       A council that contracts its ranger service out still runs this register:
       the Companion Animals Act makes it the council's, whoever drives the van.
       Switching it off loses the menu and the routes; what is already on the
       register stays in the database. */
    key: 'animals', side: 'staff', label: 'Companion Animals',
    blurb: 'The animal register with its microchip and desexing records, lifetime registration and annual permits, the dangerous dog declaration as the process the Act makes it, dog attacks and nuisance reports, the pound from seizure to outcome with its statutory holding period, and the figures the annual return is built from.',
    needs: [qual('staff', 'customers'), qual('staff', 'property'), qual('staff', 'finance')],
    covers: ['Companion Animals'],
  },
  {
    key: 'infringements', side: 'staff', label: 'Infringements',
    blurb: 'Penalty notices: the offence catalogue and its statutory amounts, issuing and serving a notice, the review a recipient may ask for, nominating the driver, and the referral for enforcement.',
    needs: [qual('staff', 'customers'), qual('staff', 'finance')],
    covers: ['Infringements'],
  },
  {
    /* ORDERS AND NOTICES IS ITS OWN MODULE AND NOT PART OF PLANNING, which is
       the decision worth recording here because planning officers give the most
       of them. A health inspector ordering a food premises to be cleaned, a
       ranger in front of an unfenced pool and a building surveyor looking at a
       retaining wall are all giving orders, under their own Acts, and a
       register that lived inside Building & Planning would be one that three of
       those four could not reach.

       It needs CUSTOMERS, because an order is given to somebody and the cost of
       work the council carries out is recovered from them; PROPERTY, because
       almost every order is about land and because the property register is
       what the entry-basis refusal is checked against; and FINANCE, because
       that recovery is a charge in the one ledger. */
    key: 'orders', side: 'staff', label: 'Orders and Notices',
    blurb: 'The council-wide register of regulatory orders: a catalogue of order types the council confirms against its own Acts, the notice of intention and the period for representations, the decision on them, the order with its reasons, service on every party, compliance inspections, the appeal to the Land and Environment Court, and work the council carries out itself with the cost recovered.',
    needs: [qual('staff', 'customers'), qual('staff', 'property'), qual('staff', 'finance')],
    covers: ['Orders & Notices'],
  },
  {
    /* FOOD AND HEALTH INSPECTIONS IS SEPARATE FROM PERMITS, which is the
       decision worth recording here because a food business registration is a
       permit and the two look like one module from a distance. They come apart
       on their shape: a permit is applied for, decided and renewed, and a
       premises is inspected on a cycle for as long as it trades. A premises
       KEEPS the link to its permit, so the registration and the inspection
       history are one file to open, but the program that decides when an
       officer walks in is not a renewal date.

       IT DOES NOT GIVE NOTICES. An improvement notice and a prohibition order
       are regulatory orders and are given in Orders & Notices, which is why
       that module is a dependency: enforcement leaves here and lands there, and
       a council with two places to give a notice from would have two registers
       and one of them would be the one nobody checked.

       It needs CUSTOMERS, because a premises belongs to a proprietor who is
       charged and who sees it in the app; PROPERTY, because it is at an address
       and is reached from the property file; FINANCE, because a re-inspection
       and a rating review are charges in the one ledger; and PERMITS, because
       the registration a premises trades under is one. */
    key: 'health', side: 'staff', label: 'Food and Health Inspections',
    blurb: 'Regulated premises and the inspection program over them: food shops, hairdressers, skin penetration premises, public pools, cooling towers, mortuaries, caravan parks and boarding houses, each in a risk class that sets how often it is seen, the inspection with its findings against the assessment areas, the score those findings produce and the band the council’s own thresholds put it in, the certificate for the window, the review a business may ask for on four grounds and which somebody other than the inspecting officer has to decide, and the figures an annual return is built from.',
    needs: [qual('staff', 'customers'), qual('staff', 'property'), qual('staff', 'finance'),
            qual('staff', 'permits'), qual('staff', 'orders')],
    covers: ['Food & Health Inspections'],
  },
  {
    /* TWO REGISTERS IN ONE MODULE, and the reason is not that they are both
       "compliance". It is that THE COUNCIL DID NOT WRITE EITHER DOCUMENT. A
       pool certificate of compliance can be issued by a private certifier; an
       annual fire safety statement is issued by the owner on the assessment of
       an accredited practitioner the council has never met. In both halves the
       register fills up with documents somebody else wrote, and the council's
       real powers are exactly two: the clock, and the order. So both halves are
       built around when the next one is due and who signed the last one, with
       the signer's accreditation kept as a snapshot.

       They stay TWO registers inside it because a pool certificate is produced
       by an inspection the council often does itself, and a statement is
       received and never inspected. One table would give each half a screen of
       fields the other never fills in.

       It needs CUSTOMERS, because both documents belong to an owner who is
       charged and who sees them in the app; PROPERTY, because both are about a
       place; FINANCE, because the fees are in the one ledger; PERMITS, because
       a pool barrier approval is one; PLANNING, because a fire safety schedule
       is created by a consent; and ORDERS, because a direction to a pool owner
       and a fire safety order both leave here and land there. */
    key: 'poolfire', side: 'staff', label: 'Pool & Fire Safety',
    blurb: 'Two registers a council has to keep and chase: every swimming pool and spa in the area, which class of premises it is at, its inspection and the certificate of compliance that follows one with a real expiry date on it, the notice of non-compliance with the steps required, and the exemption that says a barrier may lawfully stay as it is; and every building with a fire safety schedule, the measures on that schedule with the standard each has to perform to, the annual and supplementary statements an owner lodges, and what the council found wrong with one before it accepted it.',
    needs: [qual('staff', 'customers'), qual('staff', 'property'), qual('staff', 'finance'),
            qual('staff', 'permits'), qual('staff', 'planning'), qual('staff', 'orders')],
    covers: ['Pool & Fire Safety'],
  },
  {
    /* FIELD INSPECTIONS (13c). Capture on a phone or tablet with no signal.
       It needs PROPERTY, because every visit is at a place; what each capture
       may file is decided by the module it files into, under that module's own
       switch and permissions. */
    key: 'field', side: 'staff', label: 'Field Inspections',
    blurb: 'Inspectors capture building, ranger, food, pool and fire safety visits on a phone or tablet with no signal, with photographs and location, and send them when back online. Building and ranger results file into their records; the rest wait for the office.',
    needs: [qual('staff', 'property')],
    covers: ['Field Inspections'],
  },
  {
    key: 'planning', side: 'staff', label: 'Building and Planning',
    blurb: 'Development applications, certificates, determinations and developer contributions.',
    needs: [qual('staff', 'customers'), qual('staff', 'property'), qual('staff', 'finance')],
    covers: ['Building & Planning', 'Developer Contributions'],
  },
  {
    /* COUNCIL SERVICES (14 November, Changes for Claude v4): the licences,
       accounts, bookings and memberships a council runs that are not modules
       of their own (utility accounts, registry and licensing, council
       enterprises), from the service pack or added by the council. Customers because every record is held by one, finance
       because the fees and billing runs are invoiced through accounts
       receivable. */
    key: 'councilsvc', side: 'staff', label: 'Utilities, Registry & Enterprises',
    blurb: 'The services no other module handles: utility accounts billed from meter readings (electricity, telephone and internet), registry and licensing (vehicle registration, driver licences, photo identity cards, business names, land titles, workers compensation, liquor licences) and council trading enterprises (bonded liquor store, ship-to-shore cargo, airport charges, treated timber, community radio). Each service type is confirmed by the council before it is used.',
    needs: [qual('staff', 'customers'), qual('staff', 'finance')], covers: ['Utilities, Registry & Enterprises'],
  },
  {
    key: 'appointments', side: 'staff', label: 'Appointments',
    blurb: 'Appointments with an officer, the diary behind them and the counter queue.',
    needs: [qual('staff', 'customers')], covers: ['Appointments'],
  },
  {
    key: 'community', side: 'staff', label: 'Community Engagement',
    blurb: 'Consultations, submissions, stakeholder groups and the engagement register.',
    needs: [qual('staff', 'customers')], covers: ['Community Engagement'],
  },
  {
    key: 'governance', side: 'staff', label: 'Council Meetings',
    blurb: 'Meetings, agendas, business papers, minutes, decisions and the councillor register.',
    needs: [], covers: ['Council Meetings'],
  },
  {
    key: 'assets', side: 'staff', label: 'Assets',
    blurb: 'The asset register, condition, valuation and the works raised against an asset.',
    needs: [], covers: ['Assets'],
  },
  {
    key: 'kb', side: 'staff', label: 'Knowledge Base',
    blurb: 'The articles officers answer from, and the ones published to residents.',
    needs: [], covers: ['Knowledge Base'],
  },
  {
    key: 'itsm', side: 'staff', label: 'IT Service Management',
    blurb: 'The council’s own IT help desk: incidents, requests, problems, changes, releases and the IT asset register.',
    needs: [], covers: ['IT Service Management'],
  },
  {
    key: 'people', side: 'staff', label: 'People and Payroll',
    blurb: 'The organisation structure, payroll, leave, rostering, recruitment and work health and safety.',
    needs: [qual('staff', 'finance')], covers: ['People & Payroll'],
  },
  {
    key: 'finance', side: 'staff', label: 'Financials',
    blurb: 'The ledger, the fee catalogue, receipting, accounts receivable and payable, and cost allocation.',
    needs: [], covers: ['Financials', 'Fees & Charges', 'Accounts Receivable', 'Accounts Payable', 'Cost Allocation'],
  },
  {
    key: 'procurement', side: 'staff', label: 'Procurement',
    blurb: 'Purchase requisitions, orders, contracts and supplier performance.',
    needs: [qual('staff', 'finance')], covers: ['Procurement'],
  },
  {
    key: 'process', side: 'staff', label: 'Process Mapping',
    blurb: 'The process register, published maps, delegations and recorded runs.',
    needs: [], covers: ['Process Mapping'],
  },
  {
    key: 'notifications', side: 'staff', label: 'Notifications',
    blurb: 'Outbound notifications to residents and officers, and the consent behind them.',
    needs: [], covers: ['Notifications'],
  },
  {
    key: 'messaging', side: 'staff', label: 'Message Templates',
    blurb: 'The letters, resident notices and emails the council sends, and the letterhead they are built on.',
    needs: [], covers: ['Templates (letters, resident notices, letterhead, email account)'],
  },
  {
    /* The audit trail is evidence. A council that could switch it off could
       switch it off for the week that matters, so it is always on. Who may
       read it is a permission (audit.view), not a switch. */
    key: 'audit', side: 'staff', label: 'Audit Trail', alwaysOn: true,
    blurb: 'The sealed record of every change: enquiry and export, the accounts payable, purchasing and payroll audit reports, the integrity check and who exported what.',
    needs: [], covers: ['Audit Trail'],
  },
  {
    key: 'privacy', side: 'staff', label: 'Privacy and Erasure',
    blurb: 'Access requests, erasure requests and the privacy register behind them.',
    needs: [qual('staff', 'customers')], covers: ['Privacy & Erasure'],
  },
  {
    key: 'disposal', side: 'staff', label: 'Disposal and Holds',
    blurb: 'Retention sentencing, legal holds, disposal runs and the destruction register.',
    needs: [], covers: ['Disposal & Holds'],
  },
  {
    key: 'lowcode', side: 'staff', label: 'Reports, Forms and the Builders',
    blurb: 'Saved reports, the query builder, council forms, the form builder and custom navigation.',
    needs: [], covers: ['Reports', 'Query Builder', 'Forms', 'Form Builder', 'Navigation'],
  },

  /* ---- RESIDENT ----------------------------------------------------------
     These keys are the ones already stored under settings.residentApp.modules
     and already read by the resident app, so they are NOT renamed here. Each
     one names the staff module it is a front door to: a resident cannot lodge a
     permit into a module the council has switched off. */
  {
    /* THE ONE SWITCH THAT HIDES A TILE AND NOTHING ELSE, deliberately.
       Every other switch here closes a council SERVICE. This one would close a
       resident's own record of who the council thinks they are and how to reach
       them, and somebody whose rates notices are going to an address they left
       two years ago has to be able to fix that whatever a council has done to
       its app menu. So the tile can be taken off the home screen and the
       endpoints behind it stay open — which is why it carries no `needs` and is
       not marked alwaysOn: it is switchable, it just does less than the others.
       db/portaltest.js section 6k holds this in place from the other side. */
    key: 'account', side: 'resident', label: 'My Account',
    blurb: 'The tile for a resident’s own details. Switching it off takes the tile off the home screen only: a resident can always still read and correct the details the council holds for them.',
    needs: [],
  },
  {
    key: 'notifications', side: 'resident', label: 'Notifications',
    blurb: 'Push and email updates to a resident about their own records.',
    needs: [qual('staff', 'notifications')],
  },
  {
    key: 'service_requests', side: 'resident', label: 'Report a Problem', shownAs: 'Service Requests',
    blurb: 'Reporting a problem to the council, and following the request afterwards.',
    needs: [qual('staff', 'requests')],
  },
  {
    key: 'councillor_requests', side: 'resident', label: 'Councillor Requests',
    blurb: 'A councillor raising and following requests on behalf of residents.',
    needs: [qual('staff', 'requests'), qual('staff', 'governance')],
  },
  {
    key: 'permits', side: 'resident', label: 'Apply for a Permit', shownAs: 'Permits',
    blurb: 'Applying for, paying for, amending and withdrawing a permit.',
    needs: [qual('staff', 'permits')],
  },
  {
    /* Its own door in the resident app for the same reason it has its own
       menu for staff, and one that matters more here: a resident looking for
       a parking permit looks for "parking", not for "permits". Buried one
       level down behind a general permit list, the commonest thing a council
       issues to a resident was the hardest thing in the app to find. */
    key: 'parking_permits', side: 'resident', label: 'Parking Permits',
    blurb: 'Applying for a resident, visitor or carer parking permit, proving the address, carrying the permit and activating a visitor day.',
    needs: [qual('staff', 'parking')],
  },
  {
    /* A RESIDENT CAN READ AND PAY THEIR OWN PENALTY NOTICE, and the reason this
       is a module of its own rather than a line on the rates screen is that it
       is the one thing in this app a person opens while they are annoyed. What
       they want is four facts - what the offence was, when and where, what is
       owed, and by when - and then either to pay it or to find out how to ask
       the council to look at it again. Giving them that is also in the council's
       interest: a notice paid in the app is a notice nobody rings about and
       nobody has to refer.

       THERE IS NO FORM FOR THE REVIEW, deliberately. A review is a submission
       with a statutory decision attached, and a product that quietly accepted
       one into a table nobody watches would have taken away the person's right
       without anybody deciding anything. The screen shows the council's own
       wording for how to ask instead, which a council edits in Infringement
       Settings.

       A council that contracts its enforcement out and runs no register here
       switches this off; what has already been issued stays in the database. */
    /* A RESIDENT SEES THEIR OWN ANIMALS, and the reason this is worth a module
       is the question they actually ring about: "is my dog registered?" A
       council answering that on the telephone is a council paying somebody to
       read a screen aloud. What they get here is the animal, its microchip
       number, whether it is registered for life, when an annual permit expires,
       and what is owed, with the registration payable by card.

       WHAT THEY DO NOT GET is anything about anybody else, and two things about
       their own animal: a dog attack report, because it names an injured person
       and often a child, and the pound record, because an animal in a pound is
       a conversation to have with a person rather than a row to read. The
       portal does not read either table at all. */
    key: 'animals', side: 'resident', label: 'My Animals', shownAs: 'Animals',
    blurb: 'Seeing the animals registered to them, their microchip numbers, whether each one is registered for life, when an annual permit expires, and paying a registration or a renewal by card.',
    needs: [qual('staff', 'animals')],
  },
  {
    key: 'infringements', side: 'resident', label: 'My Penalty Notices', shownAs: 'Penalty Notices',
    blurb: 'Reading a penalty notice issued to them - the offence, the date, the place, what is owed and by when - paying it by card, and the council\'s own wording for how to ask for a review.',
    needs: [qual('staff', 'infringements')],
  },
  {
    /* THE RESIDENT SIDE OF ORDERS IS THE PART THAT CHANGES SOMEBODY'S DAY. A
       person given a fortnight to make representations should not have to find
       the right mailbox inside the fortnight, so they can read what is proposed
       and answer it in the app, and what they write lands as a representation
       in the register where the council has to consider it.

       WHAT IS DELIBERATELY NOT THERE is the complainant. An order very often
       begins with a neighbour's report, and the link to the service request is
       kept for the council's own file. No resident route projects it: a
       recipient who can see which request produced the order against them can
       work out who reported them, and in a neighbour dispute that is the fact
       that escalates it. */
    key: 'orders', side: 'resident', label: 'My Orders and Notices', shownAs: 'Orders & notices',
    blurb: 'Reading an order or a notice of intention given to them: what it requires, by when, the reasons the council gave, whether the council has recorded it as complied with, and what is owed where the council carried out the work. While the period is open they can make representations in the app, and the council has to consider them.',
    needs: [qual('staff', 'orders')],
  },
  {
    /* THE SEVEN DAYS ARE THE REASON THIS EXISTS. A business that is scored has
       a short window to ask the council to review the score, and the afternoon
       spent finding the right form is a material part of it. So the proprietor
       reads the inspection, sees the window and the date it closes, and asks in
       the app; what they write lands on the register as the submission the
       council's reasons have to answer.

       THE FINDINGS ARE PROJECTED, each with its points, which looks generous
       and is simply what the business was already given: the officer leaves the
       report on the premises, and the whole scheme rests on a proprietor being
       able to see what cost them the points. What is left out is the officer's
       name and the council's internal file note.

       WHAT IS DELIBERATELY NOT THERE is any other business's rating. The list a
       council may publish is prepared on the staff side and published by the
       council itself; a resident route that returned every premises in the area
       would be a public register wearing a login. Nor is there a toggle for the
       consent to publish: that is an agreement given to the council and
       recorded by an officer, and a switch in an app would be an opt-out
       exercised in the week a premises scored badly. */
    key: 'health', side: 'resident', label: 'My Premises', shownAs: 'My premises',
    blurb: 'A proprietor reading their own premises: when it is next due to be inspected, each inspection with what the officer found and the points against it, the current score and band, whether a certificate has been issued and that it has no expiry date, and what an inspection fee has left owing. While the window is open they can ask the council to review a score, on the grounds the council accepts, and pay an inspection fee by card.',
    needs: [qual('staff', 'health')],
  },
  {
    /* TWO RESIDENT TILES ON ONE STAFF MODULE, which is the same arrangement
       waste bookings and the noticeboard have, and here it is not a convenience.
       A pool owner and the managing agent of a strata building are different
       people with different questions, and one tile called "pool and fire
       safety" would be a tile neither of them recognises as theirs.

       THE DATE IS THE WHOLE SCREEN. What an owner comes here for is when the
       certificate runs out, because an expired one is the thing that stops a
       sale, and nobody is told it has expired by anybody. They also get the
       notice of non-compliance in full, WITH THE STEPS REQUIRED, because that
       is the document the council already gave them and an app that showed
       "does not comply" and nothing else would make a telephone call the only
       way to find out what to do.

       WHAT IS DELIBERATELY NOT THERE is the officer's name, on the same
       reasoning as an order and a penalty notice; the council's internal file
       note; and any other property's pool. There is no form to request an
       exemption either: an exemption is a decision a council makes on grounds
       it records, and a button in an app would make it look like something an
       owner applies for and is entitled to. */
    key: 'pools', side: 'resident', label: 'My Pool', shownAs: 'My pool',
    blurb: 'A pool owner reading their own pool: whether the council holds a current certificate of compliance and the day it runs out, when the pool is next due to be inspected, what the last inspection found and what has to be done about it, whether the council has recorded the pool as registered on the state register, and whether anything is owed. The screen also answers the question they came for, which is whether the property can be sold or leased on what the council holds.',
    needs: [qual('staff', 'poolfire')],
  },
  {
    /* THE AGENT'S TILE, AND IT IS ABOUT A DATE AND A LIST. What a managing agent
       needs is when the next statement is due, what the schedule says each
       measure has to perform to (because that is what they have to brief a
       practitioner against), and whether the last one was accepted or returned
       and why.

       THERE IS NO LODGEMENT FORM BY DEFAULT and that is the one default in this
       module worth explaining. A statement is a legal instrument with a
       practitioner's assessment behind it, most councils take it as a signed
       document, and a council that has not decided how it wants them should not
       have an app accepting them. The council can switch lodgement on. */
    key: 'fire_safety', side: 'resident', label: 'Fire Safety', shownAs: 'Fire safety',
    blurb: 'An owner or managing agent reading a building that owes the council a fire safety statement: when the next one is due, what the fire safety schedule says each essential measure has to perform to, which measures are critical and carry a shorter interval, every statement already lodged and whether the council accepted or returned it with the reason, and the owner’s two separate obligations to give a copy to Fire and Rescue NSW and to display one in the building.',
    needs: [qual('staff', 'poolfire')],
  },
  {
    /* SUNDRY INVOICES, WHICH IS THE QUIETEST TILE HERE AND THE ONE THAT SAVES
       THE MOST TELEPHONE CALLS. A council's accounts receivable team takes the
       same four questions all day: what do I owe, can I have a copy, I think
       this is wrong, and I cannot pay it all at once. The last two are the ones
       that change what the council does, because a query stops an invoice
       ageing and an arrangement asked for takes the debtor out of the recovery
       run while it is decided. A council that only took those at the counter is
       a council whose recovery run writes to people who are already trying.

       ASKING TO PAY BY INSTALMENTS IS OFF UNTIL THE COUNCIL TURNS IT ON, and
       asking a question about an invoice is on. The difference is what the
       council is agreeing to: a question costs it an answer, and an
       arrangement is a decision not to collect now, which some councils want
       taken by a person on the telephone. Both say what to do instead when they
       are off, rather than showing a button that fails. */
    key: 'invoices', side: 'resident', label: 'Invoices and Accounts', shownAs: 'My invoices',
    blurb: 'A debtor reading their own sundry account: every invoice the council has raised against them with what is still owing and when it fell due, the invoice itself line by line, their statement of account as a PDF, and what any arrangement to pay has left to run. They can ask a question about an invoice, which stops the council chasing that one while it answers, ask to pay by instalments where the council takes those through the app, and pay the account by card in part or in full.',
    needs: [qual('staff', 'finance')],
  },
  {
    key: 'venue_bookings', side: 'resident', label: 'Book a Venue', shownAs: 'Venue Bookings',
    blurb: 'Checking availability, booking a venue or field and paying for it.',
    needs: [qual('staff', 'venue')],
  },
  {
    key: 'waste_bookings', side: 'resident', label: 'Waste Bookings',
    blurb: 'Booking a bulky waste collection and seeing the kerbside calendar.',
    needs: [qual('staff', 'waste')],
  },
  {
    key: 'waste_noticeboard', side: 'resident', label: 'Waste Noticeboard', shownAs: 'iWasteless Noticeboard',
    blurb: 'The giveaway and reuse noticeboard a council runs beside its waste service.',
    needs: [qual('staff', 'waste')],
  },
  {
    key: 'rates', side: 'resident', label: 'Rates', shownAs: 'My Rates',
    blurb: 'Viewing a rate notice, paying rates, direct debit and applying for hardship.',
    needs: [qual('staff', 'rates')],
  },
  {
    key: 'properties', side: 'resident', label: 'My Properties',
    blurb: 'The properties a resident owns or occupies, and what is attached to them.',
    needs: [qual('staff', 'property')],
  },
  {
    key: 'appointments', side: 'resident', label: 'Book an Appointment', shownAs: 'Appointments',
    blurb: 'Booking time with an officer at the council’s counter.',
    needs: [qual('staff', 'appointments')],
  },
  {
    key: 'consultations', side: 'resident', label: 'Have Your Say', shownAs: 'Community Consultations',
    blurb: 'Open consultations and the submissions a resident makes to them.',
    needs: [qual('staff', 'community')],
  },
  {
    key: 'development_applications', side: 'resident', label: 'Development Applications',
    blurb: 'Following a development application or complying development certificate the council holds, and paying its fees. Lodgement stays with the NSW Planning Portal.',
    needs: [qual('staff', 'planning')],
  },
  {
    key: 'council_services', side: 'resident', label: 'Utilities, Registry & Enterprises',
    blurb: 'Applying for a utility account, a registration or licence, or one of the council’s enterprise services, and seeing the ones a resident holds.',
    needs: [qual('staff', 'councilsvc')],
  },
  {
    key: 'council_forms', side: 'resident', label: 'Council Forms',
    blurb: 'The council’s own published forms, lodged from the app.',
    needs: [qual('staff', 'lowcode')],
  },
];

/* =============================================================================
 * WHERE A RESIDENT MODULE APPEARS, which is a different question from whether
 * it is switched on.
 *
 * The resident app offers a module in two places: a tile on the home screen and
 * a row in the menu behind the hamburger. Councils want different answers for
 * different modules. The three or four things a resident does every month belong
 * on the home screen; the ones they do once belong in the menu, where they do
 * not push the common ones below the fold. Until now it was all of them in both
 * places, and a council with fourteen modules had a home screen nobody could
 * scan.
 *
 * THIS IS PRESENTATION AND NOTHING ELSE. A module shown only in the menu is
 * fully usable: its routes answer, its notifications arrive, its deep links
 * open. The server never gates an endpoint on placement, because a module that
 * worked from one door and not the other would be a product where the same
 * resident gets a different answer depending on how they got there. Switching a
 * module OFF is what closes the doors, and that is a separate switch with a
 * separate warning.
 *
 * ABSENT MEANS BOTH, for the same reason absent means on: a council upgrading
 * into this feature has an empty map and must not wake up with an empty home
 * screen.
 *
 * NEITHER IS NOT ALLOWED TO BE SILENT. A module in neither place cannot be
 * reached, which is indistinguishable from off except that the switch still says
 * On. So the overview reports it, the screen refuses to leave a module there,
 * and the one honest way to make a module unreachable stays the On/Off switch
 * that says what it costs.
 * ===========================================================================*/

export type Placement = { home: boolean; menu: boolean };

/** What an administrator stored, defaulted. Absent means both. */
export function placementOf(stored: Record<string, any> | null | undefined, key: string): Placement {
  const v = (stored || {})[key];
  if (!v || typeof v !== 'object') return { home: true, menu: true };
  return { home: (v as any).home !== false, menu: (v as any).menu !== false };
}

/** A clean placement map: only key-shaped keys, only booleans. */
export function cleanPlacement(body: any): Record<string, Placement> {
  const out: Record<string, Placement> = {};
  for (const [k, v] of Object.entries((body ?? {}) as Record<string, any>)) {
    if (!/^[a-z0-9_]{1,40}$/.test(k) || !v || typeof v !== 'object') continue;
    out[k] = { home: (v as any).home !== false, menu: (v as any).menu !== false };
  }
  return out;
}

/* ---- Lookups --------------------------------------------------------------- */

const BY_QUAL = new Map(MODULE_SWITCHES.map((m) => [qual(m.side, m.key), m]));

export const moduleSwitch = (side: Side, key: string) => BY_QUAL.get(qual(side, key));
export const switchesFor = (side: Side) => MODULE_SWITCHES.filter((m) => m.side === side);

/** Everything that names this module in `needs`, directly or through another. */
export function dependentsOf(q: string): string[] {
  const out = new Set<string>();
  let frontier = [q];
  while (frontier.length) {
    const next: string[] = [];
    for (const m of MODULE_SWITCHES) {
      const mq = qual(m.side, m.key);
      if (out.has(mq) || mq === q) continue;
      if (m.needs.some((n) => frontier.includes(n))) { out.add(mq); next.push(mq); }
    }
    frontier = next;
  }
  return [...out];
}

export type ModuleMaps = { staff: Record<string, boolean>; resident: Record<string, boolean>; placement?: Record<string, Placement> };

/**
 * What is actually on.
 *
 * A module is on when nothing switched it off AND everything it needs is on,
 * applied repeatedly until it settles, so a chain (resident rates needs staff
 * rates, which needs staff finance) goes off all the way down from one switch.
 *
 * ABSENT MEANS ON. That is the contract the resident switches already shipped
 * with, and it is the only safe default: a council upgrading into this feature
 * has an empty map and must not wake up with its product switched off.
 *
 * `alwaysOn` wins over the stored map, because a switch nobody can reach is
 * worse than a switch nobody can set.
 */
export function effectiveModules(maps: Partial<ModuleMaps> | null | undefined): Record<string, boolean> {
  const stored = (side: Side, key: string) => {
    const m = (side === 'staff' ? maps?.staff : maps?.resident) || {};
    return m[key] !== false;
  };
  const on: Record<string, boolean> = {};
  for (const m of MODULE_SWITCHES) on[qual(m.side, m.key)] = m.alwaysOn ? true : stored(m.side, m.key);
  // Settle. One pass per module is always enough for a graph this size, and the
  // loop is bounded rather than `while (changed)` so a dependency cycle
  // introduced by mistake cannot hang a request. The suite proves there is none.
  for (let i = 0; i < MODULE_SWITCHES.length; i++) {
    let changed = false;
    for (const m of MODULE_SWITCHES) {
      const q = qual(m.side, m.key);
      if (!on[q] || m.alwaysOn) continue;
      if (m.needs.some((n) => on[n] === false)) { on[q] = false; changed = true; }
    }
    if (!changed) break;
  }
  return on;
}

/**
 * What switching `q` off would take with it, given where the switches are now.
 *
 * Only what is on TODAY and would be off AFTERWARDS, because a warning that
 * lists things already switched off is a warning people learn to dismiss.
 */
export function wouldAlsoGoOff(maps: Partial<ModuleMaps>, q: string): string[] {
  const before = effectiveModules(maps);
  const m = BY_QUAL.get(q);
  if (!m || m.alwaysOn) return [];
  const next: ModuleMaps = {
    staff: { ...(maps.staff || {}) },
    resident: { ...(maps.resident || {}) },
  };
  (m.side === 'staff' ? next.staff : next.resident)[m.key] = false;
  const after = effectiveModules(next);
  return Object.keys(after).filter((k) => k !== q && before[k] && !after[k]);
}

/** The label for a qualified key, for a message a person reads. */
export function labelOf(q: string): string {
  const m = BY_QUAL.get(q);
  if (!m) return q;
  return m.side === 'resident' ? `${m.label} (resident app)` : m.label;
}

/**
 * A clean boolean map. Keys this catalogue does not know about are KEPT, as
 * long as they are shaped like a key: a council that stored a switch an older
 * build offered must not have it silently dropped by a newer one saving the
 * screen, because the switch would come back on and nobody would be told.
 */
export function cleanMap(body: any): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries((body ?? {}) as Record<string, any>)) {
    if (!/^[a-z0-9_]{1,40}$/.test(k)) continue;
    out[k] = !!v;
  }
  return out;
}
