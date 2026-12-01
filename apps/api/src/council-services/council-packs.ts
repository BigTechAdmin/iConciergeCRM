/* =============================================================================
 * UTILITIES, REGISTRY AND COUNCIL ENTERPRISES: THE SERVICE PACK
 * (14 November 2026, Changes for Claude v4; narrowed 15 November 2026).
 *
 * The services a council runs that no other module of iConciergeCRM handles:
 * utility accounts billed from meter readings, registry and licensing work
 * (vehicles, drivers, identity cards, businesses, land titles, workers
 * compensation, liquor) and council trading enterprises (bonded liquor store,
 * ship-to-shore cargo, the airport, the treated timber plant, community radio).
 * Read off Norfolk Island Regional Council's website on 14 November 2026.
 *
 * WHAT IS NOT HERE, ON PURPOSE (15 November 2026). A service another module
 * already handles is not repeated: `HANDLED_ELSEWHERE` names the module for
 * each one, and the Service Packs screen shows that list. The services first
 * read off Lockhart Shire's website are either handled elsewhere in the same
 * way or are held back until Gloria asks for them; none are built here.
 * Nothing on the staff menu names a council.
 *
 * RECHECKED 20 NOVEMBER 2026 (build 29) against the council's forms pages
 * (finance, infrastructure, customer service and council forms). Each form
 * the council publishes is either a service here or named in
 * `HANDLED_ELSEWHERE` with the module that handles it. The one-off forms
 * (a change to a service, a notice, a return, a contractor's certificate)
 * are the `request` kind: decided, actioned and marked done, with no term
 * and no billing run.
 *
 * NOTHING HERE IS A FEE OR A LEGAL REQUIREMENT. Every type arrives unconfirmed,
 * with no amount, and with `checkNote` saying what the council confirms before
 * it is used (its fee, the Act or by-law it relies on, its term). An
 * unconfirmed type cannot be issued, billed or offered in the resident app.
 * ===========================================================================*/
export type PackField = { key: string; label: string; type: 'text' | 'number' | 'date' | 'select' | 'yesno' | 'textarea'; required?: boolean; options?: string[] };
export type PackType = {
  code: string; name: string; category: string; kind: 'licence' | 'account' | 'booking' | 'membership' | 'request';
  description: string; residentOnline?: boolean; requiresApproval?: boolean; termMonths?: number | null;
  billingCycle?: 'monthly' | 'quarterly' | 'half_yearly' | 'annual' | null; prefix: string; feeLabel?: string;
  unitLabel?: string | null; dailyCapacity?: number | null; fields: PackField[]; documentsNote?: string; checkNote: string;
};
export type CouncilPack = { code: string; council: string; source: string; types: PackType[] };

/** The three groups the staff menu lists the services under. A service in any
 *  other category is still kept, and shows under All Records. */
export const SERVICE_GROUPS = [
  { key: 'utilities', label: 'Utility Accounts', category: 'Utilities' },
  { key: 'registry', label: 'Registry & Licensing', category: 'Registry and licensing' },
  { key: 'enterprises', label: 'Council Enterprises', category: 'Council enterprises' },
] as const;

/** Services a council might expect to find here that another module already
 *  handles. Shown on the Service Packs screen so nobody builds them twice. */
export const HANDLED_ELSEWHERE: { service: string; where: string }[] = [
  { service: 'Ship-to-shore cargo handling (lighterage)', where: 'Utilities, Registry & Enterprises, Lighterage (ship calls, consignments by the freight tonne, dangerous goods)' },
  { service: 'Aircraft landing and parking charges', where: 'Utilities, Registry & Enterprises, Airport Movements (landings on maximum take-off weight, parking beyond the free days)' },
  { service: 'Community radio advertising', where: 'Utilities, Registry & Enterprises, Radio Advertising (bookings by slot, script approval, the day\'s schedule)' },
  { service: 'Bonded liquor store trade account', where: 'Utilities, Registry & Enterprises, Bonded Liquor Store and Trade Accounts (stock, confirmed prices, monthly statements)' },
  { service: 'Treated timber (Tanalith) order', where: 'Utilities, Registry & Enterprises, Treated Timber Plant and Orders for Collection' },
  { service: 'Workers compensation employer registration and claims', where: 'Utilities, Registry & Enterprises, Workers Comp Employers and Workers Comp Claims' },
  { service: 'Business name registration', where: 'Utilities, Registry & Enterprises, Business Names' },
  { service: 'Liquor licence', where: 'Utilities, Registry & Enterprises, Liquor Licences' },
  { service: 'Driver licence', where: 'Utilities, Registry & Enterprises, Driver Licences' },
  { service: 'Photo identity card', where: 'Utilities, Registry & Enterprises, Photo Identity Cards' },
  { service: 'Motor vehicle registration', where: 'Utilities, Registry & Enterprises, Vehicle Registry' },
  { service: 'Land title dealing or title search', where: 'Utilities, Registry & Enterprises, Land Titles Register and Land Dealings' },
  { service: 'Lease, mortgage, caveat, transmission or lost title declaration', where: 'Utilities, Registry & Enterprises, Land Dealings' },
  { service: 'Notice of transfer of land, change in category of land, pensioner concession or rate relief for hardship', where: 'Rates' },
  { service: 'Rates and charges certificate', where: 'Certificates' },
  { service: 'Hairdresser or skin penetration premises registration', where: 'Food and Health Inspections (regulated premises)' },
  { service: 'Sale of food licence', where: 'Permits & Approvals (Food business registration)' },
  { service: 'Dog registration', where: 'Companion Animals, and Permits & Approvals (Companion animal registration)' },
  { service: 'Driveway access from a public road', where: 'Permits & Approvals (Vehicle crossing / driveway)' },
  { service: 'Pipeline or conduit crossing a public road', where: 'Permits & Approvals (Structure over / under public road, or Road / footpath opening)' },
  { service: 'Application to close a road', where: 'Permits & Approvals (Temporary road closure)' },
  { service: 'Construct a sanitary facility', where: 'Building and Planning (a building or development application)' },
  { service: 'Open burning or fire permit', where: 'Permits & Approvals (Open burning / fire permit)' },
  { service: 'On-site wastewater system registration', where: 'Permits & Approvals (On-site sewage management, operate)' },
  { service: 'Grazing stock on common land (pasturage)', where: 'Permits & Approvals (Keeping of livestock / poultry)' },
  { service: 'Use of a public reserve for an event or activity', where: 'Permits & Approvals (Public event / assembly, or Sportsground / reserve seasonal hire)' },
  { service: 'Road opening permit', where: 'Permits & Approvals (Road / footpath opening)' },
  { service: 'Holding an event', where: 'Permits & Approvals (Public event / assembly)' },
  { service: 'Fireworks display', where: 'Permits & Approvals (Fireworks / pyrotechnic display)' },
  { service: 'Statutory declaration, Justice of the Peace or other appointment with a council officer', where: 'Appointments' },
  { service: 'Hearing test or other appointment', where: 'Appointments' },
  { service: 'Feedback on the customer service charter', where: 'Service Requests (compliments, complaints and feedback)' },
  { service: 'Child care, early learning or out of school hours enrolment', where: 'Venues & Fields, Programs' },
  { service: 'Hire of a council hall or premises', where: 'Venues & Fields, Bookings' },
  { service: 'Caravan park site, public computer or other space by the hour or night', where: 'Venues & Fields, Bookings' },
  { service: 'Independent living unit or council flat tenancy', where: 'Registers, Leases and Licences' },
  { service: 'Apprehended violence order, court and tribunal forms (Administrative Review Tribunal, courts)', where: 'Not handled online. These are lodged in person with the court registry, which keeps them apart from council records' },
];

const yes = (key: string, label: string, required = false): PackField => ({ key, label, type: 'yesno', required });
const txt = (key: string, label: string, required = false): PackField => ({ key, label, type: 'text', required });
const num = (key: string, label: string, required = false): PackField => ({ key, label, type: 'number', required });
const date = (key: string, label: string, required = false): PackField => ({ key, label, type: 'date', required });
const sel = (key: string, label: string, options: string[], required = false): PackField => ({ key, label, type: 'select', options, required });
const area = (key: string, label: string, required = false): PackField => ({ key, label, type: 'textarea', required });

export const COUNCIL_PACKS: CouncilPack[] = [
  {
    code: 'norfolk', council: 'Utilities, registry and council enterprises', source: 'The services a council runs that no other module handles, read off the council\'s website on 14 November 2026 and rechecked on 20 November 2026',
    types: [
      /* ---- Utilities: electricity -------------------------------------------- */
      { code: 'NIRC-ELEC', name: 'Electricity Supply Account (metered)', category: 'Utilities', kind: 'account', prefix: 'ELEC',
        description: 'Electricity supplied by the council to a premises: a supply charge each period and a charge for each kWh used, from meter readings. Apply here to connect a new supply or to take over the account at a premises.',
        billingCycle: 'quarterly', unitLabel: 'kWh', feeLabel: 'Supply charge for the period', requiresApproval: true, residentOnline: true,
        fields: [sel('connection', 'What do you need?', ['Take over the account at a connected premises', 'A new connection', 'A temporary supply'], true),
          sel('occupancy', 'You are the', ['Owner', 'Tenant', 'Manager or agent'], true), txt('meter', 'Meter number (if the premises is connected)'),
          sel('tariff', 'Tariff', ['Domestic', 'Commercial'], true), yes('solar', 'Solar or battery connected'), date('from', 'Date the supply is wanted from', true),
          txt('contractor', 'Electrical contractor (for a new connection)')],
        documentsNote: 'A new connection needs a registered electrical contractor, who sends the certificate of completion when the work is ready to test.',
        checkNote: 'Confirm the supply charge, the rate for each kWh, the tariff rules and any connection fee.' },
      { code: 'NIRC-ELEC-MOVE', name: 'Change of Owner or Occupier, or Moving Out (electricity)', category: 'Utilities', kind: 'request', prefix: 'EMOV',
        description: 'Tell the council the owner or occupier of a premises has changed, or that you are ceasing to occupy it, so the account is read and closed or moved to the new person.',
        requiresApproval: true, residentOnline: true,
        fields: [sel('notice', 'Notice', ['Change of owner or occupier', 'Ceasing to occupy the premises'], true), txt('account', 'Electricity account number', true),
          date('on', 'Date of the change', true), yes('reading', 'Final meter reading wanted'), txt('newPerson', 'New owner or occupier (if known)'), area('forwarding', 'Address for the final account')],
        checkNote: 'Confirm the notice period, any final reading or account closure fee, and who is liable until the notice is received.' },
      { code: 'NIRC-SOLAR', name: 'Relocate or Disconnect Solar Panels', category: 'Utilities', kind: 'request', prefix: 'SOL',
        description: 'Apply to relocate solar panels on a connected premises, or give notice of your intention to disconnect them from the network.',
        requiresApproval: true, residentOnline: true,
        fields: [sel('action', 'What will be done?', ['Relocate the solar panels', 'Disconnect the solar panels'], true), num('kw', 'System size (kW)'),
          yes('battery', 'A battery is connected'), txt('contractor', 'Registered electrical contractor', true), date('on', 'Proposed date', true), area('detail', 'Where the panels are going, or why they are being disconnected')],
        checkNote: 'Confirm the fee, the technical conditions and the notice the council needs before the work.' },
      { code: 'NIRC-ELEC-TEST', name: 'Electrical Work Ready to Test (contractor certificate)', category: 'Utilities', kind: 'request', prefix: 'ETST',
        description: 'A registered electrical contractor certifies that an installation, or a solar installation, is complete and ready for the council to test and connect.',
        requiresApproval: true, residentOnline: true,
        fields: [sel('work', 'Installation', ['General electrical installation', 'Solar installation'], true), txt('licence', 'Contractor licence number', true),
          date('ready', 'Ready to test from', true), area('detail', 'The work done', true)],
        checkNote: 'Confirm the test and connection fee and what the certificate must state.' },
      { code: 'NIRC-ELEC-CONTR', name: 'Electrical Contractor Licence', category: 'Utilities', kind: 'licence', prefix: 'ECL', termMonths: 12,
        description: 'A licence to carry out electrical work connected to the council\'s supply. Only council staff or a registered electrical contractor may do electrical work.',
        requiresApproval: true, residentOnline: true, feeLabel: 'Licence fee',
        fields: [sel('application', 'Application', ['New licence', 'Renewal'], true), txt('licence', 'Current licence number (for a renewal)'),
          txt('business', 'Business name'), area('qualifications', 'Qualifications and licences held elsewhere', true), yes('insurance', 'Public liability insurance held', true)],
        documentsNote: 'Attach copies of your qualifications, any licence held elsewhere and your certificate of insurance when the council asks for them.',
        checkNote: 'Confirm the licence fee, the term and the qualifications the council requires.' },
      { code: 'NIRC-ELEC-PROHIB', name: 'Approval to Use a Prohibited Article (electricity supply)', category: 'Utilities', kind: 'request', prefix: 'EPA',
        description: 'Ask the council to approve an appliance or article that cannot be connected to the supply without its approval.',
        requiresApproval: true, residentOnline: true,
        fields: [txt('article', 'The article or appliance', true), num('kw', 'Rating (kW)'), area('why', 'Where and how it will be used', true)],
        checkNote: 'Confirm which articles need approval, the conditions and any fee.' },
      { code: 'NIRC-ELEC-SENIOR', name: 'Seniors Electricity Rebate (65 and over)', category: 'Utilities', kind: 'request', prefix: 'ESR',
        description: 'A rebate on the personal residential electricity account of a resident aged 65 or over, shown on the next quarterly account once approved.',
        requiresApproval: true, residentOnline: true,
        fields: [txt('account', 'Electricity account number', true), yes('aged', 'I am aged 65 or over', true), yes('resident', 'The account is for the home I live in', true)],
        documentsNote: 'The council may ask to see proof of age.',
        checkNote: 'Confirm the rebate amount, who is eligible and from when it applies.' },
      { code: 'NIRC-HARDSHIP', name: 'Financial Hardship Help with a Council Account', category: 'Utilities', kind: 'request', prefix: 'HDS',
        description: 'Ask for help paying an electricity, telephone or other council account (not rates, which are asked for under Rates).',
        requiresApproval: true, residentOnline: true,
        fields: [sel('account', 'Which account?', ['Electricity', 'Telephone or internet', 'Another council account'], true), txt('number', 'Account number', true),
          sel('help', 'Help asked for', ['A payment plan', 'More time to pay', 'Something else'], true), area('circumstances', 'Your circumstances', true)],
        documentsNote: 'An officer may ask for evidence of your circumstances. Only the officers who decide hardship see it.',
        checkNote: 'Confirm the hardship policy and how quickly the council responds.' },
      { code: 'NIRC-INFO-AUTH', name: 'Authority to Share My Account Information', category: 'Utilities', kind: 'request', prefix: 'AUTH',
        description: 'Let the council talk to another person (a family member, agent or adviser) about your council accounts.',
        requiresApproval: true, residentOnline: true,
        fields: [txt('person', 'Name of the person', true), txt('relationship', 'Their relationship to you', true), sel('accounts', 'Which accounts?', ['All my accounts', 'Electricity', 'Telephone or internet', 'Rates'], true), date('until', 'Until (leave blank for until I cancel it)')],
        checkNote: 'Confirm what the council needs to verify the authority.' },
      /* ---- Utilities: telecommunications ------------------------------------- */
      { code: 'NIRC-TELECOM', name: 'Telephone and Internet Service Account', category: 'Utilities', kind: 'account', prefix: 'TEL',
        description: 'A landline, mobile or internet service from the council-run telecommunications service, billed each month. Apply here for a new service.',
        billingCycle: 'monthly', feeLabel: 'Plan charge for the month', requiresApproval: true, residentOnline: true,
        fields: [sel('service', 'Service', ['Landline', 'Mobile', 'Internet', 'Business phone system (PABX)'], true), txt('number', 'Service number (if existing)'), txt('plan', 'Plan', true), date('from', 'Date wanted from')],
        checkNote: 'Confirm the plans and their monthly charges.' },
      { code: 'NIRC-TEL-CHANGE', name: 'Change, Move or End a Telephone or Internet Service', category: 'Utilities', kind: 'request', prefix: 'TCH',
        description: 'Move a service to another address, change a landline service, add a multilink internet service, change an internet rate plan, or end a service.',
        requiresApproval: true, residentOnline: true,
        fields: [sel('change', 'What change?', ['Move the service to another address', 'Change the landline service', 'Add a multilink internet service', 'Change the internet rate plan', 'End the service'], true),
          txt('number', 'Service number', true), txt('detail', 'New address or plan (if changing)'), date('on', 'Date wanted', true)],
        checkNote: 'Confirm the charges for each change and the notice needed to end a service.' },
      /* ---- Registry and licensing -------------------------------------------- */
      { code: 'NIRC-ASSOC', name: 'Incorporated Association Lodgement', category: 'Registry and licensing', kind: 'request', prefix: 'ASSN',
        description: 'Lodge a notice for an incorporated association or company: intent to incorporate, a change to its objects or rules, a conversion, an annual return or an allotment of shares.',
        requiresApproval: true, residentOnline: true, feeLabel: 'Lodgement fee',
        fields: [sel('lodgement', 'Lodgement', ['Intent to apply for incorporation', 'Alteration of objects, purposes or rules', 'Conversion of an incorporated company', 'Annual return (clubs)', 'Allotment of shares'], true),
          txt('name', 'Association or company name', true), txt('number', 'Registration number (if registered)'), area('detail', 'Details', true)],
        checkNote: 'Confirm the lodgement fees and the Act each lodgement is made under.' },
      { code: 'NIRC-LOTTERY', name: 'Lottery or Fundraising Approval', category: 'Registry and licensing', kind: 'request', prefix: 'LOT',
        description: 'Approval to run a raffle, lottery or fundraising appeal.',
        requiresApproval: true, residentOnline: true, feeLabel: 'Application fee',
        fields: [txt('org', 'Organisation', true), sel('type', 'Kind', ['Raffle', 'Lottery', 'Fundraising appeal', 'Other'], true), date('from', 'Starts', true), date('to', 'Ends', true),
          num('prizes', 'Total value of prizes ($)'), area('purpose', 'What the money raised is for', true)],
        checkNote: 'Confirm the fee and the conditions an approval carries.' },
      { code: 'NIRC-BRAND', name: 'Stock Brand or Mark Registration', category: 'Registry and licensing', kind: 'licence', prefix: 'BRD',
        description: 'Register a brand or earmark for livestock, or transfer one already registered.',
        requiresApproval: true, residentOnline: true, feeLabel: 'Registration fee',
        fields: [sel('application', 'Application', ['Register a new brand or mark', 'Transfer a registered brand or mark'], true), sel('stock', 'Livestock', ['Cattle', 'Horses', 'Sheep', 'Goats', 'Pigs', 'Other'], true),
          area('description', 'Describe the brand or mark', true), txt('registered', 'Registered number (for a transfer)')],
        documentsNote: 'The council may ask for a drawing of the brand or mark.',
        checkNote: 'Confirm the registration and transfer fees and how long a registration lasts.' },
      { code: 'NIRC-CONSERV', name: 'Controlled Activity Permit (parks and reserves)', category: 'Registry and licensing', kind: 'licence', prefix: 'CAP', termMonths: 12,
        description: 'A permit from the conservator for an activity in a park or reserve that needs one, such as collecting, commercial activity or works.',
        requiresApproval: true, residentOnline: true, feeLabel: 'Permit fee',
        fields: [txt('activity', 'The activity', true), txt('where', 'Park or reserve', true), date('from', 'From', true), date('to', 'To'), area('detail', 'Details, including any commercial use', true)],
        checkNote: 'Confirm which activities need a permit, the fee and the term.' },
      { code: 'NIRC-TRANSCRIPT', name: 'Court Transcript Order', category: 'Registry and licensing', kind: 'request', prefix: 'TRN',
        description: 'Order a transcript of a court hearing from the registry.',
        requiresApproval: true, residentOnline: true, feeLabel: 'Transcript fee',
        fields: [txt('matter', 'Matter number', true), date('heard', 'Date of the hearing', true), sel('party', 'You are', ['A party to the matter', 'A party\'s lawyer', 'Someone else'], true), area('why', 'Why the transcript is needed')],
        documentsNote: 'A transcript is released only to the people the court allows. The registry checks before it is released.',
        checkNote: 'Confirm the fee for each page or hearing and who may order a transcript.' },
      { code: 'NIRC-BOARD', name: 'Appointment to a Board or Committee', category: 'Registry and licensing', kind: 'request', prefix: 'BRDAPP',
        description: 'Apply to be appointed to a board, committee or statutory office.',
        requiresApproval: true, residentOnline: true,
        fields: [txt('board', 'Board, committee or office', true), area('experience', 'Your relevant experience', true), yes('conflicts', 'I have interests that may conflict', true), area('conflictDetail', 'Those interests (if any)')],
        checkNote: 'Confirm which boards are open, the selection process and any checks.' },
      { code: 'NIRC-CHEQUE-DUTY', name: 'Cheques Duty Return (authorised banker)', category: 'Registry and licensing', kind: 'request', prefix: 'CDR',
        description: 'An authorised banker\'s return of cheques issued and the duty payable for the period.',
        requiresApproval: true, residentOnline: false,
        fields: [txt('banker', 'Authorised banker', true), date('from', 'Period from', true), date('to', 'Period to', true), num('cheques', 'Cheques issued', true), num('duty', 'Duty payable ($)', true)],
        checkNote: 'Confirm the rate of duty, the return periods and the due date.' },
      { code: 'NIRC-FUEL-IMP', name: 'Registered Fuel Importer', category: 'Registry and licensing', kind: 'licence', prefix: 'FIMP',
        description: 'Registration as an importer of fuel, who then makes a return of the fuel drawn from storage.',
        requiresApproval: true, residentOnline: true, feeLabel: 'Registration fee',
        fields: [txt('business', 'Business name', true), txt('abn', 'ABN'), txt('facility', 'Storage facility used', true), sel('fuels', 'Fuels imported', ['Petrol', 'Diesel', 'Petrol and diesel', 'Other'], true)],
        checkNote: 'Confirm the registration fee and the levy rules.' },
      { code: 'NIRC-FUEL-STORE', name: 'Approval of a Fuel Storage Facility', category: 'Registry and licensing', kind: 'request', prefix: 'FSTO',
        description: 'Approval of a facility used to store imported fuel.',
        requiresApproval: true, residentOnline: true,
        fields: [txt('facility', 'Facility name or description', true), num('capacity', 'Capacity (litres)', true), area('detail', 'Location and construction', true)],
        checkNote: 'Confirm the standards a facility must meet and any fee.' },
      { code: 'NIRC-FUEL-EXEMPT', name: 'Fuel Levy Exemption Certificate', category: 'Registry and licensing', kind: 'licence', prefix: 'FEX', termMonths: 12,
        description: 'A certificate exempting fuel used for a purpose the levy does not apply to.',
        requiresApproval: true, residentOnline: true,
        fields: [txt('holder', 'Business or person', true), area('purpose', 'What the fuel is used for', true), num('litres', 'Expected litres a year')],
        checkNote: 'Confirm the purposes that are exempt and how long a certificate lasts.' },
      { code: 'NIRC-FUEL-RETURN', name: 'Return of Fuel Drawn from Storage', category: 'Registry and licensing', kind: 'request', prefix: 'FRET',
        description: 'A registered fuel importer\'s return of the fuel drawn from a storage facility in the period, on which the levy is charged.',
        requiresApproval: true, residentOnline: true,
        fields: [txt('facility', 'Storage facility', true), date('from', 'Period from', true), date('to', 'Period to', true), num('petrol', 'Petrol drawn (litres)'), num('diesel', 'Diesel drawn (litres)'), num('other', 'Other fuel drawn (litres)')],
        checkNote: 'Confirm the levy for each litre, the return periods and the due date. The levy itself is invoiced in Accounts Receivable once the return is checked.' },
      /* ---- Council enterprises ------------------------------------------------ */
      { code: 'NIRC-ROCK', name: 'Sale of Rock from a Council Stockpile', category: 'Council enterprises', kind: 'booking', prefix: 'ROCK', unitLabel: 'tonne',
        description: 'Buy rock from a council stockpile, collected on the day you choose.',
        requiresApproval: true, residentOnline: true, feeLabel: 'Rock',
        fields: [sel('stockpile', 'Stockpile', ['Portion 44a stockpile', 'Portion 5a, Cascade'], true), sel('size', 'Rock', ['Crushed', 'Spalls', 'Boulders', 'Other'], true), txt('vehicle', 'Vehicle collecting (registration)')],
        documentsNote: 'Rock is collected on the conditions of sale, which the council gives you with the approval.',
        checkNote: 'Confirm the stockpiles offered, the price a tonne and the conditions of sale.' },
      { code: 'NIRC-PLANT-HIRE', name: 'Hire of Council Plant or Equipment', category: 'Council enterprises', kind: 'booking', prefix: 'HIRE', unitLabel: 'day',
        description: 'Hire council plant or equipment, including lighterage plant, for the days you need it.',
        requiresApproval: true, residentOnline: true, feeLabel: 'Hire',
        fields: [txt('equipment', 'Plant or equipment', true), yes('operator', 'An operator is needed', true), area('purpose', 'What it is for and where', true)],
        checkNote: 'Confirm what can be hired, the daily rates, operator charges and the conditions of hire.' },
    ],
  },
];
