/* =============================================================================
 * ONE TABLE OF MODULE NAMES.
 *
 * ---- What was wrong, and why it is worth a file of its own -------------------
 * A census of all 157 staff screens found the same cause behind four separate
 * findings: THIS APP HELD THREE INDEPENDENT LISTS OF ITS OWN MODULE NAMES, and
 * nothing kept any two of them agreeing.
 *
 *   1. THE MENU's list — the `secs` array in App.tsx, one hand-written label per
 *      top-level section.
 *   2. THE BREADCRUMB's list — `moduleHeader(label, tab)` in ScreenChrome.tsx
 *      took the module as a FREE STRING typed out again by each of the ~80
 *      screens that call it. Nothing checked it against anything.
 *   3. THE ROUTER's list — the `openModule(label)` switch in App.tsx, which is
 *      what a breadcrumb segment actually does when it is clicked.
 *
 * Three lists drift, and they had:
 *
 *   • FOURTEEN BREADCRUMB SEGMENTS WERE LIVE LINKS TO MODULE NAMES THE ROUTER
 *     HAD NEVER HEARD OF. `openModule` ends `default: return onNav('home')`, so
 *     clicking one threw away whatever the officer had open and dropped them on
 *     the Home dashboards — from a screen where the breadcrumb is often the
 *     shortest way back out. The fourteen: Payroll, Salary, Recruitment, HR
 *     Forms, WHS, Time and Rostering (all seven are TABS of People & Payroll
 *     whose screens each announced themselves as a module of their own),
 *     Records (Disposal & Holds), Privacy & Erasure, Form Builder, Forms, Query
 *     Builder, Reports and My Workspace (all real modules the router's switch
 *     simply never listed).
 *
 *   • NINE MENU LABELS DID NOT MATCH THE HEADING ON THE SCREEN THEY OPEN.
 *     "Users & Roles" opened a screen headed "System Users"; "Disposal & Holds"
 *     opened "Disposal"; "Search Properties" opened "Property", in the singular,
 *     sitting next to Customers, Streets and Suburbs in the plural.
 *
 * ---- What this file is -------------------------------------------------------
 * ONE row per module. A row carries every name the product uses for that module
 * and the one route that opens it:
 *
 *   key      a stable identifier that never appears on screen;
 *   menu     the name shown in the left-hand menu;
 *   name     the name shown as the breadcrumb segment AND as the screen heading
 *            (they are the same name — where a menu entry genuinely needs a
 *            longer label than a heading, `why` says why in the row itself);
 *   route    the navigation that opens it, or `null`, which is an EXPLICIT
 *            marker that this module has no landing screen — not an omission;
 *   perm     the permission(s) the shell offers it on (any one of them is
 *            enough), where the shell already knows that. `[]` means the module
 *            is offered to every signed-in officer;
 *   aka      older spellings screens still pass in, so the table can canonicalise
 *            them without every screen file having to be edited at once;
 *   screens  the named screens inside the module whose menu label and heading
 *            had drifted apart, held as one row each for the same reason.
 *
 * ---- Why a fourth list is now impossible -------------------------------------
 * `moduleHeader`'s module parameter is typed `ModuleName`, a union DERIVED from
 * this table, so a screen that invents a module name does not render a dead
 * breadcrumb — it fails to compile. The menu is generated from these rows, the
 * breadcrumb resolves through them, and `openModule` routes through them, so all
 * three of the old lists now read the same table and cannot disagree.
 * ========================================================================== */

/** Every destination the shell can render. This is the ROUTER's list — it used
 *  to live in App.tsx as a third, separate opinion about what a module is. */
export type Nav = 'backups' | 'restore' | 'refreshtest' | 'landparcels' | 'titletypes' | 'configtransfer' | 'securitysettings' | 'exportrequests' | 'processmap' | 'governance' | 'home' | 'property' | 'customers' | 'rates' | 'rateconfig' | 'water' | 'jobs' | 'plant' | 'stores' | 'contracts' | 'registers' | 'finance' | 'ar' | 'ap' | 'assets' | 'streets' | 'suburbs' | 'attributes' | 'numbering' | 'gis' | 'doctemplates' | 'council' | 'councilidentity' | 'users' | 'setup' | 'servicerequests' | 'councillorrequests' | 'proposals' | 'propertytools' | 'fees' | 'payments' | 'paygateways' | 'costalloc' | 'procurement' | 'planning' | 'contributions' | 'permits' | 'parking' | 'infringements' | 'orders' | 'health' | 'poolfire' | 'animals' | 'waste' | 'venue' | 'kb' | 'itsm' | 'community' | 'appointments' | 'screens' | 'forms' | 'querybuilder' | 'reports' | 'navdesigner' | 'customtarget' | 'residentapp' | 'modules' | 'people' | 'myworkspace' | 'range' | 'publicholidays' | 'reminders' | 'recordsclass' | 'recordsmapping' | 'disposal' | 'disposalruns' | 'recordsexport' | 'edrmsdrop' | 'encryption' | 'pushcredentials' | 'propertyclaims' | 'residentlinks' | 'audittrail' | 'legacyarchive' | 'approvals' | 'integration' | 'integrations' | 'technologyone' | 'notifications' | 'privacy' | 'systemhealth' | 'mysecurity' | 'certificates' | 'menulayout' | 'ratenotice' | 'field' | 'fieldcaptures' | 'councilsvc' | 'addressing' | 'languages' | 'addresstypes' | 'mobilewaste';

/** Where a module's own landing screen is. `tab` is the workspace tab the
 *  landing opens on; a module with a single screen leaves it out. */
export type ModuleRoute = { readonly nav: Nav; readonly tab?: string };

export type ModuleRow = {
  readonly key: string;
  /** The menu section's label. '' means this module has no section of its own —
   *  its rows live under another module (Driving Range under Venues & Fields,
   *  Accounts Receivable under Financials) or it is reached from elsewhere. */
  readonly menu: string;
  readonly name: string;
  /** Required reading whenever `menu` differs from `name`: the reason the two
   *  are deliberately different, rather than the drift this table exists to end. */
  readonly why?: string;
  readonly route: ModuleRoute | null;
  readonly perm: readonly string[];
  /** The NAV_ICON_PATHS key, where it is not the module's own name. */
  readonly icon?: string;
  readonly aka: readonly string[];
  readonly screens?: readonly {
    readonly menu: string;
    readonly name: string;
    readonly aka?: readonly string[];
    readonly why?: string;
    /** Where this screen is, for the few that something outside App.tsx has to
     *  be able to OPEN rather than only name. Set on "Set Up Your Council"
     *  because three empty states send an officer to it, and `openModule` can
     *  only reach a module's landing screen. See ScreenNav.openScreen. */
    readonly nav?: Nav;
  }[];
  /** How central this module is to a council's day, lowest first. It decides
   *  which dashboard a brand-new officer lands on and which menu group is open
   *  the first time they sign in. It is NOT the menu's order, which stays
   *  alphabetical so a name can be found by running an eye down the list. */
  readonly rank: number;
};

export const MODULES = [
  /* ---- The counter. What somebody at the front desk touches all day. ------ */
  {
    key: 'customers', menu: 'Customers', name: 'Customers', rank: 10,
    route: { nav: 'customers' }, perm: ['customers.view'], aka: [],
    screens: [
      /* THE FOUR REGISTERS, AND THE ONE DELIBERATE DIFFERENCE IN THIS TABLE.
         The menu row names what pressing it DOES ("Search Customers"); the
         heading names the register you land on ("Customers"). All four registers
         are worded the same way, which is why the difference reads as a pattern
         rather than as the drift this table exists to end. What was actually
         wrong was the SINGULAR on Properties, and that is fixed below. */
      {
        menu: 'Search Customers', name: 'Customers',
        why: 'The menu row names the action; the heading names the register. The four registers share this wording.',
      },
    ],
  },
  {
    /* "Search Properties" opened a register headed "Property". The singular was
       the defect: the same menu offers Customers, Streets and Suburbs, all
       plural, and the heading is read as the name of the register rather than
       as the name of one record. The register's own grid view is still called
       ALL_PROPERTIES / "Property" in the database, so 'Property' is carried as
       an `aka` and canonicalised here rather than by a migration. */
    key: 'property', menu: 'Properties', name: 'Properties', rank: 20,
    route: { nav: 'property' }, perm: ['property.view'], icon: 'Property',
    aka: ['Property'],
    screens: [
      {
        menu: 'Search Properties', name: 'Properties',
        why: 'The menu row names the action; the heading names the register. The four registers share this wording.',
      },
      { menu: 'Subdivision / Consolidation Proposals', name: 'Subdivision / Consolidation Proposals' },
      /* Build 35: title formats the council defines. */
      /* Build 38: ownership belongs to land parcels; a property is made from one or several. */
      { menu: 'Search Land Parcels', name: 'Land Parcels', nav: 'landparcels',
        why: 'The menu row names the action; the heading names the register, as Search Properties does.' },
      { menu: 'Title Types', name: 'Title Types', nav: 'titletypes' },
      {
        menu: 'Notifications & Extracts', name: 'Notifications & Extracts',
        aka: ['Notifications, Parcels & Extracts'],
      },
    ],
  },
  {
    key: 'servicerequests', menu: 'Service Requests', name: 'Service Requests', rank: 30,
    route: { nav: 'servicerequests', tab: 'dashboard' }, perm: ['requests.view'], aka: [],
  },
  {
    key: 'councillorrequests', menu: 'Councillor Requests', name: 'Councillor Requests', rank: 40,
    route: { nav: 'councillorrequests', tab: 'dashboard' }, perm: ['requests.view'], aka: [],
  },
  {
    key: 'rates', menu: 'Rates', name: 'Rates', rank: 50,
    route: { nav: 'rates', tab: 'assessments' }, perm: ['rates.view'], aka: [],
    screens: [
      /* The Rate Setup screen headed itself "Configuration", which on its own
         names nothing — and "Configuration" is also the Driving Range's last
         tab, which is exactly why a screen name is resolved WITHIN its module
         rather than across the product. */
      { menu: 'Rates Configuration', name: 'Rates Configuration', aka: ['Configuration'] },
      /* The council's own wording on the rate notice (12 November). */
      { menu: 'Rate Notice Template', name: 'Rate Notice Template', nav: 'ratenotice' },
    ],
  },
  {
    key: 'water', menu: 'Water Billing', name: 'Water Billing', rank: 55,
    route: { nav: 'water', tab: 'dashboard' }, perm: ['water.view'], aka: [],
    screens: [
      /* Named within the module, like the Rates one above: "Settings" on its own
         names nothing, and four other modules have a screen called that. */
      { menu: 'Water Settings', name: 'Water Settings', aka: ['Settings'] },
    ],
  },
  {
    key: 'jobs', menu: 'Job Costing', name: 'Job Costing', rank: 56,
    route: { nav: 'jobs', tab: 'dashboard' }, perm: ['jobs.view'], aka: ['Works Costing', 'Jobs'],
    screens: [
      /* Named within the module, like the Rates and Water ones above: four other
         modules have a screen called "Settings", and "Configuration" on its own
         names nothing at all. */
      { menu: 'Job Costing Settings', name: 'Job Costing Settings', aka: ['Settings'] },
    ],
  },
  {
    /* FIELD WORK (18 November, Gloria: Job Costing was hard to follow and the
       field officer's map could not be found). The field side of works under its
       own heading: My Jobs (the officer's day on a map), Works Scheduling, Field
       Records, Recurring Work and Nature Strip Help. Same permission and switch
       as Job Costing; Job Costing keeps the costs and claims. */
    key: 'fieldwork', menu: 'Field Work', name: 'Field Work', rank: 59,
    route: { nav: 'jobs', tab: 'myjobs' }, perm: ['jobs.view'], aka: ['Works Scheduling', 'Field Officer', 'My Jobs'],
  },
  {
    key: 'plant', menu: 'Plant and Fleet', name: 'Plant and Fleet', rank: 57,
    route: { nav: 'plant', tab: 'dashboard' }, perm: ['plant.view'],
    aka: ['Plant Management', 'Fleet', 'Plant & Fleet'],
    screens: [
      { menu: 'Plant and Fleet Settings', name: 'Plant and Fleet Settings', aka: ['Settings'] },
    ],
  },
  {
    key: 'stores', menu: 'Stores and Inventory', name: 'Stores and Inventory', rank: 58,
    route: { nav: 'stores', tab: 'dashboard' }, perm: ['stores.view'],
    aka: ['Inventory Management', 'Stores', 'Stock', 'Stores & Inventory'],
    screens: [
      /* Named within the module, like the Rates, Water, Job Costing and Plant
         ones: several modules have a screen called "Settings", and the word on
         its own names nothing at all. */
      { menu: 'Stores and Inventory Settings', name: 'Stores and Inventory Settings', aka: ['Settings'] },
    ],
  },
  {
    key: 'contracts', menu: 'Contract Management', name: 'Contract Management', rank: 59,
    route: { nav: 'contracts', tab: 'dashboard' }, perm: ['contracts.view'],
    aka: ['Contracts', 'Contract Register', 'Contract Admin'],
    screens: [
      /* Named within the module, like the Rates, Water, Job Costing, Plant and
         Stores ones: several modules have a screen called "Settings", and the
         word on its own names nothing at all. */
      { menu: 'Contract Management Settings', name: 'Contract Management Settings', aka: ['Settings'] },
    ],
  },
  {
    /* Ranked between Contract Management and Streets. A fraction rather than a
       renumbering of everything below it: rank is a sort key and nothing reads
       it as an index, so moving thirty other modules to make room would be a
       diff with no meaning in it. */
    key: 'registers', menu: 'Registers', name: 'Registers', rank: 59.5,
    route: { nav: 'registers', tab: 'cemetery' }, perm: ['registers.view'],
    aka: ['Cemetery', 'Cemetery Management', 'Cemeteries', 'Leases', 'Licences',
          'Leases and Licences', 'Legal Documents', 'Deeds'],
    screens: [
      /* Named within the module, like the Rates, Water, Job Costing, Plant,
         Stores and Contract ones: several modules have a screen called
         "Settings", and the word on its own names nothing at all. */
      { menu: 'Register Settings', name: 'Register Settings', aka: ['Settings'] },
    ],
  },
  {
    /* CERTIFICATES, A HEADING OF THEIR OWN (11 November, Changes for Claude v1):
       10.7 planning, 603 rates, 721 and every other certificate type, found in
       one place instead of under Rates and inside each property. */
    key: 'certificates', menu: 'Certificates', name: 'Certificates', rank: 55,
    route: { nav: 'certificates', tab: 'issue' }, perm: ['property.view', 'rates.view'], aka: [], icon: 'Rates',
  },
  {
    /* INFORMATION MANAGEMENT, OUTSIDE ADMINISTRATION (11 November, Changes for
       Claude v1): records, classification, disposal, retention, holds and the
       EDRMS, as a module of their own for the records team. Each row keeps the
       permission it had under Administration. */
    key: 'infomgmt', menu: 'Information Management', name: 'Information Management', rank: 495,
    route: { nav: 'recordsclass' }, perm: ['admin.config', 'disposal.view', 'migration.run'], aka: ['Records'], icon: 'Administration',
    screens: [
      { menu: 'Disposal & Holds', name: 'Disposal & Holds', aka: ['Disposal'] },
      /* The history brought across from the old system (migration 0401): read
         only, and each record shown only to staff who may see its module. */
      { menu: 'Legacy Archive', name: 'Legacy Archive', nav: 'legacyarchive' },
    ],
  },
  {
    key: 'streets', menu: 'Streets', name: 'Streets', rank: 60,
    route: { nav: 'streets' }, perm: ['property.view'], aka: [],
    screens: [{
      menu: 'Search Streets', name: 'Streets',
      why: 'The menu row names the action; the heading names the register. The four registers share this wording.',
    }],
  },
  {
    key: 'suburbs', menu: 'Suburbs', name: 'Suburbs', rank: 70,
    route: { nav: 'suburbs' }, perm: ['property.view'], aka: [],
    screens: [{
      menu: 'Search Suburbs', name: 'Suburbs',
      why: 'The menu row names the action; the heading names the register. The four registers share this wording.',
    }],
  },

  /* ---- The operational modules an officer lives in. ----------------------- */
  {
    key: 'waste', menu: 'Waste Bookings', name: 'Waste Bookings', rank: 100,
    route: { nav: 'waste', tab: 'dashboard' }, perm: ['waste.view'], aka: [],
  },
  {
    key: 'venue', menu: 'Venues & Fields', name: 'Venues & Fields', rank: 110,
    route: { nav: 'venue', tab: 'dashboard' }, perm: ['venue.view'], aka: [],
  },
  {
    /* No section of its own: the Driving Range rows sit under Venues & Fields,
       which is where the people who run it look for them. It still needs a row,
       because its screens name it as their module in the breadcrumb. */
    key: 'range', menu: '', name: 'Driving Range', rank: 115,
    route: { nav: 'range', tab: 'dashboard' }, perm: ['venue.view'], aka: [],
  },
  {
    key: 'permits', menu: 'Permits & Approvals', name: 'Permits & Approvals', rank: 120,
    route: { nav: 'permits', tab: 'dashboard' }, perm: ['permits.view'], aka: [],
  },
  {
    /* PARKING PERMITS, ITS OWN SECTION. It was seven rows inside Permits &
       Approvals and should not have been: a council runs a parking scheme as
       its own thing, with its own officers, and an officer looking for it was
       looking under a heading about food premises approvals and works zones.

       TWO PERMISSIONS, AND THE SECOND ONE IS A WHOLE ROLE. The person who
       reads a permit at the kerb is a parking officer who must not be able to
       open the register, the applications or the customer record: the seeded
       `parking_officer` role holds `parking.enforce` and nothing at all
       besides. Without it on this row that role would sign in to an app with
       an empty menu. `moduleSwitchKey` reads perm[0], so the module switch is
       'parking' — its own, as it should be. */
    key: 'parking', menu: 'Parking Permits', name: 'Parking Permits', rank: 121,
    route: { nav: 'parking', tab: 'parking' }, perm: ['parking.view', 'parking.enforce'], aka: [],
    screens: [
      { menu: 'Parking Dashboard', name: 'Dashboard', why: 'The menu row carries the word "parking" because a sidebar holds a dozen rows called "Dashboard" and they have to be told apart at a glance; the heading does not repeat it, because the breadcrumb directly above already names the module.' },
      { menu: 'Parking Permits', name: 'Parking Permits' },
      { menu: 'Address Verification', name: 'Address Verification' },
      { menu: 'Check a Registration', name: 'Check a Registration' },
      { menu: 'Registration Checks', name: 'Registration Checks' },
      { menu: 'Permit Areas & Streets', name: 'Areas & Streets', why: 'The menu row says what a council is going to do; the heading names the register it lands on, which is the pattern the four registers in this table share.' },
      { menu: 'Permit Rules & Fees', name: 'Permit Rules', why: 'The menu row names both halves of the screen because a council looking for where to set a price would not guess that "rules" covered it; the heading is the screen.' },
      { menu: 'Identity Checks', name: 'Identity Checks' },
    ],
  },
  {
    /* PENALTY NOTICES, BESIDE PARKING AND NOT INSIDE IT. Most of a council's
       notices are written at the kerb, which is why this row sits next to the
       parking scheme — but a penalty notice is also how a council enforces its
       companion animal register, its waste rules, its food premises and its own
       local approvals, so it cannot live inside a module about permits.

       THREE PERMISSIONS, AND THE SPLIT IS THE MODULE. `infringements.view`
       reads the register; `.edit` writes a notice and serves it; `.decide`
       withdraws one, decides a review, accepts a driver nomination and refers
       one for enforcement. An officer at the kerb holds the first two and not
       the third, which is every council's own policy and the first thing an
       auditor tests. The row carries view and edit so that an issuing-only
       role still has a menu; `moduleSwitchKey` reads perm[0], so the module
       switch is 'infringements'. */
    key: 'infringements', menu: 'Infringements', name: 'Infringements', rank: 122,
    route: { nav: 'infringements', tab: 'dashboard' },
    perm: ['infringements.view', 'infringements.edit'], aka: ['penalty notices', 'fines', 'pins', 'tickets'],
    screens: [
      { menu: 'Infringement Dashboard', name: 'Dashboard', why: 'The menu row carries the word because a sidebar holds a dozen rows called "Dashboard" and they have to be told apart at a glance; the heading does not repeat it, because the breadcrumb directly above already names the module.' },
      { menu: 'Penalty Notices', name: 'Penalty Notices' },
      { menu: 'Overdue & Enforcement', name: 'Overdue & Enforcement' },
      { menu: 'Offences & Penalties', name: 'Offences & Penalties' },
      { menu: 'Infringement Settings', name: 'Settings', why: 'The menu row says which settings, because a council looking for where the time to pay is set would not find a row called "Settings" among twenty others; the heading is the screen.' },
    ],
  },
  {
    /* COMPANION ANIMALS, beside infringements because the same people work both
       and because most of a council's animal enforcement ends in a penalty
       notice.

       THE LADDER PLUS THREE, and each of the three is a delegation rather than
       a tier: `animals.declare` makes a dangerous dog declaration, which has an
       appeal to the Local Court attached; `animals.impound` seizes an animal
       and decides its outcome, which includes destroying it; `animals.config`
       sets the holding periods the Act puts a floor under. A counter officer
       holds view and edit and can register a dog, renew a permit and take an
       attack report without any of them. `moduleSwitchKey` reads perm[0], so
       the switch is 'animals'.

       The DECLARATION is also reachable from a property file, where it has been
       since the beginning, and that screen is gated on the property module: an
       officer looking at a house sees that a dangerous dog lives there. The
       process behind it, the notice of intention and the objection period and
       the controls, is here. */
    key: 'animals', menu: 'Companion Animals', name: 'Companion Animals', rank: 123,
    route: { nav: 'animals', tab: 'dashboard' },
    perm: ['animals.view', 'animals.edit'],
    aka: ['dogs', 'cats', 'pets', 'dangerous dogs', 'pound', 'microchip', 'registration'],
    screens: [
      { menu: 'Animal Dashboard', name: 'Dashboard', why: 'The menu row carries the word because a sidebar holds a dozen rows called "Dashboard" and they have to be told apart at a glance; the heading does not repeat it, because the breadcrumb directly above already names the module.' },
      { menu: 'Animal Register', name: 'Register', why: 'The menu row says which register, because a council keeps a dozen of them and a sidebar row reading "Register" names none of them; the heading is the screen inside a module whose name the breadcrumb directly above already carries.' },
      { menu: 'Renewals Due', name: 'Renewals Due' },
      { menu: 'Dangerous Dog Declarations', name: 'Declarations', why: 'The menu row says which declarations, because a council has several registers that could be called one; the heading is the screen inside a module the breadcrumb already names.' },
      { menu: 'Attacks & Nuisance', name: 'Attacks & Nuisance' },
      { menu: 'Warnings & History', name: 'Warnings & History' },
      { menu: 'The Pound', name: 'The Pound' },
      { menu: 'Annual Return', name: 'Annual Return' },
      { menu: 'Animal Settings', name: 'Settings', why: 'The menu row says which settings, because a council looking for where the holding period is set would not find a row called "Settings" among twenty others; the heading is the screen.' },
    ],
  },
  {
    /* ORDERS AND NOTICES, beside infringements and companion animals because
       the same officers work all three: most of a council's regulatory work
       ends in either an order or a penalty notice, and often in both.

       NOT INSIDE BUILDING & PLANNING, which is the decision worth recording.
       Planning officers give the most orders, but a health inspector ordering a
       food premises to be cleaned, a ranger in front of an unfenced pool and a
       building surveyor looking at a retaining wall are all giving orders under
       their own Acts, and a register inside Building & Planning would be one
       that three of those four could not reach. The orders that ARE about a
       development keep a link to the application.

       FOUR PERMISSIONS BEYOND THE READ, AND THE SPLIT IS THE MODULE.
       `orders.view` reads the register; `.edit` opens a matter, serves the
       notice of intention, takes a representation and records an inspection;
       `orders.give` makes the statutory decision, which is appealable to the
       Land and Environment Court; `orders.work` records work the council
       carried out and bills for it; `orders.config` keeps the catalogue and
       CONFIRMS a provision against the Act, which is what lets an order be
       given under it at all. The row carries view and edit so an
       inspection-only role still has a menu; `moduleSwitchKey` reads perm[0],
       so the module switch is 'orders'. */
    key: 'orders', menu: 'Orders & Notices', name: 'Orders & Notices', rank: 124,
    route: { nav: 'orders', tab: 'dashboard' },
    perm: ['orders.view', 'orders.edit'],
    aka: ['orders', 'notices', 'notice of intention', 'compliance', 'enforcement', 's124', 'development control order', 'clean up notice', 'ranger', 'firebreak', 'kennel', 'cattery', 'bushfire volunteers', 'brigade'],
    screens: [
      { menu: 'Order Dashboard', name: 'Dashboard', why: 'The menu row carries the word because a sidebar holds a dozen rows called "Dashboard" and they have to be told apart at a glance; the heading does not repeat it, because the breadcrumb directly above already names the module.' },
      { menu: 'Orders & Notices', name: 'Register', why: 'The menu row names the register, because a sidebar row reading "Register" names none of the dozen a council keeps; the heading is the screen inside a module whose name the breadcrumb directly above already carries.' },
      { menu: 'Needs Attention', name: 'Needs Attention' },
      { menu: 'Ranger Inspections', name: 'Ranger Inspections' },
      { menu: 'Compliance Cases', name: 'Compliance Cases' },
      { menu: 'Volunteers', name: 'Volunteers', why: 'Brigade members and every other council volunteer, since 21c accepts volunteer applications from the resident app onto the same register.' },
      { menu: 'Ranger in the Field', name: 'Ranger in the Field' },
      { menu: 'Order Types', name: 'Order Types' },
      { menu: 'Order Settings', name: 'Settings', why: 'The menu row says which settings, because a council looking for where the period for representations is set would not find a row called "Settings" among twenty others; the heading is the screen.' },
    ],
  },
  {
    /* FOOD AND HEALTH INSPECTIONS IS SEPARATE FROM PERMITS, which is the one
       thing worth knowing before looking for it under Approvals. A food
       business registration IS a permit and the two look like one module from a
       distance; they come apart on their shape. A permit is applied for,
       decided and renewed; a premises is inspected on a cycle for as long as it
       trades, through four proprietors and three trading names. The premises
       keeps the link to its registration, so the two are one file to open.

       THREE PERMISSIONS BEYOND THE READ, AND BOTH OF THE EXTRA TWO ARE
       SEPARATIONS. `health.view` reads the register; `.edit` adds a premises,
       records an inspection and its findings, issues the certificate and takes
       a review request at the counter; `health.review` DECIDES a review of a
       score, which the inspecting officer must not do and is refused by name as
       well as by permission; `health.config` keeps the risk classes and the
       band thresholds, which decide what every rating in the area means. The
       row carries view and edit so an inspecting role still has a menu;
       `moduleSwitchKey` reads perm[0], so the module switch is 'health'. */
    key: 'health', menu: 'Food & Health Inspections', name: 'Food & Health Inspections', rank: 126,
    route: { nav: 'health', tab: 'dashboard' },
    perm: ['health.view', 'health.edit'],
    aka: ['food', 'health', 'premises', 'inspections', 'scores on doors', 'food safety', 'hairdresser', 'skin penetration', 'cooling tower', 'pool', 'caravan park', 'boarding house', 'rating', 'certificate'],
    screens: [
      { menu: 'Health Dashboard', name: 'Dashboard', why: 'The menu row carries the word because a sidebar holds a dozen rows called "Dashboard" and they have to be told apart at a glance; the heading does not repeat it, because the breadcrumb directly above already names the module.' },
      { menu: 'Regulated Premises', name: 'Premises', why: 'The menu row says which premises, because a sidebar row reading "Premises" could be any of the registers a council keeps against a building; the heading is the screen inside a module whose name the breadcrumb above already carries.' },
      { menu: 'Needs Attention', name: 'Needs Attention' },
      { menu: 'Scheme & Returns', name: 'Scheme & Returns' },
      { menu: 'Risk Classes', name: 'Risk Classes' },
      { menu: 'Rating Settings', name: 'Settings', why: 'The menu row says which settings, because a council looking for where the band thresholds are set would not find a row called "Settings" among twenty others; the heading is the screen.' },
    ],
  },
  {
    /* FIELD INSPECTIONS (13c, ML-27). One screen for every inspector, whatever
       their Act: the visit is captured on a phone or tablet with no signal and
       sent when it is back online. Building and ranger results file straight
       into their own records; food, pool and fire safety visits wait on Field
       Captures to be finished in their own screens. `field.view` is the
       door; what a capture may do is decided by the module it files into. */
    key: 'field', menu: 'Field Inspections', name: 'Field Inspections', rank: 127,
    route: { nav: 'field' }, perm: ['field.view'],
    aka: ['Regulatory', 'offline inspection', 'inspection app', 'field capture'],
    screens: [
      { menu: 'Field Inspections', name: 'Field Inspections' },
      { menu: 'Field Captures', name: 'Field Captures', nav: 'fieldcaptures' },
    ],
  },
  {
    /* POOL BARRIERS AND ANNUAL FIRE SAFETY STATEMENTS, which are one module
       because they are one shape of problem: a document the COUNCIL DID NOT
       WRITE, and a clock the council keeps anyway. A pool's certificate of
       compliance may come from a private certifier; a building's annual fire
       safety statement is issued by the OWNER on an accredited practitioner's
       assessment. Neither is a form the council fills in, so both halves are
       built around the signature and the date rather than around a workflow.

       THREE PERMISSIONS BEYOND THE LADDER, AND TWO OF THEM ARE SEPARATIONS.
       `poolfire.view` and `.edit` are a full day's work: find pools, inspect
       them, write up what did not comply and the steps required, log whatever
       statement arrived, charge the fee, link the order. `poolfire.certify`
       ISSUES a certificate of compliance and ACCEPTS a statement, which are the
       two acts in this module that discharge somebody's duty.
       `poolfire.exempt` says a pool may lawfully stay as it is, which is the
       record a coroner reads and at most councils is a manager's decision.
       `poolfire.config` keeps the classes and every period in the module.

       The row carries view and edit so an inspecting role still has a menu;
       `moduleSwitchKey` reads perm[0], so the module switch is 'poolfire'. */
    key: 'poolfire', menu: 'Pool & Fire Safety', name: 'Pool & Fire Safety', rank: 128,
    route: { nav: 'poolfire', tab: 'dashboard' },
    perm: ['poolfire.view', 'poolfire.edit'],
    aka: ['pool', 'swimming pool', 'barrier', 'fence', 'gate', 'certificate of compliance', 'fire safety', 'afss', 'annual fire safety statement', 'fire safety schedule', 'essential services', 'critical measure', 'practitioner'],
    screens: [
      { menu: 'Pool & Fire Dashboard', name: 'Dashboard', why: 'The menu row carries the words because a sidebar holds a dozen rows called "Dashboard" and they have to be told apart at a glance; the heading does not repeat them, because the breadcrumb directly above already names the module.' },
      { menu: 'Swimming Pools', name: 'Swimming Pools' },
      { menu: 'Fire Safety Register', name: 'Fire Safety Register' },
      { menu: 'Needs Attention', name: 'Needs Attention' },
      { menu: 'Annual Report Figures', name: 'Annual Report Figures' },
      { menu: 'Pool Classes', name: 'Pool Classes' },
      { menu: 'Pool & Fire Settings', name: 'Settings', why: 'The menu row says which settings, because a council looking for where the purchaser grace period or the assessment window is set would not find a row called "Settings" among twenty others; the heading is the screen.' },
    ],
  },
  {
    key: 'planning', menu: 'Building & Planning', name: 'Building & Planning', rank: 130,
    route: { nav: 'planning', tab: 'dashboard' }, perm: ['planning.view'], aka: [],
  },
  {
    /* DEVELOPER CONTRIBUTIONS, and the three screens the works schedule added.
       The schedule is its own screen rather than a panel inside a plan because
       the question a council asks crosses the plans: not "what is in the open
       space plan" but "what are we building in 2027/28 and can we afford it". */
    key: 'contributions', menu: 'Developer Contributions', name: 'Developer Contributions', rank: 140,
    route: { nav: 'contributions', tab: 'dashboard' }, perm: ['planning.view'],
    aka: ['contributions', 's7.11', 's7.12', 's94', 'developer contributions', 'works schedule',
      'works in kind', 'material public benefit', 'levy', 'nexus', 'apportionment', 'contributions statement'],
    screens: [
      { menu: 'Contributions Dashboard', name: 'Dashboard', why: 'The menu row carries the word because a sidebar holds a dozen rows called "Dashboard" and they have to be told apart at a glance; the heading does not repeat it, because the breadcrumb directly above already names the module.' },
      { menu: 'Contribution Plans', name: 'Contribution Plans' },
      { menu: 'Contributions Register', name: 'Register', why: 'The menu row says which register, because a sidebar row reading "Register" could be any of a dozen this product keeps; the heading is the screen inside a module whose name the breadcrumb above already carries.' },
      { menu: 'Works Schedule', name: 'Works Schedule' },
      { menu: 'Works in Kind', name: 'Works in Kind' },
      { menu: 'Annual Statement', name: 'Annual Statement' },
      { menu: 'Contributions Settings', name: 'Settings', why: 'The menu row says which settings, because a council looking for where the funds-held question is set would not find a row called "Settings" among twenty others; the heading is the screen.' },
    ],
  },
  {
    key: 'councilsvc', menu: 'Utilities, Registry & Enterprises', name: 'Utilities, Registry & Enterprises', rank: 148,
    route: { nav: 'councilsvc', tab: 'dashboard' }, perm: ['councilsvc.view'], aka: [],
  },
  {
    key: 'appointments', menu: 'Appointments', name: 'Appointments', rank: 150,
    route: { nav: 'appointments', tab: 'list' }, perm: ['appointments.view'], aka: [],
  },
  {
    key: 'kb', menu: 'Knowledge Base', name: 'Knowledge Base', rank: 160,
    route: { nav: 'kb', tab: 'dashboard' }, perm: ['kb.view'], aka: [],
  },
  {
    /* Build 41: the council's own IT help desk. Staff who are not in IT use the
       IT Help tab of My Workspace, which needs no permission. */
    key: 'itsm', menu: 'IT Service Management', name: 'IT Service Management', rank: 165,
    route: { nav: 'itsm', tab: 'dashboard' }, perm: ['itsm.view'], aka: ['ITSM', 'IT Help Desk', 'Service Desk', 'CMDB'],
  },
  {
    key: 'community', menu: 'Community Engagement', name: 'Community Engagement', rank: 170,
    route: { nav: 'community', tab: 'dashboard' }, perm: ['community.view'], aka: [],
  },
  {
    key: 'governance', menu: 'Council Meetings', name: 'Council Meetings', rank: 180,
    route: { nav: 'governance', tab: 'reports' }, perm: ['governance.view'], aka: [],
  },
  {
    key: 'notifications', menu: 'Notifications', name: 'Notifications', rank: 190,
    route: { nav: 'notifications', tab: 'messages' }, perm: ['notifications.view'], aka: [],
  },
  {
    key: 'privacy', menu: 'Privacy & Erasure', name: 'Privacy & Erasure', rank: 200,
    route: { nav: 'privacy' }, perm: ['privacy.view'], aka: [],
  },
  {
    key: 'assets', menu: 'Assets', name: 'Assets', rank: 210,
    route: { nav: 'assets', tab: 'dashboard' }, perm: ['assets.view'], aka: [],
  },
  {
    /* THE SEVEN DEAD BREADCRUMBS THAT WERE ALL ONE ROW.
       Payroll, Salary Reviews, Recruitment, HR Forms, WHS, Time & Attendance
       and Rostering are TABS of this module — PEOPLE_TABS lists every one of
       them — but each sub-workspace called moduleHeader with its own name, so
       seven breadcrumbs offered a link to a module the router had never heard
       of and dropped the officer on Home. They are not modules; they are this
       one, and 'Organisation' was the same module under a third name. */
    key: 'people', menu: 'People & Payroll', name: 'People & Payroll', rank: 220,
    route: { nav: 'people', tab: 'structure' }, perm: ['people.view'],
    aka: ['Organisation', 'Payroll', 'Salary', 'Recruitment', 'HR Forms', 'WHS', 'Time', 'Rostering'],
  },
  {
    key: 'processmap', menu: 'Process Mapping', name: 'Process Mapping', rank: 230,
    route: { nav: 'processmap', tab: 'register' }, perm: ['process.view'], aka: [],
  },

  /* ---- The back office. ---------------------------------------------------- */
  {
    key: 'finance', menu: 'Financials', name: 'Financials', rank: 300,
    route: { nav: 'finance', tab: 'dashboard' }, perm: ['finance.view'], aka: [],
  },
  {
    /* Sub-modules of Financials: their rows are drawn inside that section, so
       they carry no section label of their own. Both have a real landing screen
       and a Home dashboard, which is what the row is for. */
    key: 'ar', menu: '', name: 'Accounts Receivable', rank: 310,
    route: { nav: 'ar', tab: 'dashboard' }, perm: ['receivables.view'], aka: [],
  },
  {
    key: 'ap', menu: '', name: 'Accounts Payable', rank: 320,
    route: { nav: 'ap', tab: 'dashboard' }, perm: ['finance.view'], aka: [],
  },
  {
    key: 'fees', menu: 'Fees & Charges', name: 'Fees & Charges', rank: 330,
    route: { nav: 'fees', tab: 'catalogue' }, perm: ['finance.view'], aka: [],
  },
  {
    key: 'costalloc', menu: 'Cost Allocation', name: 'Cost Allocation', rank: 340,
    route: { nav: 'costalloc' }, perm: ['finance.view'], aka: [],
  },
  {
    key: 'procurement', menu: 'Procurement', name: 'Procurement', rank: 350,
    route: { nav: 'procurement', tab: 'dashboard' }, perm: ['procurement.view'], aka: [],
  },

  /* ---- Reporting and the low-code tools. ---------------------------------- */
  {
    key: 'srstats', menu: 'Service Request Statistics', name: 'Service Request Statistics', rank: 400,
    route: { nav: 'servicerequests', tab: 'bd-division' }, perm: ['requests.view'], aka: [],
  },
  {
    /* REPORTING (11 November, Changes for Claude v1: "The Query Builder and
       Reports should be combined under the one menu and call it Reporting").
       The section is Reporting; the Query Builder's rows are drawn inside it. */
    key: 'reports', menu: 'Reporting', name: 'Reports', rank: 410,
    why: 'The menu section is Reporting, which holds both the reports and the Query Builder that designs them; the screen is the Reports register.',
    route: { nav: 'reports' }, perm: ['lowcode.run', 'lowcode.view', 'exports.approve'], aka: ['Reporting'], icon: 'Reports',
    screens: [{ menu: 'Export Requests', name: 'Export Requests', nav: 'exportrequests' }],
  },
  {
    key: 'querybuilder', menu: '', name: 'Query Builder', rank: 420,
    route: { nav: 'querybuilder' }, perm: ['lowcode.view'], aka: [],
  },
  {
    key: 'forms', menu: 'Forms', name: 'Forms', rank: 430,
    route: { nav: 'forms' }, perm: ['lowcode.run'], aka: [],
  },
  {
    /* FORMS (18 November, Gloria): the council's own forms and the Form Builder
       that designs them, under one heading, the same way Reporting holds the
       Query Builder. The builder's row is drawn inside Forms. */
    key: 'screens', menu: '', name: 'Form Builder', rank: 440,
    route: { nav: 'screens' }, perm: ['lowcode.view'], aka: [],
  },
  {
    key: 'navdesigner', menu: 'Navigation', name: 'Navigation', rank: 450,
    route: { nav: 'navdesigner' }, perm: ['lowcode.view'], aka: [],
  },

  /* ---- Administration, and the officer's own corner. ---------------------- */
  {
    /* 'Records' was a fourteenth module name that existed only in the Disposal
       & Holds breadcrumb. The screen sits in the Administration menu beside
       Records Mapping, which already said 'Administration', so that is what it
       says now, and the dead link is gone with it. */
    key: 'admin', menu: 'Administration', name: 'Administration', rank: 500,
    route: { nav: 'council' },
    /* planning.view (9 November): TechnologyOne moved here from Developer
       Contributions, and the contributions officer who runs its imports holds
       planning.view. Without it they would see no Administration group, and
       so no TechnologyOne, while the API still let them use it. */
    perm: ['admin.config', 'admin.users', 'admin.health', 'migration.run', 'disposal.view', 'audit.view', 'notifications.view', 'planning.view'],
    aka: [],
    screens: [
      { menu: 'Users & Roles', name: 'Users & Roles', aka: ['System Users'] },
      /* Build 33: configuration from one environment to another. */
      { menu: 'Configuration Promotion', name: 'Configuration Promotion', nav: 'configtransfer', aka: ['Promote configuration'] },
      /* Build 34: classification, malware scanning and export approval. */
      { menu: 'Security Settings', name: 'Security Settings', nav: 'securitysettings', aka: ['Classification', 'Malware scanning'] },
      /* What this council runs, in both apps. `nav` is here because the switch
         screen gets named from elsewhere: a module that has been switched off
         points the officer at it rather than leaving them with a dead end. */
      { menu: 'Modules', name: 'Modules', nav: 'modules' },
      /* The council's own names, order and hidden headings for the left menu (11 November). */
      { menu: 'Menu Layout', name: 'Menu Layout', nav: 'menulayout' },
      /* The bulk-load wizard. It is in this table because three empty states —
         in Assets, Finance and the org chart — name it as the way the first rows
         arrive, and a fourth list of screen names somewhere else is the thing
         this table exists to prevent. `nav` is what lets those three OPEN it. */
      { menu: 'Set Up Your Council', name: 'Set Up Your Council', nav: 'setup' },
      { menu: 'Encryption & Storage', name: 'Encryption & Storage', aka: ['Encryption & Attachment Storage'] },
      /* The audit trail (migration 0326): enquiry, the AP, purchasing and payroll
         reports, the integrity check and who exported what. audit.view, which the
         seeded Auditor role holds without holding anything else here. */
      { menu: 'Audit Trail', name: 'Audit Trail', nav: 'audittrail' },
      {
        /* The one place in this table where the menu label and the heading are
           deliberately different. The heading names the screen; the menu entry
           lists what is behind it, because three separate things a council goes
           looking for by name (a letter, a resident notice and the letterhead)
           are all configured on this one screen and none of them is the word
           "templates". The outgoing email account moved to Administration,
           Integrations on 10 November, with every other outside system. */
        menu: 'Templates (letters, resident notices, letterhead)',
        name: 'Document Templates',
        why: 'The menu entry names the three things people come looking for; the heading names the screen.',
      },
    ],
  },
  {
    key: 'myworkspace', menu: '', name: 'My Workspace', rank: 510,
    route: { nav: 'myworkspace' }, perm: [], aka: [],
  },
] as const satisfies readonly ModuleRow[];

export type Module = (typeof MODULES)[number];
export type ModuleKey = Module['key'];

/**
 * Every name a screen may hand to `moduleHeader` as its module: the canonical
 * names plus the older spellings this table still answers to. Anything else is
 * a compile error rather than a breadcrumb that goes nowhere.
 */
export type ModuleName = Module['name'] | NonNullable<Module['aka']>[number];

/* The lookups read the table through `ModuleRow`, which is the shape every row
   satisfies, rather than through the frozen literal type. The literal type is
   what `ModuleName` is derived from and is doing its work at compile time; at
   run time a row is just a row. */
const ROWS: readonly ModuleRow[] = MODULES;

const BY_NAME = new Map<string, ModuleRow>();
for (const m of ROWS) {
  BY_NAME.set(m.name, m);
  for (const a of m.aka) BY_NAME.set(a, m);
}
const BY_KEY = new Map<string, ModuleRow>(ROWS.map((m) => [m.key, m]));

/** The row for a name or an older spelling of one, or undefined when the string
 *  is not a module at all (a screen name in the last breadcrumb segment, a
 *  metadata grid view's own title, an administrator's custom nav item). */
export const moduleByName = (name: string): ModuleRow | undefined => BY_NAME.get(name);
export const moduleByKey = (key: string): ModuleRow | undefined => BY_KEY.get(key);

/** The canonical name for a module, given any spelling of it. Anything this
 *  table does not know is handed straight back — it is a screen name, not a
 *  module, and the caller is rendering it as plain text either way. */
export const moduleName = (name: string): string => BY_NAME.get(name)?.name ?? name;

/** The canonical name for a screen INSIDE a module, given any spelling of it.
 *  Scoped to the module on purpose: two modules can legitimately both have a
 *  screen called "Configuration", and only one of them means Rates. */
export function screenName(module: string, screen: string): string {
  for (const s of BY_NAME.get(module)?.screens || []) {
    if (s.name === screen || (s.aka || []).includes(screen)) return s.name;
  }
  return screen;
}

/** The menu label for a screen inside a module, looked up by the screen's
 *  canonical name. Same row, other column: this is what stops a menu entry and
 *  the heading it opens drifting apart again. */
export function screenMenuLabel(module: ModuleKey, name: string): string {
  return (BY_KEY.get(module)?.screens || []).find((s) => s.name === name)?.menu ?? name;
}

/** Whether a breadcrumb segment may be drawn as a link: only when the table says
 *  that module has somewhere to go. */
export const moduleHasRoute = (name: string): boolean => !!BY_NAME.get(name)?.route;

/** The nav key for a screen inside a module, where the table carries one.
 *  Undefined for the screens nothing needs to open from outside App.tsx. */
export function screenNav(module: string, screen: string): Nav | undefined {
  return (BY_NAME.get(module)?.screens || []).find((s) => s.name === screen)?.nav;
}

/** The NAV_ICON_PATHS key for a module. */
export const moduleIcon = (name: string): string => {
  const m = BY_NAME.get(name);
  return m ? (m.icon || m.name) : name;
};

/**
 * The modules that have a menu section of their own, that this officer may be
 * offered, in the order a council's day runs — most central first. One list in
 * one place: the menu's first-run open section, the Home dashboard a new officer
 * lands on and the global search's menu matches all ask this rather than each
 * keeping an opinion about which modules matter.
 */
export const centralModules = (can: (p: string) => boolean, modOn: (key: string) => boolean = () => true): ModuleRow[] =>
  ROWS.filter((m) => !!m.menu && (m.perm.length === 0 || m.perm.some((p) => can(p))) && modOn(m.key))
    .sort((a, b) => a.rank - b.rank);

/* ---- WHICH SWITCH GOVERNS A MODULE -----------------------------------------
 * A council can switch a module off (Administration → Modules). The switches
 * are keyed on the PERMISSION MODULE — the namespace in `@PermModule('venue')`
 * that already governs every route the module owns — because that is the only
 * key space in which a switch can actually be ENFORCED. Deriving it here from
 * the first permission a row carries keeps that mapping in one line rather than
 * a thirty-five-row second table that would be one more thing to keep in step.
 *
 * It holds for every row: `requests.view` → requests, `finance.view` → finance,
 * `lowcode.run` → lowcode. The three sub-modules drawn inside another module's
 * section (Driving Range, Accounts Receivable, Accounts Payable) resolve to
 * their parent's switch, which is exactly right: nobody switches off Accounts
 * Receivable and keeps Financials.
 *
 * `admin`, and a row with no permission at all (My Workspace), are not
 * switchable and must not be — the switch screen is itself an Administration
 * screen, so a council that switched Administration off could never switch
 * anything back on. db/moduleswitchtest.js asserts that every key derived here
 * is either a switch the API serves or one of those two.
 */
export const moduleSwitchKey = (m: ModuleRow): string => String(m.perm[0] || '').split('.')[0];
export const moduleSwitchKeyOf = (key: string): string => {
  const m = BY_KEY.get(key);
  return m ? moduleSwitchKey(m) : '';
};

/** Modules in the order a council's day runs, most central first. Used for the
 *  Home dashboard a new officer lands on and for the one menu group that is
 *  open the first time they sign in — NOT for the menu's own order, which stays
 *  alphabetical. A key this table does not carry sorts last. */
export const moduleRank = (key: string): number => BY_KEY.get(key)?.rank ?? 9000;

/** The write permission that matches a module's read permission. The API
 *  derives `<module>.edit` from the same `@PermModule` tag it derives
 *  `<module>.view` from (auth.guard.ts), so this is the server's own rule and
 *  not a second opinion about it. */
export const editPermFor = (viewPerm: string): string => viewPerm.replace(/\.view$/, '.edit');
