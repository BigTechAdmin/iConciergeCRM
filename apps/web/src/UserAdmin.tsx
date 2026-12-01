import { IntegrationPointer } from './IntegrationPointer';
import { useEffect, useState } from 'react';
import { StaffPushPanel } from './StaffPushPanel';
import { auth, api } from './api';
import { useFlash, cssVars, cssPx } from './ui';
import { Drawer } from './Drawer';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { SsoSettings, SecurityBadges } from './SsoSettings';
import { MyMfaPanel } from './MfaPanel';
import { usePasswordPolicy } from './PasswordStrength';
import { useDialogForm, RequiredMark, useConfirm } from './Dialog';
import { ScreenTabs, rememberedTab } from './ScreenTabs';
import { PasswordInput } from './PasswordInput';
import { DateInput } from './DateInput';
import './styles/screens/batch5.css';

// ---- Access model -----------------------------------------------------------
// Every module offers four cumulative access levels (plus "No access"). A few
// modules add optional special-action toggles that sit outside the basic ladder
// (e.g. approve pay, issue refunds). "Administrator" on a module grants
// everything in it via the module wildcard — including those special actions and
// delete. The separate System Administrator role holds '*' (full access to
// every module and to administration).
type Tier = 'follow' | 'none' | 'read' | 'edit' | 'delete' | 'admin';
const TIERS: Array<[Tier, string]> = [
  ['none', 'No access'],
  ['read', 'Read only'],
  ['edit', 'Read & add / edit'],
  ['delete', 'Read, add / edit & delete'],
  ['admin', 'Administrator'],
];
const tierLabel = (t: Tier, m?: ModuleDef) => t === 'follow' ? followLabel(m) : (TIERS.find(([k]) => k === t)?.[1] || t);
const followLabel = (m?: ModuleDef) => `Same as ${m?.follows === 'people' ? 'People & Payroll' : 'Finance'}`;
const LEVELS = ['view', 'edit', 'delete', 'none', '*'];

/* `follows`: a module whose access is the same as another's until a role is
   given access to it on its own. Receivables follows Finance, which is what
   every role had before receivables were separated (WP04.05). The server reads
   it the same way (auth.decorators.ts). */
interface ModuleDef { key: string; label: string; extras?: Array<[string, string]>; adminGrants?: string[]; follows?: string; }
const MODULES: ModuleDef[] = [
  /* `property.import` used to be offered here as an "Import records" tick. It was
     a permission that granted nothing: no route in the API checks it anywhere,
     and Import Titles writes through the property routes, which derive
     property.edit. A tick that hands somebody a menu item onto a screen that then
     refuses every save is worse than no tick, so it is gone. Nothing is lost on
     upgrade: saveRole preserves permissions this editor does not model (see
     `leftover`), so a role an administrator granted it to keeps the string. */
  { key: 'property', label: 'Property' },
  { key: 'customers', label: 'Customers & Ratepayers', extras: [['customers.merge', 'Merge duplicates'],
    /* M02 (0332): for an integration client's role only. The council's own
       resident portal acts for a ratepayer who has proved they hold the notice. */
    ['integration.citizen', 'Integration client: act for a verified ratepayer (the council\'s own resident portal)'],
    ['integration.balances', 'Integration client: read an assessment\'s balance by its reference (Payble)']] },
  // Erasure is destructive and irreversible, so it is its own module rather
  // than an extra tick on Customers, and its three real actions are separate
  // permissions. `privacy.assess` decides; `privacy.execute` carries it out —
  // and the server refuses an execution by the officer who approved it, so a
  // role holding both still cannot do both to the same request.
  /* THE AUDIT TRAIL (migration 0326). View is the enquiry, the formatted
     reports, the exports (each one recorded) and the integrity check. Sealing on
     demand is separate because it is a write, small as it is. */
  /* FIELD INSPECTIONS (13c). Read is the door: capture visits on a phone or
     tablet and see the office queue. What a capture may change is decided by
     the module it files into, under that module's own permission. */
  { key: 'field', label: 'Field Inspections (offline capture)' },
  { key: 'audit', label: 'Audit trail', extras: [['audit.admin', 'Seal the audit trail on demand']] },
  { key: 'privacy', label: 'Privacy & Erasure (PPIP Act)', extras: [['privacy.assess', 'Assess & decide erasure requests'], ['privacy.execute', 'Carry out an approved erasure'], ['privacy.hold', 'Record / lift a legal hold'], ['privacy.breach', 'Record, assess and close information breaches']] },
  { key: 'disposal', label: 'Sentencing & Disposal (State Records Act)', extras: [['disposal.hold', 'Place / release a hold'], ['disposal.propose', 'Propose a disposal run'], ['disposal.authorise', 'Authorise a disposal run'], ['disposal.execute', 'Carry out an authorised disposal']] },
  /* TWO HARDSHIP TICKS, NOT ONE, and the order reads as the two acts they are.
     `rates.hardship_read` is "may read a resident's financial circumstances": the
     reason for hardship in their own words, the household's income and expenses,
     the pension type and Centrelink reference, and the Centrelink income
     statement on the file. Read & view alone shows THAT an application exists,
     which is what a counter officer needs, and not why it was made.
     `rates.hardship` is the DECISION, which posts a write-off or an interest
     remission to the ledger, so it is a money authority as well as a privacy one
     and the two are separable on purpose: a team leader or a community support
     officer can be given the first without the second. See
     apps/api/src/rates/hardship-access.ts. */
  { key: 'rates', label: 'Rates & Charges', extras: [['rates.receipt', 'Receipting'], ['rates.levy', 'Levy / EOFY'], ['rates.writeoff', 'Write-offs / adjustments'], ['rates.refund', 'Refunds & credits'], ['rates.hardship_read', 'Hardship: read a resident’s financial circumstances'], ['rates.hardship', 'Hardship decisions'], ['rates.gl', 'General ledger'], ['rates.config', 'Exemptions / postponement']] },
  /* WATER BILLING separates three acts that the read/edit/delete ladder cannot
     express, for the reason the rates row above gives: somebody who can raise a
     quarter's charges AND take the money AND write off a debt can write off what
     they have taken. Billing is a run over every account in a scheme, not an
     edit; receipting is the counter; recovery is escalating somebody's debt. A
     meter reader holds read & view and add & edit and can do the whole day's
     work without any of the three. See apps/api/src/water/water.controller.ts. */
  { key: 'water', label: 'Water Billing', extras: [['water.bill', 'Billing runs and cancelling a bill'], ['water.receipt', 'Receipting on a water account'], ['water.recovery', 'Water debt recovery']] },
  /* JOB COSTING separates three acts from the read/edit/delete ladder, for the
     same reason as rates and water above: the codes and the thresholds are a
     council's control environment and not a works officer's preference; an
     agency schedule's unit rates are what every claim is computed from; and
     BILLING SOMEBODY is not an edit, and deliberately not the same permission as
     setting the rate they are billed at. A works officer holds read & view and
     add & edit and can do the whole day's work without any of the three — open a
     job, add a work order, set a budget, read what it has cost.
     See apps/api/src/jobcosting/jobcosting.controller.ts. */
  { key: 'jobs', label: 'Job Costing & Works Programme', extras: [['jobs.config', 'Set up codes, job types and budget thresholds'], ['jobs.schedule', 'Set up agency schedules and move their budget'], ['jobs.claim', 'Raise a private works recovery or submit an agency claim']] },
  /* PLANT AND FLEET separates two acts the ladder cannot express. A charge-out
     rate is what every job in the council is billed at and a fuel tax credit
     rate goes onto a business activity statement, so neither is a plant
     officer's field; and posting a recovery WRITES A JOURNAL, which is not the
     same authority as entering the usage that will be posted. A plant officer
     holds read & view and add & edit and can read a meter, book a service, enter
     a tank of fuel and cost a timesheet without either.
     See apps/api/src/plant/plant.controller.ts. */
  { key: 'plant', label: 'Plant & Fleet', extras: [['plant.rates', 'Set charge-out and fuel tax credit rates, and the asset hand-off'], ['plant.recover', 'Post plant and labour recoveries, and lodge a fuel tax credit claim']] },
  /* STORES AND INVENTORY separates four acts the ladder cannot express, which is
     what F250 asks for when it says stores access is controlled by role. Handing
     stock over a counter, receipting a delivery onto the balance sheet, and
     ADJUSTING the figures without anything physically moving are three different
     authorities, and the third is the one that matters: a store where the person
     who counts the shelf is also the person who may post what the count found
     does not have a stocktake, it has a formality. The units, categories,
     locations and accounts are config because they decide where every issue in
     the council posts. A storeman holds read & view and add & edit with issue
     and receipt, and can do the whole day's work without adjust or config.
     See apps/api/src/inventory/inventory.controller.ts. */
  { key: 'stores', label: 'Stores & Inventory', extras: [
    ['stores.issue', 'Issue stock to a job and take a return'],
    ['stores.receipt', 'Receipt goods in and post the receipt'],
    ['stores.adjust', 'Post a stocktake variance, a write-off, a value adjustment or a reversal'],
    ['stores.config', 'Set up units, categories, locations and the stores accounts'],
  ] },
  /* SUNDRY-DEBTOR COLLECTIONS adds three to the finance ladder, and two of them
     are separations of authority rather than of screen. A revenue officer on
     finance.edit works the counter all day: they read the chase register, record
     that a debtor has asked for an arrangement, raise and answer a query on an
     invoice, and put a debtor on hold. What they cannot do is press one button
     and write to every overdue debtor in the area, and they cannot agree to take
     fifty dollars a fortnight on a four thousand dollar debt.
     See apps/api/src/ar/collections.controller.ts. */
  { key: 'finance', label: 'Finance (GL, AR / AP, payments, fees)', extras: [
    ['migration.run', 'Run data migration / opening balances'],
    ['finance.dunning', 'RUN the debt recovery ladder, which writes to every overdue debtor at once, and refer a debt for recovery'],
    ['finance.arrangement', 'DECIDE a payment arrangement: agree one, decline one, or treat one as broken'],
    ['finance.config', 'Keep the recovery ladder and the collections settings, which decide what happens to every debtor in the area'],
    /* WP04.01 and WP04.03. The chart of accounts is what every posting lands
       on, and year-end close changes what every report in the year says, so
       neither rides on add & edit any more. */
    ['finance.coa', 'Maintain the chart of accounts, cost centres and the account code format'],
    ['finance.admin', 'Finance administration: open and close periods, year-end close, and journal approval settings'],
    ['finance.postclosed', 'Post into a module after its period has closed, where the module allows it (general ledger, assets, plant)'],
    ['finance.reconcile', 'Sign off a reconciliation in the reconciliation register'],
    ['finance.approve_bills', 'APPROVE or decline a supplier bill entered by another officer, where the council holds bills for approval'],
    ['finance.bank_details', 'See the supplier bank details report (account numbers of every supplier)'],
  ], adminGrants: ['finance.*', 'migration.*'] },
  /* RECEIVABLES ON ITS OWN (WP04.05). Debtors, invoices, receipts and the
     collections screens. "Same as Finance" is what every role had before this
     existed; choose a level here to set it apart, for example a revenue
     officer who works the debtors with read only on the ledger. */
  { key: 'receivables', label: 'Accounts Receivable (debtors)', follows: 'finance' },
  /* PURCHASING CARDS (M10) follow Finance the way debtors do, so a cardholder
     can be given pcard.view and pcard.edit alone: they code their own card's
     transactions and see nobody else's. Managing cards and statements, and
     Finance's approval, are extras. */
  { key: 'pcard', label: 'Purchasing cards (code your own card)', follows: 'finance', extras: [
    ['pcard.manage', 'Issue and suspend cards, and import the bank card statement'],
    ['pcard.approve', 'Give Finance approval to card transactions and settle a statement'],
  ] },
  /* THE BUDGET (M18) follows Finance the same way, so a responsible officer
     can be given budget.view and budget.edit alone: they prepare and submit
     the lines of the cost centres they answer for, and see nobody else's.
     Approving, locking, pushing into the ledger and recording the council's
     acceptance of the plan is the extra. */
  { key: 'budget', label: 'Budget preparation (your own cost centres)', follows: 'finance', extras: [
    ['budget.approve', 'Approve or return budget submissions, lock rounds, push a budget into the ledger, set responsible officers, record acceptance of the long term financial plan'],
  ] },
  /* THE APPROVALS INBOX (People and Payroll, Approvals; and Finance, Approvals
     Inbox). Read & view opens it, add & edit decides. Which requests a person
     can decide is the organisation chart's answer, not this. "Same as People &
     Payroll" is what every role had; set it apart to let a finance manager
     approve journals without reading staff records. */
  { key: 'approvals', label: 'Approvals inbox (deciding requests routed to you)', follows: 'people' },
  { key: 'people', label: 'People & Payroll', extras: [['payroll.approve', 'Approve pay runs'], ['payroll.bank_details', 'See the employee bank details report'], ['salary.submit', 'Submit salary rounds'], // The permission keeps its name so no granted role loses it on upgrade, but
// the label had to change: LGERP does not lodge with the ATO. What this
// permission allows is recording that the council lodged, and preparing the
// year-end finalisation. See apps/api/src/stp/stp.controller.ts.
['stp.lodge', 'Record an STP lodgement and prepare the year-end finalisation'],
// Who may decide an approval is read from the organisation chart. These two
// are the exceptions to it: changing the paths, and deciding outside them.
['approvals.configure', 'Set up approval paths, settings and other people\'s delegations'],
['approvals.override', 'Decide an approval outside its routing, with a recorded reason']], adminGrants: ['people.*', 'payroll.*', 'salary.*', 'stp.*', 'approvals.*'] },
  { key: 'requests', label: 'Service Requests / CRM', extras: [['requests.admin', 'Configure workflows & types'], ['requests.sla', 'Manage SLAs'],
    // Build 32 (CRM compliance pack items 2 and 3).
    ['requests.reopen', 'Reopen finalised requests (with a reason)'], ['requests.override_workflow', 'Move a request outside its workflow (with a reason)']] },
  { key: 'complaints', label: 'Complaints and Feedback', extras: [['complaints.restricted', 'Read and manage restricted complaints (staff conduct, privacy)'], ['complaints.admin', 'Set up categories, stages and timeframes']] },
  { key: 'correspondence', label: 'Correspondence from records', extras: [['correspondence.templates', 'Create and change letter templates']] },
  /* CONTRIBUTIONS ADDS TWO TO THE PLANNING LADDER, and both are about money the
     council is holding on trust for a purpose. `planning.wik` agrees to take a
     roundabout instead of a million dollars and certifies its delivery, which is
     the act that credits a levy; `planning.config` sets the figures that decide
     what every plan screen says about whether a plan can be delivered.
     See apps/api/src/contributions/contributions.controller.ts. */
  { key: 'planning', label: 'Building & Planning', extras: [
    ['planning.determine', 'Determine applications'],
    ['planning.wik', 'AGREE a work in kind in place of a contribution, and certify its delivery, which is what credits the levy'],
    ['planning.config', 'Keep the contributions settings: how long money may be held before the worklist asks, and whether a plan that cannot fund its own schedule is reported'],
  ] },
  /* PARKING ENFORCEMENT IS ITS OWN PERMISSION, and it is the one extra in this
     list that exists in order to give somebody LESS rather than more.
     A parking officer at the kerb needs one thing from this product: type a
     plate, be told whether it is covered here. They do not need the permit
     register, the applications, or a resident's uploaded documents, and the
     carer permits in that register carry a health provider's letter naming the
     resident's own care arrangements. Without a permission of its own, the only
     way to give an officer a plate check would be permits.view, which hands
     them all of it.
     So a ranger's role is this permission and nothing else, and the lookup
     itself returns no name, no address and no household either. See
     apps/api/src/parking/parking.controller.ts. */
  { key: 'permits', label: 'Permits & Approvals' },
  /* PARKING IS ITS OWN MODULE ROW rather than an extra tick on the row above,
     because a council staffs it separately: the people who run the permit
     scheme and answer "am I covered" calls are not the people who assess a
     food premises approval. The enforcement permission stays an extra on
     this row, where a ranger's role is that one tick and nothing else. */
  { key: 'parking', label: 'Parking Permits', extras: [
    ['parking.enforce', 'Check a number plate against a parking permit (a parking officer needs only this)'],
  ] },
  /* PENALTY NOTICES, AND THE ONE EXTRA THAT IS A DELEGATION RATHER THAN A ROLE.
     The ladder carries its weight here without help: read & view is the
     register, and add & edit is WRITING A NOTICE, issuing it and recording how
     it was served — which is the authority a council delegates by name under
     its instrument of delegation, so it is the tick an administrator should have
     to think about before giving.
     The extra is the other half of that instrument. Withdrawing a notice,
     deciding the statutory review of one, accepting a driver nomination and
     referring one to an enforcement agency are delegated to somebody who is NOT
     the officer at the kerb — that separation is every council's own policy and
     the first thing an auditor tests — so it cannot be a tier above "edit",
     which would hand it to the issuing officer as a side effect of letting them
     issue. Nothing in the install grants either of these to any role, on
     purpose: a product that guessed a council's delegations would be wrong at
     every council. See apps/api/src/infringements/infringements.controller.ts. */
  /* COMPANION ANIMALS, AND THREE EXTRAS THAT ARE DELEGATIONS.
     The ladder carries its own weight: read and view is the register, and add
     and edit is registering an animal, renewing a permit and taking an attack
     report, which is a counter officer's whole day.
     The three extras are the acts somebody is delegated to make, and none of
     them is a tier above "edit", because each would then be handed to the
     counter as a side effect of letting them do their job. DECLARING a dog
     dangerous has an appeal to the Local Court attached. SEIZING an animal and
     deciding its outcome includes destroying it, and the service refuses that
     before the statutory holding period unless veterinary advice is recorded.
     And the SETTINGS hold the holding periods themselves, which the Act puts a
     floor under: 7 days for an animal that cannot be identified and 14 for one
     that can. Nothing in the install grants any of the three.
     See apps/api/src/animals/companion.controller.ts. */
  { key: 'animals', label: 'Companion Animals', extras: [
    ['animals.declare', 'Declare a dog dangerous, menacing or restricted, and revoke a declaration'],
    ['animals.impound', 'Seize an animal, release it, and decide its outcome \u2014 which includes destroying it'],
    ['animals.config', 'Set the holding periods, the pound and the renewal window'],
  ] },
  { key: 'infringements', label: 'Infringements (penalty notices)', extras: [
    ['infringements.decide', 'Withdraw a notice, decide a review or a driver nomination, and refer one for enforcement (NOT the officer who issues)'],
  ] },
  /* ORDERS AND NOTICES separates three acts the ladder cannot express, and each
     one is delegated by name under a council's instrument of delegation rather
     than being a tier above the one before it. Giving an order compels somebody
     and is appealable to the Land and Environment Court; recording work the
     council carried out commits it to spending money and then billing a
     resident for it; and confirming a provision against the Act decides whether
     an order can be given at all. An inspector who records what they found at
     premises holds none of the three, which is every council's own policy and
     the first thing an auditor tests. Nothing in the install grants them.
     See apps/api/src/orders/orders.controller.ts. */
  { key: 'orders', label: 'Orders & Notices', extras: [
    ['orders.give', 'Give the order, decide on representations, extend it, revoke it, and record the appeal (NOT the officer who inspects)'],
    ['orders.work', 'Record work the council carried out itself and raise the charge that recovers what it cost'],
    ['orders.config', 'Keep the order catalogue, and CONFIRM a provision against the Act so orders can be given under it'],
  ] },
  /* FOOD AND HEALTH INSPECTIONS separates two acts the ladder cannot express,
     and both of them are SEPARATIONS rather than tiers above the one before.

     `health.review` is the one to understand. The officer who awarded a score
     must not be the person who decides the review of it, and a permission on
     its own does not achieve that: at a small council the right permission is
     held by the one person who did the inspection. So this is half of the
     control and the module refuses the inspecting officer BY NAME as well,
     which is the half that still works when a council has two environmental
     health officers and one of them is on leave. Granting it to the same role
     that inspects is a choice a council can make, and it will still be refused
     record by record, which is the honest way round.

     `health.config` keeps the risk classes and the band thresholds, and a band
     threshold decides what every rating in the area means: moving the line
     between four stars and three re-interprets every score given after it.
     That is a decision of the council rather than a day's work by an officer.
     Nothing in the install grants either.
     See apps/api/src/health/health.controller.ts. */
  { key: 'health', label: 'Food & Health Inspections', extras: [
    ['health.review', 'DECIDE a review of a score (NOT the officer who carried out the inspection — the module refuses them by name as well)'],
    ['health.config', 'Keep the risk classes and the band thresholds, which decide what every rating in the area means'],
  ] },
  /* POOL BARRIERS AND FIRE SAFETY STATEMENTS. The two instruments in this
     module that discharge somebody else's duty share one permission, because
     they are the same act: certifying that what the council was shown is
     enough. An inspector holding view and edit can do a full day's work and
     cannot do either. The exemption is separate from both, because it says a
     pool may lawfully stay as it is and that is the record read after an
     incident. Nothing in the install grants any of the three.
     See apps/api/src/poolfire/pools.controller.ts. */
  { key: 'poolfire', label: 'Pool & Fire Safety', extras: [
    ['poolfire.certify', 'ISSUE a certificate of compliance for a pool barrier, and ACCEPT a fire safety statement'],
    ['poolfire.exempt', 'Grant or take away an exemption from the barrier requirements'],
    ['poolfire.config', 'Keep the pool classes, confirm them against the council’s adopted programme, and set every period in the module'],
  ] },
  { key: 'procurement', label: 'Procurement & Purchasing', extras: [['procurement.approve', 'Approve purchase orders']] },
  /* CONTRACT MANAGEMENT separates three acts the ladder cannot express, which is
     what the module's non-functional requirement means by strict role-based
     access control. Varying a contract or releasing a retention changes what the
     council is committed to or what it is holding, and neither is the same
     authority as keeping a contract's record up to date. The performance
     permission is unusual in this product in gating a READ as well as a write:
     the comment on a performance score is a frank note about a named company and
     sometimes a named person, and the service strips it from every response that
     does not hold this permission rather than relying on a screen not to draw
     it. The types, the checklists and the compliance list are config because
     they decide what every contract in the council is held to.
     See apps/api/src/contracts/contracts.controller.ts. */
  { key: 'contracts', label: 'Contract Management', extras: [
    ['contracts.vary', 'Submit or withdraw a variation, and release a retention or bank guarantee'],
    ['contracts.performance', 'Read and write contractor performance scores, including their comments'],
    ['contracts.config', 'Set up contract types, their checklists, the compliance list and the settings'],
  ] },
  /* THE THREE REGISTERS separate four acts the ladder cannot express, and two
     of them gate a READ, which is unusual in this product and deliberate in
     both cases.
     registers.legal is the whole of the legal document register, reading
     included: a deed under negotiation or a court order about a named person is
     not material every officer who can look up a grave should be able to open,
     and the unified search leaves legal documents OUT rather than marking them
     hidden, because a result saying "one legal document matched, you may not
     see it" tells the user most of what they wanted to know.
     registers.sensitive is the cause of death on an interment. It is health
     information about a deceased person, and the service strips it from the
     response rather than relying on a screen not to draw it: a field a screen
     declines to show is still in the response body and still in the browser's
     network log. The response says a cause IS recorded and why it is not
     shown, so a withheld cause does not read as no cause.
     registers.invoice raises a cemetery fee or a quarter's rent, which moves
     money and is not the same authority as keeping the register right.
     registers.config is the cemeteries, their sections and the plot ranges,
     which are the SHAPE of the register rather than what is in it.
     See apps/api/src/registers/registers.controller.ts. */
  { key: 'registers', label: 'Registers: cemetery, leases, legal documents', extras: [
    ['registers.legal', 'Read and write the legal document register, which is not readable without this'],
    ['registers.sensitive', 'Read the cause of death recorded against an interment'],
    ['registers.invoice', 'Raise a cemetery fee or a lease invoice in accounts receivable'],
    ['registers.config', 'Set up cemeteries, their sections, plot ranges and the register settings'],
  ] },
  { key: 'assets', label: 'Fixed Assets' },
  { key: 'waste', label: 'Waste Bookings' },
  { key: 'venue', label: 'Venue Hire & Driving Range', extras: [['venue.config', 'Ticketing set-up, sportsground seasons and issuing allocations, internal rooms and their panels, and the library system connection']] },
  /* Council services (14 November): the licences, accounts, bookings and
     memberships from the council packs. Setting up the service types (and
     confirming their fees) and billing are acts of their own, not bigger edits. */
  { key: 'councilsvc', label: 'Utilities, Registry & Enterprises: utility accounts, registry and licensing, council enterprises', extras: [
    ['councilsvc.config', 'Set up the service types, confirm their fees and rules, and load the service pack'],
    ['councilsvc.bill', 'Raise a service fee and run a billing run onto customers’ accounts'],
    ['councilsvc.register', 'Register, requisition or reject land title dealings (this changes who owns land)'],
  ] },
  { key: 'appointments', label: 'Customer Appointments' },
  // The module's ladder (read / edit / delete) covers the calendar, the event
  // catalogue and the campaigns. These three sit outside it because they are
  // different acts, not bigger ones — the same reason `notifications.send` is
  // not simply a stronger `notifications.edit`. Reading a list of stakeholder
  // names, emails and phone numbers is not implied by being allowed to schedule
  // a meeting; emailing every stakeholder in the LGA cannot be un-sent; and
  // exporting the list puts that personal information on somebody's laptop.
  // "Administrator" on this module grants all three through `community.*`.
  { key: 'community', label: 'Community & Stakeholder CRM', extras: [
    ['community.attendees', 'View & manage event attendee lists'],
    ['community.send', 'Send invitations & attendee notifications'],
    ['community.export', 'Export an attendee list (also needs the attendee permission)'],
    /* Community grants the council gives (build 42). */
    ['community.grants', 'Manage community grant programs, rounds and panels'],
    ['community.grantapprove', 'Approve community grants (the delegate)'],
    ['community.grantpay', 'Pay community grants and raise refunds'],
    /* Surveys and sub-brands (build 44). */
    ['community.surveys', 'Design surveys, set their triggers, score comments and export responses'],
    ['community.brands', 'Set up sub-brands and choose which officers manage only one brand'],
    ['community.approve', 'Approve or return a mail-out before it is sent (with the two-person rule, never one they wrote or submitted)'],
  ] },
  { key: 'notifications', label: 'Resident Notifications', extras: [['notifications.send', 'Send notifications to residents'], ['notifications.admin', 'Manage categories & topics']] },
  /* COUNCIL MEETINGS. This module was missing from this list entirely, which made
     it unreachable for any role a council creates for itself: eight governance
     permissions with no control anywhere in the product, on the one module whose
     output is the council's statutory record. The only way to grant it was to
     assign one of the four seeded governance roles verbatim, and those carry no
     property, customer or rates access at all, so "the minute taker who is also a
     customer service officer" could not be expressed. All twelve shipped roles
     are is_system and the Edit action is hidden for those, so there was no way
     round it either. It also fixed the Roles register, whose Access column is
     built from this same list and so reported the four governance roles as having
     access to nothing.

     The six extras are the acts that are not bigger versions of "edit", in the
     same way `notifications.send` is not a stronger `notifications.edit`:

       governance.review        comment on and send back a report under review
       governance.authorise     sign a report off, subject to the delegation read
                                from the author's position on the org chart
       governance.meeting       run the live meeting: quorum, motions, voting
       governance.publish       put a business paper or minutes in front of the
                                public, which no un-publish takes back
       governance.plan          build the IP&R plans (CSP, Delivery Program,
                                Operational Plan) and report their progress
       governance.lateitem      sign the exception that lets a report onto an
                                agenda after the statutory cut-off
       governance.confidential  read the CONTENT of a confidential report or
                                confidential minutes. The sharpest one in the
                                module, and deliberately last. */
  { key: 'governance', label: 'Council Meetings (reports, agendas, minutes)', extras: [
    ['governance.review', 'Review reports and send them back'],
    ['governance.authorise', 'Authorise a report to council'],
    ['governance.meeting', 'Run a meeting (quorum, motions, voting)'],
    ['governance.publish', 'Publish business papers, minutes & decisions'],
    ['governance.lateitem', 'Sign a late-item exception after the cut-off'],
    ['governance.confidential', 'Read confidential reports and minutes'],
    ['governance.plan', 'Build the IP&R plans and report progress'],
  ] },
  /* Process mapping. The four extras exist because the acts behind them are not
     "edit" in any useful sense, and the module's whole design rests on keeping
     two of them apart: the person who DRAWS a map of how work is done is not
     the person who decides that the map is now what the council does. Granting
     process.edit to a mapping workshop is safe precisely because it cannot
     publish. process.admin is separate again because attaching a process to a
     register can begin creating work nobody asked for. */
  { key: 'process', label: 'Process Mapping (register, maps, reviews, runs)', extras: [
    ['process.publish', 'Publish a map as what the council does'],
    ['process.review', 'Run a service review and record findings'],
    ['process.run', 'Start and advance a live run of a process'],
    ['process.admin', 'Retire a process, and attach one to a register'],
  ] },
  { key: 'kb', label: 'Knowledge Base', extras: [['kb.approve', 'Approve articles (separate from editing)']] },
  /* IT Service Management (build 41). Edit works records; the rest are their own acts. */
  { key: 'itsm', label: 'IT Service Management', extras: [['itsm.change', 'Raise changes and releases'], ['itsm.cab', 'Change Advisory Board member'], ['itsm.assets', 'Manage IT assets'], ['itsm.reopen', 'Reopen resolved records'], ['itsm.admin', 'IT settings and overrides']] },
  /* Message templates. `messaging.send` is separate from edit because a test
     goes to a real mailbox through the council's real mail account, and whoever
     may write the words is not automatically whoever may put the council's name
     on an email to somebody. */
  { key: 'messaging', label: 'Message Templates (what our notices say)', extras: [
    ['messaging.send', 'Send a test message to a real address'],
  ] },
  // `lowcode.run` is the baseline "may USE the published forms, lists and
  // reports" permission the runtime enforces — separate from view/edit/delete,
  // which are about DESIGNING them. Without a toggle here it could only be
  // granted by making somebody a full Low-Code administrator, which is far more
  // access than "let this officer open the reports we published".
  /* Build 34 (CRM compliance pack item 27): approving exports over the council's row limit is a permission of its own. */
  { key: 'lowcode', label: 'Low-Code Platform', extras: [['lowcode.run', 'Use published forms, lists & reports'], ['exports.approve', 'Approve exports over the council\'s row limit']] },
];
const adminGrantsFor = (m: ModuleDef) => m.adminGrants || [`${m.key}.*`];
// `admin.health` is deliberately its own permission rather than part of
// `admin.config`. The person who needs to see whether backups are running and
// whether the job queue is stuck is an IT contact or a duty officer, and making
// them a configuration administrator so they can look at a status page is the
// wrong trade. It grants read-only access to Administration → System Health
// (plus "Run checks now", which only makes the next scheduled check happen
// sooner). The System Administrator role holds '*' and so already has it.
const KNOWN_PERMS = new Set<string>(['admin.users', 'admin.config', 'admin.health']);
for (const m of MODULES) {
  KNOWN_PERMS.add(`${m.key}.view`); KNOWN_PERMS.add(`${m.key}.edit`); KNOWN_PERMS.add(`${m.key}.delete`);
  adminGrantsFor(m).forEach((p) => KNOWN_PERMS.add(p));
  (m.extras || []).forEach(([p]) => KNOWN_PERMS.add(p));
  if (m.follows) KNOWN_PERMS.add(`${m.key}.none`);
}
function tierOf(perms: string[], m: ModuleDef): Tier {
  if (m.follows && !perms.includes('*') && !LEVELS.some((l) => perms.includes(`${m.key}.${l}`))) return 'follow';
  if (perms.includes('*') || perms.includes(`${m.key}.*`) || adminGrantsFor(m).every((p) => perms.includes(p))) return 'admin';
  if (perms.includes(`${m.key}.delete`)) return 'delete';
  if (perms.includes(`${m.key}.edit`)) return 'edit';
  if (perms.includes(`${m.key}.view`)) return 'read';
  return 'none';
}
function tierPerms(m: ModuleDef, tier: Tier): string[] {
  if (tier === 'follow') return [];
  if (tier === 'none' && m.follows) return [`${m.key}.none`];
  if (tier === 'admin') return adminGrantsFor(m);
  const out: string[] = [];
  if (tier === 'read' || tier === 'edit' || tier === 'delete') out.push(`${m.key}.view`);
  if (tier === 'edit' || tier === 'delete') out.push(`${m.key}.edit`);
  if (tier === 'delete') out.push(`${m.key}.delete`);
  return out;
}

const TABS = [
  /* THE TWO REGISTERS WERE ONE TAB, and that tab was 1,699px at a 900px
     viewport — two screens of scrolling, with the roles grid below the fold on
     every visit. They are two registers with two "Add" buttons and two empty
     states, and an administrator arrives for one of them: adding a member of
     staff and writing a permission set are different jobs on different days. */
  { key: 'users', label: 'Users' },
  { key: 'roles', label: 'Roles & permissions' },
  { key: 'groups', label: 'Action Groups' },
  { key: 'events', label: 'Login & Logout Events' },
  { key: 'online', label: 'Users Online' },
  { key: 'temporary', label: 'Temporary Access' },
  { key: 'reviews', label: 'Access Reviews' },
  // Sign-on configuration lives here rather than in its own navigation entry:
  // it is user administration, the audience is the same person, and it needs no
  // change to the application's menu.
  { key: 'sso', label: 'Sign-in Policy & MFA' },
  { key: 'mysecurity', label: 'My Security' },
];

/**
 * `selfOnly` is how a person who is NOT a user administrator reaches their own
 * security settings. Every tab here except "My Security" administers OTHER
 * people, and the navigation entry that opens this screen is gated on
 * `admin.users` — so without this, the only staff who could voluntarily turn on
 * a second factor were the handful who could also create accounts. Everyone else
 * could only enrol when the sign-in gate forced them to, which is precisely
 * backwards: the people most likely to opt in early are the security-minded ones
 * with no administrative rights at all.
 */
export function UserAdmin({ initialTab, selfOnly }: { initialTab?: string; selfOnly?: boolean } = {}) {
  /* THE TAB IS REMEMBERED FOR THE SITTING, through the same storage every other
     tabbed screen uses. Six sections, and the work is rarely on the first: an
     administrator who opened Single Sign-On, changed a setting and came back was
     put on Users & Roles again. `initialTab` still wins, because something sent
     them here on purpose. */
  const [tab, setTab] = useState(
    initialTab || (selfOnly ? 'mysecurity' : rememberedTab('admin.users', TABS.map((t) => t.key))));
  const [users, setUsers] = useState<any[]>([]);
  const [roles, setRoles] = useState<any[]>([]);
  const [editing, setEditing] = useState<any | null>(null);
  const [resetFor, setResetFor] = useState<any | null>(null);
  const [pw, setPw] = useState('');
  const [editingRole, setEditingRole] = useState<any | null>(null);
  const [securityFor, setSecurityFor] = useState<any | null>(null);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 5-second timer over its own `msg` state, which was
     one of the nine different lengths of time the product showed the same kind
     of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();
  /* WHY THESE TWO LOADS HAVE A CATCH.
   *
   * They used to read `auth.users().then(setUsers); auth.roles().then(setRoles);`
   * with no catch on either. Both routes answer 403 without `admin.users`, and
   * with the promises unhandled the two grids simply stayed on their initial
   * empty arrays, so the screen opened and told a council that it had no staff
   * accounts and no roles at all, in silence, with two unhandled rejections in
   * the console nobody has open. The 403 is reachable: the screen is offered on
   * `admin.users` but the go-live checklist's "Fix this" is a route into it, and
   * the app restores the last screen you were on, so a role changed on Monday
   * morning lands somebody here.
   *
   * "No staff accounts" and "you are not allowed to see the staff accounts" are
   * different sentences and only one of them is true, so the message goes where
   * the rows would have been (the grid's `error`, which renders in a role="alert"
   * cell instead of the empty row) and into the screen's role="status" banner. */
  const [writeErr, setWriteErr] = useState<string | null>(null);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [rolesError, setRolesError] = useState<string | null>(null);
  const load = () => {
    auth.users().then((r) => { setUsers(r); setUsersError(null); })
      .catch((e: any) => { setUsers([]); setUsersError(e.message || String(e)); });
    auth.roles().then((r) => { setRoles(r); setRolesError(null); })
      .catch((e: any) => { setRoles([]); setRolesError(e.message || String(e)); });
  };
  useEffect(() => { load(); }, []);
  // One banner for whichever of the two failed, announced once, and NOT through
  // `flash`: a refusal that disappears after five seconds is a refusal somebody
  // misses. It clears when a load succeeds.
  const loadError = usersError || rolesError;
  // The council's own minimum, rather than a number typed into this file. It
  // used to say "at least 5 characters" in two places here while the server said
  // something else — which is how a rule ends up being whatever the last person
  // to edit a form believed it was.
  const pwPolicy = usePasswordPolicy();
  const minLen = pwPolicy?.minLength ?? 8;
  /* `flash` is the GREEN role="status" banner. Every refusal on this screen used
   * to be flashed through it too, so a refused save, a refused password reset, a
   * refused role change and a refused deletion all appeared as green confirmations
   * and then cleared themselves after five seconds. A refusal goes to `fail`
   * instead: its own red alert, and it does NOT time out, because a refusal that
   * disappears on its own is a refusal somebody misses. */
  /* The Add / Edit user drawer's own error contract — the region mounted empty
     so it is live when the message arrives, every control described by it, and a
     refusal marked on the FIELD it is about. See Dialog.tsx. */
  const userForm = useDialogForm();
  const flash = (m: string) => { setWriteErr(null); userForm.clear(); setFlash(m); };
  const fail = (m: string) => { setFlash(null); setWriteErr(m); };
  /** Which field a refusal is about, read out of the words the server used.
   *  "Enter a username" is a statement about the username box, and it is the box
   *  that has to say so. A banner on its own leaves a screen-reader user who
   *  tabs back into the form told that nothing is wrong with anything. */
  const userFieldOf = (m: string): string[] => {
    const t = m.toLowerCase();
    if (t.includes('username')) return ['username'];
    if (t.includes('password')) return ['password'];
    if (t.includes('email')) return ['email'];
    if (t.includes('name')) return ['displayName'];
    return [];
  };
  async function saveUser() {
    setBusy(true);
    userForm.clear();
    try {
      /* The staff record (crm-2026-11-05c). Asked about before anything is
         saved, so cancelling the take-over leaves the user untouched too. */
      const before = users.find((u: any) => u.id === editing.id)?.employeeId || null;
      const after = editing.employeeId || null;
      let replace = false;
      if (editing.id && after !== before && editing.staffPick?.linkedUserId && editing.staffPick.linkedUserId !== editing.id) {
        if (await ask({
          title: `Move ${editing.staffPick.name}'s staff record to ${editing.displayName || 'this user'}?`,
          consequence: `${editing.staffPick.name} is currently linked to the sign-in "${editing.staffPick.linkedUserName || 'another user'}". Moving it means that sign-in no longer sees this person's payslips, leave or roster in My Workspace, and ${editing.displayName || 'this user'} does.`,
          confirmLabel: 'Move the staff record',
        }) === null) { setBusy(false); return; }
        replace = true;
      }
      const { staffPick: _p, employeeName: _n, employeeNumber: _x, ...dto } = editing;
      await auth.saveUser(dto);
      if (editing.id && after !== before) await auth.linkStaffRecord(editing.id, after, replace);
      flash(editing.id && after !== before ? (after ? `User saved, and linked to ${editing.staffPick?.name || 'the staff record'}.` : 'User saved, and unlinked from their staff record.') : 'User saved.');
      setEditing(null); load();
    }
    catch (e: any) {
      const m = e.message || String(e);
      userForm.fail(m, ...userFieldOf(m));
      setFlash(null);
    } finally { setBusy(false); }
  }
  async function doReset() {
    setBusy(true);
    try { await auth.resetUserPassword(resetFor.id, pw); flash(`Password reset for ${resetFor.displayName} — they'll be asked to change it at next sign-in.`); setResetFor(null); setPw(''); }
    catch (e: any) { fail(e.message || String(e)); } finally { setBusy(false); }
  }
  async function toggleActive(u: any) {
    try { await auth.setUserActive(u.id, !u.isActive); flash(`${u.displayName} ${u.isActive ? 'deactivated' : 'reactivated'}.`); load(); } catch (e: any) { fail(e.message || String(e)); }
  }
  async function removeUser(u: any) {
    if (await ask({
      title: `Delete the account for ${u.displayName}?`,
      consequence: `The account and its role assignments are removed, ${u.displayName} is signed out at once and cannot sign in again. Nothing here will bring the account back, so you would have to create it from scratch. If they are only leaving for a while, deactivate the account instead.`,
      confirmLabel: 'Delete the account',
      danger: true,
    }) === null) return;
    try { await auth.deleteUser(u.id); flash(`${u.displayName} deleted.`); load(); } catch (e: any) { fail(e.message || String(e)); }
  }
  async function saveRole() {
    setBusy(true);
    try {
      // Rebuild the permission list from the per-module tiers + special toggles.
      // Any permission strings the editor doesn't model (leftover) are preserved
      // so saving never silently strips access a role already had.
      const out = new Set<string>(editingRole.leftover || []);
      for (const m of MODULES) {
        const tier: Tier = editingRole.tiers?.[m.key] || 'none';
        tierPerms(m, tier).forEach((p) => out.add(p));
        // Special-action toggles are implied by (and folded into) Administrator's
        // module wildcard, so only add them explicitly for the lower tiers.
        if (tier !== 'admin') for (const [p] of (m.extras || [])) if (editingRole.extras?.[p]) out.add(p);
      }
      if (editingRole.adminUsers) out.add('admin.users');
      if (editingRole.adminConfig) out.add('admin.config');
      if (editingRole.adminHealth) out.add('admin.health');
      const accountRanges = String(editingRole.accountRanges || '').split(/[\s,]+/).map((x: string) => x.trim()).filter(Boolean);
      const costCentreRanges = String(editingRole.costCentreRanges || '').split(/[\s,]+/).map((x: string) => x.trim()).filter(Boolean);
      const payload = { id: editingRole.id, name: editingRole.name, description: editingRole.description, permissions: [...out], mfaRequired: !!editingRole.mfaRequired, accountRanges, costCentreRanges };
      await auth.saveRole(payload); flash('Role saved.'); setEditingRole(null); load();
    }
    catch (e: any) { fail(e.message || String(e)); } finally { setBusy(false); }
  }
  const roleName = (id: string) => roles.find((r) => r.id === id)?.name || '—';

  const emptyRole = () => ({ name: '', description: '', tiers: Object.fromEntries(MODULES.map((m) => [m.key, m.follows ? 'follow' : 'none'])) as Record<string, Tier>, accountRanges: '', costCentreRanges: '', extras: {} as Record<string, boolean>, adminUsers: false, adminConfig: false, adminHealth: false, leftover: [] as string[] });
  const openRole = (r: any) => {
    const perms: string[] = r.permissions || [];
    const tiers: Record<string, Tier> = {}; const extras: Record<string, boolean> = {};
    for (const m of MODULES) { tiers[m.key] = tierOf(perms, m); for (const [p] of (m.extras || [])) extras[p] = perms.includes(p); }
    const leftover = perms.filter((p) => p !== '*' && !KNOWN_PERMS.has(p));
    setEditingRole({ id: r.id, name: r.name, description: r.description, isSystem: r.isSystem, fullAdmin: perms.includes('*'), tiers, extras, adminUsers: perms.includes('admin.users'), adminConfig: perms.includes('admin.config'), adminHealth: perms.includes('admin.health'), mfaRequired: !!r.mfaRequired, leftover, accountRanges: (r.accountRanges || []).join(', '), costCentreRanges: (r.costCentreRanges || []).join(', ') });
  };
  const userCols: GridCol[] = [
    { key: 'displayName', label: 'Name', render: (u) => <b className={`lg-text-brand ${(u.isActive) ? 'lg-user-admin__b-i1--v1a' : 'lg-user-admin__b-i1--v1b'}`}>{u.displayName}</b> },
    { key: 'username', label: 'Username' },
    { key: 'roleName', label: 'Role', render: (u) => <>{u.roleName || '—'}{u.temporaryRoles?.length ? <div className="lg-fs-sm lg-user-admin__box">Also, for now: {u.temporaryRoles.join('; ')}</div> : null}</> },
    { key: 'status', label: 'Status', value: (u) => (u.isActive ? 'Active' : 'Inactive'), render: (u) => <span>{u.isActive ? <span className="lg-fw-600 lg-user-admin__text">Active</span> : <span className="lg-text-danger">Inactive</span>}{u.mustChange && u.isActive ? <span className="lg-fs-sm lg-user-admin__box"> · must change pw</span> : ''}</span> },
    // Whose My Workspace this sign-in opens (crm-2026-11-05c).
    { key: 'employeeName', label: 'Staff record', value: (u) => u.employeeName || '', render: (u) => (u.employeeName ? <>{u.employeeName}{u.employeeNumber ? <span className="lg-text-muted"> #{u.employeeNumber}</span> : null}</> : <span className="lg-text-muted">Not linked</span>) },
    { key: 'lastLogin', label: 'Last sign-in', render: (u) => (u.lastLogin ? String(u.lastLogin).slice(0, 10) : 'never'), value: (u) => u.lastLogin || '' },
    // When the password was last chosen. NOT an expiry — nothing here forces a
    // change on a timer, which is the control NIST tells verifiers not to
    // impose. It is the number a council's ISMS asks to be able to report on,
    // and "before the rules" is the honest answer for an account that predates
    // migration 0195.
    { key: 'passwordChangedAt', label: 'Password set', value: (u) => u.passwordChangedAt || '',
      render: (u) => (u.passwordChangedAt ? String(u.passwordChangedAt).slice(0, 10)
        : <span className="lg-user-admin__box">before the rules</span>) },
    // Empty on an install with neither single sign-on nor MFA configured, which
    // is the default — so the grid looks exactly as it always did there.
    { key: 'security', label: 'Sign-in', filter: false, render: (u) => <SecurityBadges u={u} />, value: (u) => [u.ssoLinked && 'sso', u.mfaEnabled && 'mfa'].filter(Boolean).join(' ') },
  ];
  const userActions = [
    { label: 'Edit', onClick: (u: any) => setEditing({ id: u.id, username: u.username, displayName: u.displayName, email: u.email, roleId: u.roleId, isActive: u.isActive, employeeId: u.employeeId || null, employeeName: u.employeeName || null, employeeNumber: u.employeeNumber || null }) },
    { label: 'Reset password', onClick: (u: any) => { setResetFor(u); setPw(''); } },
    { label: 'Security…', onClick: (u: any) => setSecurityFor(u) },
    { label: 'Deactivate', onClick: (u: any) => toggleActive(u), hide: (u: any) => !u.isActive },
    { label: 'Reactivate', onClick: (u: any) => toggleActive(u), hide: (u: any) => u.isActive },
    { label: 'Delete', danger: true, onClick: (u: any) => removeUser(u) },
  ];
  const roleCols: GridCol[] = [
    { key: 'name', label: 'Role', render: (r) => <b>{r.name}{r.isSystem && <span className="lg-text-muted lg-fs-xs"> · system</span>}</b> },
    { key: 'description', label: 'Description', render: (r) => r.description || '—' },
    { key: 'permissions', label: 'Access', filter: false, render: (r) => {
      const perms: string[] = r.permissions || [];
      if (perms.includes('*')) return <b>Full access (System Administrator)</b>;
      const parts = MODULES.map((m) => { const t = tierOf(perms, m); return t === 'none' || t === 'follow' ? null : `${m.label}: ${tierLabel(t, m)}`; }).filter(Boolean) as string[];
      if (perms.includes('admin.users')) parts.push('User administration');
      if (perms.includes('admin.config')) parts.push('System configuration');
      if (perms.includes('admin.health')) parts.push('System health');
      return parts.length ? parts.join(' · ') : '—';
    } },
  ];
  const roleActions = [
    { label: 'Edit', onClick: (r: any) => openRole(r), hide: (r: any) => r.isSystem },
    { label: 'View', onClick: (r: any) => openRole(r), hide: (r: any) => !r.isSystem },
  ];

  /* ---- The six sections, and which of them this officer may see ----------
     `selfOnly` is the route a member of staff reaches to manage their OWN
     multi-factor authentication without holding admin.users. It has always
     narrowed the strip to one tab; it now narrows the tab SET, so the strip is
     not a row of one and the panel is still a tabpanel. */
  const visibleTabs = TABS.filter((x) => !selfOnly || x.key === 'mysecurity');
  const tabPanel = (key: string) => {
    if (key === 'groups') return <ActionGroupsPanel flash={flash} fail={fail} />;
    if (key === 'events') return <LoginEventsPanel />;
    if (key === 'online') return <OnlinePanel />;
    if (key === 'temporary') return <TemporaryAccessRegister />;
    if (key === 'reviews') return <AccessReviewsPanel />;
    if (key === 'sso') return <><IntegrationPointer integration="sso" name="Single sign-on (the identity provider)" /><SsoSettings roles={roles} flash={flash} part="policy" /></>;
    if (key === 'mysecurity') return <><MyMfaPanel /><StaffPushPanel /></>;
    if (key === 'roles') return (
      <DataGrid gridId="admin_roles" columns={roleCols} rows={roles} actions={roleActions}
        createLabel="Add role" onCreate={() => setEditingRole(emptyRole())} empty={emptyState('No roles yet.', 'A role is a named set of permissions, such as Rates Officer or Records Officer, given to staff rather than to individuals. Build the roles first, then assign them.')}
        error={rolesError} />
    );
    return (
      <>
      {/*
        * HOW EXISTING ACCOUNTS TRANSITION TO THE PASSWORD RULES.
        *
        * Nobody is forced and nobody is locked out — a password set before
        * the rules existed keeps working, and the rules apply the next time
        * it changes. All the system holds is a bcrypt hash, so there is no
        * way to tell whether an old password would pass; forcing four
        * hundred staff to change on the morning of an upgrade is a
        * help-desk outage that also pushes people towards the weakest
        * password the rules will accept.
        *
        * What an administrator gets instead is this: a count of who has
        * not yet chosen one under the current rules, and a deliberate
        * button — the answer to "how did you transition?" that an auditor
        * is asking for, pressed by a person rather than done to them by an
        * upgrade. It disappears once the number reaches zero.
        */}
      {users.some((u) => u.isActive && u.passwordPredatesPolicy) && (
        <div className="lg-banner lg-mb-3 lg-flex lg-items-center lg-gap-3 lg-wrap" role="status">
          <span>
            <b>{users.filter((u) => u.isActive && u.passwordPredatesPolicy).length}</b> active account(s) still use a password
            chosen before the council's current rules. They work normally; the rules apply the next time each one is changed.
          </span>
          <button
            className="lg-btn--ghost"
            onClick={async () => {
              if (await ask({
                title: 'Ask everyone whose password predates the current rules to choose a new one at their next sign-in?',
                consequence: 'Every active account still on an older password is flagged. Nobody is signed out and nothing stops working now; each person is asked to choose a new password the next time they sign in, and cannot get past that prompt until they do.',
                confirmLabel: 'Ask them to change it',
              }) === null) return;
              try { const r = await auth.requirePasswordChange(); flash(`${r.required} account(s) will be asked to choose a new password at their next sign-in.`); load(); }
              catch (e: any) { fail(e.message || String(e)); }
            }}
          >Ask them to change it</button>
        </div>
      )}
      <DataGrid gridId="admin_users" columns={userCols} rows={users} actions={userActions}
        createLabel="Add user" onCreate={() => setEditing({ isActive: true })} empty={emptyState('No staff accounts yet.', 'An account is one member of staff who can sign in. Add them here and give each one a role; the role is what decides which screens they see.')}
        error={usersError} />
      </>
    );
  };

  return (
    <div className="lg-app">
      {confirmNode}
      <ScreenTitleBar {...moduleHeader('Administration', 'System Users')} />
      <div className="lg-p-5">
        {flashRegion}
        {writeErr && <div className="lg-err lg-mb-3" role="alert">{writeErr}</div>}
        {loadError && <div className="lg-err lg-mb-3" role="alert">{loadError}</div>}
        {/* THE SHARED TAB STRIP, which this screen used to draw itself out of
            plain buttons. What that cost: six stops in the keyboard tab order
            instead of one, no tablist and no tabpanel for a screen reader to
            announce ("tab, 3 of 6" was simply not said), no arrow keys, and
            nothing remembered — so an administrator who opened Single Sign-On,
            changed a setting and came back was put on Users & Roles again. See
            the header of ScreenTabs.tsx for the whole argument. */}
        <ScreenTabs remember="admin.users" value={tab} onChange={setTab} tabs={visibleTabs.map((x) => ({
          key: x.key, label: x.label, render: () => tabPanel(x.key),
        }))} />
      </div>

      {securityFor && <SecurityDrawer user={securityFor} onClose={() => setSecurityFor(null)} flash={flash} reload={load} />}

      {editing && <Drawer width={520} title={editing.id ? 'Edit user' : 'Add user'} onClose={() => setEditing(null)}
        footer={<>{userForm.whyDisabled}<button className="lg-btn--ghost" onClick={() => setEditing(null)}>Cancel</button><button {...userForm.saveButton(saveUser, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
        <div className="lg-drawer-body">
          {/* The drawer stays open on a refusal, so the refusal is rendered in
              it. On the page behind the overlay it could not be read. The region
              is ALWAYS here and empty until there is something to say: a live
              region that arrives carrying its own message is not announced. */}
          {userForm.banner}
          {userForm.requiredLegend}
          {!editing.id && <div className="lg-field"><label className="lg-label" htmlFor={userForm.id('username')}>Username<RequiredMark /></label><input {...userForm.require('username', 'Username', editing.username)} className="lg-input" value={editing.username ?? ''} onChange={(e) => setEditing({ ...editing, username: e.target.value })} />
            {/* Said out loud because it was not obvious and the cost of getting
                it wrong lands on somebody else, days later, at a sign-in box
                that could only say "Incorrect username or password". Sign-in
                now accepts the email address below as well, so the safe advice
                is simply to use it. */}
            <div className="lg-hint">What this person types to sign in. Their email address below works too, so the
              simplest thing is to put the same address in both.</div></div>}
          <div className="lg-field"><label className="lg-label">Display name</label><input {...userForm.field('displayName')} className="lg-input" value={editing.displayName ?? ''} onChange={(e) => setEditing({ ...editing, displayName: e.target.value })} /></div>
          <div className="lg-field"><label className="lg-label">Email</label><input {...userForm.field('email')} className="lg-input" value={editing.email ?? ''} onChange={(e) => setEditing({ ...editing, email: e.target.value })} /></div>
          <div className="lg-field"><label className="lg-label">Role</label><select {...userForm.field('roleId')} className="lg-input" value={editing.roleId ?? ''} onChange={(e) => setEditing({ ...editing, roleId: e.target.value })}><option value="">— none —</option>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></div>
          {!editing.id && <div className="lg-field"><label className="lg-label" htmlFor={userForm.id('password')}>Initial password<RequiredMark /></label><PasswordInput {...userForm.require('password', 'Initial password', editing.password)} className="lg-input" type="password" autoComplete="new-password" value={editing.password ?? ''} onChange={(e) => setEditing({ ...editing, password: e.target.value })} />
            {/* A hand-over secret, not this person's password: it stops working
                the moment they sign in with it. So it has to clear the length
                floor and the blocked-password list — nobody hands out
                "Password1" — but not the "don't use your own name" rules, which
                are about a password somebody keeps. */}
            <div className="lg-hint">At least {minLen} characters, and not one of the passwords attackers try first. The user is prompted to change it at first sign-in.</div></div>}
          {editing.id && <label className="lg-flex lg-items-center lg-gap-2 lg-fs-base lg-mt-2"><input type="checkbox" checked={editing.isActive !== false} onChange={(e) => setEditing({ ...editing, isActive: e.target.checked })} /> Active</label>}
          {editing.id && <StaffRecordField value={editing.employeeId || null} currentName={editing.employeeName ? `${editing.employeeName}${editing.employeeNumber ? ` (#${editing.employeeNumber})` : ''}` : null}
            onChange={(pick) => setEditing({ ...editing, employeeId: pick ? pick.id : null, employeeName: pick ? pick.name : null, employeeNumber: pick ? pick.employeeNumber : null, staffPick: pick })} />}
          {editing.id && <TemporaryAccessForUser userId={editing.id} userName={editing.displayName} ownRoleId={editing.roleId} roles={roles} />}
        </div>
      </Drawer>}

      {resetFor && <Drawer width={440} title={`Reset password — ${resetFor.displayName}`} onClose={() => setResetFor(null)}
        footer={<><button className="lg-btn--ghost" onClick={() => setResetFor(null)}>Cancel</button><button className="lg-btn" disabled={busy || pw.length < minLen} onClick={doReset}>{busy ? 'Resetting…' : 'Reset password'}</button></>}>
        <div className="lg-drawer-body">
          {/* Deliberately type="text": this is a temporary password an
              administrator is about to read out over a desk or a phone, and
              hiding it from the person who has to say it aloud helps nobody. */}
          {writeErr && <div className="lg-err lg-mb-3" role="alert">{writeErr}</div>}
          <div className="lg-field"><label className="lg-label">New temporary password</label><input className="lg-input" type="text" value={pw} onChange={(e) => setPw(e.target.value)} /><div className="lg-hint">At least {minLen} characters, and not one of the passwords attackers try first. The user must change it at next sign-in, and is signed out everywhere.</div></div>
        </div>
      </Drawer>}

      {editingRole && <Drawer width={560} title={editingRole.id ? (editingRole.isSystem ? 'Role access' : 'Edit role') : 'Add role'} onClose={() => setEditingRole(null)}
        footer={(editingRole.isSystem || editingRole.fullAdmin) ? <button className="lg-btn--ghost" onClick={() => setEditingRole(null)}>Close</button> : <><button className="lg-btn--ghost" onClick={() => setEditingRole(null)}>Cancel</button><button className="lg-btn" disabled={busy} onClick={saveRole}>{busy ? 'Saving…' : 'Save role'}</button></>}>
        <div className="lg-drawer-body">
          {writeErr && <div className="lg-err lg-mb-3" role="alert">{writeErr}</div>}
          {editingRole.fullAdmin && <div className="lg-banner lg-mb-3" role="status"><b>Full System Administrator.</b> This role has complete access to every module and to all administration functions. It can't be edited here.</div>}
          <div className="lg-field"><label className="lg-label">Name</label><input className="lg-input" value={editingRole.name ?? ''} disabled={editingRole.isSystem} onChange={(e) => setEditingRole({ ...editingRole, name: e.target.value })} /></div>
          <div className="lg-field"><label className="lg-label">Description</label><input className="lg-input" value={editingRole.description ?? ''} disabled={editingRole.isSystem} onChange={(e) => setEditingRole({ ...editingRole, description: e.target.value })} /></div>
          {!editingRole.fullAdmin && <>
            <div className="lg-group-head">Module access</div>
            <div className="lg-hint lg-mb-2">Pick an access level per module. <b>Administrator</b> grants everything in that module (including delete and any special actions below it).</div>
            {MODULES.map((m) => {
              const tier: Tier = editingRole.tiers?.[m.key] || 'none';
              const setTier = (t: Tier) => setEditingRole({ ...editingRole, tiers: { ...editingRole.tiers, [m.key]: t } });
              return (
                <div key={m.key} className="lg-user-admin__box-2">
                  <div className="lg-flex lg-items-center lg-justify-between lg-gap-3">
                    <div className="lg-fs-base lg-fw-600">{m.label}</div>
                    {/* The module name beside this chooser is a plain <div>, so
                        nothing tied the two together: a screen reader announced
                        twenty identical "combo box"es in a row on the dialog
                        that decides what every officer in the council may read,
                        change and delete, and the only thing telling them apart
                        was a position in a list the listener cannot see. The
                        name leads with the module's own visible words, so a
                        voice-control user saying what is on screen still matches
                        (2.5.3), and says what the chooser sets after them. */}
                    <select aria-label={`${m.label} access level`} className="lg-input lg-user-admin__select lg-user-admin__select-i2" value={tier} disabled={editingRole.isSystem} onChange={(e) => setTier(e.target.value as Tier)}>
                      {m.follows && <option value="follow">{followLabel(m)}</option>}
                      {TIERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                  </div>
                  {m.extras && tier !== 'admin' && (
                    <div className="lg-user-admin__box-3">
                      {m.extras.map(([p, l]) => (
                        <label key={p} className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-user-admin__label">
                          <input type="checkbox" disabled={editingRole.isSystem} checked={!!editingRole.extras?.[p]} onChange={(e) => setEditingRole({ ...editingRole, extras: { ...editingRole.extras, [p]: e.target.checked } })} /> {l}
                        </label>
                      ))}
                    </div>
                  )}
                  {m.extras && tier === 'admin' && <div className="lg-hint lg-user-admin__box-3">Includes all actions: {m.extras.map(([, l]) => l).join(', ')}.</div>}
                </div>
              );
            })}
            <div className="lg-group-head lg-mt-4">Administration</div>
            <label className="lg-flex lg-items-center lg-gap-2 lg-fs-base lg-user-admin__label-2">
              <input type="checkbox" disabled={editingRole.isSystem} checked={!!editingRole.adminUsers} onChange={(e) => setEditingRole({ ...editingRole, adminUsers: e.target.checked })} /> User &amp; role administration
            </label>
            <label className="lg-flex lg-items-center lg-gap-2 lg-fs-base lg-user-admin__label-2">
              <input type="checkbox" disabled={editingRole.isSystem} checked={!!editingRole.adminConfig} onChange={(e) => setEditingRole({ ...editingRole, adminConfig: e.target.checked })} /> System configuration
            </label>
            <label className="lg-flex lg-items-center lg-gap-2 lg-fs-base lg-user-admin__label-2">
              <input type="checkbox" disabled={editingRole.isSystem} checked={!!editingRole.adminHealth} onChange={(e) => setEditingRole({ ...editingRole, adminHealth: e.target.checked })} /> System health &amp; alerts (read only)
            </label>
            {/* ACCOUNT RANGES (WP04.02). The start of the account codes this role
                may put on a journal. Empty means every account. */}
            <div className="lg-group-head lg-mt-4">Accounts this role may journal to</div>
            <label className="lg-label" htmlFor="role-account-ranges">Account code starts with</label>
            <input id="role-account-ranges" className="lg-input" disabled={editingRole.isSystem} value={editingRole.accountRanges || ''} placeholder="Every account" onChange={(e) => setEditingRole({ ...editingRole, accountRanges: e.target.value })} />
            <div className="lg-hint lg-mb-2">For example <b>4, 51</b> lets this role journal only to accounts whose code starts with 4 or 51. Leave it empty for every account. It applies to journals people key, batch imports and standing journals, not to the postings the modules make.</div>
            {/* COST CENTRE RANGES (WP03.10). The cost centres this role may
                charge on a requisition or purchase order. Empty means all. */}
            <div className="lg-group-head lg-mt-4">Cost centres this role may buy for</div>
            <label className="lg-label" htmlFor="role-cc-ranges">Cost centre code starts with</label>
            <input id="role-cc-ranges" className="lg-input" disabled={editingRole.isSystem} value={editingRole.costCentreRanges || ''} placeholder="Every cost centre" onChange={(e) => setEditingRole({ ...editingRole, costCentreRanges: e.target.value })} />
            <div className="lg-hint lg-mb-2">For example <b>PARK</b> limits this role's requisitions and orders to the cost centres whose code starts with PARK. Requisitions and orders also keep to the account ranges above. Leave it empty for every cost centre.</div>
            {editingRole.leftover?.length > 0 && <div className="lg-hint lg-mt-3">Also retains: {editingRole.leftover.join(', ')}.</div>}
            {/* Requiring a second factor per ROLE is the setting a council
                actually wants: the powers that warrant one — write-offs, payment
                files, payroll — already live on the role, so this requires it of
                exactly the people who hold them and nobody else. */}
            <div className="lg-group-head lg-mt-4">Sign-in security</div>
            <label className="lg-flex lg-items-center lg-gap-2 lg-fs-base lg-user-admin__label-2">
              <input type="checkbox" disabled={editingRole.isSystem} checked={!!editingRole.mfaRequired} onChange={(e) => setEditingRole({ ...editingRole, mfaRequired: e.target.checked })} /> Require multi-factor authentication of everyone with this role
            </label>
          </>}
        </div>
      </Drawer>}
    </div>
  );
}

// =================================================================== STAFF RECORD
/**
 * Which employee this sign-in is (crm-2026-11-05c). My Workspace shows the
 * payslips, leave, roster and reviews of the linked record, so this is chosen
 * by user administration and nowhere else. Until it existed the only thing that
 * ever set the link was the demonstration data.
 */
function StaffRecordField({ value, currentName, onChange }: { value: string | null; currentName: string | null; onChange: (pick: any | null) => void }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<any[]>([]);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => { auth.staffRecords(q).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message || String(e)); }); }, 200);
    return () => clearTimeout(t);
  }, [q, open]);
  return (
    <div className="lg-field lg-mt-4">
      <label className="lg-label" htmlFor="user-staff-record">Staff record</label>
      <div className="lg-flex lg-gap-2 lg-items-center">
        <div className="lg-flex-1 lg-fs-base">{currentName || <span className="lg-text-muted">Not linked to a staff record</span>}</div>
        <button type="button" className="lg-btn--ghost" onClick={() => setOpen(!open)}>{open ? 'Close' : (value ? 'Change' : 'Link')}</button>
        {value && <button type="button" className="lg-btn--ghost" onClick={() => { onChange(null); setOpen(false); }}>Unlink</button>}
      </div>
      {open && <div className="lg-mt-2">
        <input id="user-staff-record" className="lg-input" placeholder="Search by name, employee number or email" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        {err && <div className="lg-err lg-mt-2" role="alert">{err}</div>}
        <div role="listbox" aria-label="Staff records" className="lg-mt-2 lg-user-admin__staff-record-field-box">
          {rows.length === 0 && <div className="lg-p-3 lg-fs-md lg-text-muted">No matching staff records. Add the person under People &amp; Payroll &gt; Employees first.</div>}
          {rows.map((r) => (
            <button type="button" role="option" aria-selected={r.id === value} key={r.id} onClick={() => { onChange(r); setOpen(false); }}
              className={`lg-block lg-w-full lg-text-left lg-pointer lg-fs-base lg-user-admin__staff-record-field-btn ${(r.id === value) ? 'lg-user-admin__button-i3--v1a' : 'lg-user-admin__button-i3--v1b'}`}>
              <b>{r.name}</b>{r.employeeNumber ? ` #${r.employeeNumber}` : ''}{r.positionTitle ? `, ${r.positionTitle}` : ''}
              {r.linkedUserName && <div className="lg-fs-sm lg-user-admin__staff-record-field-box-2">Linked to the sign-in "{r.linkedUserName}"</div>}
            </button>
          ))}
        </div>
      </div>}
      <div className="lg-hint">The person whose payslips, leave, roster and reviews this sign-in sees in My Workspace. A sign-in can be linked to one staff record at most.</div>
    </div>
  );
}

// =================================================================== USER SECURITY
/**
 * One person's sign-in security: their second factor, whether it is required of
 * them individually, their federated link, and whether they are on the
 * break-glass list.
 *
 * The reset is the sensitive one. Removing somebody's second factor is exactly
 * what an attacker phones the help desk to ask for, so the confirmation says so
 * plainly and the act is audited (audit.audit_log names the administrator, and
 * platform.login_event records an 'mfa_reset' beside the person's sign-ins).
 */
function SecurityDrawer({ user, onClose, flash, reload }: { user: any; onClose: () => void; flash: (m: string) => void; reload: () => void }) {
  const [u, setU] = useState<any>(user);
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();
  /* Every toggle in here is a WRITE, and a refused one used to be flashed
     through the screen's green banner, which sits on the page BEHIND this
     drawer. The tick box also springs back to its saved value, so the only
     thing the administrator saw was a control that did nothing. The refusal is
     kept in the drawer, in red, and the message is the server's own. */
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<any>, message: string, patch: any) => {
    setBusy(true); setErr(null);
    try { await fn(); setU({ ...u, ...patch }); flash(message); reload(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  };
  return (
    <Drawer width={480} title={`Sign-in security — ${u.displayName}`} onClose={onClose}
      footer={<button className="lg-btn--ghost" onClick={onClose}>Close</button>}>
      {confirmNode}
      <div className="lg-drawer-body">
        {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
        <div className="lg-group-head lg-mt-0">Multi-factor authentication</div>
        <div className="lg-fs-base lg-mb-2">
          Authenticator app: {u.mfaEnabled ? <b className="lg-user-admin__text">set up</b> : <b className="lg-text-danger">not set up</b>}
          {u.roleMfaRequired && <span className="lg-hint"> Required by their role.</span>}
        </div>
        <label className="lg-flex lg-items-center lg-gap-2 lg-fs-base lg-user-admin__label-2">
          <input type="checkbox" disabled={busy} checked={!!u.mfaRequired}
            onChange={(e) => run(() => auth.mfaSetUserRequired(u.id, e.target.checked), 'Saved.', { mfaRequired: e.target.checked })} />
          Require multi-factor authentication of this person
        </label>
        {u.mfaEnabled && (
          <button className="lg-btn--ghost lg-mt-2" disabled={busy} onClick={async () => { if (await ask({ title: `Reset the authenticator for ${u.displayName}?`, consequence: `The second factor is removed from the account, so ${u.displayName} can sign in with just their password until they set up a new device. Only do this if you are certain who you are talking to. The reset is recorded against your name in the sign-in log.`, confirmLabel: 'Reset the authenticator', danger: true,
            }) === null) return; run(() => auth.mfaResetUser(u.id), `Authenticator reset for ${u.displayName}.`, { mfaEnabled: false });
          }}>Reset (lost phone)</button>
        )}

        <div className="lg-group-head">Single sign-on</div>
        <div className="lg-fs-base lg-mb-2">
          {u.ssoLinked ? <>Linked to <b>{u.externalIdp}</b></> : 'Not linked to an identity provider.'}
        </div>
        {u.ssoLinked && (
          <button className="lg-btn--ghost" disabled={busy} onClick={async () => {
            if (await ask({
              title: `Unlink ${u.displayName} from the identity provider?`,
              consequence: `The link to ${u.externalIdp || 'the identity provider'} is removed, so single sign-on no longer recognises this account. ${u.displayName} can sign in with an iConciergeCRM password, or link again the next time they use single sign-on.`,
              confirmLabel: 'Unlink the account',
              danger: true,
            }) === null) return;
            run(() => auth.ssoUnlink(u.id), 'Unlinked.', { ssoLinked: false, externalIdp: null });
          }}>Unlink</button>
        )}
        <label className="lg-flex lg-items-start lg-gap-2 lg-fs-base lg-user-admin__security-drawer-label">
          <input type="checkbox" className="lg-mt-1" disabled={busy} checked={!!u.breakGlass}
            onChange={(e) => run(() => auth.mfaSetBreakGlass(u.id, e.target.checked), 'Saved.', { breakGlass: e.target.checked })} />
          <span>Always allow iConciergeCRM password sign-in (break-glass)
            <div className="lg-hint">Keep at least one administrator flagged. If the identity provider is ever unreachable, this is how somebody gets back in.</div>
          </span>
        </label>
      </div>
    </Drawer>
  );
}

// =================================================================== ACTION GROUPS
function ActionGroupsPanel({ flash, fail }: { flash: (m: string) => void; fail: (m: string) => void }) {
  const groupForm = useDialogForm();
  const [rows, setRows] = useState<any[] | null>(null);
  const [units, setUnits] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();
  /* Both loads were swallowed. `catch(() => setRows([]))` printed "No action
     groups yet." for a refusal, which tells a council its request routing is
     unconfigured when in fact the list could not be read; and the swallowed org
     units left the picker in the drawer empty, so an existing group looked as
     though it belonged to no org unit. Each failure is now stated where its
     rows or its options would have been. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [unitsErr, setUnitsErr] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const load = () => api.srActionGroups().then((r) => { setRows(r); setLoadErr(null); }).catch((e: any) => { setRows([]); setLoadErr(e.message || String(e)); });
  useEffect(() => { load(); api.srOrgUnits().then((u) => { setUnits(u); setUnitsErr(null); }).catch((e: any) => { setUnits([]); setUnitsErr(e.message || String(e)); }); }, []);
  async function save() { setBusy(true); setSaveErr(null); try { await api.srSaveActionGroup(edit); flash('Action group saved.'); setEdit(null); load(); } catch (e: any) { setSaveErr(e.message || String(e)); } finally { setBusy(false); } }
  async function del(g: any) {
    if (await ask({
      title: `Delete action group "${g.name}"?`,
      consequence: `The group and its email address are removed. Any request types routed to it lose their team, so new requests of those kinds will not reach anybody until another group is chosen. Requests already with the group keep their history.`,
      confirmLabel: 'Delete the action group',
      danger: true,
    }) === null) return;
    try { await api.srDeleteActionGroup(g.id); flash('Action group deleted.'); load(); } catch (e: any) { fail(e.message || String(e)); }
  }
  const cols: GridCol[] = [
    { key: 'name', label: 'Name', render: (g) => <b className="lg-text-brand">{g.name}</b> },
    { key: 'email', label: 'Group email', render: (g) => g.email || '—' },
    { key: 'structureUnit', label: 'Org Structure unit', render: (g) => g.structurePath || g.structureUnit || '—', value: (g) => g.structurePath || '' },
    { key: 'typeCount', label: 'Request types', render: (g) => g.typeCount ?? 0, value: (g) => g.typeCount ?? 0 },
  ];
  const actions = [
    { label: 'Edit', onClick: (g: any) => setEdit({ id: g.id, name: g.name, email: g.email, structureUnitId: g.structureUnitId }) },
    { label: 'Delete', danger: true, onClick: (g: any) => del(g) },
  ];
  return (<>
    {confirmNode}
    <div className="lg-group-head lg-mt-0 lg-mb-2">Action groups</div>
    <div className="lg-hint lg-mb-3">Teams that service requests route to, each with a group email address and a unit of the Org Structure (People &amp; Payroll). The people who hold positions in that unit become the team's members, and a request type with no Responsible Officer takes the team's unit.</div>
    {rows === null ? <div className="lg-text-muted">Loading…</div> : (
      <DataGrid gridId="admin_action_groups" columns={cols} rows={rows} actions={actions} error={loadErr}
        createLabel="Create action group" onCreate={() => setEdit({})} empty={emptyState('No action groups yet.', 'An action group is a team that work can be assigned to rather than to one person, so a request does not stall when somebody is on leave. Add the groups your service requests will be routed to.')} />
    )}
    {edit && <Drawer width={460} title={edit.id ? 'Edit action group' : 'Create action group'} onClose={() => setEdit(null)}
      footer={<>{groupForm.whyDisabled}<button className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button><button {...groupForm.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      <div className="lg-drawer-body">
        {saveErr && <div className="lg-err lg-mb-3" role="alert">{saveErr}</div>}
        {unitsErr && <div className="lg-err lg-mb-3" role="alert">The Org Structure could not be read, so the picker below is empty rather than showing none. Do not save this group until it loads, or its unit may be cleared. {unitsErr}</div>}
        <div className="lg-field"><label className="lg-label" htmlFor={groupForm.id('name')}>Name<RequiredMark /></label><input {...groupForm.require('name', 'Name', edit.name)} className="lg-input" value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div>
        <div className="lg-field"><label className="lg-label">Group email address</label><input className="lg-input" value={edit.email ?? ''} onChange={(e) => setEdit({ ...edit, email: e.target.value })} placeholder="team@council.gov.au" /></div>
        <div className="lg-field"><label className="lg-label" htmlFor="ag-unit">Org Structure unit</label><select id="ag-unit" className="lg-input" value={edit.structureUnitId ?? ''} onChange={(e) => setEdit({ ...edit, structureUnitId: e.target.value || null })}><option value="">None</option>{units.map((u: any) => <option key={u.id} value={u.id}>{u.path || u.name}</option>)}</select>
          <div className="lg-hint">From People &amp; Payroll, Org Structure. Its people become the team's members.</div></div>
      </div>
    </Drawer>}
  </>);
}

// =================================================================== LOGIN EVENTS
function LoginEventsPanel() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [q, setQ] = useState('');
  // `catch(() => setRows([]))` here read "no events yet" for a 403, which is the
  // most misleading answer this panel could give: an audit log that has been
  // REFUSED and an audit log that is EMPTY are the opposite of each other.
  const [err, setErr] = useState<string | null>(null);
  const load = (query?: string) => auth.loginEvents(query || undefined)
    .then((r) => { setRows(r); setErr(null); })
    .catch((e: any) => { setRows([]); setErr(e.message || String(e)); });
  // This is a SERVER search over the sign-in audit log — an unbounded table that
  // is never loaded whole, so there is no column filter row here and this box is
  // the screen's one and only search affordance.
  //
  // It used to need Enter or a Search button, which made it the odd one out: a
  // field you type into and nothing happens is a different thing to learn from
  // the register filter rows two menu items away, which respond as you type. It
  // applies as you type now, debounced 300ms so an audit-log query is not run per
  // letter, and the Search button is gone — a button beside a field that already
  // does the work is a control that only ever confirms what has already happened.
  // Clear stays: it is not a second search, it is the way OUT of one.
  useEffect(() => { const h = setTimeout(() => load(q.trim() || undefined), 300); return () => clearTimeout(h); }, [q]);
  const EV: Record<string, [string, string, string]> = { login: ['var(--lg-green-750)', 'var(--lg-success-wash)', 'Sign in'], logout: ['var(--lg-blue-650)', 'var(--lg-grey-50-4)', 'Sign out'], login_failed: ['var(--lg-red-650)', 'var(--lg-danger-wash)', 'Failed sign in'] };
  return (<>
    <div className="lg-group-head lg-mt-0 lg-mb-2">Login &amp; logout events</div>
    <div className="lg-flex lg-gap-2 lg-mb-3">
      <input className="lg-input lg-mb-0 lg-user-admin__login-events-panel-input" aria-label="Search sign-in events by login name" placeholder="Search by login name…" value={q} onChange={(e) => setQ(e.target.value)} />
      {q && <button className="lg-btn--ghost" onClick={() => setQ('')}>Clear</button>}
    </div>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    {rows === null ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? (err ? null : <div className="lg-text-muted lg-italic">No events{q ? ` for “${q}”` : ''} yet.</div>) : (
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">When</th><th className="lg-th--last">Login name</th><th className="lg-th--last">User</th><th className="lg-th--last">Event</th></tr></thead>
        <tbody>{rows.map((e) => { const [fg, bg, l] = EV[e.event] || EV.login; return (
          <tr key={e.id}>
            <td className="lg-td">{String(e.at).slice(0, 19).replace('T', ' ')}</td>
            <td className="lg-td lg-fs-md lg-user-admin__login-events-panel-cell">{e.loginName || '—'}</td>
            <td className="lg-td">{e.fullName || '—'}</td>
            <td className="lg-td"><span className="lg-fs-sm lg-fw-700 lg-user-admin__login-events-panel-text lg-user-admin__span-i4" style={cssVars({ '--lg-user-admin-i4-color': cssPx(fg), '--lg-user-admin-i4-background': cssPx(bg) })}>{l}</span></td>
          </tr>
        ); })}</tbody>
      </table>
    )}
  </>);
}

// =================================================================== ONLINE
/* ---- TEMPORARY ACCESS (WP04.05) ---------------------------------------------
   A role lent to somebody for a date range while they act in it, with a
   reason. It starts and ends on its dates by itself. Nobody can lend a role to
   themselves; the server refuses it, so the form says so rather than offering. */
const grantState: Record<string, string> = { active: 'Active', upcoming: 'Starts later', ended: 'Ended', revoked: 'Revoked' };
const ddmmyyyy = (d?: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');

function TemporaryAccessForUser({ userId, userName, ownRoleId, roles }: { userId: string; userName?: string; ownRoleId?: string; roles: any[] }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const today = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({ roleId: '', startsOn: today, endsOn: '', reason: '' });
  const [revoking, setRevoking] = useState<any | null>(null);
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => auth.userAccessGrants(userId).then((r) => { setRows(r); }).catch((e: any) => { setRows([]); setErr(e.message || String(e)); });
  useEffect(() => { load(); }, [userId]);
  async function lend() {
    setBusy(true); setErr(null); setOk(null);
    try {
      await auth.grantAccess(userId, form);
      setOk('Access lent. It applies from the first day and ends by itself after the last.');
      setAdding(false); setForm({ roleId: '', startsOn: today, endsOn: '', reason: '' }); load();
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function revoke() {
    setBusy(true); setErr(null); setOk(null);
    try { await auth.revokeAccess(revoking.id, why); setOk('Access ended.'); setRevoking(null); setWhy(''); load(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  const lendable = roles.filter((r) => r.id !== ownRoleId);
  return (
    <div className="lg-mt-5 lg-pt-3 lg-user-admin__temporary-access-for-user-box">
      <div className="lg-group-head lg-mt-0">Temporary access</div>
      <div className="lg-hint lg-mb-2">Lend {userName || 'this person'} another role for the days they act in it, for example while covering somebody on leave. It ends by itself.</div>
      {err && <div className="lg-err lg-mb-2" role="alert">{err}</div>}
      {ok && <div className="lg-banner lg-mb-2 lg-user-admin__temporary-access-for-user-box-2" role="status">{ok}</div>}
      {rows === null ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? <div className="lg-text-muted lg-fs-md">None.</div> : (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Role</th><th className="lg-th--last">From</th><th className="lg-th--last">To</th><th className="lg-th--last">State</th><th className="lg-th--last"></th></tr></thead>
          <tbody>{rows.map((g) => (
            <tr key={g.id}>
              <td className="lg-td"><b>{g.roleName}</b><div className="lg-hint lg-m-0">{g.reason}</div></td>
              <td className="lg-td">{ddmmyyyy(g.startsOn)}</td><td className="lg-td">{ddmmyyyy(g.endsOn)}</td>
              <td className="lg-td">{grantState[g.state] || g.state}{g.state === 'revoked' && g.revokeReason ? <div className="lg-hint lg-m-0">{g.revokeReason}</div> : null}</td>
              <td className="lg-td">{(g.state === 'active' || g.state === 'upcoming') && <button className="lg-btn--sm" onClick={() => { setRevoking(g); setWhy(''); }}>End early</button>}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {revoking && (
        <div className="lg-mt-3">
          <label className="lg-label" htmlFor="grant-revoke-why">Why is the {revoking.roleName} access ending early?</label>
          <input id="grant-revoke-why" className="lg-input" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="For example, back from leave early" />
          <div className="lg-flex lg-gap-2"><button className="lg-btn--ghost" onClick={() => setRevoking(null)}>Keep it</button><button className="lg-btn" disabled={busy} onClick={revoke}>{busy ? 'Ending…' : 'End access'}</button></div>
        </div>
      )}
      {!adding ? <button className="lg-btn--ghost lg-mt-3" onClick={() => setAdding(true)}>Lend a role…</button> : (
        <div className="lg-mt-3 lg-p-3 lg-user-admin__temporary-access-for-user-box-3">
          <label className="lg-label" htmlFor="grant-role">Role</label>
          <select id="grant-role" className="lg-input" value={form.roleId} onChange={(e) => setForm({ ...form, roleId: e.target.value })}><option value="">Choose a role</option>{lendable.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><label className="lg-label" htmlFor="grant-from">First day</label><DateInput id="grant-from" type="date" className="lg-input" value={form.startsOn} onChange={(e) => setForm({ ...form, startsOn: e.target.value })} /></div>
            <div className="lg-flex-1"><label className="lg-label" htmlFor="grant-to">Last day</label><DateInput id="grant-to" type="date" className="lg-input" value={form.endsOn} onChange={(e) => setForm({ ...form, endsOn: e.target.value })} /></div>
          </div>
          <label className="lg-label" htmlFor="grant-why">Why</label>
          <input id="grant-why" className="lg-input" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="For example, acting Rates Team Leader while Jo is on leave" />
          <div className="lg-hint lg-mb-2">At most a year. You cannot lend a role to yourself; another administrator has to.</div>
          <div className="lg-flex lg-gap-2"><button className="lg-btn--ghost" onClick={() => setAdding(false)}>Cancel</button><button className="lg-btn" disabled={busy} onClick={lend}>{busy ? 'Saving…' : 'Lend the role'}</button></div>
        </div>
      )}
    </div>
  );
}

/* ---- ACCESS REVIEWS (WP04.19, WP04.22) ----------------------------------------
   Managers decide reviews in Approvals. This is the user administrator's end:
   what managers said needs to change, people with no manager to ask, and every
   active sign-in on one page with what is worth asking about it. */
const reviewReason: Record<string, string> = { periodic: 'Periodic review', role_change: 'Role changed', position_change: 'Moved position' };
function AccessReviewsPanel() {
  const [todo, setTodo] = useState<any[]>([]);
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [acting, setActing] = useState<any | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => {
    auth.accessReviews().then(setTodo).catch((e: any) => setErr(e.message || String(e)));
    auth.accessReviewReport().then(setRows).catch((e: any) => setErr(e.message || String(e)));
  };
  useEffect(load, []);
  async function runNow() {
    setBusy(true); setErr(null); setOk(null);
    try { const r = await auth.runAccessReviews(); setOk(`Raised ${r.periodic + r.fromChanges} review(s): ${r.periodic} in a round and ${r.fromChanges} after a role or position change. ${r.skipped} already had one waiting.`); load(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function done() {
    setBusy(true); setErr(null);
    try { await auth.actionAccessReview(acting.id, note); setActing(null); setNote(''); setOk('Recorded.'); load(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  const cols: GridCol[] = [
    { key: 'displayName', label: 'Name', render: (u) => <b className="lg-text-brand">{u.displayName}</b> },
    { key: 'roleName', label: 'Role', render: (u) => <>{u.roleName || '(none)'}{u.temporaryRoles ? <div className="lg-fs-sm lg-user-admin__box">plus temporary access</div> : null}</> },
    { key: 'positionTitle', label: 'Position', render: (u) => u.positionTitle || <span className="lg-text-muted">No staff profile</span> },
    { key: 'lastLogin', label: 'Last sign-in', render: (u) => (u.lastLogin ? String(u.lastLogin).slice(0, 10) : 'never'), value: (u) => u.lastLogin || '' },
    { key: 'lastReviewedAt', label: 'Last reviewed', render: (u) => (u.lastReviewedAt ? `${String(u.lastReviewedAt).slice(0, 10)}${u.lastReviewStatus === 'change_needed' ? ', change needed' : ''}` : u.lastReviewStatus === 'pending' ? 'Waiting' : 'Never'), value: (u) => u.lastReviewedAt || '' },
    { key: 'flags', label: 'Worth asking about', value: (u) => (u.flags || []).join('; '), render: (u) => (u.flags || []).length ? <ul className="lg-m-0 lg-pl-4 lg-fs-md">{u.flags.map((f: string) => <li key={f}>{f}</li>)}</ul> : <span className="lg-text-muted">Nothing</span> },
  ];
  return (<>
    <div className="lg-hint lg-mb-3">Each person&rsquo;s manager confirms their access in Approvals, every so many days (set under People and Payroll, Approvals, Approval paths) and straight away when their role or position changes. Nothing is removed automatically: when a manager says access needs to change, it is listed here for you to change and record.</div>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    {ok && <div className="lg-banner lg-mb-3 lg-user-admin__temporary-access-for-user-box-2" role="status">{ok}</div>}
    <button className="lg-btn--ghost lg-mb-3" disabled={busy} onClick={runNow}>{busy ? 'Raising…' : 'Raise a review round now'}</button>
    <div className="lg-group-head lg-mt-1">For you to act on</div>
    {todo.length === 0 ? <div className="lg-text-muted lg-fs-md lg-mb-3">Nothing. No manager has asked for a change, and everybody has a manager to review them.</div> : (
      <table className="lg-table lg-mb-3">
        <thead><tr><th className="lg-th--last">Person</th><th className="lg-th--last">Why</th><th className="lg-th--last">What was said</th><th className="lg-th--last"></th></tr></thead>
        <tbody>{todo.map((r) => (
          <tr key={r.id}>
            <td className="lg-td"><b>{r.userName}</b><div className="lg-hint lg-m-0">{r.roleName}</div></td>
            <td className="lg-td">{reviewReason[r.reason] || r.reason}{r.noManager ? <div className="lg-hint lg-m-0">No staff profile, so no manager to ask</div> : null}</td>
            <td className="lg-td">{r.status === 'change_needed' ? <>{r.decidedBy} said it needs to change: {r.note || '(no reason given)'}</> : <span className="lg-text-muted">Check it yourself</span>}</td>
            <td className="lg-td"><button className="lg-btn--sm" onClick={() => { setActing(r); setNote(''); }}>Record what was done</button></td>
          </tr>
        ))}</tbody>
      </table>
    )}
    {acting && (
      <div className="lg-banner lg-mb-3">
        <label className="lg-label" htmlFor="review-done">What was done for {acting.userName}?</label>
        <input id="review-done" className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example, changed to Rates Officer, or checked and correct" />
        <div className="lg-flex lg-gap-2"><button className="lg-btn--ghost" onClick={() => setActing(null)}>Cancel</button><button className="lg-btn" disabled={busy} onClick={done}>Record it</button></div>
      </div>
    )}
    <div className="lg-group-head">Access review report</div>
    <DataGrid gridId="admin_access_review_report" columns={cols} rows={rows} error={err}
      empty={emptyState('Nobody is signed up yet.', 'Every active sign-in is listed here with what is worth asking about it: full access, no staff profile, no recent sign-in, temporary access, a change since the last review.')} />
  </>);
}

/** Everything lent today or still to start, across the council, for review. */
function TemporaryAccessRegister() {
  const [rows, setRows] = useState<any[]>([]);
  const [all, setAll] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { auth.accessGrants(all ? 'all' : undefined).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message || String(e)); }); }, [all]);
  const cols: GridCol[] = [
    { key: 'userName', label: 'Person' },
    { key: 'roleName', label: 'Role lent' },
    { key: 'startsOn', label: 'From', render: (g) => ddmmyyyy(g.startsOn) },
    { key: 'endsOn', label: 'To', render: (g) => ddmmyyyy(g.endsOn) },
    { key: 'state', label: 'State', value: (g) => grantState[g.state] || g.state },
    { key: 'reason', label: 'Why' },
    { key: 'grantedBy', label: 'Lent by' },
  ];
  return (<>
    <div className="lg-hint lg-mb-3">Roles lent to staff for a while, so somebody acting in a role has its access for those days and no longer. Lend or end one from the person&rsquo;s entry under Users.</div>
    <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mb-3"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Include ended and revoked</label>
    <DataGrid gridId="admin_access_grants" columns={cols} rows={rows} error={err}
      empty={emptyState(all ? 'No temporary access has ever been lent.' : 'Nobody has temporary access today or coming up.', 'Temporary access is lent from a person\'s entry under Users, for the days they act in another role.')} />
  </>);
}

function OnlinePanel() {
  const [rows, setRows] = useState<any[] | null>(null);
  // Same shape, same reason: "Nobody is online right now" for a refused request
  // is a false statement about the council, not a description of the error.
  const [err, setErr] = useState<string | null>(null);
  const load = () => auth.onlineUsers()
    .then((r) => { setRows(r); setErr(null); })
    .catch((e: any) => { setRows([]); setErr(e.message || String(e)); });
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, []);
  const ago = (ts: string) => { const s = Math.max(0, Math.round((Date.now() - new Date(ts).getTime()) / 1000)); return s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`; };
  return (<>
    <div className="lg-group-head lg-mt-0 lg-mb-2">Users currently online</div>
    <div className="lg-hint lg-mb-3">Staff with an active session seen in the last 15 minutes. Refreshes automatically.</div>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    {rows === null ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? (err ? null : <div className="lg-text-muted lg-italic">Nobody is online right now.</div>) : (
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">User</th><th className="lg-th--last">Login name</th><th className="lg-th--last">Role</th><th className="lg-th--last">Signed in</th><th className="lg-th--last">Last active</th></tr></thead>
        <tbody>{rows.map((u) => (
          <tr key={u.id}>
            <td className="lg-td"><span className="lg-inline-block lg-mr-2 lg-user-admin__online-panel-text"/><b className="lg-text-brand">{u.displayName}</b></td>
            <td className="lg-td lg-fs-md lg-user-admin__login-events-panel-cell">{u.username}</td>
            <td className="lg-td">{u.roleName || '—'}</td>
            <td className="lg-td">{u.sessionStarted ? String(u.sessionStarted).slice(0, 16).replace('T', ' ') : '—'}</td>
            <td className="lg-td">{u.lastSeen ? ago(u.lastSeen) : '—'}</td>
          </tr>
        ))}</tbody>
      </table>
    )}
  </>);
}
