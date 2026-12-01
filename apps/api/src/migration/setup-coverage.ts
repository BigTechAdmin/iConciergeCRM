/* =============================================================================
 * setup-coverage.ts — HOW EVERY MODULE IS SET UP, declared once.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 *
 * "Set Up Your Council" is the screen a council spends its first fortnight on,
 * and until now it could only tell an operator about the datasets that happened
 * to have a loader. A module with no loader simply did not appear. There was no
 * difference, on the screen or anywhere else, between:
 *
 *   - a module that needs no file because its configuration is a dozen
 *     decisions somebody makes on a screen, and
 *   - a module whose council really does hold four hundred rows somewhere, for
 *     which nobody ever wrote the loader.
 *
 * Both looked like silence. That is how six modules were built in October with
 * forty-eight loaders between them and not one for any of the sixty-three new
 * screens: nothing was watching, because nothing knew what the full list was
 * supposed to be.
 *
 * So the full list is written down here. Every switchable staff module is in
 * exactly one of two states, and the suite (db/onboardingmodulestest.js) fails
 * the build if a module is in neither:
 *
 *   1. IT HAS LOADERS. Derived, not declared: the loader names its module and
 *      that is the whole of it. Nothing to keep in step.
 *
 *   2. IT IS SET UP ON A SCREEN, and is named below WITH THE REASON. The reason
 *      is the point. "No loader" is not an answer; "a council has between four
 *      and nine of these and each one carries a decision rather than a value"
 *      is an answer, and it is one an operator can be shown.
 *
 * A module may be in state 1 and still have configuration left on a screen: a
 * parking scheme loads its areas, streets and fees and then somebody sets the
 * fifteen rules of each permit type by hand. Those are `alsoOnScreen` notes.
 * They are advice to an operator rather than a gap.
 *
 * ---- WHAT THE RESIDENT SIDE INHERITS ---------------------------------------
 *
 * A resident module is a front door onto a staff module, and the catalogue says
 * which. There is nothing separate to load for the resident app: a parking
 * permit a resident applies for is the staff parking scheme seen from the
 * street. So a resident module is covered when the staff module it fronts is
 * covered, and the suite checks exactly that, which is what stops a resident
 * door being opened onto a register nobody can fill.
 * ===========================================================================*/
import { MODULE_SWITCHES, type ModuleSwitch } from '../config/modules.catalogue';

export interface ScreenSetup {
  /** The staff module key, as the authorisation guard spells it. */
  readonly module: string;
  /** Where an operator goes. Written as a person reads a menu, not as a URL. */
  readonly where: string;
  /** Why there is no file to load. This is the part that has to be true. */
  readonly why: string;
}

/**
 * The modules with NO loader at all, each with the reason.
 *
 * Adding a module to this list is a decision somebody has to be able to defend
 * on a day a council asks "so how do I get my four hundred of these in?". The
 * test does not check the reason, because no test can; what it checks is that a
 * reason was written, which is the part that makes the decision visible.
 */
export const MODULE_SETUP_ON_SCREEN: readonly ScreenSetup[] = [
  {
    module: 'councilsvc',
    where: 'Utilities, Registry & Enterprises, then Setup and Maintenance, Service Types and Service Packs',
    why: 'The service types come from the service pack or are added on the screen, and every one has to be confirmed by the council before it is used, because the fee, the term and the rule it relies on are the council\'s to state and not something a file should assert. The records themselves (a licence, an account, a booking) are lodged as they arise; a council moving from another system enters its current holders as it renews them, so each one is checked against the confirmed fee rather than carried across on old figures.',
  },
  {
    module: 'process',
    where: 'Process Mapping, then the Process Register',
    why: 'A process map is drawn, not loaded. A council that has them holds them as diagrams in a document library, which is not a format any loader can read into steps, decisions and delegations, and a council that does not have them is building them here for the first time. The register starts empty for everybody and that is the honest state.',
  },
  {
    module: 'notifications',
    where: 'Notifications, then Settings and Consent',
    why: 'What a council configures here is which events notify a resident and by which channel, which is one screen of switches. The notifications themselves are a log of what was sent, and loading somebody else\'s send log would put a claim in this council\'s record that this council cannot stand behind. Consent is never loaded for the same reason and a stronger one: consent is a thing a person gave, and importing it is asserting that they gave it.',
  },
  {
    module: 'privacy',
    where: 'Privacy and Erasure, then the Privacy Register',
    why: 'An access request and an erasure request are live statutory matters with a clock running on each one. A council at go-live has a handful open, and each one is entered with its received date so the clock is right, which is a two-minute job done by the records officer who is already holding the file. Closed ones stay in the old system as the record of what was decided, because an erasure certificate is evidence and re-keying it would produce a second document saying the same thing with a different date on it.',
  },
  {
    module: 'audit',
    where: 'Administration, then Audit Trail',
    why: 'There is nothing to load and nothing to set up, on purpose. The audit trail is the record of what was done in this system, so it starts on the day the system does: the upgrade fingerprints and seals whatever is already there, and every change after that is sealed as it happens. Loading the old system\'s audit history into it would be a set of rows this system never saw being made, sealed as if it had, which is exactly the kind of record a trail exists to refuse. The old system\'s history stays in the old system, or in the council\'s records store, as the evidence for the years before go-live. The one thing a council does here is assign the Auditor role on the Users screen to whoever reads the trail.',
  },
  {
    module: 'animals',
    where: 'Companion Animals, then the Animal Register, and Fees and Charges for the registration figures',
    why: 'There is no loader and that is the one entry in this list most likely to be argued with, so here is the reasoning. A council\'s companion animal register is NOT ITS OWN RECORD: since 2006 the register of NSW companion animals has been the Office of Local Government\'s, and a council transacts on it rather than holding it. What a council has locally is a working copy, usually extracted from the OLG system or from whatever product it used before, and the authoritative data is a download away from the people who actually own it. Loading a stale extract of somebody else\'s register, and then having staff work from it, is how a council comes to tell a resident their dog is unregistered when the OLG says it is. So the right first move at cutover is to take a current extract from the OLG and bring it in THROUGH the generic import, mapping microchip number, species, desexing and owner, and this is written down here rather than being offered as a one-click loader that would imply the file was the council\'s own. The REGISTRATION FIGURES are entered in Fees and Charges from the current regulation, per financial year, including the two that are nil: a working dog on rural land and an assistance animal are exempt under the Act, and entering their nil figure is how a council shows the exemption was deliberate rather than forgotten. THE POUND AND THE DECLARATIONS ARE NEVER LOADED, for a stronger reason than convenience. An impounding record asserts that this council seized an animal on a day and did one specific thing with it, and a declaration asserts that this council served a notice, considered an objection and made a statutory decision with an appeal attached. A council cannot import either of those from another system and then stand behind them: what it does is let the old system run its open matters down and record every new one here.',
  },
  {
    module: 'infringements',
    where: 'Infringements, then Offences and Penalties, and then Fees and Charges for the amounts',
    why: 'Two different things are being asked here and the answer to each one is no file. THE OFFENCE CATALOGUE ships with the product: the twenty offences a council\'s own officers issue, across parking, companion animals, waste, the environment, food and health, and the council\'s own approvals, each naming the Act and the provision a notice has to carry. What it deliberately ships with is NO AMOUNTS, because a penalty is set by regulation and changes in the week before 1 July, so a figure built into a product is stale the day it ships and a notice issued for the wrong amount cannot be enforced. The amounts are entered against each offence\'s fee, per financial year, in Fees and Charges, which is where the same finance team already keeps every other "what applies this year", and the readiness check on the Modules screen counts how many are ready. A council adds its own local-law offences on the screen, which is usually none to three. THE NOTICES THEMSELVES ARE NOT LOADED, and that is the decision worth defending. A penalty notice is a legal instrument: importing one asserts that it was served on a named person on a named day, which starts a statutory clock this council would then be enforcing on somebody else\'s evidence, and the money on it has to reconcile into a ledger that has already been signed off. What a council actually does at cutover is let the old system run its open notices down to payment or referral, because a referred notice is being enforced by Revenue NSW and not by either product, and write every new notice here from the day it goes live. A loader would offer to do something a council should not do.',
  },
  {
    module: 'orders',
    where: 'Orders and Notices, then Order Types, and the Order Settings beside them',
    why: 'TWO THINGS HAVE TO BE DONE HERE BEFORE THE FIRST ORDER AND NEITHER OF THEM IS A FILE. THE CATALOGUE SHIPS, with the order types a council works with and with the Environmental Planning and Assessment Act’s development control orders carrying their Schedule and Part, and it ships UNCONFIRMED and mostly without provisions. That is the one place in this product that asks a council to tick something before it can work, and the reason is worth stating plainly: an order names the provision it is given under on its face, provisions are renumbered by amending Acts, the EP&A Act’s development control orders were moved wholesale into Schedule 5 in 2018, and an order naming the wrong provision can be set aside with the council paying the costs of the appeal. A product that shipped a citation as fact would be asserting law it cannot know is current, in a council it has never met. So somebody at the council reads the Act as in force, enters the provision against each kind of order this council actually gives, and confirms the row; an order cannot be given from an unconfirmed row, a row cannot be confirmed without a provision on it, and the readiness check on the Modules screen counts how many are usable. It is one tick each and it is done once. THE SECOND THING IS THE APPEAL WINDOW, in Order Settings, and it ships EMPTY on purpose: the number of days a recipient has to appeal is in the Act, the figure printed on an order is the council’s own, and an order printed with a period this product invented would be worse than one that says nothing. THE ORDERS THEMSELVES ARE NEVER LOADED, for the reason the penalty notices are not. An order asserts that this council served a notice on a named person on a named day, considered what they said, and made a statutory decision with an appeal attached and a period running from service, and a live order imported with the wrong service date is a period the council cannot prove. What a council does at cutover is let the old system run its open orders down to compliance or revocation and record every new one here. An order that is still live and still worth chasing is given again here properly, which has the side benefit of making somebody read the file.',
  },
  {
    module: 'field',
    where: 'Field Inspections, then Field Inspections on the phone or tablet, and Field Captures in the office',
    why: 'THERE IS NOTHING TO LOAD, because Field Inspections holds no register of its own. Its work list is read from the registers the inspections already live in: building inspections booked on a development application, ranger inspections, food premises due for inspection and swimming pools due for a barrier check. Those registers are loaded, or set up, in their own modules, and the visits appear here as soon as they are due. A capture is a record of one officer standing at one place on one day, with the photographs taken there and the location of the device, and importing captures from another system would assert visits nobody made with this product. What a council does at go live is give the inspectors the Field Inspections permission (field.view) on their role, open Field Inspections once on each phone or tablet while it has a connection so the work list is kept on the device, and from then on capture every visit here. Each officer can only record the kinds of inspection their role already allows in the office.',
  },
  {
    module: 'complaints',
    where: 'Service Requests, then Complaints and Feedback, then Settings',
    why: 'The categories, the seven stages, the acknowledgement, resolution and internal review timeframes in business days, and the external bodies a complaint can be referred to all ship, and a council changes them on the Settings tab rather than loading them. THE COMPLAINTS THEMSELVES ARE NOT LOADED from another system, because each one carries a statutory clock that started on the day it was received, a stage that somebody decided, and for a restricted complaint about a staff member or about privacy a list of the only people allowed to read it. Importing those would assert decisions this council did not make and access rules nobody set. What a council does at cutover is finish its open complaints in the old system and record every new one here.',
  },
  {
    module: 'correspondence',
    where: 'Service Requests, then Correspondence Templates',
    why: 'Five starter templates ship (acknowledging a complaint, its outcome, acknowledging a request, a request update and a general letter), with the merge fields listed beside the editor. A council writes its own on the screen rather than loading them, because a template from another product is written against that product\'s merge fields, and a letter that goes out with a field nobody can fill is refused rather than sent with a gap. Each change is kept as a new version, so the letter a resident received can always be shown as it was.',
  },
  {
    module: 'itsm',
    where: 'IT Service Management, then Assets and Settings',
    why: 'The IT asset register is loaded on its own screen rather than through this wizard, because the files a council has are exports from Microsoft Configuration Manager (SCCM), Microsoft Intune or its own spreadsheet, each matched on serial number so a second run updates rather than duplicates, with a preview that changes nothing. Categories, statuses, the moves between them, the priority matrix, service level targets, IT teams and the catalogue ship with starter values and are changed on the Settings tab. Open incidents and changes are not loaded from the old help desk: each carries a service level clock and an approval somebody gave, so a council finishes them there and logs new ones here.',
  },
  {
    module: 'lowcode',
    where: 'Reports, Forms and the Builders',
    why: 'A saved report is a question somebody asked of THIS database, written against these tables and these column names. There is nothing in another system that can be loaded into one, and a council\'s old reports are the specification for new ones rather than the content of them. Forms are built here for the same reason: an old form is a layout over old fields. The product ships with the standard set and a council adds to it.',
  },
];

/**
 * Modules that DO have loaders but whose remaining configuration is screen
 * work. Advice shown beside the steps, not a gap.
 */
export const MODULE_SETUP_ALSO_ON_SCREEN: readonly ScreenSetup[] = [
  {
    module: 'community',
    where: 'Community Engagement, then Consultations and Grant Rounds',
    why: 'The COMMUNITY GRANTS load: the programs, the rounds and the applications, in progress and history, because a council with two hundred groups and three hundred applications a year has them in a spreadsheet already. A past award is kept as a record and is never paid again, because the money moved in the old system. What stays screen work is a round\'s criteria, panel and categories, a handful of rows a council decides each year. CONSULTATIONS are never loaded: a consultation is set up once by the person running it, and a submission carries a name and an opinion, so importing one is asserting that somebody said something.',
  },
  {
    module: 'appointments',
    where: 'Concierge, then Hosts and Availability',
    why: 'The hosts load, with their days, their hours, how long an appointment takes and how much notice a resident has to give, because a council with thirty of them has that written down as a roster and was being asked to key thirty weekly patterns into a screen one at a time. What is still screen work is the exception: a host away for a fortnight, or a counter closed for a public holiday. The APPOINTMENTS are never loaded and that is deliberate rather than unfinished: a booking is a commitment to a resident on a date, the old system keeps making them until the day it is switched off, and a week of loaded bookings is wrong by the weekend. Let the old diary empty and start this one.',
  },
  {
    module: 'messaging',
    where: 'Templates, then Resident Notices and Letterhead',
    why: 'The LETTERS load, and every one of them arrives switched off: the words come across and the approval does not, so a template cannot be used until somebody has opened it, checked its merge fields against this product\'s and switched it on. That is the gate the old reason for loading none of them was asking for, now enforced rather than achieved by making the import impossible. The RESIDENT NOTICES are not loaded, because each one is keyed to an event this product raises rather than to anything another system had: the list ships complete and a council changes the wording of the ones it uses. The letterhead is one upload.',
  },
  {
    module: 'parking',
    where: 'Parking Permits, then Permit Types, Documents and Identity Checks',
    why: 'The areas, the streets in them, the area exceptions and the fee tiers all load, because a council with four zones has every inner street mapped to one of them. What is left is per permit type: how long it runs, how many a household may hold, the tonnage and trailer exclusions, which documents are accepted and whether an identity provider is used. A council has one to four permit types and each of those is a rule it has adopted, so they are entered rather than loaded.',
  },
  {
    module: 'requests',
    where: 'Service Requests, then Workflows',
    why: 'Departments, categories, statuses, action groups, types, their questions, the other authorities and the referral map all load. The workflow behind a type, which is the order its actions are worked in and who they land on, is drawn on the screen: it is the council\'s own escalation policy rather than a table it holds.',
  },
  {
    module: 'water',
    where: 'Water Billing, then Billing Cycles',
    why: 'Schemes, tariffs, accounts, meters and the whole reading history load. The billing calendar, which is when each cycle is read and billed, is four dates a year somebody sets.',
  },
  {
    module: 'disposal',
    where: 'Disposal and Holds, then Retention Authorities',
    why: 'Four loaders, and most councils will open none of them: all ten published NSW authorities with their 1,491 classes are installed with the product and checked against the issued exports (db/authorityloadtest.js), so the loaders are for a council outside NSW, a council with an authority of its own, or a council whose mapping already exists as a spreadsheet. What is never loaded is the SENTENCING of a council\'s own records against those authorities, which the module does by rule rather than by file, or the legal holds it is under, of which a council typically has none to three.',
  },
  {
    module: 'finance',
    where: 'Financials, then Periods and the Posting Calendar',
    why: 'The chart, the opening trial balance, the budget, both subsidiary ledgers, the fee catalogue and the treasury registers all load. Which periods are open for posting is a decision made at go-live and then every month after it.',
  },
];

/**
 * The datasets that belong to NO switchable module, each with the reason.
 *
 * The other half of the same ratchet, and the one that closes the hole this
 * file was written to find. A loader names the module it belongs to so that a
 * council which has switched that module off is not offered its steps and
 * cannot run its load. A loader that FORGETS to name one is offered to
 * everybody, and nothing says so: the steps simply work.
 *
 * Twenty-two of them had forgotten. Every loader for the rate roll, the general
 * ledger, the property register and the employee register was ungated, so a
 * council running with Rates switched off was still invited to load its
 * assessments and `POST /api/migration/load/assessments` still answered,
 * filling a register whose own screens refuse to open. That is the worst of the
 * three possible outcomes and it is exactly what the `module` field was added to
 * prevent.
 *
 * So the rule is now checkable in both directions: a dataset either names a
 * module, or it is named here. "Spine" means on for every council — there is no
 * switch to disagree with.
 */
export const SPINE_DATASETS: readonly { readonly key: string; readonly why: string }[] = [
  {
    key: 'documents',
    why: 'The scanned document store is the records spine. There is no Records module switch to gate it on, because records management is not optional for a council: the State Records Act applies whether or not anybody ticked a box, and every module in the product attaches its files to this one table. A council that could switch it off would be a council that could switch off its own recordkeeping.',
  },
  {
    key: 'legacy_archive',
    why: 'The archive of records brought across from the old system is part of the records spine, for the same reason the document store is: the council must keep what its previous system held whether or not any module is switched on, and each archived record is shown only to staff who may see the module it came from, so there is nothing for a switch to protect.',
  },
];

export type SetupState = 'loaders' | 'screen';

export interface ModuleSetupRow {
  readonly module: string;
  readonly side: 'staff' | 'resident';
  readonly label: string;
  readonly via: SetupState;
  /** Loader keys, in the order the wizard offers them. Empty when `via` is screen. */
  readonly steps: readonly string[];
  readonly where: string | null;
  readonly why: string | null;
  /** For a resident module: the staff module it is a front door onto. */
  readonly frontsOnto?: string | null;
}

const screenIndex = new Map(MODULE_SETUP_ON_SCREEN.map((s) => [s.module, s]));
const alsoIndex = new Map(MODULE_SETUP_ALSO_ON_SCREEN.map((s) => [s.module, s]));

/** The staff module a resident module is a front door onto, from `needs`. */
export function frontsOnto(m: ModuleSwitch): string | null {
  const staffNeed = (m.needs || []).map(String).find((q) => q.startsWith('staff:'));
  return staffNeed ? staffNeed.slice('staff:'.length) : null;
}

/**
 * Every module, and how it is set up.
 *
 * `loaderModules` is the set of module keys that at least one loader names. The
 * caller passes it rather than importing the registry, because the registry is
 * assembled at boot from whichever modules this build contains and this
 * function has no business knowing that.
 */
export function moduleSetup(loaderKeysByModule: Map<string, string[]>): ModuleSetupRow[] {
  const rows: ModuleSetupRow[] = [];
  for (const m of MODULE_SWITCHES) {
    if (m.side === 'staff') {
      const steps = loaderKeysByModule.get(m.key) || [];
      const also = alsoIndex.get(m.key);
      const screen = screenIndex.get(m.key);
      rows.push({
        module: m.key, side: 'staff', label: m.label,
        via: steps.length ? 'loaders' : 'screen',
        steps,
        where: steps.length ? (also?.where ?? null) : (screen?.where ?? null),
        why: steps.length ? (also?.why ?? null) : (screen?.why ?? null),
      });
    } else {
      /* A resident module with NO staff module behind it, of which there is
         exactly one: My Account. It is the resident's own name, address and
         contact details, which come out of the customer register loaded at 1.6
         like everything else about them, so there is nothing of its own to set
         up and nothing to go missing. */
      const onto = frontsOnto(m) || 'customers';
      const steps = loaderKeysByModule.get(onto) || [];
      rows.push({
        module: m.key, side: 'resident', label: m.label,
        via: steps.length ? 'loaders' : 'screen',
        steps,
        where: steps.length ? null : (screenIndex.get(onto)?.where ?? null),
        why: steps.length ? null : (screenIndex.get(onto)?.why ?? null),
        frontsOnto: onto,
      });
    }
  }
  return rows;
}

/**
 * The modules covered by neither a loader nor a written reason.
 *
 * Always empty in a shipped build. The suite asserts that, which is the whole
 * mechanism: a module added tomorrow with neither a loader nor an entry above
 * fails the gate rather than quietly going missing from the one screen a
 * council sets the product up on.
 */
export function uncoveredModules(loaderKeysByModule: Map<string, string[]>): string[] {
  return MODULE_SWITCHES
    .filter((m) => m.side === 'staff')
    .filter((m) => !(loaderKeysByModule.get(m.key) || []).length && !screenIndex.has(m.key))
    .map((m) => m.key);
}

/** Entries naming a module that no longer exists. Also always empty. */
export function staleSetupEntries(): string[] {
  const staff = new Set(MODULE_SWITCHES.filter((m) => m.side === 'staff').map((m) => m.key));
  return [...MODULE_SETUP_ON_SCREEN, ...MODULE_SETUP_ALSO_ON_SCREEN]
    .map((s) => s.module)
    .filter((k) => !staff.has(k));
}
