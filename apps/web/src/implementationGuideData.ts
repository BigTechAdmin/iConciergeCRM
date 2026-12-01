/* =============================================================================
 * THE IMPLEMENTATION GUIDE (build 51, Changes v14)
 *
 * For the business consultant implementing iConciergeCRM at a council: the
 * phases of an implementation in order, each with who is involved, what to do,
 * a checklist to tick off and the things that commonly go wrong. The data
 * migration chapter has one section per group of steps on Set Up Your Council,
 * and each step shows its own group's section.
 *
 * Written as data so the screen, the per-step panels and the printed guide all
 * read the same words.
 * ========================================================================== */
export type GuideSection = {
  id: string; title: string; summary: string; who?: string[];
  steps?: string[]; checklist?: string[]; tips?: string[];
  /** The migration group this section explains, when it is one. */
  group?: string;
};
export type GuideChapter = { id: string; title: string; intro: string; sections: GuideSection[] };

export const GUIDE_TITLE = 'iConciergeCRM implementation guide';
export const GUIDE_SUBTITLE = 'For business consultants implementing iConciergeCRM at a council';

export const GUIDE: GuideChapter[] = [
  {
    id: 'about', title: '1. About this guide',
    intro: 'This guide takes a consultant through an implementation from the first meeting to the handover after go-live. Work through the chapters in order; each section has a checklist you can tick as you go, and your ticks are kept on this computer.',
    sections: [
      { id: 'about-roles', title: 'Who does what', summary: 'An implementation is shared between the consultant and the council. Agree the names for each role at the first meeting and record them in the project plan.',
        who: ['Consultant: leads the implementation, configures the system and runs the data migration with the council', 'Council project sponsor: a director who makes the decisions and clears the way', 'Council project lead: the day-to-day contact who books people and rooms',
          'Finance lead: the chart of accounts, periods, budgets and the opening balances', 'Data owners: one person for each register (rates, property, customers, assets, staff)', 'IT contact: servers, sign-in, email, backups and the network'],
        checklist: ['Every role has a named person', 'Contact details are in the project plan', 'The sponsor has agreed how decisions are made and recorded'] },
      { id: 'about-use', title: 'How to use this guide', summary: 'Each chapter is a phase. Each section says who is involved, the steps, a checklist and tips from earlier implementations. On Set Up Your Council, each step shows the section of this guide for its own data.',
        tips: ['Print a chapter, or the whole guide, with Print or save as PDF; choose "Save as PDF" in the print window to keep a copy.', 'The ticks are per computer. Print the checklist for a workshop so the council can sign it off on paper.'] },
    ],
  },
  {
    id: 'initiation', title: '2. Initiation',
    intro: 'Agree what is being implemented, by whom and by when, before anything is configured.',
    sections: [
      { id: 'init-kickoff', title: 'Kick-off meeting', summary: 'Meet the sponsor, the project lead and the data owners together. Walk through this guide, the timeline and what the council needs to provide.',
        steps: ['Confirm the modules the council will use, and those switched off for now', 'Agree the go-live date and work back from it: about four weeks for testing, two for training and one for the final load', 'Agree a weekly progress meeting and who attends', 'Agree where decisions, issues and risks are recorded'],
        checklist: ['Scope agreed in writing', 'Timeline agreed', 'Weekly meeting booked', 'Decision and issues log started'] },
      { id: 'init-env', title: 'Environments and access', summary: 'Each council has a Test, a Training and a Production environment. Configure and migrate in Test, train in Training, go live in Production.',
        steps: ['Confirm the servers or hosting, and who looks after them', 'Install the current build in Test and confirm the build number on the health page', 'Create the consultant\'s and the project lead\'s sign-ins with the System Administrator role', 'Agree how staff sign in (Microsoft 365 or the system\'s own sign-in)'],
        checklist: ['Test is installed and reachable from the council network', 'Training is installed', 'Production is installed but not yet in use', 'Sign-in method agreed'],
        tips: ['Always fully close an old server window before restarting, then check the health page shows the build you expect. Most "it is not working" reports are a server still running an older build.'] },
    ],
  },
  {
    id: 'discovery', title: '3. Discovery',
    intro: 'Learn how the council works today and what its data looks like, so the configuration and the migration are designed once.',
    sections: [
      { id: 'disc-current', title: 'How the council works today', summary: 'Run a short workshop for each area: finance, rates, property, customer service, regulatory, works, people and records. Note the screens, reports, letters and exceptions each team relies on.',
        checklist: ['Workshop held for each area in scope', 'Reports and letters each team relies on are listed', 'Exceptions and workarounds are written down'] },
      { id: 'disc-extract', title: 'Extracts from the old system', summary: 'Ask the council for an extract of each register from the old system. Moving from Civica Authority has its own kit in Before you start: the extract, how records are matched, and the reconciliation.',
        steps: ['Agree the extract format: CSV with a heading row, one file per dataset, or the Excel workbooks from Before you start', 'Ask for a full extract early, even if it is old, to find problems while there is time', 'Agree the date of the final extract, close to go-live'],
        checklist: ['First full extract received', 'Each data owner has seen their extract', 'Final extract date agreed'] },
      { id: 'disc-coa', title: 'Chart of accounts and the four-part account number', summary: 'Every amount is coded Cost Centre, Natural Account, Project, Sub Project, four digits each. Agree the council\'s numbering with the finance lead before loading the ledger.',
        steps: ['Map the old cost centres and accounts to four-digit numbers; keep the old code as the legacy code', 'Decide which parts the council budgets at (Budget Settings): many councils budget at Cost Centre and Natural Account only', 'Link each cost centre to its Org Structure unit so managers see their own budgets', 'Agree the General Ledger periods: twelve monthly periods, or the council\'s own dates (for example period 1 from 29 June to 28 July)'],
        checklist: ['Account numbering agreed and signed off', 'Budget segments agreed', 'Period dates agreed for this year and next'] },
      { id: 'disc-org', title: 'The Org Structure and approvals', summary: 'Approvals follow the Org Structure: requisitions, timesheets, budget reviews and held changes go up it. Draw the structure with the council, down to teams, with the position that manages each unit.',
        checklist: ['Every unit has a manager position', 'Directorates are marked as directorates (the head approves budget reviews last by default)', 'Delegations (purchase limits) are agreed for each position'] },
    ],
  },
  {
    id: 'configuration', title: '4. Configuration',
    intro: 'Set the system up for this council in Test. Record every choice in the decision log so Production is set up the same way.',
    sections: [
      { id: 'cfg-identity', title: 'Council identity and modules', summary: 'Set the council\'s name, logo, address and what its documents print, then switch on the modules in scope.',
        checklist: ['Council identity complete (no demo name left)', 'Modules switched on and off as agreed', 'Document templates show the council\'s logo and footer'] },
      { id: 'cfg-roles', title: 'Roles and sign-ins', summary: 'Start from the standard roles and change only what the council needs. Keep System Administrator to a few people; edit and delete on registers are limited to the roles that hold those permissions.',
        checklist: ['Roles reviewed with each team', 'Administrators named and kept to a few', 'Test sign-ins for each role made for user acceptance testing'] },
      { id: 'cfg-finance', title: 'Finance set-up', summary: 'Periods, approval paths, budget settings and the budget review chain.',
        steps: ['Create the financial years and their General Ledger periods', 'Set Approval Paths for each kind of approval, with nominees where the council wants them', 'In Budget Preparation, Budget settings: the segments, the review approval chain (by default unit manager then directorate head), the Responsible Accounting Officer, and the statement line for any account that needs it', 'Set each capital project\'s capital category and funding source for the quarterly review statement'],
        checklist: ['Periods created and match the council\'s dates', 'Approval paths set', 'Budget settings saved', 'Statement lines checked with the finance lead'] },
      { id: 'cfg-integrations', title: 'Integrations', summary: 'Administration, Integrations lists every connection and its state. Set up only what is in scope; each one can be tested from its own screen.',
        steps: ['Email (Microsoft 365 or SMTP): until it is connected, emails fail and show as dead letters on System Health', 'Maps: choose Google Maps or OpenStreetMap as the default map. Google needs its API key on GIS Integration', 'SMS, payments, Australia Post and the council GIS as agreed'],
        checklist: ['Email sends a test message', 'Default map chosen and the map loads', 'Each other integration tested'] },
    ],
  },
  {
    id: 'migration', title: '5. Data migration',
    intro: 'Load the council\'s data on Set Up Your Council, in the order of the steps on the left. Each step has its own section below and shows it beside the step.',
    sections: [
      { id: 'mig-method', title: 'The method for every step', summary: 'Every step works the same way: get the template or export, fill it in, upload, map the columns and values, preview, load, then accept the result or rewind it.',
        steps: ['Download the CSV template (or the group\'s workbook) from the step', 'Fill it from the council\'s extract; keep the first row as the headings', 'Upload it, map any columns the step did not recognise, and map values (for example old status codes)', 'Preview: nothing is written, and every row that would be refused says why', 'Load, then check the results and the reconciliation, and Accept to keep them or Rewind to undo the load', 'Use Export on the step to check what is loaded'],
        checklist: ['The council\'s data owner has seen each step\'s preview', 'Every refused row is fixed at the source or explained', 'Each load is accepted, not left open'],
        tips: ['Load into Test first, as many times as you need. Load Production once, from the final extract.', 'A step is never before the data it needs; if a step says to load something first, do that.'] },
      { id: 'mig-ledger', group: 'ledger', title: 'The ledger: accounts, cost centres and projects', summary: 'The chart of accounts, cost centres, projects and sub projects, the opening trial balance and any ledger history.',
        who: ['Finance lead'], steps: ['Load accounts, then cost centres (with their Org Structure unit where it exists), then projects and sub projects', 'Load the trial balance at the cut-over date; it must balance', 'Load ledger history only if the council wants last year\'s figures in reports and the quarterly review'],
        checklist: ['Trial balance balances and agrees to the old system', 'Every cost centre is four digits, with its old code as the legacy code', 'Finance lead has signed off the trial balance'] },
      { id: 'mig-land', group: 'land', title: 'The land: suburbs, streets, properties and parcels', summary: 'The address register everything else points at.',
        who: ['Property and rates data owners'], steps: ['Load suburbs and streets, then properties, then parcels and the links between them', 'Load valuations and property attributes'],
        checklist: ['Property count agrees to the old system', 'Every parcel is linked to a property', 'Valuations agree to the Valuer General file'] },
      { id: 'mig-people', group: 'people', title: 'Customers, and who owns what', summary: 'Customers (residents, ratepayers and businesses), their contacts and ownership of properties and parcels.',
        who: ['Customer service and rates data owners'], checklist: ['Duplicate customers resolved before loading', 'Every rated property has an owner', 'Postal addresses checked'],
        tips: ['A resident only ever sees their own information in the resident app, so the link from a sign-in to the right customer matters. Check a sample.'] },
      { id: 'mig-rates', group: 'rates', title: 'Rates and water', summary: 'Rating categories, the rate roll, arrears, direct debits and water meters.',
        who: ['Rates lead'], checklist: ['Rate levy for a sample of properties agrees to the old system', 'Arrears balance agrees to the debtors control account', 'Direct debits loaded and checked'] },
      { id: 'mig-money', group: 'money', title: 'Debtors, creditors, purchasing and fees', summary: 'Sundry debtors and open invoices, trust holdings, creditors and open bills, and the fees and charges.',
        who: ['Finance lead', 'Accounts payable and receivable officers'], checklist: ['Open debtors agree to the control account', 'Open creditors agree to the control account', 'Bank details of creditors checked by a second person', 'Fees and charges agree to the adopted schedule'] },
      { id: 'mig-assets', group: 'assets', title: 'Assets, reserves, investments, loans and grants', summary: 'The asset register, the reserves (external and internal), investments, borrowings and grants.',
        who: ['Finance lead', 'Asset manager'], checklist: ['Asset values agree to the ledger', 'Reserve balances agree to the ledger', 'Investments and loans agree to the statements'] },
      { id: 'mig-works', group: 'works', title: 'Works, plant and the store', summary: 'Jobs, plant and the store\'s items and stock on hand.', who: ['Works and stores leads'], checklist: ['Open jobs loaded with their cost centres', 'Plant register agrees to the asset register', 'Stock on hand agrees to the stocktake'] },
      { id: 'mig-org', group: 'organisation', title: 'The council, the Org Structure, staff and payroll', summary: 'Councillors and committees, the Org Structure, positions, staff, sign-ins and payroll details.',
        who: ['People and culture lead', 'Payroll officer'], checklist: ['Every unit has a manager position', 'Every staff member has a position', 'Sign-ins are linked to staff profiles (approvals need it)', 'A parallel pay run agrees before go-live'] },
      { id: 'mig-budgets', group: 'budgets', title: 'Budgets', summary: 'The adopted budget for the year and any amendments already made. After loading, open the first quarterly review on it.',
        who: ['Finance lead'], steps: ['Load the budget at the parts of the account number the council budgets at', 'Check it on the Worksheet, period by period, against the adopted budget', 'Open the quarterly review for the current quarter, and print the Quarterly Budget Review Statement to check its layout with the finance lead'],
        checklist: ['Budget total agrees to the adopted budget', 'Periods follow the council\'s General Ledger periods', 'The first review is open'] },
      { id: 'mig-community', group: 'community', title: 'Venues, contributions, community grants and contracts', summary: 'Venues and bookings, developer contributions, community grants and contracts.', checklist: ['Future bookings loaded', 'Developer contribution balances agree to the ledger', 'Contracts loaded with their values and dates'] },
      { id: 'mig-registers', group: 'registers', title: 'Cemeteries, leases and the legal register', summary: 'Cemetery records, leases and licences, and the legal register.', checklist: ['Cemetery records checked by the cemetery officer', 'Lease dates and rents checked', 'Legal matters checked by the governance officer'] },
      { id: 'mig-service', group: 'service', title: 'Customer service: requests, knowledge, letters and appointments', summary: 'Open service requests, the knowledge base, letter templates and appointments.', checklist: ['Open requests loaded with their officers', 'Knowledge articles reviewed for currency', 'Letter templates show the council\'s logo'] },
      { id: 'mig-regulatory', group: 'regulatory', title: 'Permits, parking, waste, health, pools and fire safety', summary: 'The regulatory registers and their inspection history.', checklist: ['Current permits loaded', 'Inspection programs loaded with their next dates', 'Waste services agree to the rate roll'] },
      { id: 'mig-paper', group: 'paper', title: 'Documents, and the old system\'s archive', summary: 'Documents linked to records, and the old system\'s archive for reference.', checklist: ['Documents load from the server folder declared for them', 'A sample opens from its record', 'The archive is searchable'] },
    ],
  },
  {
    id: 'testing', title: '6. Testing',
    intro: 'The council tests the system with its own data and its own processes before anyone relies on it.',
    sections: [
      { id: 'test-uat', title: 'User acceptance testing', summary: 'Each team runs its own test scripts in Test, with test sign-ins for each role.',
        steps: ['Write a test script for each process in scope, with the expected result', 'Each team runs its scripts and records the result', 'Fix or explain every failure, and retest'],
        checklist: ['Every process has a script', 'Every script has passed, or its failure is accepted by the sponsor', 'Sponsor has signed off testing'] },
      { id: 'test-recon', title: 'Reconciliation and parallel runs', summary: 'The figures must agree to the old system: the trial balance, the rate levy, the debtors and creditors, and a pay run.',
        checklist: ['Trial balance agrees', 'Rate levy agrees for every category', 'A parallel pay run agrees to the cent', 'Finance lead has signed off the reconciliation'] },
    ],
  },
  {
    id: 'training', title: '7. Training',
    intro: 'Train people in the Training environment, on their own processes, close to go-live.',
    sections: [
      { id: 'train-plan', title: 'Training plan', summary: 'Train by role, not by module. A short session for every user, and longer ones for power users and administrators.',
        checklist: ['Training plan agreed', 'Every user booked into a session', 'Power users and administrators trained first', 'User manuals shared (each module has one)'] },
    ],
  },
  {
    id: 'golive', title: '8. Go-live',
    intro: 'Move from the old system to iConciergeCRM over a short, planned cut-over.',
    sections: [
      { id: 'go-cutover', title: 'The cut-over', summary: 'Freeze the old system, take the final extract, load Production, reconcile, and open for business.',
        steps: ['Announce the freeze date to staff and, where needed, residents', 'Take the final extract and load Production step by step, accepting each load', 'Reconcile the trial balance, the rate levy, the debtors and creditors', 'Sponsor decides to go live, and the decision is recorded'],
        checklist: ['Final extract loaded', 'Reconciliation signed off', 'Go-live decision recorded'] },
      { id: 'go-health', title: 'System Health and backups', summary: 'Before go-live the System Health page should be green. A check that cannot be fixed yet can be acknowledged with the reason, and dead letters (for example test emails before Microsoft 365 was connected) can be cleared.',
        steps: ['Open Administration, System Health and fix each check that needs attention', 'Acknowledge, with the reason, any check that is understood and cannot be fixed before go-live', 'Clear the dead letters that are understood, or retry them once the cause is fixed', 'On a server running the containers, mount the server\'s backup folder into the API container and set BACKUP_DIR (Administration, Backups explains each step)', 'Take a backup, and test restoring it'],
        checklist: ['System Health shows everything working', 'Backups run every night and are copied off the server', 'A restore has been tested'] },
    ],
  },
  {
    id: 'postlive', title: '9. After go-live',
    intro: 'Stay close for the first month-end and the first quarterly review, then hand over.',
    sections: [
      { id: 'post-hypercare', title: 'Hypercare and handover', summary: 'For the first weeks, check in daily with the project lead and fix issues quickly. Hand over once the first month-end and the first quarterly review are done.',
        checklist: ['Daily check-in for the first two weeks', 'First month-end closed', 'First quarterly review submitted and its statement printed for council', 'Handover to support agreed and recorded'] },
    ],
  },
];

/** The section for a migration group, for the panel beside each step. */
export function guideForGroup(group?: string | null): GuideSection | null {
  if (!group) return null;
  for (const c of GUIDE) for (const s of c.sections) if (s.group === group) return s;
  return null;
}
export const METHOD_SECTION_ID = 'mig-method';
