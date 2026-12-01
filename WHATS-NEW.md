# Property module — status

> A full register of the system (tables, fields, endpoints, migrations,
> changelog) is now maintained in **SYSTEM-STATUS.md** so we never regress.

## Latest update (build crm-2026-11-66: Refresh Test from Live)

- **Refresh Test from Live**, in Administration, System Health and Maintenance. On the Test system it replaces Test's database with a copy of Live, from a backup Live took (each night, or one taken on the spot). Live is only read, never changed. A safety backup of Test is taken first and put straight back if anything stops part way. The copy is then marked as Test, so nothing can be sent from it to a real person, and you choose whether residents' contact details are kept or scrambled. Each refresh is recorded with who did it and why.
- **On Live the same menu item explains this**, and offers a button to take a backup of Live for Test to use straight away.
- **On the server**, the next Test deploy lets the Test system read Live's backups (read-only) so the screen can find them.

## Earlier update (build crm-2026-11-65: the test copy is checked where it runs)

- **Test deploys no longer undo a working test API.** Build 64's test deploy showed the cause: the test API had started and was working, but the release asked for it at a web address the NIRC server cannot find (BTC's own test address, from the settings template). When a test copy's address does not answer from the server, the release now asks the test API directly, inside its own container, and says so once before it starts. Live is checked at its web address as before.

## Earlier update (build crm-2026-11-64: the test copy's readiness check)

- **The release now asks a test copy's API the way it actually listens.** Build 63's test deploy backed up, updated the database and built the new API, then decided the API was not ready and put the previous one back. The same check had said the test API was not ready before the release began, while it was working. The check only asked one address over plain http; it now also asks the API's own address and over https.
- **A stopped release says why.** When the API is not ready, the release shows what the API answered (for example which council's database is not answering) and the end of its log, with any database password masked. It can also be asked on its own with `sudo /opt/lgerp-test/ops/release.sh --diagnose`.
- **The test copy keeps its own backups folder.** Build 63 pointed the test API's Backups screen at live's backup folder. It is now `/mnt/lgerp-backups/test/manual`, and the earlier setting is corrected on the next test deploy.

## Earlier update (build crm-2026-11-63: the test copy backs itself up)

- **A test deploy no longer needs a backup script set up on the server.** Build 62's test deploy reached the NIRC server and stopped at the backup, because the test copy had never been given a backup script of its own. When a test copy has none, the release now backs up the test copy's own databases itself, through the test copy's own containers, and goes on only when the backup has been read back successfully. Live always uses its own backup script, as before.
- **Missing pieces are found before anything is done.** The release checks that the test copy's migration script is there before it takes the backup, and stops with nothing changed if it is not.
- **The test backup can be checked on its own** with `sudo /opt/lgerp-test/ops/release.sh --backup`.

## Earlier update (build crm-2026-11-62: the test deploy fix)

- **Test deploys go through again.** Build 61's test deploy repaired the server's release script and then stopped while packing the build, with "could not chdir to '/opt/lgerp-test'". The deploy script had mixed up the server's folder with the folder on this PC. That is fixed, and a check now stops the same mistake coming back. Nothing reached the server in the deploy that stopped, so simply run deploy-nirc-test.bat again.

## Earlier update (Changes for Claude version 21 and the design brief: build crm-2026-11-61)

- **The whole migration package.** Set Up Your Council, Before you start, now has Download the whole migration package (zip): one file for every step, numbered in the order to load them, with each step's column headings and any records already loaded, and a READ ME with the load order. It is made fresh each time from the steps themselves, so it keeps up with every change to them.
- **Test deploys.** The test copy's release script on the server had been replaced by the live one in an earlier deploy, so deploy-test.bat compared the build with live and said there was nothing to deploy. The release script now always works on the copy it is installed in, and a test deploy checks the server is talking about the test copy before sending anything. The next test deploy repairs the server's script by itself.
- **A cleaner look.** Cards for summaries, one primary button style, status chips, rows that highlight under the pointer and when ticked, clearer empty lists, more room between sections, and larger buttons on the phone screens. Every grid keeps its three dots menu exactly as before.
- **High-density view.** As well as Comfortable and Compact, the account menu now offers High density, which fits the most rows on a large screen.
- **Overview on Home.** A new first tab on Home: your figures for the day (outstanding rates, rates collected this month, open service requests, debtors outstanding), service requests by status, a six-month rates chart, quick actions and your own recent changes. You only see the figures your permissions allow.
- **Status colours stay the same.** Error, warning, success and information colours can no longer be changed in a council theme, so they mean the same thing in every council.

## Earlier update (Changes for Claude version 20: build crm-2026-11-60)

- **System Health and Maintenance.** Administration now has a folder called System Health and Maintenance holding System Health, Backups and Restore.
- **The Backups and Restore warnings.** The system now finds a folder from the server by itself when the deploy could not set one up, so the red warning about BACKUP_DIR clears once this build is deployed. Both screens say where backups are kept. The warning only stays on a server that keeps nothing outside the container, where a backup really would be lost.
- **Council Details is part of Council Identity.** The location a new property starts with (country, LGA, county, parish, locality, riding and default ward) is now the Location defaults part of Council Identity. The separate State box is gone: a new property's State is the council's Jurisdiction.
- **Guided steps or List.** Council Identity can be filled in one step at a time (The council, Contact details, How ratepayers pay, Location defaults, then Check and save), or as one list, like the other long forms.

## Earlier update (Changes for Claude version 19: build crm-2026-11-59)

- **Receipting Codes.** Receipt Types are now called Receipting Codes, and the council's full list of codes comes with the system, so a new or updated server has them without loading anything. On Receipting Codes, tick any or all codes to change their destination, ledger account, GST code or default amount together, mark them in or out of use, or delete them. A code already used on a receipt is kept and marked not in use, so old receipts still say what was paid for.
- **Who is paying.** The Name on an over the counter receipt is now required and is a customer record: find the customer by name, number, email or phone, or press Add a new customer.
- **Credit cards and EFTPOS.** A credit card is charged live through the council's payment gateway when the receipt is taken, and the bank's approval is printed on the receipt; a declined card writes nothing. EFTPOS goes to the counter's PIN pad, or is recorded as taken on a separate terminal where no PIN pad is connected.
- **Paying a debtor's chosen invoices.** Each open invoice shows its reference (for example the booking number) and what it was for. Tick the invoices being paid; if the payment and the invoices do not agree, the screen shows the difference and asks you to confirm.
- **Each cashier, and every payment.** Banking Reconciliation can be run for one cashier or all of them, and Print every payment taken lists every payment on the day, totalled by cashier and by tender.
- **Left aligned labels.** Labels and table headings now line up on the left across the application, and the requisition line headings no longer overlap.
- **Requisition documents.** Attach quotes and contracts while raising a requisition, link a document that already exists (in the system, in Content Manager, or by its record number or address), and the approver opens them all from Approvals.
- **Editing and rejection.** Requisitions and purchase orders can be edited after they are submitted or approved; they go back to draft to be approved again. A rejected requisition goes back to the person who raised it as a draft, with the reason, and they are emailed.
- **The menu.** The menu is wider (350px). Collapse all closes every folder, and opening a heading shows its folders closed. Cost Allocation is now under Financials, Service Request Statistics under Service Requests, and Streets and Suburbs under Properties.

## Earlier update (Changes for Claude version 18: build crm-2026-11-58)

- **The backup warning clears with this deploy.** Deploying this build sets up a folder on the server for the backups made from Administration, Backups, so they are kept when the server's container is replaced, and the red BACKUP_DIR warning goes. The deploy updates the server's release script by itself; if the server does not allow that, the deploy says so and shows the one command to run.
- **Administration, Restore.** Choose a backup on the server, check it opens, give the reason and type the environment's name (RESTORE PRODUCTION on production). A safety backup of the database as it is now is taken first, and put straight back if the restore stops part way. Each restore is listed with who did it and why.
- **French, Japanese, German and Portuguese.** Switch them on under Administration, Languages. Each release now brings translations with it (the menus, tabs and common buttons in these four to start), so a new server does not begin from nothing. Translate once on one server, then Export translations there and Import translations on the others, or send the files for the next release. Translate every offered language now does them all in one press.
- **Receipt types and counter receipts.** Accounts Receivable, Receipting now takes ad hoc payments over the counter (a new bin, a certificate, a hire fee) by receipt type, several on one receipt, paid several ways at once (cash, cheque, EFTPOS, credit card, money order), printed on a slip printer or A4 and emailed, either or both. Each council keeps its own Receipt Types (loaded from the sample spreadsheet). Rates and debtor payments on a counter receipt go to their own ledgers.
- **End of day.** Print the close-off report for each cashier's session, and the new Banking Reconciliation shows each cashier's count against their receipts by tender, the cheques for the deposit slip, and what each receipt type took. Receipt Enquiry finds any receipt, however it was taken.
- **One Org Structure screen.** Structures is now a tab of Org Structure (Chart, Structures, Who is in them, Which workflows use them). Each structure has its own level names, unique within it (for example Fund, Program and Cost centre for the cost centre structure), and Cost Centres show them. The buttons are lined up.

## Earlier update (Deploy fix: build crm-2026-11-57)

- **Build 56 can now be deployed.** The live server stopped the build 56 release because one database update file it already had (the one that cleared an old Google Maps key) had been changed, and the server never accepts a change to a file it has already run. Nothing on the server was changed. That file is back exactly as it was, so this build carries all of build 56's changes and deploys normally.
- **Please revoke the old Google Maps key** in the Google Cloud console. It stays inside that file, which cannot change.

## Earlier update (Development and Remediation Plan: build crm-2026-11-56)

- **The remediation plan, checked task by task.** Every item in the Development and Remediation Plan was checked against the system before anything changed; a status page in this build records what was already in place, what this build did, and what still needs a specialist (accountant, rates practitioner, ATO, payroll specialist, penetration tester).
- **Safer sign-in and connections.** Your sign-in is now kept in a protected cookie no script on the page can read (with an automatic fallback). A server given a certificate it cannot read refuses to start instead of running unencrypted. Only the council's own web addresses may use the system. Requests from people who are not signed in may only be small. System Health shows a new TLS, CORS and secrets check.
- **Checked by test.** A sign-in from one council is refused by another on the same server; deactivating an officer ends their sign-in at once; every action that changes something needs a permission; re-sending to an outside agency now needs the same permission as cancelling it.
- **Supplier credit notes.** Accounts Payable, Bills, Credit: line by line, reversing the expense in the same fund, with GST in proportion. A new report lists bill lines that belong to no fund. A bill for the same total from the same supplier within fourteen days is warned about.
- **One rounding rule.** Every module now rounds money the same way, half a cent away from zero.
- **Compact view.** Your name, then Compact view, for more on screen.
- **A new council for Lockhart.** A tool that sets up a new, empty council beside the others, with the reference lists and no demonstration data, and a guide for loading a council moving from Practical.
- **Please revoke the old Google Maps key.** Earlier packages carried one inside one of the database update files, which live servers do not allow to change, so it stays there. Revoke it in the Google Cloud console.

## Earlier update (Styling fixes: build crm-2026-11-55)

- **Requisition lines tidied.** Cost centre, Natural account, Project and Sub project are a column heading, each name directly above its own box, on one line. The boxes use the same font and height as the other fields, every column lines up at the top of the line, the hyphens have room either side, and Fund / Reserve and Work type are the same width as each other, spanning the boxes. Qty and Unit price are right aligned and Unit price shows as currency ($150.00). The account column has a set width, so Description takes the spare space.
- **A submitted record looks read-only.** Every field, select and line on a record that can no longer be changed is drawn the same way (grey, muted text), and Add line and the remove buttons are hidden rather than greyed out.
- **Venues & Fields dashboard.** The screen fills the window with no grey band at the bottom, and the Online pill floats in the corner. The Breakdown by Field or Venue legend is a wrapping row (colour, name, share and count) and a name too long for its part of the bar is left to the legend instead of being cut off. The figure tiles line up whether or not they have a small trend line.
- **The menu.** The menu comes to rest on whole rows, so a heading is never left half hidden under the search box, and every item has an icon (Hire Terms, Internal Rooms, Sportsground Seasons and Ticketing had dots).
- **Settings pages.** One checkbox everywhere (the same size, the theme colour, the words wrapping under themselves rather than under the box), first on Service Requests, Org Structure. Timeframes and Service Levels line their labels up in one column so the boxes start in the same place, with set widths for numbers and units, and "Tell these people when a timeframe is missed" is a people picker.

## Earlier update (Changes for Claude version 17: build crm-2026-11-54)

- **Translate everything now on the server.** The server runs the API in a container, and the container was built with the program alone, so the list of the product's wording (apps/api/i18n) never reached it. Every release now puts the wording list, the award packs and the user manuals into the container, and a release without the wording list is refused before it is packaged. Languages shows the problem once, in red, and keeps Translate everything now switched off until the list is in place.
- **Waste in the staff mobile view.** Two new tiles: Waste collections (the day's bookings in route order from the depot, or by booking, to mark collected, photograph, note why something could not be collected, and get directions) and Waste bookings (find, check and change bookings).
- **Arrange the mobile view.** Administration, Modules, Staff mobile view sets the council's order of the tiles, by dragging a row or with the arrows. Each officer can press Arrange tiles on their phone and drag the tiles (or use the arrows) into their own order, kept on every device they sign in on, with Use the council's order to go back.

## Earlier update (Changes for Claude version 16: build crm-2026-11-53)

- **Report from a photo finds the place.** The location inside iPhone photos (HEIC as well as JPEG) is read. A photo with no location in it, taken in the last twenty minutes, uses where the phone is, and says so.
- **Use where I am now is accurate.** The phone's position is watched for a few seconds and the best fix kept, never a cached one. A property's address is given only when the property is close enough to be the place (50 m, or the phone's accuracy up to 120 m); otherwise nearby addresses are offered, and with Google Maps chosen, Google's address for the spot.
- **View, Edit and Delete on the registers.** More than a hundred registers now offer Edit and Delete beside View, each only to roles allowed. A record other records use is switched off rather than deleted, or the officer is told what uses it; ledger, payment, rates and payroll records keep their own reverse, cancel or void actions.
- **Any structure can drive a workflow.** People & Payroll, Structures, Which workflows use them: choose the structure Service Requests follows (request type units, escalation and visibility) and the structure each kind of approval follows (requisitions, purchase orders, leave and the rest).
- **A staff mobile view.** The staff app laid out for a phone, at /mobile or from the account menu: a home screen of field tiles (my service requests, log a request, my jobs, inspections, field captures, work orders, approvals, timesheets and leave, property and customer lookup, knowledge base), each opening the staff app's own screen. Administration, Modules, Staff mobile view switches each tile; the staff app's module switches and each officer's role still decide.
- **More space on Set up your council.** Double the line spacing between Export, Import and Choose file on every step, and between the parts of Before you start's workbooks.
- **The map you chose, on every map.** With Google Maps chosen, every map in the staff app and the resident app's map draw Google Maps (through the council's server, so the key stays there). Test key on GIS Integration checks it.
- **Translate everything now works, or says why not.** The list of the product's wording is found wherever the system is installed (and made again if it is missing); each batch has a time limit and a retry; a run stopped by a server restart says so; and a run that cannot translate stops with the reason.

## Earlier update (Changes for Claude version 15: build crm-2026-11-52)

- **Financials has new folders.** Budgeting (Budget Preparation, Budget vs Actual, My Budgets, Quarterly Review (QBRS) and the Long Term Financial Plan), GL Setup (Chart of Accounts, Cost Centres, Projects and Sub Projects, Fiscal Periods, Finance Controls, Account Number Parts, Tracking Categories and Funds) and Financial Statements (the statements, annual statements and schedules, trial balance, BAS and GST, TPAR, FBT and the statutory reports).
- **One budget model everywhere.** Budget vs Actual and My Budgets now read the Budget Preparation budget, at the same parts of the account number and the ledger's own periods, with budget to date, actual, committed, variance and what is left. The old Budgets screen, which changed the ledger budget directly, and the second, account-based quarterly panel are gone; the Quarterly Review opens the Budget Preparation reviews.
- **The financial year runs 1 July to 30 June.** The start of the financial year is a council setting under GL Setup, Fiscal Periods, and every year's twelve periods are built from it. A year dated 29 June to 28 June was put right, and a new year gets its periods as soon as it is made.
- **Payroll costing by the four-part account number.** Each employee's wages are coded to a cost centre and account, with project and sub project optional, or split by percentage, and the pay run posts them that way.
- **Buttons line up**, and **long drop-downs search as you type**, sized to their choices.
- **The four parts of the account number are named by the council**, for example Cost Centre, Account or Resource, Service, Sub Service, and every entry screen uses those names.
- **Tracking categories.** Fund, Grant, Asset, Ward, Work type and Fleet (and any a council adds), with values that roll up, valid dates and a switch to turn them off. Each natural account hides, offers or requires each category, with a default. Tags are checked when a line is posted, lines tagged with a fund balance by fund, and tags flow from requisition to order to bill to ledger, and from invoices and payroll to the ledger. The GL Enquiry finds lines by tag, all or any, with parent values rolled up, and exports to CSV with a column for each category.

## Earlier update (Changes for Claude version 14: build crm-2026-11-51)

- **Budgets follow the General Ledger periods.** Every budget screen labels its twelve columns with the year's own periods, named as the ledger names them, so a council whose period 1 runs from 29 June to 28 July sees exactly that.
- **A worksheet at the parts of the account number you use.** Budget Preparation opens on a Worksheet: Cost Centre, Natural Account, Project and Sub Project can each be switched on or off, and rows, subtotals and totals follow what is on. A row that is one line is edited period by period where it is. Budget settings sets the parts the worksheet opens at.
- **A year with no budget says how to start one.** From General Ledger, Budgets, from last year's actuals with an uplift, or empty.
- **Quarterly reviews up the Org Structure.** Finance opens a review each quarter (or month). Managers add their variations to it and submit each cost centre's review, which goes up the council's own approval chain: by default the unit's manager, then the head of the directorate, who approves last. A manager can send it first to a person they nominate. The budget changes at the final approval.
- **The Quarterly Budget Review Statement, automatically.** In the Office of Local Government's layout, from the ledger and the budget: the Responsible Accounting Officer statement, financial overview, income and expenses by fund and consolidated, capital with works by project, cash and investments with reserves, developer contributions, key performance indicators, contracts, consultancy and legal, recommended variations and the variance analysis, printed landscape in $000's.
- **The left menu is easier to read.** Second-level folders such as General Ledger are larger, on their own band with an accent bar, and the screens under them hang off a guide line.
- **An implementation guide for consultants.** In Before you start on Set Up Your Council: every phase from kick-off to handover, with checklists, printable whole or by chapter or section, and each step shows its own section beside what was there.
- **Choose the default map.** Google Maps or OpenStreetMap, on GIS Integration and on Integrations. The Google tick box no longer greys itself out.
- **Grids.** Every grid can view a record. The pager stays at the bottom of the page with First, Last, go to page and Rows per page, and there is one scrollbar each way.
- **System Health can be cleared for go-live.** An administrator acknowledges a check with the reason, and clears or retries dead letters.
- **Backups.** A backup record can be deleted from the list (kept in the history with the reason), and the container warning explains how to clear it step by step.

## Earlier update (Changes for Claude version 13: build crm-2026-11-50)

- **Service Request Types: one Responsible Officer box.** The officer search and the Responsible Email are gone. The one box is labelled Responsible Officer and lists everyone with a position in the Org Structure; the email still follows the officer.
- **Procurement: Organisational Unit.** The field is called Organisational Unit and starts as the unit of the person raising the requisition.
- **A requisition goes to someone whose delegation covers it.** Before submitting, the form says who it will go to and that their delegation covers the total. A nominated approver whose delegation is less is passed over to the next level up, with a plain warning, and a requisition that nobody above can approve is refused with the reason and stays a draft.
- **Set Up Your Council reads like Integrations.** Teal section bars, numbered circles and a status pill on every step: Loaded, Check and accept, Loading, Needs a step first or Not loaded. The steps are grouped by what the data describes and never come before the data they need.
- **Before you start.** How every module is set up, moving from Civica Authority and a workbook for every group of steps (and one with every dataset) are now in one place before the steps, instead of above every step.
- **Export and import on every step, then accept or rewind.** Every step has Export current, which gives what is already loaded in the step's own layout, and Import your file. When an import finishes its results are shown to accept, or to rewind so nothing from the file is kept.
- **Every column, and the relationships.** Every step offers every other column of its table, now including links to other records by that record's own code or number. A column a later build adds is offered without anyone listing it. The land comes as three files: Parcels and Titles, Property and Parcel Links, and Parcel Owners. New steps load Cost Centres, Projects and Sub Projects.
- **The four-part account number.** Cost Centre-Natural Account-Project-Sub Project, four digits each (9999-9999-9999-9999). Cost centre codes are numbers, and a code that was in letters keeps its old code. Projects and sub projects have their own screen with their spend from the ledger. Requisitions, orders, bills, journals and budgets are entered in four parts.
- **Budgets by the four parts and the Org Structure.** Lines by Cost Centre, Natural Account, Project and Sub Project, an amount phased or each of the twelve months, cloned from last year with an uplift. Cost centres are linked to the Org Structure, so managers and team leaders prepare and watch their own. Variations at a monthly, quarterly or annual review go to the unit's manager in Approvals. A budget report for the council meeting groups by cost centre, natural account and project with subtotals, the months and the year, and prints.

## Earlier update (A faster release check: build crm-2026-11-49)

- **The release check takes about a third of the time, to the same standard.** The full set of automated tests used to take about an hour and a half. It now takes about half an hour, with the same 259 suites and the same rule that every one must pass.
- **The test database is built once and copied.** Each suite used to build its own database from every migration and seed, about fourteen seconds, two hundred and fifty times. The migrations and seeds are now applied once, for real, and each suite copies the result in under a second. The sample data is rebuilt every ten minutes so its dates stay current. The fresh-install check still runs every migration from scratch.
- **Suites run side by side where it is safe.** Up to three or four suites run at once. Two suites never overlap if they share a port, a database name or the repository files, and anything that builds or generates files runs alone. Each suite's results are printed whole, in the usual order.
- **Tests that could fail by chance were tightened.** Three suites waited for "any new email" rather than the one they were checking. They now wait for their own email, so an unrelated message arriving at the same moment cannot fail them.

## Earlier update (The Org Structure everywhere: build crm-2026-11-48)

- **Service Requests use the Org Structure in People & Payroll.** The Division, Department, Section and Team lists Service Requests kept for themselves are gone from every screen, dashboard, filter and list. In their place is the Org Structure, with its levels named as People & Payroll names them.
- **A request type takes its place from its Responsible Officer.** Choosing the Responsible Officer fills the Directorate, Department, Section and Team from where their position sits, read-only. When the officer's position moves, the type and its open requests move with it. Many types can be given a Responsible Officer at once from Manage Request Types.
- **Department and Officer in the register.** The Department column is the Responsible Officer's department in the Org Structure. The Officer column is whoever has the request now, and a request nobody in the team takes goes to the Responsible Officer. Directorate, Section and Team can be added under Columns.
- **Dashboards and breakdowns by the Org Structure.** The dashboard has one filter per level, each taking in the units under it, and breaks requests down by Department. The breakdowns are by Directorate, Department and Section.
- **Visibility follows the hierarchy.** With visibility on, a people leader sees the requests of everyone who reports up to them, and the manager of a unit sees every request in that unit and below it.
- **Escalation goes up the Org Structure.** An escalation rule is limited to a unit of the Org Structure. A breach is told to the officer's manager and the unit's manager, and an escalation to the manager above them, with any emails on the rule added.
- **Teams belong to a unit of the Org Structure,** and their members are the people in it.
- **Procurement follows the Org Structure too.** A requisition is for the unit its raiser sits in, and goes to Approvals up the Org Structure by purchase limit. A purchase order can be sent for approval the same way, and is approved when its request is.

## Earlier update (Customer app testing, 26 November 2026: build crm-2026-11-47)

- **Service request address from the register.** As a resident types the address of a request, the council's matching property addresses are listed to choose from. An address that is not listed can still be typed.
- **Delete a draft.** A draft request has a **Delete this draft** button on its edit screen, with a confirm step. Only drafts can be deleted.
- **Missed bins through the concierge.** Told a bin was not collected, the concierge offers to report a missed bin collection, with the next collection date, and lodges it when the resident says yes. Questions about bin days still get the dates.
- **Select all.** The venue type, event type and facility type lists read **Select all** in place of Show all.
- **Venue fees said the same way.** Every booking step shows the same fees to pay, worked out from the venue's hire fees. The refundable bond is shown apart, because it is not part of the card payment. A series shows the same fee for every date and the one-off fees once.
- **No application fee question.** Residents are no longer asked whether they have already paid the application fee.
- **Typed dates of birth.** A date of birth typed as DD/MM/YYYY is accepted, including when the slash is typed as well as put in for you.
- **Waste items.** The placement options (front kerb, rear lane, nature strip) are no longer shown in the Items field, so residents can list their items.
- **Pay one invoice.** Each open invoice in **My invoices** has **Pay this invoice**, and the payment goes against that invoice.
- **Duplicate reports.** Staff see how many people reported an issue. Finalising a request ticks its linked requests by default, and everyone who added their report is told of each change of status, in words that name nobody else.

## Earlier update (Structures, approvals, paper timesheets, purchase orders and invoice capture: build crm-2026-11-46)

- **Service requests follow the organisation structure.** With nothing chosen, Service Requests follow the Operational structure. A request type now names its Responsible Officer first, chosen from the staff in the structure, and the Division, Department, Section and Team fill in from where that officer sits. The officer's email becomes the responsible email.
- **The Responsible Officer is told.** Every new request emails the type's Responsible Officer with the reference, the location, the description and the answers to the type's own questions. While email is not set up, each one is logged as off.
- **Who sees which request.** A switch under Manage Request Types makes visibility follow the structure. An officer sees the requests assigned to them and the ones they created. A people leader also sees their direct and indirect reports' requests. Administrators of Service Requests see everything. The rule applies to every list, the counts, the Kanban board, the dashboard and the breakdowns. Every request list, the board and the dashboard offer My Requests, Requests Created by Me and My Team's Requests.
- **Approvals on any structure.** An approval path can follow another organisation structure, let the person raising it nominate the approver, and end with a verification step. Over the nominee's purchase limit it still goes up to someone whose limit covers it.
- **Requisitions through Approvals.** Switched on in Procurement Settings, a submitted requisition goes to the right approver in the Approvals inbox, with the usual reminders and escalation. The approver sees a warning when it is over the cost centre's budget. The requisition can raise its purchase order already approved, or keep the two-stage way.
- **Timesheets through the same engine, and fortnightly.** A timesheet can cover the pay group's whole period: one sheet for the fortnight, one submission, one approval, both weeks filled from the standard week, and overtime worked out week by week. Payroll can verify each sheet after the manager, accept it or return it to the employee, and a returned sheet goes round again on the same approval.
- **Paper timesheets.** Print a timesheet for one person or a whole crew, blank or filled in, with a QR code, start, finish, break, job, work type, plant hours or kilometres and signature boxes. Scan signed sheets back in: each page finds its own employee and period, is read into draft rows with anything doubtful highlighted, checked beside the image and filed on the timesheet with a supervisor-signed tick. The columns and wording are settings, not code.
- **Plant charging basis by date.** A plant item can change from hours to kilometres, or back, from a date, and costing uses the basis in force on the day.
- **The purchase order as a document.** Print it in portrait or landscape with the requisitioner, the authorised officer and their delegation, the council's terms and a "Received in good order and condition" block filled from the receipt. Email it to the supplier's new Orders email automatically, by hand or once the requisitioner releases it. Every send is logged, the PDF is filed on the order, and failed sends wait on a worklist.
- **Receipts and invoices.** A receipt can be for a service delivered, signed for by name. A bill waiting on a receipt prompts the requisitioner, and a bill can be held until the receipt is signed. One invoice can now carry order lines and lines not on any order, each coded to an account and cost centre. Each order shows what is still to be received and invoiced, line by line.
- **The invoice capture queue.** Drop several supplier invoices at once, or have them arrive in the accounts payable mailbox. Each is read down to its lines, matched to the supplier's open order lines with the best suggestion first, and shows who is working on it.
- **Number formats.** Assessment and property numbers can have a prefix, a fixed length and a check digit.
- **Data.** Payroll, Creditors and Rates workbooks with a Read me tab, a tab for each dataset and a field guide. The migration wizard now reads .xlsx files as well as CSV, and two new datasets load each person's standard week and each position's purchase delegation.
- **Ask iConcierge.** Paste a resident's email and ask for a customer: it opens Create Customer with the name, email, phone and address filled in for you to check. It also walks you through creating a rates assessment.
- **Capital job costs to work in progress.** Labour, plant, stores and invoices posted to a capital job move to its work in progress asset, by hand or each day, ready to capitalise.
- **Maps and backups.** The page security settings now travel with each release, so Google Maps and the map tiles load, and the map says exactly why if the server still blocks them. Backups now explain a database version mismatch and where their connection comes from.

## Earlier update (Signatures, form insights, mail-out approval and sign-in providers: build crm-2026-11-45)

- **Sign documents electronically.** A letter template on a service request, complaint or venue booking can now be sent for signature, beside email and PDF. A hall hire agreement template is ready for venue bookings. The hirer signs in the resident app, the officer countersigns in My Workspace, Documents to Sign, and anyone without an account signs from their own emailed link. A signature is drawn with a finger, mouse or pen, or typed, and the signer ticks to agree.
- **A record that shows any change.** Each signature is recorded with who, when, from where and on what device, and hashed into a chain over the document. The signed copy, with a signature page and a certificate, is filed on the record it came from and reaches the records system with it. Check it has not changed works every hash out again.
- **DocuSign or Adobe only if you want them.** Signatures are captured in iConciergeCRM by default. A council that uses DocuSign or Adobe Acrobat Sign can choose it in Signing Settings, and the signed copy comes back and is filed the same way.
- **Signatures on council forms.** The Form Builder has a Signature field, and the signature is kept beside the submission.
- **Save a form for later.** Residents in the app and officers on the staff screens can save a council form part way and carry on later. A signature is given when the form is sent, never kept in a draft.
- **See how a form is used.** Forms, Insights shows views, starts, saves, sends, the completion rate, the average time, where people give up by page and by field, and each version against the others, with nothing anybody typed.
- **Stages and service levels for forms.** Each form has its own stages and a service level in days. A submission moves on with a note and closes with an outcome, and Insights shows time at each stage and how many met the service level.
- **Mail-outs approved before they go.** With approval switched on, a mail-out is submitted, approved or returned with a comment, then sent or scheduled. The two-person rule stops anybody approving their own. Tests go to a seed list first.
- **A newsletter designer.** Build a newsletter from headings, text, pictures, buttons, news items and coming events, preview it, and send it.
- **Deliverability.** Every mail-out has the person's own unsubscribe and preference links and one-click unsubscribe headers. Bounces, complaints and unsubscribes are read from Amazon SES, SendGrid or Mailgun, or the council's Microsoft 365 bounce mailbox, and the address is not mailed again until released. A domain check reads the council's SPF, DKIM and DMARC records and says what to fix.
- **Results, when you choose to track.** Open and click tracking is off until the council switches it on, and the email then says so. Results show delivered, opened, clicked, bounced and unsubscribed for each list, with a click map, list growth and the best times to send.
- **More than one sign-in provider.** Contractors, shared services or a second tenant can each have their own OpenID Connect or SAML provider and button, with their own group to role mappings. Staff type their email address and are taken to the right provider by their domain, or the one they used last.

## Earlier update (Surveys and sub-brands: build crm-2026-11-44)

- **A survey builder.** Community Engagement, Surveys builds a survey of any length, separate from the short survey after a request and from a consultation's survey: pages and sections, a question library, and ten question types (rating scale, Net Promoter Score, single and multiple choice, matrix, ranking, free text, date, file upload and location pin). A question can show only when earlier answers say so, a page can skip ahead, and an earlier answer can be put into later wording. One question per page or all on one page, a progress bar, the brand's colours, and a preview on a phone and a desktop.
- **In the resident's language.** Each survey, page and question can be translated into the languages the council offers, and the resident chooses.
- **Built for everyone.** The public survey page and the app meet WCAG 2.2 AA on every question type: real radio buttons at least 44 pixels square, a matrix as a table with headings, a ranking moved with buttons and announced, a location from the device or typed, errors listed at the top and on each question.
- **Many ways to send one survey.** A public link and embed code, a QR code to download as PNG or SVG, the portal and the app, email and SMS invitations each with the person's own link, and triggers after a finalised request, a completed booking, an issued permit or a submitted form, sampled and capped so nobody is asked too often. Reminders go to people who have not answered. Each survey is anonymous or kept with the person.
- **Results.** Response and completion rates, Net Promoter Score and ratings over time, every question summarised, filtered by service, request type, team, suburb, ward, channel, period and an answer. Free text is scored positive, neutral or negative with themes, by the council's AI provider when it is allowed (Australian data only, in the AI use register) and otherwise by an on-platform word list, and each score says which. Export to Excel and CSV, Power BI views, and a signed-in response opens the request or booking it was about.
- **Sub-brands.** A council's other brands, such as a gallery or an aquatic centre, each with its own logo, colours, email header and footer, sender and templates. Lists, mail-outs, newsletters and surveys belong to a brand, and an officer can be limited to one brand, seeing only its lists, mail-outs and surveys. A live email mail-out is now sent, one email per recipient, in the brand's livery.

## Earlier update (Bookings: build crm-2026-11-43)

- **Pool vehicle drivers and keys.** Plant and Fleet keeps a register of who may drive: the licence (sighted by the fleet officer, or read from the council's own Driver Licences register), its classes and expiry, and the fleet induction. When the council switches the check on, a booking by somebody who is not a current, inducted driver of the right class is refused with the reason. With maintenance blocks switched on, a vehicle in the workshop, or with a service overdue or due before the booking ends, cannot be booked.
- **Key cabinets.** A connection to an electronic key cabinet service authorises the driver's PIN or card for the vehicle's key for the booking, reads key out and key in back onto the booking, and flags a late return. It is off until configured; until then the fleet officer records key issued and key returned by hand.
- **Outlook for pool vehicles.** Bookings go into the booker's Outlook calendar, and into the vehicle's resource mailbox where it has one.
- **Sportsground seasonal allocation.** Venue Hire runs each season: clubs apply in the app with their teams, needs, preferred grounds and times, and their insurance and child safety documents; the officer places teams on a fixture grid of grounds, days and times, with clashes flagged (too many teams on a ground, past the lights or dusk, an existing booking); allocations are issued as seasonal venue bookings and invoices. Wet weather closes grounds and tells every affected club by app, email and SMS in one action. Ground inspections and their condition are recorded, linked to Field Inspections.
- **Internal rooms.** The council's own meeting rooms, never shown to residents, with layouts and equipment, booked from My Workspace, Book a Room. Each room syncs both ways with its Outlook room mailbox, with no double booking. A panel page for any tablet outside the room shows "Available until 2:00 pm" and offers check-in; a booking nobody checks in to is released after the room's set minutes. Occupancy reports booked against checked in.
- **Libraries.** A connection to the library management system by SIP2 or REST checks a member number at booking; a current member gets the member rate, anyone else is offered the guest rate. Laptops, kits and other equipment are lent with holds and waitlists, in the app and at the desk. Only the last four characters of a member number are kept.

## Earlier update (Community grants: build crm-2026-11-42)

- **Community grants.** Community Engagement now runs the grants the council gives: programs and rounds with opening and closing dates that apply themselves, a total budget and a budget for each category, the smallest and largest request, eligibility rules (kind of organisation, ABN, incorporation, being in the council's area, no overdue acquittal), the documents every application needs, weighted criteria, the application form from Form Builder, and rounds open to anyone, by invitation or internal.
- **Applying in the app.** A community group applies as an organisation with several members, invited by the email they sign in with. Before starting, the app says every reason an organisation cannot apply. Drafts save as they go, so any member carries on from any device; documents, a receipt reference and withdrawal before the round closes are all in the app.
- **Assessment.** Eligibility is confirmed first, then applications go to the panel's assessors with a due date and daily reminders. An assessor declares any conflict of interest before reading, and a conflicted assessor cannot open or score the application. Weighted scores with comments, every score and change kept, and a moderation view for the chair with the spread flagged and moderated scores recorded with a reason.
- **The decision.** Ranking, recommendations in full, in part or not at all against the budget and each category, then approval by the delegate or by council resolution linked to the meeting. Applicants are told the outcome and never see the scores.
- **Funding.** Awards against the budget (committed and available), a funding agreement from the council's template with conditions and milestones, accepted in the app, each payment through Accounts Payable to the group as a supplier, progress reports and the acquittal in the app with officer review, unspent money invoiced back through Accounts Receivable, a budget that reconciles with the Grants register and the bills, and a journal for the finance system. Every grant given is also in Financials, Grants, as a grant provided.
- **Grant Assessments in My Workspace.** Assessors work from My Workspace and need no Community Engagement permission.
- **Bringing in history.** The migration wizard loads grant programs, rounds and applications (in progress and history).

## Earlier update (IT Service Management: build crm-2026-11-41)

- **IT Service Management.** A new module for the council's own IT team: incidents, service requests, problems, changes and releases, each with the statuses and moves the council sets, a priority matrix, routing rules and triggers, service levels on the council's business hours with the clock paused while waiting, missed targets escalated to the team leader, major incidents that resolve their linked incidents, the CAB and a change calendar that flags overlapping windows, and an IT dashboard whose every figure opens its list.
- **IT Help in My Workspace.** Every member of staff can report a problem to IT (with knowledge articles suggested as they type), order from the IT catalogue (each item's own questions, approvals by the line manager, a role, a named person, the asset owner or the licence owner, honouring acting cover), follow their own records, reply and cancel. Approvals are decided from the same tab.
- **IT assets.** A register of laptops, servers, applications, licences, services, network and cloud items, with their life cycle, owners, the purchase order, invoice, supplier, contract and fixed asset they came from, relationships with a dependency map and the impact of a failure, licence counts and warranty alerts. Devices import from a Configuration Manager (SCCM) or Intune export, or a CSV, matched on serial number.
- **Software installation.** An approved software request can add the device to the software's deployment in Configuration Manager or Intune and follow it until installed. It is off until an administrator switches it on; until then IT gets a task to install it by hand.
- **My Export Requests.** An officer who asked for an export can collect it from My Workspace, without needing the Reporting permissions.
- **Small Confirm and Approve buttons.** Twelve small primary buttons (for example Confirm on the Council Services fee and price tables) drew as empty white boxes. They now show in the council's colour.

## Earlier update (Changes for Claude version 10: build crm-2026-11-40)

- **Google Maps and the map.** The website no longer hides which site it is from the map services. OpenStreetMap refused every map tile from a page that gave no address ("Access blocked"), and a Google key restricted to the council's website refused it too. Pages now send their site address (never the page or anything typed). The page policy also carries Google's own list for the Maps JavaScript API, and if Google Maps still cannot load, the message says whether the page's policy or the computer's network stopped it, and what to do.
- **Clickatell.** A new SMS provider on Administration, Integrations, SMS, through Clickatell's One API. A text Clickatell does not accept is reported as not sent.
- **Backups.** Back up now no longer needs DATABASE_URL: it uses the database connection the server already uses for the council, which on a server running the containers is TENANT_REGISTRY. The API image now includes pg_dump, the compose file mounts a backup folder, and the screen says where each backup is written.

## Earlier update (Changes for Claude version 9: build crm-2026-11-39)

- **Claude AI.** The AI intake no longer sends a temperature setting, which newer Claude models refuse. For Anthropic, Model and Photo model are now lists of the Claude models the key can use, and default to the fastest and least expensive, Claude Haiku. A setting that named a retired model was moved to it.
- **Integrations screen.** The group headings stand out, and each connection is numbered, as on Set Up Your Council.
- **Bing Mail.** A new connection on Administration, Integrations, with all five of Bing's APIs: EasyPost Direct Upload (send a PDF to Bing to print and post), EasyPost Address Check, Returned Mail Listing and Failover Listing (brought in, kept, and matched to rates notices by notice number), and JSON Mailing Queries (letter status and recent uploads).
- **EftSure and Credit Sense.** Two new connections that verify bank accounts: EftSure a supplier's, Credit Sense a resident's direct debit account or a supplier's. A supplier's record and a customer's direct debits show Bank details verification, with the checks made and a way to record an officer's own confirmation. A change to the BSB, account number or account name makes the details unverified again. The payment run shows which suppliers are verified, and can leave unverified ones out.
- **Language flags.** A flag beside each language in the language picker and on the Languages screen, where it can be changed.
- **Set Up Your Council.** Every template now carries every fillable column of its table, and the service request types template carries the fields of the Create Request Type form. Each step says how its file links to other records (owners to parcels and properties, requests to customers, request types to the structure), and the administration manual explains the joins and the order to load.
- **Backups.** Administration, Backups shows the backups taken and has Back up now: the production database in production, the test or training database in test or training.
- **Appointments.** Confirming an appointment emails the customer a calendar invite (.ics) with a reminder the day before. The calendar gains an Agenda: upcoming, past, both, or one month.
- **Service request types.** The Guidance and Customer fields are formatted text, with bold, lists and links, sanitised on save; residents are sent the plain text. Division, Department, Section and Team now come from a structure chosen on SLA & Routing (the Operational Structure or another), kept in step with it.
- **Login.** The logo sits on a white plate, larger and centred, with the council name centred under it.
- **Forms.** Forms that opened at the right now open in the main part of the screen. Viewing property offers Guided steps or List.
- **Title Types.** Predefined filters for each state and territory.
- **Venue form.** Opens and Closes are gone: a day's business hours and after hours are the hours it can be booked, and fees are worked out on them. Business from and to are now Business hours from and to, with Copy Monday to all days and Copy Saturday to Sunday, and a new Available on public holidays. The Pricing tab is gone (prices come from the Fees module for the financial year); its other settings are on Bookings and payment. Event types and the photo moved to Events and Facilities, and latitude and longitude sit under the address.
- **Venue booking form.** Guided steps or List. The hirer comes first, then the number of attendees (now required, and checked against capacity) and the event type, which narrow the venues offered, searchable by capacity, facility and event type. A repeat can end after a number of times or on a date, and its dates can be added or removed with the price worked out on the final dates. Closure days, public holidays (where not allowed) and times outside business to after hours cannot be booked, a clash offers other free times, and the concession and price adjustment sit with the price at the end. The resident app requires the number of attendees too.
- **Browse Venues.** Availability beside Book now shows a month of the days a venue can be booked and each day's free times. The price reads From $X/hr, from the Fees module.
- **Bookings Calendar.** Month and Agenda views beside Day and Week.
- **Google Maps.** The map script was blocked by the page's security policy; Google Maps' addresses are now allowed, so a working key shows the map.

## Earlier update (Changes for Claude version 8: build crm-2026-11-38)

- **Land parcels and their owners.** Ownership is now recorded against land parcels. Properties, Search Land Parcels lists every parcel with its title, zoning, area, owners and the property it is part of. New Land Parcel records a parcel with its title and any number of owners. Tick one or more parcels and press Create a property: the New Property form opens with them, and each parcel's owners come with it. An owner added to a property of one parcel is recorded as that parcel's owner.
- **Owners Name.** The Properties register's owners column is now called Owners Name. For a property of several parcels it is every parcel's owners, each name once; for a property of one parcel, that parcel's owners.
- **Exports carry every field.** The property export now carries every field: the import columns first, so the file still loads back, then fields hidden from the form, the owners' names, every parcel, the total land area, each parcel's zoning, the LPI Lot IDs, the primary owner, the kerbside collection zone and service, the map position, the status and the date created. A field added later is in the next export without anyone adding it. Every other module's export works the same way, and on every register Excel and CSV carry all its columns, including the ones put away with Columns.
- **Search screens all work the same way.** The menu entry for every search screen now starts with Search (Search Bookings, Search Employees, Search Penalty Notices and so on). Every search screen has its create button first, on the left, then any other buttons, with Export (Excel, Word, PDF, CSV) and Columns on the right, as on Search Bookings. Search Properties, Search Customers, Search Streets, Search Suburbs, Assessments, Positions, Recruitment and Payment Transactions were brought into line, and Search Employees and Search Certificates gained New Employee and Issue a Certificate.
- **Predefined filters.** Search screens now have predefined filters above the register, each with its count, as on Search Bookings. A register with a Status column gets one for each status; Search Land Parcels and Search Properties have their own.
- **One place for new forms.** Every form that makes a new record now opens in the main part of the screen, beside the menu, where Create Customer opens, with a back arrow. Editing a record still opens beside the register. The modules that drew their own boxes (New position among them) now use the same form position.
- **Guided or Single form.** Every long form now offers the Guided layout Create Customer has, one section at a time with Back and Next, and Single form for everything on one page. Next stops at an empty required field and names it. Short forms stay a single form.

## Earlier update (Changes for Claude version 7: build crm-2026-11-37)

- **Zoning on each parcel.** Every parcel of a property has its own zoning, set when the parcel is added or edited on Parcels and Titles. The property shows its largest parcel's zoning, and each parcel's zoning where they differ. A property of one parcel works as before: changing its zoning changes the parcel's. Bulk update sets the zoning of every parcel of the properties chosen, and a new lot from a subdivision keeps the zoning of the land it came from.
- **Attributes on a parcel.** A property attribute can be added to the whole property or to one of its parcels (Applies to). The Attributes tab says which, and the Parcels and Titles tab counts each parcel's attributes.
- **Ownership per parcel.** An owner can own the whole property or one parcel (Owns). The property's owners are every parcel's owners, each name once, so a person who owns all the parcels appears once. A parcel can be transferred on its own: its owners end, and an owner of the whole property keeps the other parcels. Rates stay levied on the property, from the one valuation of all its parcels.
- **Norfolk Island titles.** Where the council keeps the land titles register, a Lot, Section, Portion and Sheet parcel can be linked to its registered title, and the title's registered proprietors are that parcel's owners, kept up to date as dealings are registered.
- **Strata on strata.** A strata scheme registered within a lot of another scheme (Subdivide, Part-strata) now shows on each parcel: its scheme, and the scheme it sits within.
- **Set Up Your Council templates.** The Properties template now has every column a property needs: the address in parts (unit, house number to, suffix, street type, postcode), any title type's fields and the land area, and every field on the property form. Two new files: Parcels and Titles (any number of parcels per property, each with its zoning, area and entitlement) and Property Attributes (on the property or one parcel). The Ownership file has a Parcel column.
- **Reading a photo.** The AI now reads the small copy the app makes of each photo (a fraction of the size, so it is uploaded and read quickly), sends the image as the type it really is, and allows 45 seconds for a photo instead of 12. Test the AI now also reads a full-size photo and says how long it took, and the AI settings show what happened to the last photo a person sent, with the reason if it was not read.

## Earlier update (Changes for Claude version 6: build crm-2026-11-36)

- **Collection zones in Setup and Maintenance.** Waste Bookings, Setup and Maintenance, Collection Zones is where the council defines its collection zones (the rounds): the day each runs and where its fortnightly cycle starts. It is the same set up as Kerbside Collections, opened at its zones.
- **Collection zone on the property form.** The property's Waste and Parking section now chooses the collection zone and the service from the council's own list, and shows each bin as a council's bin day table does: the bin, its next collection, its day and how often (weekly, fortnightly, every four weeks). Each bin can have its own day and frequency on the service. The old free-text Collection Zone and Bin Collection Day boxes, which had nothing behind them, are gone from the form; what they held is kept.
- **Scheduled kerbside clean-up dates.** Two, three or four clean-up dates a year are kept for each property on the Waste and Parking section, or set for many properties at once. Annual Parameters sets how many a year (four unless changed, up to twelve). Residents see their property's dates in the app.
- **Bulk update of property data.** Bulk update on the property list chooses the properties by the rows ticked, an area drawn on the map, a whole suburb, or a street (whole, from one house number to another, odd, even or both sides), counts them, and sets the planning classification, planning attributes, the collection zone and service (and so each bin's collection day), scheduled clean-up dates, the resident parking area and the ward. Select by area offers it for the properties it finds. It replaces Apply attributes and the street and suburb assignment on Kerbside Collections, so there is one way to change many properties.
- **One list of resident parking areas.** The property's Resident Parking Area now offers the Parking module's own areas, kept in step as areas are added or switched off, and an area set on a property is the one used when a resident applies for a permit.

## Earlier update (Changes for Claude version 5: build crm-2026-11-35b)

- **Title types the council defines.** Properties, Title Types lists every title format, and a council adds its own with the parts it needs and a template that reads them out. Parts in square brackets drop out when they are empty. Norfolk Island's Lot, Section, Portion and Sheet title is included, reading for example "Lot: 144 Sec: 22 Por: 37o9 Sh: 61", along with company titles and the historic identifiers of every state (Auto Consol, Folio Identifier, Volume and Folio in NSW, and the plan and title identifiers of the other states and territories, ready to switch on). The property forms ask for the parts of whichever title type is chosen and show the readable title as it is typed; the property shows the readable title put together from every part.
- **Property export and import with the street type.** The property export now carries the unit, house numbers, street name, street type (Rd, St, Ave), suburb and postcode, and the title parts. On import the street is matched to the register by its name, type and suburb, so an exported file goes back in and links to the right street. A street that is not in the register is listed, and the address is kept as written.
- **Organisation levels named by the council.** Eight levels, from the top, each named by the council in Edit structure, Level names. The third level is now called Department.
- **A wider structure editor.** Edit organisation structure opens wide, with clear indentation for every level, Expand all and Collapse all or one unit at a time, the add and edit form opening under the unit it was asked for, drag and drop to move a unit under another, and each unit's history. It works for any structure, not only the operational one.
- **Every level on the Org Structure screen.** Below each top unit every department, section, team and unit is shown, with its manager, its positions, and how many are filled and vacant, opening to the positions themselves.
- **Restructures with history.** A restructure is planned ahead as a list of changes (add, rename, move or retire a unit, change its level, move a position), previewed, scheduled, and applied on its date in one step. The structure as it was stays in the history, and the Org Structure screen can show the structure as at any date.
- **Structures explained and linked to workflow.** The Structures screen says what a structure is for and how to use one, and each structure has Edit units. A Service Requests team can take its members from a unit of any structure (and the units below it): the people filling the unit's positions for the operational structure, or the people placed in it for any other. Members stay up to date as people move, alongside anyone added by hand.

## Earlier update (CRM compliance pack, parts 6 and 7: build crm-2026-11-34)

- **Field service connector.** Requests can be sent to the council's field service or works system as work orders, with the type, location, description, priority, due date and photos, by hand from the request's Related tab or automatically for the request types the council maps. Status, notes, completion details and photos come back, signed, and are written to the request, its history and its communications. Request types, statuses, priorities and field names are mapped on screen; work orders travel by REST, through the council's integration platform, or as a file. It is one more outside connection, so failures are retried, listed with their reasons, sent again by hand, and shown on System Health.
- **SFTP push.** Scheduled reports and integration files can be pushed to an SFTP server, signed in with a key kept in the key vault, with the server's host key checked every time, a target folder and a file naming pattern. Every delivery is logged with its result; failures are retried, administrators are told, and System Health shows them.
- **SIEM forwarding.** Sign-in (now including failed sign-ins), access, permission change, administrator and security events are forwarded every fifteen seconds to the council's SIEM, by syslog over TLS in CEF or to Microsoft Sentinel through the Logs Ingestion API. The council chooses the event types; delivery status shows on the screen and on System Health.
- **Unsaved changes prompt.** On every staff and resident form, closing the tab, refreshing or leaving the page with something typed and not saved shows the browser's own Leave site prompt. Nothing is asked once the form is saved or cancelled.
- **Malware scanning.** When switched on, every upload from staff, residents, email in and integrations is checked by a ClamAV scanner before it is kept or shown. A harmful file is refused in plain words, logged and alerted; while the scanner cannot be reached uploads are held rather than accepted unchecked, and System Health shows it.
- **Security classification.** A council sets a label and colour, such as OFFICIAL: Sensitive, in Administration, Security Settings, with a different label for any module if it chooses. It shows as a band on every staff screen and dashboard that cannot be closed, and is printed in the header and footer of every PDF, Word and Excel export, printed report and scheduled report.
- **Approval for bulk exports.** Above a row limit the council sets, and for any whole-register export, an export waits for someone with the new Approve exports permission. Requests, approvals and downloads are logged; an approved scheduled report runs on its own.

## Earlier update (CRM compliance pack, parts 3 to 5: build crm-2026-11-33)

- **Linked requests.** A request's new Related tab links it to another request, found by reference, address or customer, as related, a duplicate of, or caused by it. The link shows on both requests with the other's status, is removed with a reason, and both are recorded in the history of both requests.
- **Parent and child requests.** An officer makes a request the parent of other reports of the same problem. The parent shows its children and each child its parent, the Group Requests list shows these as well as those triage made, and finalising the parent can finalise its open children with the same closing comment, each customer told under their own reference.
- **Knowledge article approval.** When a council switches it on, articles go from draft to submitted, approved and published. Approving is a new permission of its own, separate from editing; authors cannot approve their own unless the council allows it; send backs carry comments; and the approval history shows on the article. Off, nothing changes.
- **@mentions.** Typing @ in an internal note offers colleagues who can see service requests; a tagged officer is told in their notifications and by push, with a link to the request. Mentions never appear to customers.
- **Stop automated messages for one request.** A switch, with a reason, stops the acknowledgement, status changes, information requests, closure and survey for that request. Messages an officer writes still go. The request says so clearly, and the switch is in the history.
- **Breach reasons.** A request that missed its response or resolution target asks for a reason from the council's list when it is finalised, required or optional as the council chooses. The service level report shows the reasons by request type, team or officer.
- **Social media.** Messages to the council's Facebook page, or from any other platform posting to the new signed channel address, become requests or communications on the request their conversation is already on, matched to the customer where possible. Staff reply from the request and the reply goes back to the same conversation. The channel is recorded as Social media.
- **Word export.** Every list's Export menu, the rates reports and scheduled reports offer Word, with the council's name, the filters applied and the date.
- **Configuration promotion.** Administration, Configuration Promotion exports request types, forms, workflows, service levels, calendars, escalation, routing, templates, surveys, knowledge categories and roles from one environment and imports them into another, showing what will be added and changed first. It is all or nothing, matched by code, recorded with who exported and imported it, and can be reversed.
- **Map picker in the resident app.** Beside Use my location, a resident can pick the spot on a map. The pin is matched to the nearest property in the council's register for them to confirm, or kept as a point, and the request stores both.
- **Also fixed.** A workflow made outside the builder (a data load, the sample data) now has versions like any other.

## Earlier update (CRM compliance pack, parts 1 and 2: build crm-2026-11-32)

- **Automatic branching.** Each allowed move in a workflow can carry conditions on the request's type, category, priority, hazard and claim flags, channel, suburb, zone or ward, and the request type's own questions. When a stage is finished, the first move whose conditions are met is taken, then the default, and otherwise the officer chooses. The history says which rule moved the request and why. A rule never finalises a request by itself, because finalising needs a closing comment.
- **Allowed moves are enforced.** On a workflow set to "Only allow the moves ticked above", a request can only move along the ticked moves, whether from the status dropdown, the Kanban board or anywhere else. Staff with the new Override the workflow permission can move it elsewhere with a reason, which is recorded. New workflows enforce their moves; workflows from before this build do not until an administrator ticks the box.
- **Reopening needs a permission.** Reopening a finalised request needs the new Reopen finalised requests permission and a reason, which can be shared with the customer. The count is kept on the request and shown on the dashboard and in the service standards report.
- **Parallel stages.** A stage can split into branches that run at the same time, each with its own team, officer, service level and checklist. It moves on when all branches (or any one) are complete. The customer still sees one status.
- **Workflow versions.** Once requests have run on a workflow, saving it makes a draft that takes effect only when published. Running requests stay on their version unless an administrator moves them. Versions can be compared side by side.
- **Task dependencies.** A checklist action can wait for others, and the screen says what it is waiting for. A work order raised from a request can wait for an action, and its visit cannot start until that action is done.
- **Round robin and fewest open requests.** Each team chooses how new requests are given out, skipping anyone on approved leave, away with a colleague acting for them (the Acting details officers already keep in My Workspace, so there is one place to say you are away) or unable to work requests. Every automatic assignment is recorded with the method used.
- **Reject an assignment.** An officer can reject a request assigned to them, choosing a reason from the council's list. It returns to the team queue or the team leader, the leader is told in the app and by email, and rejections are reported by officer and reason.
- **Location routing.** Zones and wards load from a GeoJSON file or from a layer already set up under GIS Layers, so the council's ArcGIS connection and its token stay in one place. Each request type can send requests in each zone to a different team, falling back to its own team, and the reason shows on the request and in the triage queue.
- **Staff notifications.** Officers have an inbox on the dashboard for notices such as a rejected assignment.

## Earlier update (street, level and unit types the council defines: build crm-2026-11-31)

- **Address Types, under Streets.** Each council now keeps its own lists of street types, level types and unit types, on one screen with a tab for each. The list shows each type's code, name, abbreviation, the other spellings residents type, and how many streets and properties use it, so staff see what is there before adding one.
- **Add and edit, administrators only.** An administrator adds a type with a unique code, and edits its name, abbreviation and other spellings. The code cannot change once it exists, because imports find a type by its code. Every change is logged against the officer who made it. Other staff can see the lists but not change them.
- **Deactivate, never delete.** A type in use is deactivated: it stops being offered on forms, and every street and property that has it keeps it.
- **The defaults.** Every council starts with the six street types it had plus Drive, Circuit, Boulevard, Court, Close, Parade, Highway, Terrace, Way, Track, Walk, Esplanade, Grove, Rise, Row, Square, Loop, Pocket, Promenade, Parkway, Gardens, Heights, View and Ridge, and the common level and unit types. A council adds its own on the screen, with no new release needed.
- **Address matching reads the list.** Matching a typed address to a property (which decides whether a resident links to their property) used to spell out a fixed set of abbreviations. It now reads the abbreviation, code and other spellings of every street type on the council's list, so a type the council adds (such as Glen, Gln) is matched as soon as it is saved. Every abbreviation matched before still matches. The resident request matcher and street imports read the list too.

## Earlier update (Pay my rates from a property: build crm-2026-11-30)

- **Pay my rates on a property with nothing owing.** Pressing Pay my rates on a property that is paid up (2 Worth St, say) opened Pay my rates showing a different property's balance (40 John St) above a form charging $0.00. The property pressed was chosen, but the screen listed only the properties with rates owing. Now the property pressed is shown first, said to be paid up with nothing to pay, with no card form and no Pay $0.00 button. Any other property with rates owing is shown beneath it with Pay this account instead. A property with no rates account linked to the resident says so.

## Earlier update (Utilities, Registry & Enterprises rechecked: build crm-2026-11-29)

- **Rechecked against the council's website.** Every form on the council's finance, infrastructure, customer service and council forms pages was read again on 20 November. The service pack now covers the electricity forms (supply, change of owner or occupier and moving out, relocating or disconnecting solar panels, a contractor's certificate that work is ready to test, the electrical contractor licence, a prohibited article, the seniors rebate), the telecom forms (a new service, and moving, changing or ending one), financial hardship help with a council account, authority to share account information, association lodgements, lottery and fundraising approval, stock brands and marks, conservator controlled activity permits, court transcript orders, appointment to a board, the cheques duty return, the four fuel levy forms, sale of rock and the hire of council plant. Every other form is named with the module that already handles it (Rates, Certificates, Permits & Approvals, Companion Animals, Food and Health Inspections, Building and Planning, Venues & Fields, Appointments). Each new service arrives unconfirmed with no fee, for the council to set and confirm.
- **One-off applications.** Most of these forms are a single application or notice, not a licence, account, booking or membership. They are a new kind, "One-off application or notice": an officer approves or declines it, it then shows as "Approved, being actioned", and the officer marks it Done. Any fee is raised when it is approved.
- **How to apply, for staff.** Utility Accounts, Registry & Licensing and Council Enterprises each open with "Apply or lodge": a card for every service, saying what it is, what it costs and whether it is ready, with a Lodge for a customer button that opens the form on that service. The registers with a screen of their own (driver licences, vehicles, business names, land titles, the bonded store, cargo and more) are cards that open them. A record now shows each answer against its question, and columns that do not apply (Booked for, Until) are hidden.
- **A shorter menu.** The module's menu shows its six everyday screens. The registers and the enterprises' own screens are in two folders, Registers and Enterprise Operations.
- **How to apply, for residents.** Utilities & Registry in the app opens with Apply for a service, then Your services, then the registers, each saying what can be done there ("Register a vehicle, renew or transfer a registration"). The list of services is grouped under plain headings, each card ends in Apply, and the form says what happens once it is sent.
- **Service Packs** lists the services by menu group and says when every one is loaded.

## Earlier update (reading photos, fixed and explained: build crm-2026-11-28)

- **Why the AI did not read a photo.** The photo reader said "AI is not set up" for every reason it could not use the AI. It now finds the actual reason: AI switched off, the provider set to Built-in, no API key that this server can read (a key is sealed to the server it was entered on, so a key entered on another copy has to be entered again), the Australian-hosted-only setting, or AI paused after repeated failures. Staff see the reason; residents are simply asked to choose the type.
- **Test the AI.** AI Intake Settings has a Test the AI button. It checks the saved settings, sends the model one sentence, and sends it one tiny image, and says in words whether each worked and, if not, what the AI service said.
- **A model that can read photos.** Not every model reads images (claude-3-5-haiku does not). AI Intake Settings has a new "Model for reading photos". Left blank, photos use the main model, or a current model from the same provider when the main one cannot read images.
- **What the photo found, right under the button.** In the resident app, everything read from the photo now appears in one card directly under Report from a photo: the problem, what the photo shows, the urgency and where. When the photo has no location (iPhones remove it from photos chosen in a browser unless Location is turned on under Options when choosing), the card says so and offers Use where I am now.

## Earlier update (report from a photo, and the appointments calendar: build crm-2026-11-27)

- **Report from a photo.** In the resident app, Create a Request has a "Report from a photo" button. The resident chooses a photo of the problem and the form fills itself in: the request type, a description and the urgency are read from the photo by the council's AI (set up under AI Intake Settings), and the address comes from where the photo was taken, matched to the nearest property in the council's register. The photo is added to the report. The resident sees everything and can change any of it before submitting; nothing is sent until they press Submit. Without AI the address is still read from the photo and the resident chooses the type. The photo's location is used only to find the address and is never shown to anyone else, and a photo taken outside Australia is ignored.
- **Staff can do the same.** The AI Service Request screen has "Read a photo", which fills in the description, suggests the type, the urgency and the address, and attaches the photo to the request.
- **The urgency is kept.** The urgency read from a resident's photo is now kept as the request's priority, which officers can change.
- **Appointments calendar.** Appointments Calendar is now a real calendar, with Day, Week and Month views (Week first), each appointment drawn in its time slot and coloured by its status. Press an empty time to book an appointment then. The previous agenda is kept as the List view.

## Earlier update (staff testing, 16 November: build crm-2026-11-26)

- **Maps work again.** The map library now ships inside the app. It used to come from the internet and the staff app's own security settings blocked it, even on computers that were online, so the Venues & Fields map, the waste run plan and My Jobs showed no map. Only the street tiles need the internet now; without it the screens draw a plain plan.
- **Google Maps gets the right stops.** "Open in Google Maps" on a run plan now sends each stop's address, not its map pin, so Google goes to the houses on the run.
- **Venues.** Browse Venues & Fields can show a list instead of cards. The 360 view shows each booking's whole fee, matching the booking. The calendar key explains tentative once. Activity tags are gone from the venue form, because event types do that job. Incomplete Hours or Fees has Set hours and Set fees buttons on each row.
- **Customer 360.** The action buttons keep their words when the pointer is over them.
- **Properties.** Save changes stays at the bottom of the Details tab as you scroll, and says when there are changes not saved yet.
- **Waste bookings.** Booking from a property opens the same form as the Waste module, so it asks the booking type's own questions (such as where the items will be placed). What is being collected is now required. The Collection Slots screen shows the collection days from Annual Parameters, the same days the booking form offers. The iWasteless noticeboard shows the items being given away and never the notes for the crew, and listings already up have been corrected.
- **Service requests.** The dashboard's age bars and "Not started" open just those requests. A draft no longer offers Change status, Finalise, Assign or Reallocate. Moving a card on the Kanban board asks for a comment, which can be shared with the customer. The monthly chart shows its numbers on the bars and in a table. A request's Communications tab shows what the customer was sent, including the acknowledgement, and whether each email or app message went. A Council Asset, Park or Reserve location now finds the venues and fields.
- **Home.** The Open button on each dashboard opens that module's main list (for example All Permits) rather than the same dashboard again.
- **Pay my rates.** Pressing Pay my rates on a property in My Properties now opens on that property's rates account, not on whichever property has rates owing.
- **My Properties.** Certificates & maps, Street numbering and Nature strip help now only appear once the council takes that request in the app (its fee or rule is set and confirmed), or when the resident already has one. Before, they led to a page saying the council does not take them.

## Earlier update (answers to the 18 November questions: build crm-2026-11-25)

- **Utility services with nothing to choose.** A council's utility, registry and enterprise services are added once (from a service pack or by hand), given their fees and confirmed before anything can be lodged. Until then, Utility Accounts, Registry & Licensing and Council Enterprises now say so plainly, list any service waiting to be confirmed, and take an administrator straight to Service Packs or Service Types. Lodge for a customer appears once a service is ready.
- **One Forms heading.** Forms (the council's own forms, filled in and reviewed) and the Form Builder (where they are designed) are now one heading, the way Reporting holds Reports and the Query Builder.
- **Ask iConcierge lodges the permit asked for.** "Create a filming application for customer Gloria Jean" now opens Lodge a permit with the filming permit chosen and Gloria Jean looked up in the customer search, even with the word mistyped. The officer picks the customer, answers the questions and presses Lodge permit. Asking to create a customer still opens Create Customer.
- **Field Work.** The field side of works has its own heading: My Jobs (the field officer's day on a map, with directions), Works Scheduling, Field Records, Recurring Work and Nature Strip Help. Job Costing keeps the costs, budgets and agency claims.

## Earlier update (the rest of a second council's published forms: build crm-2026-11-24)

A second council's forms page was checked form by form. Most were already met; the rest are built here, each in the module that owns it, with no new module and nothing named after a council. docs/lgerp-resident-forms-coverage.md lists every form and where it is handled.

- **Personal information requests.** In My Account, Personal information, a person asks to see what the council holds about them, to have it corrected, whether the council holds information about them, or for their name and address to be withheld from public registers. Staff work them under Privacy & Erasure, Personal Information Requests, and can start an answer from the council's own inventory of the person's records. A withholding hides the address on the determination register.
- **More time for a fire safety statement.** On a building in the app, the owner asks for more time to lodge the annual statement, or for a penalty notice to be stayed while the work is finished. Granted under Pool & Fire Safety, Fire Safety Time Requests, an extension moves the due date and a stay holds the notice's further stages.
- **Final inspections and certificates of compliance.** On an approval that needs inspecting, the holder asks for the final inspection in the app. Staff book it and record the result under Permits & Approvals, Final Inspections; a pass issues a numbered certificate of compliance the holder sees in the app.
- **Rating category.** In My Account, Rating category, an owner applies to change the category their land is rated in. Upheld under Rates, Rating Classification Requests, the assessment changes from the date set.
- **Voluntary rebates.** A seniors health card rebate and a community organisation subsidy are loaded switched off. Once the council sets the amount and offers one in the app, residents apply in My Account, Rate rebates, with the card or the organisation's details; approved under Rates, Rebate Applications, the rebate goes on the assessment.
- **Bins for a property.** In Waste Bookings, My bins, a household asks for an extra bin, a larger or smaller one, or gives an extra bin back. Approved under Waste, Bin Service Requests, the delivery fee is invoiced; delivered, the property's bins are updated and extra bins are listed for the rates levy.
- **Nature strip mowing help.** In My Properties, a household that owns and lives at the property and cannot mow the nature strip asks for help for the financial year. Approved under Job Costing, Nature Strip Help, the property goes on a recurring mowing schedule that raises the work orders for the crews.
- **Six approval types**, loaded switched off with no fee: standing plant (crane or concrete pump), driveway line marking, parklet, shipping container on a road, work outside the permitted hours, and private works in the road reserve. A home-based food business is now a kind of food premises, and a heritage adviser is ready for appointments.
- Every period and charge is set and confirmed by the council before use.

## Earlier update (works scheduling and the field map: build crm-2026-11-23)

- **Job Costing, Works Scheduling.** Schedule the visits that do the work on jobs and work orders: the officer, the crew or both, the day, the start time, how long it takes, the priority and instructions for the crew. A board shows each officer and crew across the week, with the open work that has nothing scheduled listed underneath, and warns when an officer is booked twice at overlapping times. Open a visit to move it, reassign it or cancel it with the reason. Press a day to see its visits on a map.
- **Crews.** Set up the crews the council sends out, with a leader and members, from Works Scheduling. A visit for a crew appears for everyone on it.
- **Job Costing, My Jobs.** A field officer opens My Jobs on their phone and sees their own visits and their crew's for the day on a map and in a list, in time order, with directions. They mark each one On my way, Arrived, Pause, and Complete with a note of what was done, or Could not do it with the reason. Time on site is added up across pauses, and the note goes on the job's field records beside its photographs. Anything unfinished carries over to the next day. Only the officer, their crew or a supervisor moves a visit.
- **Where a visit is.** A visit is placed at its own point when one is set, otherwise at the job's asset, the request it came from or its property. Where the street map cannot be reached (it needs the internet), the visits are drawn on a plain plan of the area so the spread and order of the day can still be seen.

## Earlier update (multilingual staff and resident apps: build crm-2026-11-22)

- **Choose your language.** Staff and residents can see the whole product in English, Arabic, Simplified or Traditional Chinese, Vietnamese, Greek, Italian, Korean, Hindi, Nepali or Spanish: every screen, button, field and message, including what the server says back. Staff choose on the sign-in screen or in the account menu; residents on the sign-in screen or in My Account. The choice is saved against the person and follows them to any device. Arabic is shown right to left.
- **Live translation, kept.** Screens are translated by the AI provider set up in AI Intake Settings (its Australian-data setting applies) the first time somebody opens them in a language, and the translation is kept, so it is never fetched twice. With no provider set up, everything stays in English.
- **Only the product's wording is sent.** The apps carry a catalogue of every phrase in the product, built from the source. The server translates only what is in it, so a name, an address, a description someone typed or a reference number is never sent, translated or stored. A phrase with a value in it is translated with the value left out and put back afterwards.
- **Administration, Languages.** Switch languages on, translate a whole language now so it is complete before it is offered, correct any phrase (a person's correction always wins over the AI), and record when a speaker has reviewed a language.
- **What is never translated.** The council's own name, people's names, addresses, reference numbers and anything somebody typed stay exactly as they are in every language. A heading the apps show in capitals is translated as its phrase and shown in capitals.

## Earlier update (animals and other services: build crm-2026-11-21d)

The last of four builds from the review of a council's published forms. Every form a resident might need is now met by the module that owns it; docs/lgerp-resident-forms-coverage.md lists each one and where it is handled.

- **Animal changes in the app.** On the animal's own screen an owner tells the council about a new address, a new owner or a microchip:
  - A move to another of their own properties is recorded at once; any other address is checked by an officer.
  - A new owner is named by email. If they have the app they accept the transfer there (they see the animal, never the current owner's name or address); otherwise an officer completes it. A change of owner is flagged for lodgement with the state register.
  - A microchip is verified by an officer before it replaces the one on the register.
  - Staff work these under Companion Animals, Changes from the App.
- **Annual permits renewed in the app.** An owner renews the annual permit for a cat not desexed, or a dangerous or restricted dog, within the council's renewal window, then pays it on the same screen.
- **Assisted bin service.** In Waste Bookings, a household that cannot take its bins to the kerb asks for the crew to collect them from the property. Staff approve it for the council's review period, decline it, or end it at review, under Waste, Assisted Bin Services.
- **Mobility parking bay outside a home.** A new approval type, loaded switched off with no fee, asking for the mobility permit details and whether there is off-street parking.
- **Preschool waitlist.** Already met by venue programs: set the intake up as a program with a waitlist, and families join and accept offers in the app.
- The renewal window and the assisted service review period are set and confirmed by the council before use.

## Earlier update (having your say and dealing with the council: build crm-2026-11-21c)

The third of four builds from the review of a council's published forms. Each item sits in the module that already owns its subject: no new menu heading and no new resident app module.

- **Speaking at a meeting.** Once an agenda is published, residents register in Have Your Say, Speak at a meeting, to address the council, a committee, the local planning panel or the local traffic committee on an agenda item or in the public forum. Only public items are offered, and registrations close at the council's cut-off. The clerk confirms or declines each one under Council Meetings, Public Speakers, with a cap on speakers each way, then records who spoke. No resident ever sees who else registered. The planning panel and traffic committee are now meeting types.
- **Claims against the council.** Damage, loss or injury, claimed in My Account, Claims against the council. Staff investigate, refer to the insurer with its reference, and decide with reasons and any amount under People & Payroll, Claims Against Council, beside the Risk Register.
- **Volunteering.** The council switches on the programs taking volunteers (bushcare, library, events, seniors, the brigade, or its own), and residents apply in Have Your Say, Get involved. Accepting an application puts the person on the volunteer register, which is now called Volunteers since it holds more than the brigades. Staff work them under Community Engagement, Volunteer Applications.
- **Plaque nominations.** A person, place or event nominated in Get involved, assessed, approved or declined with reasons, and the installation recorded, under Community Engagement, Plaque Nominations.
- **Impounded goods.** Staff record what was impounded under Orders & Notices, Impounded Goods, and name the owner once known. The owner then sees it in Orders & notices, Impounded property and vehicles, and claims it. The release fee and storage after the first day are invoiced (or waived with a reason), and the item is released once paid. Unclaimed items are disposed of after their holding date. Nobody sees what the council holds for anyone else.
- **Surrendering a vehicle.** The registered owner signs an unwanted vehicle over in the app, and staff book and record the collection under Orders & Notices, Vehicle Surrenders.
- The speaking cut-off, the speakers each way and the impounding fees are set and confirmed by the council before use.
- **Street numbering in the menu.** The Streets screen from 21b is now called Street Address Requests, so it sits with the everyday screens rather than in the Setup and Maintenance folder.

## Earlier update (certificates, information and numbering: build crm-2026-11-21b)

The second of four builds from the review of a council's published forms. Each item sits in the module that already owns it: no new menu heading and no new resident app module.

- **Certificates ordered in the app.** In My Properties, Certificates & maps, a resident orders a s603, s10.7, s735A or s121ZP certificate for a property on their own account, pays the invoice, and downloads the certificate as a PDF once it is issued. A rates certificate (s603) can be set to issue by itself as soon as it is paid; the others wait for an officer. Staff work the orders under Certificates, Certificate Orders, where the council also chooses which certificates are offered in the app. The fee is the one in the fee schedule, and a fee paid on the invoice is not receipted a second time at the counter.
- **Map and aerial photo extracts.** Ordered and paid the same way, prepared by an officer and recorded as sent. The fee is set and confirmed on the Certificate Orders screen.
- **Information access (GIPA).** In My Account, Information access, a resident makes an informal request or a formal access application, and asks for an internal review of a formal decision. Staff work them under Privacy & Erasure, Information Access (GIPA): the due date is counted in working days on the council's public holiday calendar and fixed at lodgement; consultation, extensions with their reason, decisions with reasons, a processing charge worked out from the hours, and a disclosure log that names nobody. An internal review is decided by an officer other than the one who decided the application. The fees, periods and hourly charge are set and confirmed on the same tab before formal applications are offered.
- **Street numbering.** In My Properties, Street numbering, a resident asks for numbers for new dwellings (with the consent number) or a change of number or address. Staff allocate or refuse under Streets, Street Numbering Requests, and the resident is told.
- A resident sees only their own orders, applications and requests, and orders only for a property linked to their own account.

## Earlier update (public land, reviews and bonds: build crm-2026-11-21a)

The first of four builds from the review of a council's published forms (17 November). Every form a resident might need is now met by the module that owns it, not by a forms section: docs/lgerp-resident-forms-coverage.md lists each one and where it is handled.

- **New approval types**, each with its own questions, wording and legislation, applied for in the app and decided on the Permits register like any other: amusement devices, temporary structures, clothing donation bins, temporary ground anchors under a road, construction traffic management plans, construction access to or occupation of a park, verge gardens, formalising an encroachment on council land, greywater systems, dinghy and watercraft storage, horizontal banners, leasing a council roadway, council consent to a covenant or easement, pruning a council tree for sunlight or for a view, special event bins, and other activities. They are loaded switched off with no fee: the council sets the fee and switches each one on under Configure Permit Types.
- **Reviews of determination.** A refused application, or an approval whose conditions the applicant disagrees with, can be reviewed within the council's review period. The applicant asks in the app with their grounds; a different officer decides it (a refusal is upheld or overturned and goes back for assessment; conditions are upheld or varied) and the reasons go to the applicant. The review period and fee are set and confirmed under Permits & Approvals, Reviews of Determination.
- **Bonds and deposits.** In the app (from My invoices) a resident sees the bonds and deposits the council holds for them and claims one back once the works are finished. No bank details are taken in the app: the council confirms where to pay by calling the resident back. Staff handle claims under Financials, Bond Refund Claims: book an inspection, then raise the refund through the Trust Register's own refund flow, or decline with the reasons.

## Earlier update (cargo, airport and radio: build crm-2026-11-20b)

The last of the Norfolk Island services built out in full: ship-to-shore cargo handling, the airport's landing and parking charges, and community radio advertising.

- **Lighterage** (Utilities, Registry & Enterprises). Schedule a ship call, then add each consignment landed or shipped: the consignee, the cargo, its weight in tonnes and its measurement in cubic metres. It is charged by the freight tonne (the greater of the two), with the council's minimum for a consignment and its loading on dangerous goods. Cargo not handled is marked short shipped and not charged. Completing the call charges every consignment handled; cancelling it says why and cancels its bookings.
- **Airport Movements.** Record a landing with the registration, the operator and the maximum take-off weight; record the departure to charge the landing (by the tonne, with the council's minimum) and parking for each day beyond the free days.
- **Radio Advertising.** Take a booking by time slot (breakfast, daytime or drive), spots a day and dates; it is priced on every spot. The station reads the script and approves it, which raises the charge, or declines it with the reason. The spots to read on any day are listed by slot.
- **Enterprise Rates** (Setup and Maintenance) holds the rates and rules for all three, before GST, each confirmed before use.
- **In the resident app,** Utilities & Registry has Cargo, landings and radio: booking cargo to go out on a coming ship call (the app shows the vessel and the day, never anyone else's cargo), the resident's own consignments and charges, landings charged to them as an operator, and booking a radio advertisement priced before it is sent.
- The generic "Ship-to-Shore Cargo Handling", "Aircraft Landing and Parking Charges" and "Community Radio Advertising" services are switched off and taken out of the app (migration 0482); nothing is deleted. Only the electricity and telephone accounts remain in the service pack.

## Earlier update (council enterprise sales: build crm-2026-11-20a)

The bonded liquor store and the treated timber plant, built out in full. Their stock was already held in Stores and Inventory; what was missing was selling it.

- **Enterprise Price Lists** (Setup and Maintenance). Each enterprise names the store in Stores and Inventory its stock is held in, and the price list shows what that store holds. The council sets a price before GST for each item (and whether it is sold only on a trade account) and confirms it; nothing is sold at a price not confirmed.
- **Bonded Liquor Store and Treated Timber Plant.** Make a sale on a trade account or to a customer. The stock is issued out of the store through Stores and Inventory, so stock on hand, its value and the ledger move as any issue moves them, and a sale of more than the store holds is refused. A sale to a customer is invoiced straight away.
- **Trade Accounts.** An account at the bonded store names the business's current liquor licence, and nothing is sold on it while the licence is not current. A credit limit, where set, is not passed. Sales on an account wait for the monthly statement, which charges everything unbilled to the end of the month on one invoice, due on the enterprise's terms. Applications from the app wait for an officer; suspending, closing or refusing needs the register permission and the reason.
- **Orders for Collection.** Timber orders (from the app or the counter) are made up and marked ready to collect, only when the store holds enough; at collection the stock is issued and the order charged at that day's confirmed prices. A cancelled order says why.
- **In the resident app,** Utilities & Registry has Timber and trade accounts: ordering treated timber for collection (the catalogue shows prices with GST and whether an item is in stock, never how many), the resident's own orders (cancelled while still with the council), their trade accounts with what is waiting for the next statement and past statements, and applying for a bonded store account on their own current liquor licence.
- The generic "Bonded Liquor Store Trade Account" and "Treated Timber Order" services are switched off and taken out of the app (migration 0481); nothing is deleted.

## Earlier update (workers compensation: build crm-2026-11-19b)

The fifth Norfolk Island service built out in full. Until now an employer's registration in the workers compensation scheme was a generic licence record with a fee.

- **Workers Comp Employers** (Utilities, Registry & Enterprises). Register an employer, rated by industry. Each policy year (1 July to 30 June) opens on the estimated wages, and the deposit premium (the wages times the industry's rate for that year, but never less than the minimum premium) is invoiced. Once the year ends the actual wages are declared and the premium worked out again: more to pay is invoiced, an overpayment is credited to the employer's account. An employer that stops employing is ceased with the reason.
- **Wage Declarations Due** lists the years that have ended with the wages not declared, and those past the council's number of days to declare.
- **Workers Comp Claims.** A claim is lodged against the employer's policy for the year of the injury, and one lodged later than the council's number of days says why. An officer accepts it, or declines it with the reason the worker is told. Weekly payments (for a period), medical and treatment costs, lump sums and other costs are recorded only on an accepted claim, and the claim is closed with the reason. Deciding and closing need the register permission.
- **Workers Comp Rates** (Setup and Maintenance): the rate for each industry for each policy year, the minimum premium, and the days to declare wages and to lodge a claim, each confirmed before use.
- **In the resident app,** Utilities & Registry has Workers compensation. An employer sees their registration and each policy year, declares the actual wages once the year ends, and sees who has claimed and where each claim stands, never the injury or the payments. A worker sees their own claims, the decision and what has been paid, and lodges a claim by giving the employer's ABN or employer number, so the app never lists employers.
- The generic "Workers Compensation Employer Registration" service is switched off and taken out of the app (migration 0480); nothing is deleted.

## Earlier update (business names and liquor licences: build crm-2026-11-19a)

The fourth Norfolk Island service built out in full. Until now a business name registration and a liquor licence were generic licence records with a fee.

- **Business Names** (Utilities, Registry & Enterprises). Check whether a name is free, register it for 1 or 3 years, renew it (from the current renewal date, so renewing early loses nothing), change its holder, or cancel it with the reason. Names are compared without case, punctuation, "the", "and" or "&", and Pty Ltd, so two businesses cannot hold the same name at once. The holders are kept as history. A name past its renewal date lapses in the nightly run, and is then free for another business.
- **Applications from the app** wait for an officer, who registers the name (the fee is raised then, for the term asked for) or refuses it with the reason the applicant is told. Deciding and cancelling need the register permission.
- **Liquor Licences.** Issue a licence by class (general, on-premises, packaged, club, limited or producer) for the premises, with the licensee and the approved manager (nominee), trading hours and conditions. Change the nominee (the history is kept), add or remove conditions (a removed condition is kept, with why), and suspend, cancel or record a surrender with the reason. Licences expire in the nightly run.
- **Compliance inspections** are recorded as compliant or a breach. A breach says what was found and the date it is to be put right by, shows as overdue after that date, and is marked put right when it is. Whether an unrectified breach stops a renewal is the council's rule.
- **Registry Fees** (Setup and Maintenance) holds the fees for both registers and that rule, each confirmed before use.
- **In the resident app,** Utilities & Registry has My business: the business names and liquor licences the resident holds (with the nominee, conditions and anything to put right and by when), checking a name is free (told yes or no, never who holds it), applying for a name, and renewing a name or a licence.
- The generic "Business Name Registration" and "Liquor Licence" services are switched off and taken out of the app (migration 0479); nothing is deleted.

## Earlier update (driver licences and photo identity cards: build crm-2026-11-18b)

The third Norfolk Island service built out in full. Until now a driver licence and a photo identity card were generic licence records with a fee.

- **Driver Licences** (Utilities, Registry & Enterprises). Record each knowledge test and driving test (for a class) and each eyesight check, passed or failed. A licence is issued for 1, 3 or 5 years with the classes asked for, each only on a passed knowledge test and driving test for that class, and only with a passed eyesight check, all no older than the days the council sets. A person holds one live licence; classes are added on their own tests.
- **Renewing** runs from the current expiry, so renewing early loses nothing, and needs a recent eyesight check. A suspended, cancelled or disqualified licence is not renewed.
- **Demerit points** are recorded with the offence and count for the years the council sets. Reaching the council's threshold brings the licence up for suspension on screen; an officer decides and records the suspension (or a court, medical, unpaid fines or disqualification suspension), with the reason the holder is told. The nightly run lifts a suspension when it ends. Suspending and cancelling need the register permission.
- **The card.** Print the licence card from the licence; each print is a new version, and a reprint is charged as a replacement.
- **Photo Identity Cards** are issued on at least two proof of identity documents sighted and the photograph taken, for five years, and replaced as a new version. Whether a photo card is only for someone without a current driver licence is the council's rule.
- **Licensing Fees** (Setup and Maintenance) holds the fees and the rules, each confirmed before use.
- **In the resident app,** Utilities & Registry has My licence: the resident's own licence (classes, expiry, conditions, demerit points counting, any suspension) and photo card, and renewing the licence in the app when the eyesight check is current.
- The generic "Driver Licence" and "Photo Identity Card" services are switched off and taken out of the app (migration 0478); nothing is deleted.

## Earlier update (the vehicle registry: build crm-2026-11-18a)

The second Norfolk Island service built out in full. Until now a motor vehicle registration was a generic licence record with a fee.

- **Vehicle Registry** (Utilities, Registry & Enterprises). Every vehicle: VIN, type, make and model, its number plate, its registered operator and the operators before, its registrations and its inspections. A VIN is held once, however it is spaced or typed.
- **Inspections.** A roadworthy inspection is recorded as passed or failed (a fail lists what has to be fixed). A registration relies on a passed inspection no older than the number of days the council sets; a failed one never counts.
- **Registering and renewing.** Choose 3, 6 or 12 months. A renewal starts the day after the current registration ends, so renewing early loses nothing; a lapsed one starts today. A vehicle with no plate is given one from the council's stock. The registration fee (and the plate fee) goes on the operator's account.
- **Transfers and cancellations.** A transfer ends the old operator the day before and starts the new one, with the transfer fee; the history is kept. Cancelling records the reason and, where the council's rule says so, refunds the unused full months at the term's monthly rate; plates can be handed back into stock. Lapsed registrations expire and the vehicle shows as unregistered.
- **Registrations Due** lists registrations ending in the next 30 days. **Number Plates** (the plate stock, added as a run such as NI 100 to NI 199) and **Vehicle Fees** (fees by vehicle type and term, transfer and plate fees, and the inspection and refund rules, each confirmed before use) are under Setup and Maintenance.
- **In the resident app,** Utilities & Registry has My vehicles: the vehicles the resident is the registered operator of, when each registration runs to, the last inspection, and renewing in the app when the inspection is current. A new operator does not see the previous operator's name or registrations.
- The generic "Motor Vehicle Registration" service is switched off and taken out of the app (migration 0477); nothing is deleted.

## Earlier update (the land titles register: build crm-2026-11-17a)

The first of the Norfolk Island services built out in full, as Gloria asked on 16 November. Until now a land title dealing was a generic service record with a fee; nothing held the title itself.

- **Land Titles Register** (Utilities, Registry & Enterprises). Every title: its reference, the land, its property, who holds it and in what shares (sole, joint tenants, or tenants in common with shares that must add up to the whole), and the mortgages, leases, caveats, easements and covenants registered against it. Each title shows its full history: a proprietor is never edited away, a registered transfer ends the old holding and starts the new one.
- **Land Dealings.** Transfers, transmissions, mortgages and discharges, leases and surrenders, caveats and withdrawals, easements, covenants and releases are lodged on a title, examined, requisitioned if something must be put right, and registered or rejected with a reason. Dealings on a title register in the order they were lodged. A dealing over a current caveat registers only once the registrar records that the caveator's consent is held or the caveat has lapsed. Registering needs its own permission, because it changes who owns land.
- **Title Searches.** A certificate of the register as it stands at that moment: proprietors, interests, and dealings lodged but not yet registered.
- **Land Title Fees** (Setup and Maintenance). The council's fee for each kind of dealing and for a search. Nothing is lodged until its fee is confirmed, and the fee is raised on the lodger's account.
- **In the resident app,** Utilities & Registry has My land titles: the titles the council's records link the resident to, lodging a dealing on their own title, and asking for a search. A search certificate is shown in the app only for the resident's own title; for anyone else's the council sends it, so no other owner's name reaches the app.
- The generic "Land Title Dealing or Title Search" service is switched off and taken out of the app (migration 0476); nothing is deleted.

## Earlier update (the staff menu, and applying from the resident app: build crm-2026-11-16a)

- **The staff menu is easier to open and close.** Opening a heading now closes the others, so the menu no longer grows until the heading you clicked is off the bottom of the screen, and the heading you open is scrolled into view. A folder holding the screen you are on can now be closed (it used to stay open whatever you clicked). The arrow that opens a sub-module is a bigger target. Collapse all still closes everything.
- **Residents can apply from Animals, My pool, My premises and Fire safety.** Each screen has a button to start an application: register an animal, add a pool (and ask for a barrier inspection), book a barrier inspection on a pool already listed, register a food or health business, or add a building so its annual fire safety statement can be lodged in the app. The resident sees each application, its progress and the council's decision on the screen they applied from, and can withdraw one before it is decided. A resident chooses only from the properties the council's records link to them, or types the address.
- **Staff approve them in the module that owns them.** New screens: Applications from the App (Companion Animals), Pool Applications from the App and Fire Safety Applications from the App (Pool & Fire Safety), and Business Registrations from the App (Food & Health). Approving adds the record to that module's register on the resident's account, with any correction the officer makes; booking an inspection records the day, which the resident is shown, and notes it on the pool's file. Declining needs a reason, which the resident sees. Nothing a resident types goes straight onto a register.

## Earlier update (Utilities, Registry & Enterprises: build crm-2026-11-15b)

- **Council Services is now Utilities, Registry & Enterprises, and holds only what no other module does.** Gloria pointed out on 15 November that much of what 14a put in Council Services was already handled elsewhere. Those services now point to the module that handles them: road opening, events, fireworks, open burning, wastewater systems, livestock and reserve use are Permits & Approvals; Justice of the Peace and hearing test appointments are Appointments; child care and out of school hours enrolments are Venues & Fields Programs; caravan park sites and the public computer are Venues & Fields Bookings; independent living units and council flats are Registers, Leases and Licences. The Service Packs screen lists these, so nobody sets one up twice.
- **Each service is named by what it is,** and the menu lists them in three groups: Utility Accounts (Electricity Supply Account (metered); Telephone and Internet Service Account), Registry & Licensing (Motor Vehicle Registration, Driver Licence, Photo Identity Card, Business Name Registration, Land Title Dealing or Title Search, Workers Compensation Employer Registration, Liquor Licence) and Council Enterprises (Bonded Liquor Store Trade Account, Ship-to-Shore Cargo Handling (Lighterage), Aircraft Landing and Parking Charges, Treated Timber Order (Tanalith plant), Community Radio Advertising). All Records, Due for Renewal, Billing Runs, Service Types and Service Packs are as before. No council is named on the menu.
- **The Lockhart services that are not handled anywhere yet are held back** (community bus, library, pool season passes, oversize vehicle permits, rural addressing, Section 355 committees) until Gloria asks for them. docs/lgerp-council-services.md maps every service on both councils' websites to where it is handled, or says it is held.
- **A database that already loaded the 14a packs is tidied** (migration 0474): the services that moved or are held are switched off and taken out of the resident app, nothing is deleted, and any record already lodged can still be opened under All Records. The services that stay are renamed unless the council had already changed them.

## Earlier update (Changes for Claude v4 and the 13 November testing: build crm-2026-11-14a)

- **Council Services, a new menu heading, with Lockhart Shire's and Norfolk Island's services.** Everything the two councils run that iConciergeCRM did not already manage, read off each council's own website: licences and registrations (a liquor licence, motor vehicle registration, drivers licence, road opening and oversize vehicle permits, a stock and pasturage permit), billed accounts with meter readings (Norfolk Island Electricity, Norfolk Telecom, the Magnolia Lodge units, the youth flats), bookings with a number of places each day (the community bus, the caravan park, lighterage cargo, airport landings) and memberships (the library, pool season passes, the early learning centre). Load a council's pack under Setup and Maintenance, Council Packs. Every service arrives without a fee and waits for the council to confirm its fee, its term and the rule it relies on; nothing is lodged, billed or offered in the app before then. Licences and memberships renew from Due for Renewal, accounts are billed from Processing, Billing Runs, and every fee goes on the customer's account to be paid in My invoices. Residents apply in the app under Council Services and see only their own. docs/lgerp-council-services.md lists every service of both councils and where each one is handled.
- **Possible Duplicate Customers** (Customers). A report of customer records that share an email, a mobile, a business name, or a name on the same property, each group with its reasons and how alike its records are. Choose the record to keep, tick the records to merge into it (or untick one to leave it out), tick the groups to merge or Select all groups, and merge: every related record moves to the record kept. Not the same customer stops a pair being reported again.
- **The menu.** In every section the enquiry and data entry screens come first, and the setup and maintenance screens and the processing runs sit in two folders below them, closed until opened. The council's logo is centred by the picture itself (any empty margin in the file is trimmed), and the footer shows iConciergeCRM as a logo.
- **Venue bookings, resident app.** The back arrow steps back one step instead of leaving the booking. My Venue Bookings lists the next booking first. Every step shows the same three figures (fees, refundable bond, total fee), so the amount no longer seems to change. The options say what they do: Book now, pay within 2 hours, or Just hold the time (not booked yet). A booking waiting for payment within 2 hours is listed with the tentative holds. The calendar's years run earliest first. Booking several spaces checks every space before booking any, and its fees screen shows the whole booking. A child's date of birth says so.
- **Venue bookings, staff.** Excel exports show every date in full. Each dashboard tile opens its own list (tentative holds, halls, parks), and Create a Booking opens the booking form. A whole ground offers its fields to choose from. Copying fees from another venue says it is optional. The map without the internet shows the venues on a plain plan. The register lists the next booking first, with filters for each kind of booking, and a booking can be made from the calendar in any view. The fee table shows that the bond is held, not charged, before the payment.
- **Other staff screens.** A request type can be chosen from the list (it no longer closes under the pointer), drafts are on the service requests dashboard, the open tabs always open their screen and are never named "...", a customer opens beside the request without leaving the list, Refer to another authority opens in front, certificate buttons wrap in a narrow panel, the sundry debt on the customer 360 view opens onto its invoices, a property's unsaved Details are kept while another tab is looked at, and the knowledge base Favourites button sits in the title bar.

## Earlier update (the Market Leadership Requirements, fourth delivery: build crm-2026-11-13e)

- **The council's logo at the top of the menu looks right whatever it is.** It now sits in a fixed slot the width of the menu, scaled to fit, centred, and never cropped or stretched. A logo in colour sits on a white plate, so a logo saved on a white box (most JPEGs) no longer floats as a box on the menu; a white logo on a transparent background is drawn straight onto the menu colour, where it was designed to go.
- **The boxes on Council Identity line up again**, and so does every other form. A style written for Field Inspections in 13c reused the name of the class every form field uses, which centred and narrowed them; Field Inspections now has its own.
- **AI governance** (Service Requests, AI Intake Settings). The AI use register lists every place the system uses AI: what it is for, what is sent, how a person checks what comes back, whether it is on and how often it was used. Each use can be reviewed (who, when and the risk), and is shown as due for review after a year. Where the data goes: say where the provider keeps the council's data, and tick "Only use an Australian-hosted provider" to send nothing otherwise (Azure OpenAI in Australia East is supported). Triage accuracy shows how often officers accepted the AI's suggestions, against the on-device rules.
- **A one hour recovery point.** System Health, Restore tests, now says whether continuous archiving is on and when the database last archived its log. deploy/lgerp-wal-archiving.sh switches it on for the database server, and RUNBOOK.md section 7.4a has the restore to any minute.
- **The load test at council size.** db/loadtest150k.js builds a database with 150,000 assessments, runs the levy and a heavy mixed load of staff and residents, and reports each response time against its target. The run on the build machine is in LOADTEST.md. Finding an assessment by part of its number was the slowest search, and is now indexed.

## Earlier update (the Market Leadership Requirements, third delivery: build crm-2026-11-13d)

- **State rules** (Administration, Council Identity, under the state configuration packs). The council's state now decides the rules that differ between the states, and the screen shows each one: the rating Act and basis of value, the state levy on the rate notice, the valuation file, the agency unpaid fines go to, the animal law, the records authority and its disposal schedule, and the framework for the annual statements. There is a pack for every state and territory (the ACT is shown, with the note that it has no local councils).
- **Every area says "Awaiting practitioner check"** until the council records who read it against the law in force, their role, the date and their reference. A check belongs to the state, so a council that changes state starts again. Any state can be looked at without changing anything.
- **What follows the state.** The levy line on the rate notice carries the state's own levy name (Western Australia's wording is unchanged), and a council outside NSW that has not typed its own enforcement agency is given its state's (for example Fines Victoria or SPER) in Infringement Settings. Rates, levies and fees themselves are always the council's own figures.

## Earlier update (the Market Leadership Requirements, second delivery: build crm-2026-11-13c)

- **Integrated Planning & Reporting** (Council Meetings). The Community Strategic Plan (outcomes and strategies), the Delivery Program (principal activities) and the Operational Plan (actions, each with an owner, due date, budget and measures). Every action must sit under a principal activity, every activity under a strategy and every strategy under an outcome, so each action traces up to the outcome it serves. Progress is written per reporting period (six-monthly, quarterly or annual): a status, a per cent complete and a comment for each action, and each measure's result against its target. At risk, behind, deferred and discontinued need a reason. Closing a period keeps it as the record that went to the council, and the progress report downloads as a spreadsheet. In Victoria the same screen holds the Council Plan, and a measure can carry its LGPRF indicator code. The permission is governance.plan.
- **Field Inspections** (a new menu heading). Inspectors capture visits on a phone or tablet with no signal: the result, what was found, photographs and the device's location. Captures are kept on the device and sent when it is back online, and a batch sent twice is filed once. Building and ranger results are filed into their own records straight away. Food, pool and fire safety visits wait on Field Captures for the office to finish them in their own screens. An officer only sees, and can only record, the kinds of inspection their role allows in the office. The permission is field.view.
- **Contact centre.** Genesys Cloud and Microsoft Teams Phone join NICE CXone. Choose the platform in the Contact Centre settings; the caller's customer record opens on the agent's screen in the same way for all three.
- **Power BI.** Administration, API Clients & Webhooks, Reporting views now offers Download the Power BI script: a Power Query file with one query per reporting view, to paste into Power BI Desktop. A data warehouse can instead pull only what changed each night, page by page, from the reporting feed.

## Earlier update (the Market Leadership Requirements, first delivery: build crm-2026-11-13b)

- **Outside connections** (Administration, Integrations). Four new connections, each switched off until the council enters the address and credential the agency gave it. While one is off, nothing is sent and the screens work exactly as before.
  - NSW Planning Portal (sending back): a determination, a request for further information and each status change on an application that came from the Portal are sent back to it.
  - Fines enforcement referral: an overdue penalty notice referred for enforcement is sent to the agency (Revenue NSW in NSW), and the agency's reference is recorded on the notice when it accepts.
  - Pet Registry: registrations, changes of owner and dangerous dog declarations are sent to the NSW Pet Registry, and its reference is recorded on the animal. While it is off, Companion Animals, Annual return offers the Pet Registry file: everything not yet lodged, for import.
  - Meeting speech to text: the meeting recording is sent to the council's transcription service, which must keep recordings in Australia, and the transcript comes back aligned to the agenda items, ready for the AI minute draft and the officer's confirmation.
  - Each message is sent once, tried again when the agency does not answer, and shown with the agency's reference or its reason for refusing, on the record and on the connection's own log, where it can be sent again.
- **Programs in the resident app.** Parents add their children once and register them for a program; a full program puts them on the waitlist, and an offered place is accepted or declined in the app. My registrations lists them, with Cancel.
- **The seat map on a phone** scrolls sideways inside its own box, so every seat in a wide hall can be reached.
- **Finance.**
  - Capital grants under AASB 1058: a capital grant to build or buy an asset the council will control can be held as a liability (account 2460) when received and recognised as income as it is spent; the grant shows what has been recognised and what is still held, and Grants, Reports has the AASB 1058 summary.
  - A fund on each bill line, so the special purpose statements match expense by fund. A line in another fund is balanced through that fund's interfund accounts.
  - Special Schedule 1 now carries the rest of the IPART permissible income framework: the adjustment for valuation changes, the Crown land adjustment, last year's catch-up or excess, prior year adjustments and valuation objections, with what this year carries forward. The council's figures are entered on the schedule itself.
- **The coverage record** (MODULE-COVERAGE.md) is up to date: Single Touch Payroll and SMS are real, and the four connections above are described as connectors, tested against a stand-in and switched off until set up. The release check now refuses a build whose coverage record names a different build.
- **The Production environment marker** sits at the foot of the menu beside the build number (from 13a). A test or training copy still shows its banner at the top.

## Earlier update (Changes for Claude v3, and what the Lockhart demonstration asked for: build crm-2026-11-13a)

- **The left menu.** 300px wide. Main headings in UPPERCASE and bold; sub headings in Title Case and bold, indented, with a folder icon; menu items in Title Case at normal weight, indented further, each with its own icon. Any heading, sub heading or item can be given another icon on Administration, Menu Layout, chosen from a searchable set. Certificates stays a first level heading of its own.
- **The logo.** An uploaded logo now shows on a server with more than one council (the live server has BTC and DEMO): the image link names its council, which an image cannot otherwise say. This is why it showed broken, even on Council Identity.
- **The foot of the menu.** The copyright line is centred and always shows the current year (type {year}, or a year, in your own line), with "Powered by iConciergeCRM" under it, which can be turned off on Council Identity. The Production environment block is centred.
- **The top three bars stay put.** The open-screen tabs, the screen header and the bar under it (the Home dashboard tabs) stay at the top while the page scrolls. A full-page screen such as Set up your council now sits below the tabs, so they stay in view there too.
- **Rates.**
  - Interest holds: switch interest off on one assessment for a period, with the reason (for example after a split from the Valuer General's supplementary list, to allow another 30 days), or set an interest free period for every assessment (Rates Configuration, Interest). The interest run leaves those days out.
  - Split an assessment: move some of its parcels to a new assessment, with its share of the rateable value (by land area, or as set), the owners carried across, and interest switched off on both for a period.
  - Linked assessments: assessments held by one family or business in different names are linked as a group, and one payment is shared across them (in proportion to what each owes, or oldest debt first), with a receipt on each.
  - Part of the land exempt: the share of the land under a conservation agreement (or for another reason) is recorded on the assessment, and the ad valorem rate is charged on the rest.
  - Rating zones are now called subcategories (for example Residential, Lockhart and Residential, The Rock).
- **Finance.**
  - Funds on accounts and interfund journals: put accounts into their fund (Chart of Accounts) and set each fund's interfund accounts (Financials, Funds). A journal with lines in two funds, such as sewer income banked in the General Fund, is then balanced through the interfund accounts automatically, so every fund balances on its own.
  - eWAY, the gateway Bendigo Bank offers: the card is typed on eWAY's own page (the short PCI self-assessment), and the result is confirmed with eWAY before it is recorded.
  - The payment type on every payment (RATES, or the fee's code such as a dog registration), shown in Payment Transactions with "Takings by payment type", and sent to eWAY with each payment, for the bank reconciliation.
- **Assets.** Roads and other linear assets carry their length, width, area, surface, hierarchy, start and end (chainage, description and coordinates) and a unit rate; the replacement cost becomes the quantity times the rate. A whole class can be revalued from a spreadsheet: download the class's revaluation sheet, fill in the new fair values, load it back, preview, then revalue.
- **Documents.** A file can be dragged onto the upload area of any record that holds documents (a requisition, an order, an invoice and every other one).
- **Ask iConcierge.** Walkthroughs of a whole process across its screens, in order, for practising in the test system: an order from requisition to payment, a timesheet to a pay run, one invoice matched to several orders, a dog registration with payment, the year's rates, a service request from lodging to closing. It also knows every new function above.
- **Fixed.** Revaluing an asset part way through its life no longer fails with a database error; the remaining life is kept in whole years.

## Earlier update (Ask iConcierge, Rate Notice Template, deploy to test: build crm-2026-11-12b)

- **Ask iConcierge, the staff assistant.** A button under the menu search box, on every screen. Say what you want to do ("set up a new property at 12 Smith Street", "add a hall hire fee of $85", "register a dog", "levy the rates for 2027") and it takes you to the screen that does it, from every menu item you can open, with the steps. Where the task is to create something it opens the New form and fills in what you told it (names, addresses, emails, phone numbers, amounts, dates, and any "label is value" you say). It never saves, runs, issues or deletes anything: you check the form and press Save yourself, with your own permissions. Runs that change many records at once (a levy, an interest run, a pay run, depreciation, disposal) are flagged, and it only takes you to the screen. It works on every install with a built-in library of council tasks and the words officers use for things; with an AI provider set up in AI Intake Settings it understands freer wording.
- **Rate Notice Template** (Rates, Configuration and maintenance). Edit the banner, a message on the front, the back page title and its sections, and a footer. Merge fields (ratepayer name, assessment number, total due, due date, financial year and more) are inserted with one click. Preview shows your wording on a real notice before you save. With nothing saved, notices print exactly as before.
- **Deploying to a test copy.** The deploy folder has deploy-test.bat, which sends a build to a separate test copy on the server instead of live. deploy\README.txt has the one-time server setup for it.

## Earlier update (screen headers fixed: build crm-2026-11-12a)

- The screen header sits directly under the open tabs again, with the toolbar buttons (Create, Columns and so on) fully visible beneath it. The 11 November change that pinned the tabs strip pushed the header down and left a white gap above it on some screens.
- The screen header now stays at the top while you scroll on screens drawn as a card, such as Set up your council, where it used to scroll away.

## Earlier update (rates certificates back under Rates, test sign-in always offered: build crm-2026-11-11b)

- The rates certificates (Section 603 and Section 721) are back under Rates, under a Certificates heading. They are still also listed under the Certificates menu with every other certificate type.
- The "Sign in to the test environment instead" box is always offered on the production sign-in screen. Until a test system has been set up and its address entered in the server's settings, ticking it explains that, rather than the box not being there at all.
- The build the server is running is shown at the bottom of the left menu, so an old server still running is easy to spot.

## Earlier update (Changes for Claude, Version 1: build crm-2026-11-11a)

- **Set up your council: templates download again.** On a server with more than one council code (the live server has BTC and DEMO), a download opened in a new tab could not say which council it was for, so every template answered "Not signed in". The council is now read from inside the signed download link. This fixes every download link in the staff app, not only the templates.
- **Resident app.**
  - Account details: the driver licence sits under Identification, above the date of birth, with no separate Licence heading.
  - Ask the Concierge and Help and information are one place, with two doors: "Find out" (questions, and every help topic to browse) and "Get it done" (report a problem, lodged as a service request). Each reply says whether it is information or an action.
  - "Describe it and we'll sort it" on My Service Requests is now "Ask the Concierge", opening at "Get it done".
  - Booking a collection: the collection type is under the calendar; the items and the type's own "Items" choice are one list with a quantity (headed Qty); notes are directly above the photos.
  - "Concierge" (appointments with an officer) is now called Appointments.
- **Waste.** A collection type can take unlimited bookings at no extra cost (never charged, never counted). The Waste Bookings dashboard shows the first available day with the bookings remaining, and a list of the next available days.
- **Choices with spaces.** Every custom field editor that offers a list of choices (waste, venues, service requests, consultations, HR forms, the form builder) now keeps spaces, so "Left hand side lane" stays as typed.
- **Menus.** Driving Range has its own sub heading under Venues & Fields. Records, classification, disposal, EDRMS and the legacy archive are a new Information Management menu. Rates is in five groups (day to day and enquiries; debt recovery and disputes; valuations; monthly, quarterly and annual processing; configuration and maintenance). Certificates is a heading of its own (issue any certificate type, the certificate register, Section 603 and Section 721). Query Builder and Reports are one Reporting menu.
- **Navigation.** Open tabs scroll with arrows and end with "All tabs", which lists every open screen and offers Close all tabs and Close the other tabs. The tabs and the screen header stay at the top when a page scrolls. Collapse all closes every menu heading. Any menu item can be starred as a favourite, kept on the server so it follows the officer to any browser. The council's logo replaces its code at the top of the menu when one is uploaded, and a copyright line (set on Council Identity) sits at the foot of the menu. Administration, Menu Layout lets an administrator rename, reorder or hide any menu heading or sub heading.
- **Test environment.** When an install is told the other environment's web address, the sign-in screen offers "Sign in to the test environment instead"; it takes the officer to the test system's own sign-in page with their username. The test system's sign-in shows it is TEST, and an alert after signing in says so again.
- **Reporting.** Every list in the staff app can be exported to Excel, PDF or CSV, exactly as filtered on screen. The Query Builder can group (a count, total, average, smallest or largest for each value, and dates by day, month or year), draw a bar, line, pie or donut chart with the list or on its own, bring in related data from a second table (such as the property or customer a record belongs to), and offers every useful column without the identifiers the application uses in the background. A list's key is made from its title.

## Earlier update (no inline styling left: build crm-2026-11-10b)

- **No inline styling anywhere.** Every one of the roughly 1,970 inline styles left in the staff app, and the last one in the resident app, is now a class. Nothing on a screen sets its own look any more, so nothing can quietly win over a class or over a council's theme.
  - The new classes are in `styles/screens/z-inline.css`, one section per screen. That file loads last, so each class wins in exactly the places the inline style used to, and screens look the same as before.
  - Hover effects that were done in code (cards that lift, rows that tint) are now ordinary hover rules, and keep working with a keyboard where they did before.
  - Print sheets and map markers carry their own small stylesheet instead of styles on each element.
  - A value that only exists while a screen runs, such as the length of a bar in a chart, a colour saved with a record or the position of a pop-up list, still reaches its class, as a named value the class reads. That is the only thing a style attribute may hold now.
- **The guard is now strict.** The release check refuses any inline style in either app (the limit is 0), a style written from code, and a style inside HTML the app writes. It lists exactly where any new one is.
- **Narrow screens.** The rules that rearrange a screen on a phone or a small window used to look for inline styles. They now read the classes themselves (a generated file, checked by the release check), so they keep working.

## Earlier update (every integration in one place, and a property's street and suburb: build crm-2026-11-10a)

- **Every outside system is set up under Administration, Integrations.** The email account has left Templates, which now holds the letters, the notices to residents and the letterhead. These also moved out of the modules that use them and into Integrations:
  - the AI provider and Email in (from Service Requests)
  - Payble (from Rates)
  - the identity check service (from Parking Permits)
  - the NSW Planning Portal (from Building & Planning)
  - the ATO channel for Single Touch Payroll (from People & Payroll)
  - the fuel feed (from Stores)
  - the contact centre platform (from the Contact Centre)
  - Apple and Google Wallet and another ticketing platform (from Ticketing)
  - the EFTPOS terminals (from the cashier settings)
  - the single sign-on provider (from Users & Roles, which keeps the council's own sign-in and multi-factor policy)

  The EDRMS Drop Folder menu entry now sits under Integrations, and the website payment form is listed there too. Each module keeps its own work (the emails received, the settlements, the lodgements) and shows a short note with a button that opens the right setting in Integrations.
- **Setting a property's street and suburb.** The street box now finds a street the way an address is written: "Poplar Avenue, Elizabeth Hills", "Poplar Ave" with the postcode, or "9 Poplar Ave" all find Poplar Ave, Elizabeth Hills. A street that is not in the register yet can be added right there, with its street type and its suburb (chosen from the list, or a new suburb with its postcode), and the property is linked to it straight away.

## Earlier update (the remaining styling items: build crm-2026-11-09f)

- **Text size in the resident app follows the theme everywhere.** The Body text setting used to reach only the few lines written as "body text"; the other 660 text sizes in the resident app were fixed numbers. Every one now scales with the setting, and the usual corner sizes follow the Small and Large corners settings.
- **Shortened cells always say what they hid.** A register cell that is cut off with "…" now carries the whole text as a tooltip even when the cell is built from a badge, a star rating or a date with a "due" label. This was the last content in the staff app that could not be reached (Regulated Premises and Legal Documents).
- **Number columns line up.** Dozens of column headings that asked to be right-aligned were drawn on the left because an older setting won; they now sit over their figures.
- **The last of the old style objects is gone.** Date and password fields, segmented buttons (Person / Business and the like) and the remaining screens use the shared classes, so the theme reaches them too. The segmented buttons and quarter pickers now tell a screen reader which choice is selected.
- **Coloured buttons keep their colour on hover.** A red Delete button, for example, darkens slightly on hover instead of turning the council colour.
- **The Appearance editor's tables line up** under each other, and the strip of open screens is back to its original compact height.
- **The theme regression suite has been run end to end** against a test setup: both apps, all thirteen reference screens, approved by a second person and published. STYLING.md has the exact command to run.

## Earlier update (the resident app opens again: build crm-2026-11-09e)

- **The resident app showed a blank white page in build 09d.** One part of the app (the forms a council designs in the low-code designer) asked for its styles while the app was still loading, before they existed, and the app stopped before drawing anything. It now asks for them only when a form is drawn. Nothing else about the resident app has changed.
- **A new check in the release gate loads both built apps in a real browser** and fails if either one does not start, so a blank screen cannot ship again.
- On a phone, the saved council theme is kept in small pieces, because some phones refuse to store a large value in their secure store.

## Earlier update (one theme for both apps, and the styling migration finished: build crm-2026-11-09d)

- **Changing the look, without code.** Administration, Council Identity has a new **Appearance** tab. Each row is one idea (text, muted text, borders, page and card backgrounds, the accent, danger, success, warning and information colours, and the small, body and heading text sizes and corner sizes), with a column for the staff app and a column for the resident app. "Same in both" is ticked by default, so one change reaches both apps. Sizes are percentage sliders. Advanced lists every single setting.
- **Every change is held until it is approved.** A change is a draft, then goes to test, then is approved by a second person and only then published. The editor checks every colour pair against WCAG 2.1 AA (4.5:1 for text, 3:1 for borders) and refuses a theme that fails, saying which pair. The person who made the change cannot approve it, and the database refuses it too. Before approval the visual regression suite photographs the reference screens of both apps with and without the change, and the approver accepts each difference. In the test environment a version in test is what everybody there sees, and a preview link opens the resident app in it for one person.
- **Going back is one step.** Every published version is kept. Restore puts any earlier one back as a new numbered version, with the reason recorded.
- **Both apps pick it up by themselves.** The staff app applies the saved theme before it draws, then fetches the live one; a new version is put on at the next screen change. The resident app does the same, keeps the last good theme on the phone, refuses (and reports) a theme it cannot read, and an older installed app is only ever sent a theme it understands. Nobody reinstalls anything.
- **The test-environment warning band keeps its own colour.** No theme can change it, in either app, so it can never look like the council's furniture.
- **Styling packages S3 to S6 and R1 to R6.** Every colour in the staff app is now a named token (305 of them, merged where two were indistinguishable), every shared style is a class, and the screens use a fixed, documented set of utility classes instead of inline styles: inline style blocks went from about 17,400 to about 1,800, and those left are values worked out while the screen runs. In the resident app every style follows the theme, inline styles went from 433 to 2, buttons, fields and menus have proper pressed and disabled states, and keyboard focus has a clear ring. A styling guard in the release check refuses a hard-coded colour in either app and refuses new inline styles. STYLING.md in the package explains how it all fits together.
- **What you may notice.** Sizes were brought onto the scale (for example 13.5px text is now 14px, and 9px table padding is now 8px), so many screens move by a pixel or two. Nothing else about how a screen works has changed.

Migration 0465 (the theme versions and their history; add-only).

## Earlier update (email that sends, TechnologyOne with the integrations, the staff testing notes, and the first two styling packages: build crm-2026-11-09c)

- **Emails that were refused while the screen said email was set up.** The server answers to two council codes for the one database (BTC and DEMO). The Microsoft Graph secret was locked to the code the settings were saved under, and the background sender running under the other code could not open it, so the test email went and every queued notice was refused with "Email isn't set up yet". The two codes are now treated as the one council they are, so whichever one the sender runs under can read it. A code on a different database is never treated this way.
- **Where to fix email.** Administration, Integrations, All Integrations, Email account. The refusal message pointed at a GIS Integration screen that moved on 7 November; it now names the right place. The list of recent emails says who each refused one was for and what it was, and **Send the refused emails again** puts the ones refused in the last fortnight back in the queue once the account is set up (two presses, because they go to real residents).
- **TechnologyOne** has left the Developer Contributions menu and sits under Administration, Integrations, with the same screen and the same permission.
- **Create a Request** is now the same form as Describe it and we'll sort it: the description first, Fill with AI beside it, and the category and type beneath.
- **Complaints, compliments and suggestions** choose what it is about from a drop-down list, and ask "What is your expected result?". The officer sees the answer on the complaint, and the resident sees it on their own copy.
- **Waste bookings.** Annual Parameters sets, for each calendar year, how many bookings each property may make (all types together; blank means no limit) and the oversized rule (for example 2 or more mattresses counts as 2 bookings). A booking that would go over is refused, on the staff side and in the resident app, with "This property has reached the maximum number of bookings". Both booking forms say how many the property has left before it is filled in. A full day is not offered on the calendar. The "Where will items be placed?" choices are a list to edit, one per line, under Booking Types.
- **ABN Lookup.** Under Administration, Integrations, a council enters the GUID the Australian Business Register sends it. The ABN sits above the business or trading name on the staff customer form and in the resident app; an ABN fills in the trading and entity names, and a company name with no ABN offers the register's matches. A mistyped ABN is caught by its check digit whether or not the lookup is on.
- **Licence block.** State of issue and Expiry date sit with the licence number from the start.
- **The menu on a narrow window.** Below 960 pixels wide the menu is no longer stacked above the screen. A slim bar across the top carries a Menu button, the menu slides in from the left over the page, and the screen keeps the full width. Escape, the dimmed page or choosing a screen closes it, and the keyboard comes back to the Menu button. Nothing scrolls sideways even at 320 pixels. At 960 pixels and wider nothing has changed.
- **Styling, packages S1 and S2.** A shared stylesheet (tokens, base, components, states, utilities, print) now holds every neutral colour, font size, space, radius and shadow, and the staff app's INK, MUT, BD and FONT read it, so changing a value there changes it on every screen. Printing a register or record now gives an A4 page with no menu, tabs, toolbars, filters or pager, with every row and the header repeated on each sheet. Reduced motion is honoured. Nothing on screen changes.

Migration 0464 (expected result, the waste allowance and oversized rule, the licence labels, ABN Lookup settings; add-only). Seed 0184 adds the licence and ABN fields to a fresh install.

## Earlier update (the Concierge opens the screens it names, and page margins: build crm-2026-11-09a)

- **Ask the Concierge.** A reply's buttons now open the screen they name. Before this, "Open Rates" sent the words "Open Rates" back into the chat, which mention rates, so the resident was refused a second time; "Open My Properties" and "Open the article" did the same. "Pay my rates" is now answered with a Pay my rates button that opens that screen, which checks it is the resident before it shows what is owing or takes a payment. Nothing about money passes through the chat, a reply can only open screens from a fixed list, and only when the council has that part of the app switched on.
- **Page margins.** The Concierge conversation now sits inside the page margins instead of against the edge of the screen. On the staff side, Payment Gateways had no space under its title bar, and Legacy Archive, Pay History (old system) and Reminders had none at the left, right or top; all four now have the standard margin. Every one of the 500 staff menu screens, each tab inside them, and every resident app screen and form was measured in a browser for text against an edge, and these were the only ones.

## Earlier update (why notices are not emailed: build crm-2026-11-07b)

- **The Email account tab now checks the background sender.** A test email is sent there and then; every notice (a request received, a booking confirmed, a receipt) is queued and sent by the background sender a few seconds later. If that sender is switched off on the server, has no council to work for, or has left emails waiting more than five minutes, the tab now says so in red with what to change. Queued emails the sender gave up on are listed with the reason.

## Earlier update (integrations in one place, and a full sweep: build crm-2026-11-07a)

- **Administration, Integrations.** Every outside system now sits under one heading in the Administration menu. All Integrations lists all 21 connections in groups (messaging, maps and addresses, payments, records, identity, government and finance systems, AI and the platform), each with whether it is on, off or not set up and a sentence saying what it is doing. The email account, SMS, Microsoft 365, EFTPOS terminals, Content Manager and staff single sign-on are set up right there; the connections that belong to a module (TechnologyOne, the AI provider, the Planning Portal, Single Touch Payroll, external payroll, parking identity checks, the fuel feed, Payble, Email in) open that screen. API Clients & Webhooks, Maps, GIS, SMS & Microsoft 365, Payment Gateways and Push Credentials moved into the same group. The list shows status only and never a key, secret or password.
- **A full sweep.** Every one of the 500 staff menu screens and all 28 resident app screens was opened in a browser and checked for a crash, a blank page, a failed request or an unexpected error. One fault was found and fixed: Administration, Reminders stopped the whole app when it was opened. The only other messages were the council warnings the screens are meant to show (an uninsured contractor, a lease with no debtor, and so on) and the map, which needs the internet and the test machine does not have.

## Earlier update (the staff testing notes and the general requirements of 6 November: build crm-2026-11-06c)

- **Lists and menus are drawn on top of the page.** Every drawer (the user manuals, a customer opened from a booking, a booking opened from a customer) is now drawn above the page and above the drawer it came from, so a sticky grid header can no longer cover it, and closing the top one goes back to the one beneath. Every suggestion list (request types, properties, customers, addresses, streets, venues) is drawn above the page under its box, opens upwards when there is no room below, and scrolls. The ⋯ menu opens towards the side where all of it fits.
- **Request types.** The request type box lists every type when you click into it, not five, and the list is never cut off by the dialog it is in.
- **A comment being written is kept** when you look at another tab of the request and come back.
- **Linking a property** (customer 360, Properties, and the Create Customer screen) suggests addresses from the first character. This is what stopped testers linking a property, which is why the new customer's property was missing from the service request and waste booking forms afterwards.
- **The page no longer scrolls past the end of the app** on a short register.
- **Tabs along the top.** Every screen you open leaves a tab above the content, named with its module and screen; a press on the tab goes back to it and × removes it. The last ten are kept in your browser.
- **Required fields stop Next.** On every guided form (Create Customer, Create a Service Request and the others built on the same steps), Next does not move on while a required field on the step is empty. Each empty field is outlined in the same red as the message, the message is repeated beside the Next button, and the cursor goes to the first one. Any form refused for a missing required field now outlines that field in red too. In the resident app the request questions and venue booking questions that were missed are outlined the same way.
- **Customer 360.** "Waste Collections". Each waste booking and venue booking opens from the 360 view (the reference is a link, and View is on the row menu), on top of the customer, with the address, fee and status shown.
- **Customers dashboard.** All six figures open the customers they count (organisations, pensioners, on the resident app, missing contact and new this period), and a shortcut opened from the dashboard comes back to the dashboard when it is closed.
- **New property.** The manual address section is labelled for the house number, street and suburb, and explains that picking the street from the register sets the suburb and postcode. The owner is optional: a property can be created now and its owners added later.
- **Waste bookings.** The iWasteless column says "Listed" or "No". The notes for the crew are now the first entry under Comments, so there is one place to read. Every booking type question (the access note, where the items will be left) shows on the booking with its answer. Book a Waste Collection on the dashboard opens the booking form. Collection Slots has Create a run of slots (for example every Thursday for six months, in one go). Photos on the noticeboard and on a booking wait for a fresh download ticket before they load and retry once, and say so in words if they still cannot load.
- **Venue hours, one row per day.** Each day of the week has its opening hours, business hours and after hours on its own row of the Hours tab, and the hire fee is worked out from that day's row. Copy Monday to Tuesday to Friday fills the weekdays.
- **Tentative bookings.** A venue booking that has not been paid is drawn dashed on the calendar like a hold, says "not paid yet" in its tooltip, and the legend explains it.
- **Email.** The Email account tab now shows what happened to the recent emails (sent, refused by the mail server with its reason, not sent because the customer has no address, waiting, or withheld) and checks the two things that decide whether a notice is emailed. Migration 0463 puts the standard notification categories in place on any installation that never had them: without a category that includes email, notices about a resident's requests and bookings were only ever shown in the app, which matches what was reported (the test email arrived and nothing else did).
- **Resident app.** The "Fill with AI" tip sits under the description, above "Your privacy". The "This may already be reported" card appears at the foot of the step, beside Submit, and the screen scrolls to it.

Migration 0463 (notification categories as reference data, add-only).

## Earlier update (Developer Contributions built to BTC-SPEC-DC-01, and the 6 November notes: build crm-2026-11-06b)

Every requirement in BTC-SPEC-DC-01 is built, on top of what the contributions module already had (plans, rates, levies, the works schedule, works in kind, indexation, interest and the annual statement).

- **Planning agreements (DC-01).** A register of voluntary planning agreements, works agreements and land dedications, with the parties (linked to the customer register where they are on it), the development applications, the properties and lots, and the plans each agreement excludes, offsets or adds to. Each status (draft, on exhibition, executed, registered, partly delivered, delivered, discharged, terminated) is moved with the date that made it true, and the history keeps every move. Found by any application, property, lot or party. Under Developer Contributions, Planning Agreements.
- **Obligations (DC-02).** Monetary contributions, land, works and other public benefits, each with its value, indexation, trigger (construction, occupation or subdivision certificate, a date, a number of lots, or execution), due date, project and status. Money is receipted through the same path as a levy and posts to the general ledger; land and works record delivery, inspection, acceptance at a value and handover. Accepting and waiving need the works in kind decision permission.
- **Securities (DC-03).** Bank guarantees, bonds, insurance bonds and cash, with issuer, number, amount, expiry and where each is held. Partial release, full release and calls are recorded with the date, the amount left and the approver. A security shows on the expiring list 60 days before it expires.
- **Documents and the statutory register (DC-04).** The agreement, explanatory note, exhibition material and registration documents are filed to the records module on the agreement's own file. The planning agreements register prints (and saves as PDF) in the form councils publish, and the Annual Statement of Contributions has a planning agreements section.
- **Income forecast (DC-05).** Ten years by plan and year from levies raised but unpaid, approved applications not yet levied, planning agreement money and the officer's growth assumptions, with base, low and high scenarios, a scenario comparison, and actual receipts against last year's saved forecast.
- **Outstanding and ageing (DC-06).** Every outstanding levy with its ageing (not yet due, due, 30, 60 and 90 days past its trigger), any deferral or instalment plan, and the indexed amount payable today, by plan, development, property, developer and project. The screen shows that its totals equal the register's for the same filters.
- **Infrastructure projects (DC-07).** Projects with their TechnologyOne project or job number, estimate, planned and actual dates, status and funding allocations by source (s7.11, s7.12, planning agreement, works in kind, grant, general revenue, loan) and year. Spending on a project is split across its sources in proportion, and the share from a plan draws that plan down.
- **Funding gap (DC-08).** Each plan year by year: money held, plus forecast income, less committed works, with the first year it goes into deficit, years with money held and no works scheduled, money held beyond the plan's spend period, and works behind their planned year.
- **TechnologyOne (DC-09 to DC-12).** By file, or by API where the council grants it (the token stays in the server environment, never in the database). Receipts from the cashier or BPAY are matched on the payment reference and receipted with the TechnologyOne receipt number; properties and parcels come across with their keys and subdivision lineage, so a levy on a parent lot shows on the new lots; applications and consent conditions propose levies with the plan, rate, quantity and indexed amount for an officer to accept; certificates set due dates. Income, receipts, refunds, waivers, interest and expenditure export as journal lines coded by plan, account and project, never twice. Reconciliation matches the register to the TechnologyOne reserve ledger and lists every exception.
- **Dashboard (DC-13).** Eight new tiles, each opening its own list and equal to the sum of it, filtered by plan, catchment and financial year.
- **Compliance worklist (DC-14).** Obligations due, securities expiring, money held too long, works behind schedule, levies overdue and the annual statement due, each with its own lead time, and one email per item to the responsible officer when email is switched on.
- **Audit history (DC-15).** Every contributions table now carries the audit trigger, and plans, levies, agreements, securities and projects have a history showing who changed what and when, with the before and after values.
- **Reports (DC-16).** Nine standard reports, each in Excel and PDF, each a published list in the Query Builder, and each can be emailed monthly.
- **Coverage notes and demonstration data (DC-17, DC-18).** MODULE-COVERAGE.md is corrected. On the demonstration council, Contributions Settings has a button that loads three plans, twenty developments, two agreements with a bank guarantee, eight projects, three years of history and a forecast.
- **Venue hours by day.** Business hours and after hours can now differ by day of the week (Hours tab of Edit venue). A day can use the default, have its own hours (Saturday morning business hours, say), or have no business hours at all, and the hire fee follows what that day actually is.
- **The row action menu no longer hides behind the grid.** The ⋯ menu is now drawn above everything on the page, so a sticky column header can no longer cover it and every item can be clicked.
- **Tagline and the Concierge.** The resident sign-in tagline now reads "Your council concierge, ready when you are". "Ask the assistant" is now "Ask the Concierge" throughout the resident app.

Migrations 0461 (the contributions schema, add-only) and 0462 (venue hours by day, add-only). New suite db/devcontribtest.js.

## Earlier update (yesterday's list checked on screen: build crm-2026-11-06a)

Every item on the 5 November evening list and the testing document was walked through again on screen, the way an officer or a resident would reach it. These are what that found and fixed.

- **Business hours, after hours and booking duration are on the Hours tab.** In 05d these were placed low on the Pricing tab, where nobody would look for them. They now sit on the Hours tab of Edit venue, under Operating hours. The event types a venue takes moved to the Details tab, beside Activity tags. The Pricing tab says where both have gone.
- **Business hours and after hours are split on the venue's own rate too.** The split into "Venue Hire Fee - Business Hours" and "Venue Hire Fee - After Hours", each with its quantity, only happened when a hirer category with an after-hours rate was chosen. A booking on the venue default rate, which is most bookings, came out as one line. It is now split whenever the venue names its business hours. A venue can also have its own after-hours rate (Pricing tab, "After hours $/hr"); left blank, after hours are charged at the hourly rate, so no amount changes.
- **Paying for a repeat booking straight after making it pays the whole series.** The payment step after "Make booking" offered the first date's invoice only. It now lists every date with its fee, and one card charge or cash payment pays them all, with a receipt against each date.
- **Several waste photos in one go.** The photo button opens the library for up to the number of photos still allowed (six in all), so a resident no longer has to go back once per photo.
- **Create a Request reads as the ordinary form.** It is titled "Create a request" and no longer carries the AI panel, which belongs to "Describe it and we'll sort it". The two buttons now open visibly different pages.
- **Parking: an address outside every permit area is told so as soon as the property is chosen,** at the top of the form, before anything else is filled in.
- **My Rates:** a property the resident rents is no longer shown as "the council is checking"; it says rates are shown to the owner. The direct debit card on Pay my rates now describes the three plans.
- **Help:** when the council has published no articles for residents, Help says so instead of "Nothing found" for every search. Articles appear once "Show to residents" is ticked on them in the Knowledge Base.

- **My Workspace no longer shows Tomas Leung.** The demonstration data linked the demo administrator's sign-in to the demo employee Tomas Leung, and a database loaded with that data kept the link. Migration 0460 releases that one demonstration link from any sign-in that is not Tomas Leung's own, and links the sign-in to its own staff record when exactly one current employee has the same email address. Otherwise My Workspace says the sign-in is not linked yet, and an administrator links it under Administration > Users & Roles > Edit user > Staff record. No real staff link is changed.

Migration 0459 adds the venue's after-hours rate. It only adds a column. Migration 0460 changes the one demonstration staff link described above and removes nothing.

## Latest update (the 5 November evening list and the testing document: build crm-2026-11-05d)

- **Venue times on the council's clock.** The venue module read hours, weekdays and times off the server's own clock. The live server runs in UTC, so a 16:30 booking came back as 03:30 am, bookings inside opening hours were refused as outside them, editing only the start time moved the booking to another day, and a series could land on the wrong weekday. Every venue time question is now answered in Sydney time (VENUE_TZ), whatever the server's time zone.
- **Business hours and after hours per venue.** Each venue can set Business hours (e.g. 08:00 to 17:00) and After hours (e.g. 17:00 to 22:00). A booking that runs across both is charged its business hours at the business rate and the rest at the after-hours rate, and the fee schedule shows each with its quantity. Left blank, the council setting applies as before.
- **Minimum duration and booking interval per venue.** The minimum event duration is set in minutes and the booking interval in minutes (15, 30, 60 and so on). The durations and start times offered, in the resident app and on the staff booking screen, follow them.
- **Repeat bookings as a whole series.** The quote, the payment step and the fees show every date with its own time, the hours are the number of dates times the hours of each, and each fee line is summed over the series. Paying from any date pays the whole series in one card charge, receipted against each date. Only start times free on every date of the series are offered. Staff can move a single date, or every date on one weekday, from the booking's new Series panel; nothing moves if any new time would clash. Reference numbers follow the order of the dates.
- **Several venues for a season.** The multi-space booking screen can repeat every space on every date of a season, with a Check and price button that shows which dates each space can take.
- **Venue bookings for residents.** Attendees over the venue's capacity are refused (staff can override on purpose). The booking cannot go on until "Have you allowed set-up and pack-down time" is Yes. The pay step shows the fees, the card surcharge and what the card is charged, with the bond apart. An approved booking that is not paid shows Awaiting payment. A day's booked times show above the availability calendar. Each venue can list the event types it takes, so a search for Rugby offers only those venues.
- **Waste bookings.** Up to six photos per booking, all shown to the resident and in the staff booking whether or not the items are on iWasteless. After booking or saving, the app goes straight to the booking.
- **Warnings beside the button.** On the forms with a footer button (Continue, Book, Save and the rest), the "fill this in" warning now shows directly above the button.
- **Direct debit.** Choose Annual rates, Quarterly instalments or Monthly (rates smoothing); the amount is asked for only for smoothing. One application can pay several properties. Migration 0457 adds the plan to the payment schedule, and the direct debit run takes the whole balance (annual) or what is due now (instalments).
- **Also from the testing document.** Create a Request opens with the category and type; Describe it opens with the description. A consultation that is open shows its feedback box near the top. A parking permit refusal shows at the top as soon as the property and permit are chosen. The arrow on a type-ahead list opens it.

## Earlier update (the 5 November list: build crm-2026-11-05c)

- **My Workspace shows the right person.** The demonstration data linked the "gloria" sign-in to Tomas Leung (E0110), and there was no screen to change it. Administration > Users & Roles > Edit user now has a **Staff record** field: link, change or unlink the employee a sign-in belongs to. The users list has a Staff record column. A sign-in holds one record at most, a record already linked to someone else is only moved after a confirmation, a terminated employee cannot be linked, and every change is in the audit log. A sign-in with no record is told so in My Workspace instead of "Loading".
- **Show password.** Every password box in both apps has an eye to show or hide what was typed. Stored integration keys are never sent to the browser, so the eye only ever shows what was just typed.
- **Dates are DD/MM/YYYY everywhere.** All 421 staff date boxes now show and accept DD/MM/YYYY whatever language the browser is set to, with the calendar on a button beside the box. The resident date box shows DD/MM/YYYY on every phone and browser, and its calendar has a year and month picker, so a date of birth takes three taps.
- **Shortcut rows line up.** Every row of shortcut buttons in the resident app (Account Details, Service Requests and the rest) is an even grid, two across.
- **Sign-up.** The street address is offered as you type. Mobile and phone numbers are stored in international form for SMS (+61 408 698 939, +61 2 9391 7172), with the mask applied as you type, in the resident app and on the server. Two new switches under Customers > Duplicate Detection, both off until a council turns them on: each new account must have its own mobile number, and residents must confirm their email address with a 6-digit code before they can use the app (refused while email sending is off).
- **Account Details.** Ticking Registered for GST asks for the business or trading name, the ABN (checked against the ATO check digits) and the company or entity name. A driver licence number asks for the state or territory and the expiry date. Migration 0456 adds these fields, and only adds.
- **Service requests.** The privacy notice starts collapsed under "Your privacy, Read more". One photo button, "Take a photo or choose from library", which on a phone offers the camera or the photo library.

## Earlier update (safe on the live server: build crm-2026-11-05b)

Checked against the release brief of 3 November 2026, now that LGERP runs on the live server.

- **The service worker.** apps/web/public/sw.js already lists /environment as never cached, and so does every built copy. The suite now finds every path the API serves outside /api (/environment, /health, /ready, /metrics and /metrics.json) and fails if any is missing from that list. The resident app has no service worker, so it needs no change.
- **Released migrations are frozen.** db/migrations-released.json records every migration already handed over (0001 to 0455). The gate fails if one is edited, renamed or removed, if a new one skips a number, or if a new one drops a table or column, truncates or deletes without "-- agreed with Nabil" on that line. A build that would make release.sh stop now fails here first.
- **Reset never touches another machine.** `node db/run.js reset` stops before connecting when its database is not on this computer, even with --yes. The live database can only be updated with migrate.
- **The council code stays DEMO** in the staff app, and the suite checks it.

## Earlier update (the deploy folder: build crm-2026-11-05a)

- **lgerp\deploy now ships in every build.** It holds deploy-live.bat, Deploy-LGERP.ps1 and release.sh, the scripts that send a build to the live server, plus a short README. Run `deploy\deploy-live.bat -Check` from the unzipped folder to see what would be sent. Packaging fails if any of these files is missing, or if release.sh picks up Windows line endings.

## Earlier update (the outstanding items: build crm-2026-11-04e)

- **Moving from Civica Authority (CRM-14).** A migration kit on Set Up Your Council brings the Name and Address Register (names, addresses, contact details and the names on each property) and the customer request history (requests, actions and notes) across from Authority. It comes with an extract specification to give the Authority administrator, blank files and an anonymised sample, tables for Authority statuses and request types, and a check that writes nothing. It loads through the existing Customers, Ownership, Service Request History and Notes steps, so every load can be read row by row and undone, and loading the same extract again updates rather than duplicates.
  - Names Authority already merged, and two spellings of one person at one address, become one customer. The same name at a different address is listed for an officer, not merged.
  - Properties are found by property number, then assessment number, then address. One that is not on the register is listed, never guessed.
  - The reconciliation counts the register after the load and compares sampled records field by field. The anonymised sample loads end to end and balances, and its requests show on Customer 360.
  - The guide, with the trial load and cutover runbook, is docs/LGERP-civica-authority-migration.md.
- **Fixed while building it:** re-loading an ownership file put every ended (historical) ownership in a second time. Ended roles are now identified by their dates too.
- **Council name and logo on any host.** The staff and resident apps took the council's name and logo only from the launcher's own server, so a copy hosted any other way (such as a hosted demonstration site) showed the product name and no logo while its colour was right. Both apps now take the name and the uploaded logo from the council's own API as well, and remember them for the next visit.
- **The Victorian breach statement, checked against OVIC.** Victoria has no mandatory breach notification for councils: telling OVIC is voluntary and strongly encouraged, as soon as reasonably possible. The 30 day figure belongs to OVIC's incident scheme for Part 4 bodies, which applies to a council only where it acts as a public entity (for example a Committee of Management or a cemetery trust). The breach register, its statement and the Victorian privacy guide now say exactly that, and a breach involving tax file numbers is flagged as mandatory under the Commonwealth Notifiable Data Breaches scheme in every state.
- **Appendix A confirmations** are recorded in docs/LGERP-appendix-a-confirmations.md: accessibility, encryption at rest, data residency, payment gateways and PCI scope, and Power BI, each with its evidence and what BTC or the council still confirms.
  - **Accessibility:** every resident screen was checked with axe against WCAG 2.1 AA. Two status labels were just under the contrast minimum and are fixed.
  - **Data residency:** the AI settings screen and the sub-processor list now say where AI text is processed, and the list names the contact centre, email in, records, webhooks and SAML integrations.
  - **Power BI:** new reporting views for request statuses, types and categories, complaints, calls, service levels and surveys, publishing only columns that identify nobody.
- **The coverage spreadsheet** has a CRM Specification tab covering CRM-01 to CRM-16 and Appendix A.

## Earlier update (rates that showed on the history but not on the balance: build crm-2026-11-04d)

- **Why a levy could show $0.00 owing.** A rates balance is the current rating year's charges, plus the unpaid rates carried forward from earlier years at End of Financial Year, less what has been paid. Two places let rates be put where the balance does not look, so a levy appeared on the assessment's rates history while the staff balance and the resident app both said $0.00 and offered nothing to pay:
  - **Raise charges** on an assessment, and the **Levy Run**, accepted an earlier year. The charges went into a year that was already closed and carried forward, so nobody owed them. An earlier year is now refused with a sentence pointing to **Supplementary Rates**, which works out the difference for each earlier year and raises it in the current year. On the assessment's picker an earlier year is greyed out, and the picker opens on the current year.
  - **Rating years** let an officer tick "This is the current rating year" on another year, or untick it, which moved the marker and carried nothing forward. That is now refused while the current year has rates in it; **End of Financial Year Process** is the way to move to the next year, because it carries the unpaid rates forward first.
- **A later year can still be raised in advance**, and the screen now says that its charges join the balance, and the resident app, when that year becomes current.
- **Raise charges now says what it did:** how much was raised for which year, and the balance it left.

## Earlier update (the live OpenText Content Manager connector: build crm-2026-11-04c)

- **Documents go straight into Content Manager (CRM-11).** A letter sent from a request, a photo or any other document filed in iConciergeCRM is created as a record in the council's Content Manager through its Service API. It goes in with its document, metadata, classification and security level, into the container for its customer, property, request or complaint. The record number comes straight back and shows on the item.
- **Set up in Administration, EDRMS, Content Manager (live):** the sign-in (a service account, or a token), where each kind of document goes (record type, classification, security level, container, and additional fields from a fixed list), a test button, the work list and every call made.
- **Never lost, never twice.** A document that cannot be sent waits and is tried again, each time twice as long as the last. After the last try it goes to the drop folder, or waits on the work list for a person, with the reason. A record Content Manager made but whose reply was lost is found again rather than created a second time.
- **Confidential documents wait** until the council says what Content Manager calls their marking, so they never arrive with the default access.
- **Related documents in Content Manager** on the customer, property, request and complaint screens: what was sent, with record numbers, and a live search, showing only records at a security level the officer is cleared for.
- **Only where it was switched on.** A copy of the database restored somewhere else sends nothing until it is switched on there.
- The Service API's address is set by the installer in the environment file (CM_SERVICEAPI_URL); the credential is typed on the screen and stored sealed. See CONTENT-MANAGER.md, including the acceptance check to run on the council's Content Manager test instance before go-live.

## Earlier update (branding reaches both apps: build crm-2026-11-04b)

- **A colour saved in the Brand screen now reaches the staff app and the resident app.** Both apps used to take the colour only from the copy their own small web server put on the page. Where that server could not reach the API, was started for another council code, or was not used at all (the built files served by another web server), a new colour never arrived. Both apps now also ask the API for the colour themselves.
- **The staff app changes colour the moment you press Save brand**, with no reload. Other open staff windows change when they are next brought to the front.
- **The resident app** opens in the council's current colour. A phone that last saw the old colour repaints straight after it opens.
- **The staff app now works for the council it was installed for.** It was sending every request, the Brand screen's save among them, to the council coded DEMO.

## Earlier update (photos, date fields, concession cards and the Victorian finance and HR authorities: build crm-2026-11-04a)

- **Resident photos show again.** On an install with more than one council, the phone asked for each photo without saying which council it belonged to, so the server refused it and every card said "Photo unavailable". The photo link now names its council (safely, because the link is signed over it). Photos taken in the app also get a small preview drawn on the phone, so the list no longer downloads every full-size photo.
- **Date fields work on a phone.** The number pad opens, the slashes go in as you type (27102026 becomes 27/10/2026), a date is not judged until its year is typed, the calendar has a year back and a year forward, and the six places that asked for a date typed as YYYY-MM-DD (booking several spaces, a payment arrangement, a repeat booking's end date, a fire safety statement and dates on My Account) now use the same date field.
- **The pensioner concession is a real application.** The "I am a Pensioner" tick saved nothing. My Account now asks for the card (Pensioner Concession Card or DVA Gold Card), its number, the name on it, its expiry date and the property, with a declaration; the resident sees it being checked, approved or declined and why. Staff check it on the customer's 360 view and approve or decline it, and approving sets the pensioner flag.
- **A parking concession comes with its card.** Ticking "I hold a pensioner or concession card" on a parking permit application now asks for the card's details, which the officer sees on the permit.
- **PROS 25/06 (financial and procurement records) and PROS 24/03 (human resources and employee records)** are transcribed from PROV's files and ship beside PROS 09/05 and PROS 07/01, in force only for a Victorian council.

## Earlier update (PROS 07/01 for Victorian councils: build crm-2026-11-03d)

- **PROV's common administrative functions authority (PROS 07/01) ships**, transcribed from PROV's file 0701var10.xlsx, beside PROS 09/05 and in force only for a Victorian council: 357 rows, 49 classes required as State archives, 53 periods from a named event and 133 for an officer to sentence.
- The functions PROV has moved to PROS 25/06 (financial management) and PROS 24/03 (human resources) are kept with PROV's pointer and switched off, so nothing can be sentenced to them.
- The class numbers the spreadsheet shortened (7.10 held as 7.1) are restored, and the generator refuses a file with a repeated number.
- **The contact centre** opens the caller's customer 360 view as soon as one customer matches the number, or one is picked.

## Earlier update (iConciergeCRM, the next iteration: build crm-2026-11-03b)

The product is now called **iConciergeCRM** on every screen, in the resident app and in the manuals. The zip is still **LGERP.zip**, and the launchers, ports and folders are unchanged, so it starts exactly as before.

Built from the iConciergeCRM CRM Build Specification v0.1 (BTC-SPEC-CRM-001):

- **Service levels on business hours (CRM-03).** Calendars, closure days, policies by type and priority, a stop-clock status, warnings, breaches and escalations, once each, by email.
- **Complaints, compliments and suggestions (CRM-02).** A register of their own, with stages, business-day timeframes, restricted categories (staff conduct, privacy), internal review and referral to an external body; residents lodge and follow them in the app.
- **Correspondence templates (CRM-05).** Merge fields, versions, missing values highlighted and refused, a PDF copy filed and logged.
- **Who viewed a record (CRM-13).** Every opening of a customer, request or document, with retention and a privacy report.
- **Help and information for residents (CRM-04).** Published community articles in the app and portal, suggested while reporting a problem, with resident feedback.
- **Search by meaning and suggested replies (CRM-06).** Across requests, complaints, articles and documents, filtered by what each officer may see; suggested replies built from the council's own articles and the property's details.
- **Triage (CRM-07).** Suggested priority, hazard, team and duplicates for every new request, accepted or changed by an officer, with acceptance rates.
- **Victorian configuration pack (CRM-08).** Title types, zones, bins (with glass), request types and articles for a Victorian council in one step.
- **The contact centre (CRM-01).** NICE CXone events signed and verified; the caller found by their number in under two seconds; a request raised or linked from the call; exactly one communication per call; reports by queue and agent with first contact resolution.
- **Email in (CRM-09).** Shared mailboxes read through Microsoft Graph become requests or complaints; replies with the reference join the same request; staff reply from the shared mailbox; automatic replies, loops, oversized and blocked attachments are set aside.
- **The survey after a request (CRM-10).** Up to five questions, a signed single-use link with no sign in, sampling and exclusions by type, low scores followed up by the team leader, results on the request and customer and reports by type, team and officer.
- **Victorian privacy (CRM-12).** A Victorian privacy document mapping the 10 Information Privacy Principles and the Health Records Act; collection notices in the app and portal by state; Victorian privacy incidents in the breach register for notification to OVIC. PROV's local government disposal authority (PROS 09/05, Variation 2) ships, transcribed from PROV's spreadsheet, in force only for a Victorian council.
- **The assistant (CRM-15).** Residents ask when their bins are collected, ask questions answered from published articles, and report a problem in conversation and get the request number; "talk to a person" hands over to staff. Staff get a summary of a customer's history and open items.
- **Outbound webhooks and SAML 2.0 (CRM-16).** Signed events within seconds of a change, with retries and a delivery log; staff sign in through a SAML identity provider, with roles from groups.

## Latest update (The published password stops being a way in, and five seams are called seams)

Two changes, and both are the same kind of change: the product stops saying something that
was not true.

### The shipped `gloria` / `lgerp` sign-in now forces a password change

Every delivered zip seeds one staff account that can sign in, `gloria`, with the password
`lgerp` and the administrator role. That password is printed in the README, in the
installation guide and in the test plan, so it is public knowledge. For an evaluation that is
exactly right. For a council that went live and never got round to changing it, it is a fully
privileged account on the rates register, the customer register, the HR records and the
document store, whose password anybody can read.

**What changed, per kind of install:**

- **A demonstration install** (Setup option 1, `Setup.bat -Demo`) is **unchanged**.
  `gloria` / `lgerp` signs in and works, every screen is full of data, the documentation is
  true, and the self-test suites still sign in with it.
- **A real council install** (Setup option 2, `Setup.bat -Clean`) signs in and then reaches
  **only** the change-password screen. `must_change_password` is enforced in `AuthGuard`, so
  the session reaches exactly `POST /api/auth/change-password`, `GET /api/auth/me` and
  `POST /api/auth/logout`; every other route answers **403** with *"You must change your
  password before you can use the system."* It is a server rule, so `curl` gets the same
  answer the browser does.
- **An existing install being upgraded**, where the password is still `lgerp`, gets the same
  screen at the next sign-in. **That is the feature working, not a broken upgrade.** Choose a
  new password and carry on; no data is touched.
- **An install whose password has already been changed is completely untouched.** Nobody is
  signed out of their own system for no reason.

**How the two profiles are told apart, and why an installer cannot skip it.** Seed
`0082_first_run_administrator.sql` clears the flag inside a `-- @demo-begin` fence, and
`node run.js seed --clean` strips every fenced region before the file runs. So a clean
install is the **absence** of a step rather than the presence of one. Databases that already
exist are reached instead by migration `0250_shipped_credential_must_change.sql`, which sets
the flag on that one username, and only while `crypt()` says the password is still the
published one. It reaches evaluation installs that are being upgraded on purpose: a council
that liked the evaluation and quietly started using it for real is the case it exists for.

The other end is closed too. The password policy refuses `lgerp` as a new password, because
it is five characters against a floor of eight and 'lgerp' is on the blocked
organisation-word list, so the published password cannot simply be chosen again on the way
out. Setup says before it finishes that the first sign-in will ask for a new password, and
the change-password screen says why: this is a published credential, not a fault and not an
expired password.

The account keeps everything else it had. It is still fully privileged and still the flagged
break-glass administrator that stops a misconfigured identity provider locking a council out.
The go-live checklist still reports it, and still says to create a named administrator and
stand this one down, because an action taken as `gloria` has nobody's name on it.

### Five integrations are seams, and two of them were not honest about it

A **seam** is built to the shape an integration would plug into, with the last hop missing.
The data model, the screens and the record-keeping are real; the connection to the outside
party is not. An audit of what the product claims against what it does established that
**five** things are seams, not three, and that two of them were reporting success for
something that had not happened.

- **STP lodgement.** `lodge()` used to set `status='lodged'` with a `submission_id` it
  generated itself with `gen_random_uuid()`, behind a green **Lodged** chip. Nothing was ever
  transmitted to the ATO, and there is no SBR channel, no Sending Service Provider credential
  and no registered DSP software id in this product. An employer must report on or before
  each payday, so that chip told a council it had met a legal obligation it had not met, and
  put an invented identifier in the field an auditor reads as the ATO's receipt. It now
  prepares the Phase 2 pay event, exports a worksheet in the order the ATO form asks for the
  figures, and records a lodgement **only** against a receipt reference an officer types in
  after lodging through the council's own channel. The statuses read "Prepared, not lodged"
  and "Lodged by the council", and rows an earlier build marked lodged became "Lodgement not
  verified", with a note to check with the registered channel, rather than being quietly
  reworded into a second claim. Migration `0251`.
- **SMS.** The simulator was always honest; `deliverOne` then wrote `status='delivered'` over
  its result, and the recipients screen showed a green **Delivered** pill under the heading
  that answers "did the texts go out?". No text message has ever reached a phone from any
  install of this product. New rows carry the status `simulated`, and the compose and
  recipients screens say in words that no phone rang. Historical rows are deliberately left
  as they are, because nothing here can tell a simulated row from one written by a gateway a
  council wired into a build we do not have. Migration `0252`.
- **Speech to text** was already honest, and is the standard the other four should have been
  held to. With no provider configured, a transcription request records the intent, leaves
  the transcript `awaiting_provider` and tells the officer to paste or upload one instead.
- **NSW Planning Portal outbound.** Inbound is real and idempotent on the PAN. Nothing calls
  the Portal in the other direction. The settings screen used to end "live two-way
  synchronisation requires your council's credentials", which reads as a promise that pasting
  an API key turns synchronisation on. It now separates the two halves and says the outbound
  one does not exist.
- **Native app binaries.** The per-council manifests, identity, icons, asset pipeline,
  validator and build tooling are real. Producing the binaries needs Expo's cloud builds and
  each council's own Apple and Google developer accounts. What ships in the zip is the
  resident PWA, which is what residents use today.

`MODULE-COVERAGE.md` is the module-by-module map, and `GO-LIVE.md` item 8 is what to say to a
council. Also in this build: `SETTINGS-REFERENCE.txt` now documents
`LGERP_KEYRING_BACKUP_LOCATION`, the setting where a council records the off-machine location
of its encryption keyring, which the go-live readiness check reports on.

## Previous update (Special Event Bins worked example + a friendlier builder)

Makes the fee-structure builder easy to use, with a finished example you can open and learn from, and a
thorough category scaffold — and keeps **every** fee in the Fees module.

**A ready-made worked example.** The **Special Event Bins** structure is now seeded out of the box: open
Fees & Charges → **Fee Structures** → *Special Event Bins* and it's already built — drivers *bins* and
*collections*, components *Bin hire* ($22/bin), *Collection / admin* ($45/collection), *Delivery & pickup*
($60 flat) and a *$200 bond* — with its four fee items sitting in the Fees catalogue under a new **Waste &
Cleansing** category. Enter 14 bins / 3 collections in Preview and it prices to **$503 fee + $200 bond**.

**Create fees without leaving the builder.** The old flow forced you to go and create the underlying fee
items in the catalogue first, which is why the "pick a fee" list was empty and you got stuck. Now each
component has a **➕ Create a new fee…** option — enter a name, amount and GST and it saves a real fee item to
the Fees module and selects it, right there. The fee list is also filtered to the structure's module so it
stays short and relevant, and there's a short "How it works" panel at the top.

**Thorough modules & categories.** The module list and seeded fee categories now cover the full council span —
Planning Certificates, Development & Planning, Building & Construction, Companion Animals, Environmental
Health & Food, Waste & Cleansing, Venue & Facility Hire, Water/Sewer/Trade Waste, Ranger/Parking/Impounding,
Cemeteries, Library & Cultural, Children's & Family Services, Tourism/Events/Caravan Parks, Roads &
Infrastructure, and Governance & Information (GIPA) — so there's a home for every fee, all in the Fees module.

Backend: seed `0058_fee_structure_special_event_bins.sql` (the worked example + its fee items + the category
scaffold). Verified by the Fees suite — the seeded example prices to $503 + $200, the category scaffold is
present, and the Special Event Bins fees live in the Fees module — **all 24 suites green**. (A live builder
screenshot is still pending — the sandbox is currently killing background servers — but the seeded example and
engine are fully test-proven, and you'll see it as soon as you open the app.)

## Previous update (Composable fee structures — build complex charges in the fee schedule)

You can now build complex, quantity-driven charges entirely in the fee schedule — no code — and price
anything through one engine. Proven with the **Special Event Bins** example.

**What a fee structure is.** A named, reusable charge made of typed **components**: *flat*, *per-unit × a
driver*, *banded* (tiered rates), *percentage* (of the running subtotal), and *bond* (refundable). Each priced
component draws its rate + GST + financial-year versioning from an adopted Fees & Charges item, so amounts
stay council-adopted. A structure also declares its **drivers** — the quantities the booking form collects
(bins, collections, hours, …). Per-unit/banded components support a **free allowance**, and **min/max** caps.

**The Special Event Bins example, built as configuration:**

| Component | Type | Driver | Rate |
|---|---|---|---|
| Bin hire | per-unit | bins | $22 |
| Collection / admin charge | per-unit | collections | $45 |
| Delivery & pickup | flat | — | $60 |
| Bond | bond | — | $200 |

Priced for **14 bins over 3 collections** → 14×$22 + 3×$45 + $60 = **$503 fee** (GST extracted), plus a
**$200 bond** held separately. This is exactly the two things the old form couldn't do — **more than 10 bins**
and **more than one collection** — now just driver values, not hard caps.

**The builder.** Fees & Charges → **Fee Structures**: add drivers, add typed components (pick the fee item
for the rate, set free-allowance/min/max, define bands for tiered pricing), and a **live preview** prices the
whole structure from driver values as you go.

Backend: migration `0143_fee_structures.sql` (fee_structure + drivers + components + bands); a single
`computeFeeStructure(structureId, drivers)` engine used by the builder preview and (next) by consuming
modules; full CRUD + a preview endpoint. Proven by the Fees suite — **11 new checks** verify the Special
Event Bins breakdown ($503 + $200 bond, GST correct), banded pricing (10×$22 + 4×$18 = $292), a free
allowance (3−1 collections), and a percentage loading — **all 24 suites green**. The builder UI type-checks
and builds; a live screenshot is pending (the sandbox is currently reaping the API between runs), but the
engine it drives is fully test-proven. Next: wire it into the waste booking flow (uncapped bins + repeatable
collection dates raising the invoice) so Special Event Bins is live end to end.

## Previous update (Concessions & manual pricing, and supplementary invoicing)

Block 2 of the staff-side plan: discretionary pricing (concessions, waivers, manual override) and collecting
extra when a paid booking is amended upward.

**Concessions, waivers & manual override.** A booking's create/edit drawer now has a **Concession / price
adjustment** panel: apply a **concession %** (e.g. pensioner or community discount) off the hire + supervision
charge, or a **manual fee** that replaces it, each with a reason. It shows as its own line on the live fee
breakdown, the invoice and the receipt, and flows through create → approve → invoice → the register total.

**Supplementary invoicing for a paid price rise.** Previously, raising the price of a *paid* booking was
blocked. Now the extra is raised as a **supplementary "amendment" invoice** that's collectible straight from
the booking — the Payment panel shows the amendment balance, and Take payment settles it. (A price *drop*
still auto-refunds the difference, from Block 1.)

Backend: migration `0142_venue_concession_supplementary.sql` (concession %, manual override, computed
discount, and the amendment-invoice link); `computeFeeBreakdown` applies the concession/override as a
discount line; the create/edit/approve/breakdown paths and the register total all honour it; `bookingFinance`
surfaces the supplementary invoice and combined outstanding, and `takeBookingPayment` collects whichever
invoice has a balance. Verified in a headless browser (a live "Concession (50%) −$55.00" line) and by the
suites — new coverage proves the concession flows to the invoice + register, a manual override lines up, and
a paid price rise raises and collects a supplementary invoice with the ledger reconciling throughout.
**All 24 suites green.**

## Previous update (Money-out: refunds, cancel-with-refund, and edit re-pricing)

The first block of the staff-side completeness work — the "money-out" hole. Refunds are now booking-native,
cancellations can return the hire fee, and editing a paid booking down auto-refunds the difference.

**Refund from the booking (full / partial / custom amount).** The booking's Payment panel now shows a
**Refund** control: refund the whole hire fee, a part of it, or a custom amount, with a reason. It reverses
the payment to the general ledger, records a refund receipt in the register, and refunds back to the method
the hirer paid with. The panel lists each payment and refund clearly, and the ledger still reconciles.

**Cancel with a refund.** Cancelling a paid booking now offers to refund the hire fee in the same step
(alongside the bond, which already auto-refunds), with an optional **cancellation fee** retained — either the
council default or a per-cancellation override. A new **Cancellation fee (%)** setting sets that default.

**Editing a paid booking re-prices safely.** Shortening or otherwise lowering the price of a paid booking is
no longer blocked — it now **auto-refunds the difference**. Raising the price on a paid booking is still held
back with a clear message (it needs a fresh charge — take it as a new booking), pending supplementary
invoicing in a later block.

Backend: migration `0141_venue_refunds.sql` (cancellation-fee setting); `refundBookingPayment` +
`refundFeeAmount` reuse the tested payments-refund engine so the GL reversal and register entry stay
consistent; `cancel` gained an optional hire-fee refund; the edit path auto-refunds a downward change.
Verified in a headless browser (the refund panel on a paid booking) and by the suites — new coverage proves
full/partial/custom refunds, over-refund rejection, cancel-with-fee, the downward-edit auto-refund, and that
the register reconciles to the GL throughout. **All 24 suites green.**

*Still to come in the staff-side plan:* concessions/waivers & manual price override; supplementary invoicing
for price rises on paid bookings; branded tax-invoice / receipt / refund PDFs; structured cancellation reasons
& money-action permissions; add/remove a single occurrence in a series; revenue/occupancy reporting;
booking notifications; instalment plans; and the hire agreement — then bringing the resident app up to the
settled subset.

## Previous update (Payment feedback + test cards, and fully editable bookings incl. series)

Fixes the "nothing happens when I press Process Payment", makes the gateway testable end-to-end, and makes
bookings genuinely editable — every field, single or recurring, on both the staff and resident side.

**Why the payment seemed to do nothing.** The card entered had an invalid expiry (month 99), so it never
reached the gateway — but the only error appeared at the very top of the screen, off-screen on a phone. Now
a clear red message appears **right above the Process Payment button** ("Enter a valid expiry month (01–12)",
"Your card was declined — …", etc.), on both the resident app and the staff panels. The month is validated
1–12 before the button enables.

**Testing end-to-end without a live bank.** We can't obtain a BPOINT merchant/UAT account (that's issued by
CommBank to the council), so the gateway keeps its **simulator** mode — but it now recognises the published
**BPOINT test cards** so a full authorise → receipt → GL flow can be run today: e.g. Visa
**4111 1111 1111 1111** or Mastercard **5123 4567 8901 2346**, any future expiry, any CVN. To rehearse a
decline, use a card ending **0008** (insufficient funds) or CVN **000**. The staff card form shows this hint
in test mode. When the council has UAT/live credentials, switch the gateway to **Live** and enter them — no
code change.

**Edit everything about a booking (staff).** The Edit drawer now lets you change the **venue, hirer, fee
tier, date/time and every detail** — not just the notes. Changing anything that affects the price **re-issues
the (unpaid) invoice** automatically and adjusts the held bond; a booking that already has a **payment** is
protected — you're told to refund or cancel & rebook rather than have paid money silently move.

**Edit a recurring series, your way.** Editing an occurrence of a repeating booking now offers calendar-style
scope — **This occurrence**, **This & following**, or **All occurrences**. Shared changes (venue, hirer, fee,
event details, and the time-of-day) apply across the chosen scope while each occurrence keeps its own date;
any occurrence that can't change (e.g. already paid at a different price, or a clash) is skipped and reported.

**Residents can edit their own bookings.** The resident app now has an **Edit booking** button that opens a
screen to change the event name, date, start time and duration — with the same **This / This & later / All**
scope for a repeating booking — re-checking availability and re-pricing safely.

Backend: `saveBooking` now routes edits to a full `updateBooking` (venue/hirer/fee/time + re-price + invoice
re-issue + bond adjustment) and an `editSeries` (scoped propagation); a portal `venue-bookings/:id/edit`
endpoint with ownership checks; `getBooking` exposes the series id; the gateway validates expiry and accepts
the BPOINT test cards. Verified end-to-end in a headless browser (staff full edit incl. series scope; resident
edit; mobile decline feedback) and by the suites — new coverage proves venue/hirer/time edits re-issue the
invoice, a paid booking blocks price changes, and series scope updates the right occurrences. **All 24 suites
green.**

## Previous update (BPOINT payment gateway + resident booking fixes)

Wired up the **BPOINT (Commonwealth Bank)** payment gateway so card payments are actually
authorised and reconciled, on both the **staff** and **resident** sides — plus two resident-app fixes.

**BPOINT gateway (server-side / Direct Post).** Card payments now go through a real gateway adapter.
A council configures BPOINT under Payments → Gateways: an operating **mode** (Simulator or Live), the
**merchant number, username, password and API URL**. It ships in **Simulator** mode so payments can be
validated immediately without a bank — the simulator deterministically approves cards and, on demand,
declines them (a card ending 0008 = insufficient funds, CVN `000` = CVN failure, an amount ending in
`.51` = do-not-honour) so the decline path can be exercised. Switch the gateway to **Live** and enter the
credentials and the same flow calls BPOINT for real. Card number and CVN reach the bank in memory only —
**only the card type + last 4 are ever stored**; the gateway password is stored write-only and never
returned to the browser.

**How it flows.** Taking a card payment now authorises with the gateway first: on approval the payment is
written to the payments register with the bank **auth code + receipt + transaction number**, the AR invoice
is settled and the general ledger posts (Dr Bank / Cr Debtors, plus the card surcharge). On a **decline**,
nothing posts — the attempt is recorded as `declined` for the audit trail and the invoice stays unpaid, and
the operator sees the bank's reason. This is live in the staff **Make booking → take payment** step, the
staff booking **Payments** panel, and the **resident app**.

**Staff card entry.** The take-payment panels now collect the full card (holder, number, expiry, CVN) with
the brand auto-detected, the 0.7% surcharge previewed, and a note that it's processed through BPOINT.

**Resident app — "Have you allowed additional set up and pack down time in your booking duration?"** The
booking question was reworded from "Do you need additional setup / packdown time?" to make clear the resident
should include that time *within* their chosen duration.

**Resident app — payment screen.** Rebuilt the card screen so it renders cleanly on a phone: a clear
*Amount payable* row, card-brand chips (no longer mis-highlighting when empty), and a tidy three-column
**Expiry MM / Expiry YY / CVN** layout that no longer overflows. It now sends the card to BPOINT via the
API and shows the bank's decline reason if the card is refused.

Backend: migration `0140_payment_gateway_bpoint.sql` (gateway `mode` + BPOINT config); a new
`GatewayService` (BPOINT REST adapter + simulator); `venue.takeBookingPayment` and the resident
`payVenueBooking` both authorise through it. Verified end-to-end in a headless browser on **both** sides
(staff card approved + declined; resident app paid VH0020 through BPOINT, invoice settled) and by the test
suites — a new gateway section proves an approved card writes to `payment_transaction` with the BPOINT
references and posts to the GL, a decline records without posting and leaves the invoice unpaid, and the
register still reconciles. **All 24 suites green.**

## Previous update (Staff "New venue booking" — days-of-week, cleaner date/time, tidy Yes/No, Make booking + take payment)

Four corrections to the staff **New venue booking** drawer, so making a booking at the counter is quick and
matches the way staff actually work.

**Pick the days of the week for a weekly booking.** When you tick **Repeat this booking** and choose
**Weekly** (or **Fortnightly**), a row of weekday pills appears — **Mon Tue Wed Thu Fri Sat Sun** — so a
class that runs, say, every Tuesday and Thursday is booked in one go. Each generated date is
availability-checked; any that clash are skipped. If you don't pick any days it falls back to the booking's
own weekday, exactly as before.

**A cleaner date & time picker.** The clunky combined date-and-time control is gone. There's now a plain
**Date** field and separate **Start** and **End** drop-downs in tidy 30-minute steps, with a live
**duration** read-out. Because End is its own field the old "end before start" trap can't happen — the
form only enables *Make booking* once End is after Start.

**Tidier Yes/No questions.** The additional-details and custom Yes/No questions (special event,
application-fee-paid, insurance-meets, alcohol served, and any council-defined ones) now sit as clean
labelled rows with a single **Yes / No** toggle on the right, instead of the cramped controls before.

**"Make booking" — and take payment in the same flow.** For a staff member the primary button now reads
**Make booking** (not "Submit request"). After making it, the booking is approved and the drawer moves
straight to a **take-payment** step — pick **Credit Card** or **Cash**, the amount pre-fills to the invoice
balance, the **0.7% card surcharge** is previewed automatically (cash carries none), and only the card type +
last 4 digits are stored. You can **Process payment** there and then, or **Finish without payment** — no need
to go back through the action menu. (Placing a **tentative hold** is still available where the venue allows.)

This was a staff-web change only (no API/schema changes). Verified end-to-end in a headless browser: the
weekday pills show for weekly/fortnightly, the date + start/end drop-downs enforce a valid range, the Yes/No
rows render, and **Make booking → take payment** creates the booking, raises the invoice and records a
payment (with the surcharge preview). Tests: **all 24 suites green** (Venue Hire 158, Resident Portal 116).

## Previous update (Edit action + iConcierge-style recurring series)

**Edit a booking from the register.** The Search Bookings action menu (⚙) now matches iConcierge's —
**Edit, Approve/Confirm/Decline, Fees, Payments, Confirmation (PDF), View, Delete/cancel**. "Edit" opens
the booking's details in an editable drawer (subject, event type, attendees, date/time, contact and custom
fields); venue, hirer and fee category are shown read-only there (cancel and rebook to change those).
"Fees" and "Payments" jump straight to those sections, and Payments auto-opens the take-payment panel.

**Recurring bookings now work exactly like iConcierge.** A recurring series shares **one reference number**
(the first occurrence's) and each occurrence is **numbered 1..N** in the Recurrence column — instead of a
separate reference per date. Crucially, the **one-off fees (bond, application, public-liability insurance)
are charged only on the first occurrence**; every later occurrence is hire + supervision only. So a weekly
"Dance Classes" series shows one reference across five rows (↻ 1…↻ 5), with a higher total on occurrence 1
and the per-session rate on the rest — matching the iConcierge grid.

Backend: migration `0139_venue_series.sql` (series number, occurrence number, one-off-fees flag);
`computeFeeBreakdown` honours the one-off-fees flag; `saveRecurringBooking` shares the reference and numbers
occurrences; `listBookings` returns the shared reference + occurrence number and the register total now
reflects each occurrence's true cost. Verified end-to-end in a headless browser (the series renders under one
reference with occurrence numbers, and Edit opens and saves). Tests: **Venue Hire 158**, **Resident Portal
116** — **all 24 suites green.**

## Previous update (Staff side: Search Bookings register, create flow, card surcharge, confirmation)

Focused on the staff experience, matching the iConcierge "Search Bookings" screen, the action menu and
the multiple booking paths — and improving on them.

**Search Bookings register.** The staff bookings grid now carries the iConcierge columns — Reference,
Recurrence (↻ Series), Customer, Venue, Subject, Received, Start, End, **Total**, Status — each with a
column filter, sortable headers and a column manager. The per-row **action menu** (⚙) now offers the full
set: Open, Confirm hold → request, Approve, Confirm, Decline, Take payment, **Download confirmation (PDF)**
and Cancel (with a confirm dialog), each shown only when it applies to that booking's status. The toolbar
adds **Excel** (CSV) and **PDF** (print) export of the register.

**Create a Booking.** The staff create form now captures the **Hirer category** (fee tier), the customer
(hirer), and the Additional-Details questions (special event, application-fee-paid, insurance-meets), and
shows the same **itemised, banded fee breakdown** the resident sees — so staff-created bookings price
identically to self-service ones.

**Credit-card surcharge.** Card payments now attract a council-configurable surcharge (default **0.7%**,
under Venue Bookings → Settings), computed automatically on the amount and shown before you take the
payment — matching iConcierge's "0.7% credit card surcharge applies to all transactions made by a credit
card". Cash and other methods carry no surcharge.

**Booking Confirmed document.** Every booking can produce a printable **Booking Confirmed** document (Save
as PDF) — customer, debtor number, reference, venue, times, the itemised fee table including any card
surcharge, and the total — matching the iConcierge confirmation PDF.

Backend: migration `0138_venue_card_surcharge.sql`; `listBookings` returns a per-row total + recurrence
flag; `bookingConfirmation` assembles the confirmation; the card surcharge auto-applies in
`takeBookingPayment`. Verified in a headless browser (staff grid + create form render cleanly, no errors).
Tests: **Venue Hire 149**, **Resident Portal 116** — **all 24 suites green.**

## Previous update (Critical freeze fix + fee-schedule wiring + Venue Types & "Show all")

**The freeze is fixed.** The production web build was minifying away class names, which broke the way
the app registers its native modules on the web — so the app failed to start (blank/frozen screen). A
Metro config that preserves class and function names fixes it; the app now mounts and the whole booking
flow runs end to end. Verified in a headless browser from login → search → wizard → payment: the itemised
fee table, banding, and payment options all render, with no console errors.

**Fee categories are now wired to the adopted fee schedule.** Each rate on a fee category (venue hire and
supervision for business/after hours, plus application and insurance) can be linked to a fee item in the
Fees & Charges module — the amount then comes from the current financial-year fee schedule and updates
automatically when the council adopts new fees. Leave a rate unlinked to use a manual amount. Staff set
this up under Venue Bookings → Settings (each fee category shows the live resolved amount next to a link).

**Venue Types are now a managed list, and "Show all" works everywhere.** Venue type joins Facility type and
Event type as a managed lookup (staff manage it under Venue Bookings → Venue Types), seeded with a full list
(Hall, Meeting Room, Theatre, Reserve, Sportsground, Oval, Field, Room, Pavilion, Park, …). Every one of the
three search filters now carries a **"Show all"** option that means "don't filter on this", so a resident can
list every venue. The search also matches Facility type against a venue's amenities by name, and Hall/Meeting
Room have been moved out of the Facility list (they're venue types), so searches return sensible results.

**Fixed a booking bug:** custom-field answers were only being coerced correctly on some paths; the alcohol
Yes/No and the responsible-person field now save reliably on first creation (confirmed in the live flow).

Backend: migrations `0136_venue_type_lookup.sql`, `0137_fee_category_schedule.sql`; `computeFeeBreakdown`
resolves linked fee items from the adopted schedule; `metro.config.js` preserves class names for the web
build. Tests: **Venue Hire 140**, **Resident Portal 116** — **all 24 suites green**, plus a full headless-browser
smoke test of the resident booking flow.

## Previous update (Fixes + banded fees, venue photos, styled card payment)

Fixes first, then the four approved improvements — all working on both the resident and staff sides.

**Fixes.**

- **Event Types and Facility Types reseeded** to the council's real taxonomy (18 event types incl.
  Meeting, Business Function, Religious Service and the sports; 20 facility types incl. Air conditioning,
  Kitchen, Disabled Access, Parking). The venue search's Facility Type now matches a venue's amenities by
  display label, so searches return sensible results.
- **The "Alcohol will be served" question is now a Yes/No**, not a free-text box — and Yes/No is a proper
  custom-field type staff can pick in the venue field designer. It renders as a Yes/No on both the resident
  app and the staff booking form.
- **Payment now always works from every path.** Choosing "Pay now" or "Pay within 2 hours" always lands on
  the booking's payment screen — the same behaviour whether you reached it via Browse or Search, and for
  recurring bookings too (previously a recurring booking silently returned you to the list).
- **Fixed a data bug:** custom-field answers (like the alcohol question) were not being saved when a booking
  was first created — only on later edits. They are now stored on creation.

**The four approved improvements.**

- **Fee Categories are banded into Business Hours vs After Hours.** Each tier carries a per-hour hire and
  supervision rate for business hours and (optionally) after hours; the booking is split at the council's
  business-hours window (set under Settings) and itemised as "Venue Hire Fee - Business Hours",
  "…- After Hours", and the same for supervision — exactly like iConcierge.
- **Application and insurance fees can be set per Fee Category** (overriding the venue's), so a commercial
  tier can charge differently to a casual one.
- **Venue photos on the booking cards** — the resident's My Venue Bookings cards now show the venue image.
- **A styled "Credit Card Details" payment screen** matching iConcierge (card-brand badges, Total Amount,
  Card Holder Name, Card Number, MM/YY expiry, CVN, Process Payment). As always we store only the card type
  and last four digits — never the full number.

**Staff parity.** Staff manage Fee Categories (business/after-hours rates + per-tier application/insurance
fees) and the business-hours window under Venue Bookings → Settings; the staff booking drawer shows the same
banded itemised breakdown the resident saw, plus the fee category, via a shared calculation.

Backend: migrations `0134_venue_types_reseed.sql`, `0135_venue_fee_bands.sql`; a single shared
`computeFeeBreakdown` now quotes, stores and invoices every booking (banded, category-aware) so the numbers
always agree. Tests: **Venue Hire 134**, **Resident Portal 116** — **all 24 suites green.**

## Previous update (Browse-venue booking, Fee Categories, itemised fees + 5 UX improvements)

Two things in this release: the approved usability improvements, and matching three more
iConcierge processes (browse-venue booking, viewing confirmed bookings, viewing tentative bookings)
— on both the resident and staff sides.

**Fee Category + itemised fee breakdown (new, matches iConcierge exactly).**

- The booking form now has a **Fee Category** (hire tier) dropdown — e.g. *Casual Hire - Venue*,
  *Commercial Hire - Venue*. Each category carries a per-hour **venue-hire rate** and an optional
  per-hour **supervision rate**. Staff manage these under Venue Bookings → Settings.
- The Payment step now shows the **itemised fee table** iConcierge shows on its "Tentative Booking
  Created" screen: Venue Hire Fee, Supervision Fee, Application Fee, Public Liability Insurance Fee
  (with the "waived if cover of $X is provided" note) and Bond — each with quantity, GST-inclusive
  amount and GST component, then a **Total Fee**. The refundable bond is included in the grand total
  and flagged as refundable. The same breakdown appears in the staff booking drawer.
- Approving a booking now raises one invoice with a line per applicable fee, including supervision.

**The five approved usability improvements.**

1. **Live running price** — an estimated total now shows on the Date/Duration and Time steps, before
   the resident commits to a slot.
2. **Taken slots are greyed out** on the Time step (struck through, non-selectable) with an
   "N of M start times available" count, instead of simply hiding them.
3. **Event type and attendees carry through** from the search criteria into the booking wizard.
4. **Auto-saved draft** — a half-finished booking is saved per venue and restored if the resident
   leaves and comes back; it's cleared once the booking is made.
5. **PDF (or photo) insurance upload** — the certificate of currency can now be a PDF, not just a photo.

**More iConcierge processes matched.**

- **Browse-venue booking** — booking from the venue gallery ("Book this venue") flows into the same
  wizard; the Date & Duration step carries the Fee Category, attendees and event description.
- **My Venue Bookings / Tentative Venue Bookings** — the bookings list now mirrors iConcierge's two
  modes: *My Venue Bookings* (confirmed/live) with a **Tentative Bookings** toggle, and *Tentative
  Venue Bookings* with a **Confirmed Bookings** toggle back.

Backend: migration `0133_venue_fee_category.sql` (fee-category table + booking fee-category/supervision
columns); `bookingCosts` now returns an itemised `lines[]` + grand total; `availableTimes` returns
`allSlots` with a `taken` flag; fee-category endpoints on staff + portal. Tests: **Venue Hire 124**,
**Resident Portal 113** — **all 24 suites green.**

## Previous update (Full iConcierge "search venue" booking flow — end to end)

The resident venue booking now follows the exact iConcierge **search venue** process, step by step,
with the engine rebuilt underneath to be metadata-driven and to keep the money tied to the ledger.

- **Venue Selection → Venue Booking Details.** Choosing *Search* now asks for **Venue type** (e.g. Hall,
  Meeting room, Theatre), **No. of attendees**, **Event type** and **Facility type**, then returns only the
  venues that fit. Venue type = the venue's category; Facility type = an amenity; attendees must fit capacity.
- **Booking wizard in four steps** (with a progress bar), matching iConcierge:
  1. **Date & Duration** — Event description, Event date (calendar), **Event duration** dropdown (30-min
     increments), *additional setup/packdown time?* and *recurring?* (Outlook-style day picker).
  2. **Booking Time** — a list of **available start-times** for that date at the chosen duration; slots that
     clash with existing bookings are never shown.
  3. **Additional Details** — *special event?*, *application fee already paid?*, and **public-liability
     insurance**: the venue's minimum cover is shown, the resident confirms whether their cover meets it and
     can **attach a certificate of currency**.
  4. **Payment Selection** — a full cost breakdown (hire fee + application fee + insurance fee), then
     **Pay now and confirm**, **Pay within 2 hours to confirm**, or **Cancel**.
- **Per-venue fee/insurance config (staff web).** Each venue now carries an **application fee**, an
  **insurance fee** (added when cover doesn't meet the minimum) and a **minimum public-liability** amount.
  Approving a booking raises a single hire-fee invoice with a line for each applicable fee (GST-inclusive),
  and the booking's new attributes appear in the staff booking drawer.
- **"Pay within 2 hours" is a real hold.** The booking is confirmed and invoiced immediately with a 2-hour
  pay-by deadline; an `expire-payments` sweep cancels it and frees the slot if it isn't paid in time (mirrors
  the existing tentative-hold sweep).

Backend: migration `0132_venue_booking_flow.sql`; new `availableTimes`, `bookingCosts`,
`expirePendingPayments` on the venue service; portal endpoints `venues/:id/times`, `venue-costs`, and
criteria filtering on `venues`. Tests: **Venue Hire 115**, **Resident Portal 108** — **all 24 suites green.**

## Previous update (Venue search type-ahead + Event type; 30-min time dropdowns)

- **Search-for-a-venue is now type-ahead.** Venue name, Facility type and the new **Event type** field
  each let you start typing and pick from matching suggestions. Choosing an event type carries through
  to the booking.
- **Booking times are dropdowns in 30-minute increments.** Instead of a number-of-hours box, the
  booking screen now has a **Start time** and **End time** dropdown (every 30 minutes), so venues that
  book in half-hour slots work correctly; the duration is shown below.

Mobile-only — no API or database changes; all 24 suites remain green.

## Previous update (Venue: availability calendar, date picker, book by hours)

- **Check venue availability shows a calendar.** From a venue’s action sheet, “Check venue availability”
  now opens a month calendar. Days with bookings show a dot; tap a day to see the taken time-slots.
  Residents see only that a slot is **Booked** (times only) — never who booked it or the event; staff
  keep the full detailed calendar in the web app.
- **Pick a date from a calendar.** When booking, the Date field now drops down a calendar to choose the
  day (past days are disabled) instead of typing it.
- **Book by hours, not “rate”.** The booking form now asks for a **start time** and the **number of
  hours**, and shows the end time and hourly price — no more choosing a rate basis.

Tests: Resident-Portal **99** (de-identified availability calendar). **All 24 suites green.** No new tables.

## Previous update (Venue flow reworked to match iConcierge)

Reshaped the resident venue experience to follow iConcierge step by step:

- **Venue Bookings opens “My Venue Bookings” first** — your existing bookings, with **Browse Venues**,
  **Create Booking** and **Tentative Bookings** across the top (Tentative filters to your held bookings).
- **Browsing a venue gives you options.** Tapping a venue now opens a sheet: **Book this venue**,
  **Check venue availability**, and **View venue photos & details** — instead of jumping straight in.
- **Create Booking → Venue Selection.** You choose **Select a venue** or **Search for a venue** (filter by
  facility type, capacity, name), pick one, and go on to the booking details.
- **Outlook-style recurrence.** Repeating a booking now works like Outlook: choose Daily / Weekly /
  Monthly, “repeat every N”, and for weekly pick the **days of the week** (S M T W T F S), ending after a
  number of times or by a date. Each generated date is availability-checked; clashes are skipped and
  reported.
- **Pay straight away — no waiting for the council.** A resident completes the whole booking and pays in
  the app immediately, even for venues that would normally need council sign-off. (Tentative holds are the
  deliberate exception — they’re a “hold now, decide later”.)

Tests: Venue-Hire **103** (weekly-on-selected-days series), Resident-Portal **98** (pay without approval,
event/facility lookups, day-of-week recurrence). **All 24 suites green.** No new database tables this time.

## Previous update (Venue bookings in the resident app — browse, book, recur & pay)

Residents can now book venues from the app, end to end — and staff got recurring bookings too.

- **Browse & book venues in the app.** The Venue Bookings module in the resident app now opens a real
  Fields & Venues browser (photo, capacity, amenities, search), a venue detail page, and a booking
  screen with date/time, charge basis, event details and a live availability + price check. My Venue
  Bookings lists the resident’s bookings with status and lets them view each one.
- **Recurring bookings.** A booking can repeat weekly, fortnightly or monthly for a set number of
  times. Each date is checked for availability — free dates are booked (as a linked series) and any
  that clash are skipped and reported, so there are no surprises. Staff get the same recurring option
  on the web booking form.
- **Pay through the app.** For instant-book venues the booking is approved automatically and the
  resident can pay the hire fee by card in the app. The payment settles the invoice and the ledger
  just like a counter payment. Only the card type and last four digits are ever stored — never the
  full number — and it’s ready to plug a real payment gateway into later.
- **Tentative holds & cancellation.** Where the council allows it, residents can place a tentative
  hold instead of a firm booking, and they can cancel a booking (or a single occurrence of a series)
  from the app.
- **Admins stay in control.** All of this respects the Administration → Resident App “Venue Bookings”
  toggle — switch it off and the whole venue module (and its API) disappears for residents.

New tests: Venue-Hire suite **102** (recurring series + clash-skipping), Resident-Portal **96**
(browse → book → pay, recurring, isolation, module gate, and that only the card last-4 is stored).
**All 24 suites green.**

> Adds a column to the venue-booking table (booking series) → a quick **Setup re-run** is needed;
> update the server, web app and the resident app.

## Previous update (Per-type duplicate window · clearer linking)

- **Duplicate timing is configurable per request type.** Each request type now has a **Duplicate
  window (days)** setting (Service Requests → request type → SLA & Routing). It controls how long an
  open request of that type keeps flagging new reports at the same/nearby location as possible
  duplicates — short for fast-moving issues (a missed bin, 1–2 days), longer for slow ones (a
  pothole, a few weeks). Blank = the default 90 days. The resident app’s duplicate check now uses
  each type’s window automatically.
- **Linking is clearer, and no more “said linked but nothing showed”.** The duplicate prompt now
  tells you which matches are **your own** existing requests versus someone else’s. For your own, it
  offers “Open your request” (you already reported it — nothing to link); for someone else’s, it
  offers “Link my report to <ref>”, which then shows in your list with the teal “You linked your
  report to this” badge. (Previously, if the match happened to be your own request, linking recorded
  fine but there was nothing new to show — hence the confusion.)

Tests: Service-Requests suite **115** (short vs long window behaviour), Resident-Portal **84** (own
requests flagged so the app offers “open”, not “link”). **All 24 suites green.**

> Adds a column to the request-type table → a quick **Setup re-run** is needed; update the server
> and web app.

## Previous update (Resident app — request flow & card styling closer to iConcierge)

Refinements to the resident service-request experience:

- **Describe + “Fill with AI” now comes first.** The description box and the AI-fill button moved to
  the start of the request (step 1, right under the type), so you describe the issue up front and AI
  completes the rest — instead of finding the button buried on the later screen. The top “AI Request”
  button now opens this flow too (it was a placeholder before).
- **Your property is picked for you.** When the location is a linked property, your property is now
  selected automatically (your pre-chosen one, or the first), so you don’t have to tap it a second
  time. Tapping another property still switches it.
- **Cards restyled toward iConcierge.** Lighter weight on the request number, the status shown in
  normal case (“Received”, “Finalised”) instead of shouty caps, and the photo now sits as a larger
  thumbnail on the right of the card with the details on the left.

Mobile-only styling/flow changes — no API or database changes; all 24 suites remain green.

## Previous update (App polish: photo thumbnails, anchored dropdown, linked requests · Customer 360 waste/venue)

- **Photo thumbnails on request cards.** The reported photo now shows as a thumbnail on each
  service-request card in the app. (It was blank before because the card fetched the image from an
  authenticated endpoint, and an `<Image>` can’t send an auth header on the web preview — the photo
  is now inlined with the list so it renders on web and on device.)
- **Category dropdown sits under the field.** The request-category / type pickers now expand inline
  directly beneath the field (like a normal dropdown), instead of a sheet that appeared far down the
  screen.
- **Linking a duplicate request is clearer.** When you go to lodge something already reported, the
  in-screen prompt now explains linking and the button reads “Link my report to <ref>”. Once linked,
  that request shows in your list with a teal “You linked your report to this” badge, so you can
  still track it — the council sees the reports are connected.
- **Customer 360 → Waste & Venue now work.** “Book a Waste Collection” and a new “Book a Venue”
  button on the Customer 360 open the real Waste / Venue booking screens with the customer already
  filled in — no more “coming soon” banner. The 360’s Waste Collection tab is now live too, listing
  that customer’s waste bookings alongside the existing Venue Bookings tab.

The Resident-Portal suite grew to **83 checks** (the list now inlines the photo as a clean data URL).
**All 24 suites green.** No new database tables.

## Previous update (In-app screen designer for staff · hide app modules)

Two things: staff can now shape the native app from inside it, and admins can control which
modules residents see.

- **In-app screen designer — staff only.** The resident app now has a discreet **Council staff**
  sign-in (on the Account screen). A staff member signs in with their staff account; if they hold
  the **Configure** permission (`admin.config`) they get a **Design this screen** button on the
  Account screen that opens an in-app field designer — add a field, rename, reorder, show/hide and
  delete, exactly like the web tool. It writes to the same metadata engine, and the fields then
  appear on the resident's Account screen for everyone. **Residents can never design** — the staff
  identity is completely separate from the resident sign-in, and every design action is
  re-checked on the server (hiding the button is only the first line of defence).
- **Hide modules from the app.** A new **Administration → Resident App** screen in the staff web app
  lets you turn resident-app modules on or off (Council Forms, Service Requests, Permits, Venue and
  Waste Bookings, Councillor Requests, Properties, Account). Turning one off hides its home tile and
  its menu entry in the app for everyone — nothing is deleted, and you can switch it back any time.
  The app reads this config and filters its home screen and drawer menu accordingly.

Security notes: the staff designer uses the existing, permission-gated staff metadata endpoints; the
resident app never gains metadata-write access. Custom account fields a resident can edit are limited
to visible, non-readonly fields and validated server-side. The Resident-Portal suite grew to **82
checks** (module config read/write + authorisation, the staff-designed field appearing and saving,
and that a resident can't reach the config or metadata endpoints). **All 24 suites green.**

> Server + web-app + native-app update — **no new database tables** (module visibility lives in the
> existing council settings), so no Setup re-run is needed.

## Previous update (Design on every screen · Customer 360 parity · Yes/No fields · native-app fixes)

A round of fixes and reach-extensions from testing:

- **"Design this screen" is now on every metadata-backed screen.** A floating **🎨 Design this
  screen** button appears (for users with the Configure permission) on Customers, Property,
  Streets, Suburbs, Assets, Planning and Permits — opening the same in-context field designer,
  scoped to that screen's entity. Not just the customer form any more.
- **Customer 360° shows everything the edit screen does.** The 360° Details tab now renders all
  the customer's custom fields grouped into the same sections and order as the edit form
  (Business, Contact, Concession, Identification, Licence…), with lookup labels, dates and Yes/No
  resolved — so nothing is missing when you view versus edit.
- **Yes/No fields only accept Yes/No.** A boolean field's value is validated and always stored as a
  real boolean (so "No" can never be mistaken for "true"), and the field designer's Initial value
  becomes a Yes/No picker rather than free text.
- **Native app — request category picker** now opens as a bottom sheet anchored to the bottom of
  the screen (with a title and scroll), instead of a box floating in the middle of the page.
- **Native app — photos now show.** The reported photo renders on the request detail (a Postgres
  base64 line-wrapping issue was stopping React Native from decoding it), and each request card in
  the list now shows a photo thumbnail when one was attached, streamed from an authenticated
  endpoint.
- **Native app — duplicate reports are flagged.** Before a resident lodges a request, the app
  checks for the same issue already reported at that location and offers to **add their report to
  the existing one** (a private corroboration) or report a new one — so the same pothole isn't
  logged twice.

The Customer and Resident-Portal suites gained coverage for all of the above (Yes/No storage +
rejection, the duplicate check + corroboration, the photo thumbnail flag and streaming endpoint,
and that inlined photos have no newlines). **All 24 suites green.**

> Server + web-app + native-app update — **no new database tables**, so no Setup re-run is needed.

## Previous update (In-context screen design — shape the real screens where you use them)

The big shift people asked for: instead of building screens in a *separate* builder area, an
authorised user now designs the **real** screen, right where they work.

- **"Design this screen" on Customer 360.** Open a customer (Create or Edit) and, if you have
  the **Configure** permission (`admin.config`), you'll see a **🎨 Design this screen** button.
  It opens a side panel where you can **add a data field**, **add or assign sections/panels**,
  **reorder** fields, **show/hide** them, **rename** them and **delete** custom fields.
- **It writes straight to the database.** Every change is saved through the existing field-metadata
  engine (`meta.field_definition`) — no code, no publish step. The customer form behind the panel
  reflects the change immediately, and it shows the same way for **everyone**, because it's stored
  data, not a personal view.
- **Sections and order are honoured on the real form.** Custom fields now render grouped into the
  sections you set, in the order you put them, and hidden fields disappear from the form (while
  their stored values are kept safely on the record).

This is the first screen wired up in-context (web first, per plan). The same pattern extends to the
other screens and to the native resident app next. The Customer suite now proves the designer's
reorder / hide / re-section changes persist; **all 24 suites green.**

> Server + web-app update only — **no new database tables**, so no Setup re-run is needed.

## Previous update (Low-code platform — every table auto-appears, runtime search, navigation designer)

Three big steps toward "the whole system is configurable":

- **Every (safe) table appears automatically.** The Query Builder's source list now includes not
  just the curated sources but **every business table in the database, discovered automatically**,
  each with its columns ready to pick — so new tables show up with no code. Credential/session/
  secret tables and columns are excluded by a safety denylist, and everything still becomes
  parameterised, allow-listed SQL (never raw SQL).
- **Runtime search fields.** A filter can be marked **"Ask the user at runtime"** — instead of a
  fixed value, it becomes a search box on the report. In **Reports**, staff type a value and the
  list re-runs, safely bound as a parameter.
- **Navigation designer.** Administration → **Navigation** lets admins place published forms and
  lists into their own menu sections. Those items render as a **Custom Menu** in the staff
  sidebar — click one and it opens the form or the list right there. (The resident-app menu is
  next.)

New tables (`meta.nav_item`); the low-code suite is now **58 checks** (auto-discovery, the
denylist, runtime-parameter filters, and the nav designer). All 24 suites green.

> Adds database tables → quick **Setup re-run** needed; update the server and web app.

## Previous update (Low-code platform — Query/List designer + unpublish/delete)

Two things: you can now **unpublish and delete** forms, and there's a new **Query Builder** for
building configurable lists — Phase 5.

- **Unpublish / Delete.** In Form Builder, *Unpublish* takes a form off the app (it stays saved,
  publishable again) and *Delete* removes it permanently. Same for lists in the Query Builder.
- **Query Builder (no-code lists).** Administration → **Query Builder**: pick a data source
  (Service Requests, Customers), tick the columns you want, add filters and sorting, set a row
  limit, and **preview live data** — no SQL. Save a draft, publish, roll back, just like forms.
- **Safe by design.** The builder produces a *structured definition*; the backend turns it into
  **parameterised SQL from an allow-list** of sources, columns and operators — customers never
  write or run SQL, and everything stays tenant-scoped.
- **Reports.** A new **Reports** menu lists every published list and renders its rows as a table
  for any staff member — the same "build once, use everywhere" model as forms.

New tables (`meta.query` / `meta.query_version`) and a seeded demo list (*Recent Service
Requests*). The low-code test suite is now **40 checks** (unpublish/delete, the allow-listed
query engine, parameterised filters, publish/run/rollback); all 24 suites green.

> Adds database tables → quick **Setup re-run** needed, and update both server and web app.

## Previous update (Low-code platform — system-wide: forms render in the web app too)

The metadata-driven screens now render across the **whole system**, not just the mobile app.
Previously a published form could only be rendered by the resident app; the staff web app had no
dynamic renderer. Now it does:

- **Web runtime renderer.** The staff web app can render any published screen (the web twin of
  the app's renderer), running the same conditional rules and validating on submit.
- **Staff "Forms" area.** A new **Forms** menu lists every published screen and lets any staff
  member open and complete it inside the web app — the same forms residents see on mobile.
- **One build, everywhere.** Build a form once in the Form Builder → publish → it renders in
  both the staff web app (Forms) and the resident mobile app (Council Forms), with no rebuild.

So the same metadata now drives two runtimes (web + mobile) — the foundation for making the
*entire* system configurable, screen by screen. New staff runtime API (`/api/meta/runtime/*`,
authenticated, published-only, server-authoritative validation); the low-code test suite is now
**25 checks** proving the web runtime renders + validates the same screens. All 24 suites green.

> This build adds an API surface (no schema change). Update both the server and the web app;
> no `Setup.bat` re-run needed.

## Previous update (Low-code platform — visual Form Builder, Phase 4)

The low-code platform now has its **visual builder** — a no-code, point-and-click form designer
in the staff web app (Administration → **Form Builder**). Administrators can build and change the
forms the resident app renders, without a developer and without editing JSON.

- **Palette + canvas.** Add sections and fields (text, dropdown, checkbox, date, number, email,
  etc.) from a palette; the layout shows as a tree you can reorder (↑/↓) and delete.
- **Properties panel.** Click any component to edit its label, key, placeholder, options,
  required / read-only / visible.
- **Conditional rules, visually.** Build rules like *WHEN isAnonymous equals true THEN hide and
  make optional the contact fields* from dropdowns — no code, no `eval`.
- **Live preview.** A working preview renders the form and runs the rules as a resident would see
  them, so you can test the logic before publishing.
- **Draft → Validate → Publish → Rollback.** Save a draft, validate it, publish it (the app shows
  the new version on next open), and see the full version history with one-click rollback.

It all drives the metadata API from the previous update, so nothing about the runtime changed —
publish a form here and the React Native app renders it with no rebuild. `LOWCODE.md` updated
(Phase 4 complete).

**Where published forms appear:** the resident app now has a **Council Forms** area (Home tile
+ menu) that lists *every* published form automatically and opens any of them — so a form you
build and publish just shows up, with no per-form wiring and no app rebuild. (A full navigation
designer to place forms anywhere in the app is Phase 5.) The backend and the 24-suite regression
are untouched and green.

## Previous update (Low-code platform — first vertical slice)

The first step toward LGERP as a **low-code platform**: screens the council can configure as
**metadata** and the app renders **without an app rebuild**. This is a progressive refactor on
top of the existing metadata engine (which already makes fields configurable), not a rewrite.

- **Configurable screens.** A new screen model (component tree + conditional rules) with a
  proper **draft → published → archived** version lifecycle, stored as metadata.
- **The app renders it live.** Open *Home → Report a Complaint* in the resident app: it fetches
  the current *published* screen definition and renders it through a component registry. Publish
  a new version and the app shows it next time it's opened — no new build.
- **Safe conditional rules.** Rules are structured data (e.g. *hide contact details when the
  complaint is anonymous*) run by a fixed interpreter — never customer code or `eval`. The
  server re-checks them on submit, so "required unless anonymous" can't be bypassed.
- **Draft/publish/rollback + validation.** Admins save a draft, validate it, publish it,
  and roll back to any prior version; unsupported or invalid metadata is rejected, and the
  runtime never sees an unpublished draft.

There's a full design document — **`LOWCODE.md`** — with the architecture assessment, gap
analysis, metadata schema, TypeScript interfaces, example metadata, API endpoints, security
model, versioning design, phased plan and risks. New test suite **`db/lowcodetest.js`** (19
checks) proves the whole loop; the full **24-suite** regression stays green.

> This build adds database tables, so it needs a quick **Setup re-run** (applies the migration)
> and, because the API changed, update both the server and the app.

## Previous update (Hardening for scale)

Groundwork for running LGERP at large scale (staff + residents, up to ~200k concurrent).
Nothing changes at pilot size; these are the safety valves and efficiencies you want before
going behind real infrastructure:

- **Database connection safety valves** — statement / query / idle-transaction timeouts and a
  pool error handler, so one slow or stuck query can't tie up a connection (all env-tunable).
- **Faster resident lookups** — opening / commenting on / rating a request now does a single
  indexed lookup instead of scanning your whole request history.
- **Upload caps** — resident photo uploads are size- and type-limited (default 8 MB, images
  only) so a flood of large files can't exhaust memory.
- **Bounded login throttle** — the anti-brute-force counter can no longer grow without limit.

Alongside the code changes there's a new **`SCALING.md`** — a concrete architecture plan for
200k concurrent (horizontal API tier, PgBouncer, read replicas, object storage + CDN for
photos, gateway rate-limiting, Redis cache, job queues, load testing) with a suggested rollout
order and the new tuning knobs. The full 23-suite regression stays green.

## Previous update (Resident app — location wizard + AI-assisted intake)

Lodging a request in the app is now a proper step-by-step wizard that you can move
**backwards and forwards** through, with a configurable location step and AI help:

- **Step 1 — Service Request Type:** category, type and the Upload Photo option.
- **Step 2 — Location and Information:** a **Location Type** dropdown — *Linked Properties,
  Address, Council Asset/Park or Reserve, Street Name only, Suburb, Town Centre, No Location* —
  and the field it needs then appears (pick one of your properties, type an address, a street,
  a suburb, or a park). The list is **council-configurable**: a council can add its own options
  (e.g. "GPS Pin") without any code change.
- **Back / Continue:** move between the two steps freely — nothing you've entered is lost.
- **Fill with AI:** type the issue in plain English — *"there is a large asphalt pothole at
  9 Poplar Ave Elizabeth Hills"* — tap **Fill with AI**, and the app fills in the extra fields
  for you (size → *Large*, and the address), which you can then check and adjust. It uses your
  configured AI service when one is set up, and a solid built-in extractor otherwise, so it
  always helps.

Everything is tested (the portal suite is now **65 checks**, covering the location types, the
configurable extra option, and the AI extraction), and the full 23-suite regression stays green.

> Heads-up: this build adds a database table, so it needs a quick **Setup re-run** (applies the
> new migration) — see the note when you extract it. Because the API changed, update both the
> server and the app this round.

## Previous update (Resident app — full service-request journey)

The resident app now does the whole service-request cycle the way your iConcierge screens
do it:

- **Lodge with a photo.** The new-request screen has Request Category and Request Type
  dropdowns and an **Upload Photo: Yes/No** option — choose a photo from your device and it's
  attached to the request.
- **Comment + attach.** Open a request and add a comment (with an optional photo). Staff see
  it in the request, and when a staff member replies to you, it appears in your history as
  **"Digital City Council"** — never an individual officer's name.
- **History timeline.** Each request shows a running history — "Request submitted", status
  changes, and the back-and-forth comments — as tidy council/you bubbles, with the reported
  photo inline.
- **Feedback & rate.** Once a request is **finalised**, you can rate it: a 0–10 service score,
  a 0–10 "is the app easy to use" score, a comment, and a "please contact me" option.
- **Action menu.** Tapping a request offers **View / Comment / Feedback & Rate** (the last two
  light up only when they apply).

All of it is scoped to the signed-in resident and privacy-safe (internal staff notes are never
shown), with a dedicated test suite now at **54 checks** covering photos, comments, council
replies, the history and feedback — and the full 23-suite regression stays green.

> Heads-up: this build adds database columns, so this one **does** need a quick Setup re-run
> (it applies the new migration) — see the note when you extract it.

## Previous update (Native mobile app — first build)

The **LGERP Resident** app is here — a real native iOS + Android app built with Expo
(React Native), living in `apps/mobile`. It runs on the resident portal from the previous
update, and ships the first three journeys from the design you shared:

- **Sign in / Register.** A branded "Digital City Council" sign-in, and a register screen
  that links to your existing council record when it recognises your email. Your session is
  kept securely on the device and restored on next launch.
- **Home.** The "Digital City Council" landing screen with a greeting, live counts (open
  requests, properties, drafts), and the **My Services / My Bookings / My Details** tile
  groups — plus the slide-out drawer menu with your name, exactly like the mock-up.
- **My Account.** View and edit your title, name, phone, mobile, email, "I am a Pensioner"
  and the "Receive email notifications" toggle, and change your password.
- **My Properties.** Your linked properties, each with its address, title (Lot/DP), zoning,
  bin day, collection zone and a rates balance with a "Pay my rates" button.
- **My Service Requests.** Browse all / open / draft requests, open one to see its progress
  timeline, **lodge a new request** (choose a type, describe it, pick one of your properties
  or a location), save it as a **draft**, and rate a completed request.

It's **configurable** — a single API-URL + council-code setting points it at your LGERP
backend (localhost during dev, a deployed server in production), nothing hard-coded. The
whole app is strict-typed and type-checks clean, and it's brand-matched to the web system
(the same council purple).

**Running it is one step.** Start the main system as usual (so the API is up), then
double-click **`Start-Mobile.bat`** (Windows) or run **`./start-mobile.sh`** (macOS/Linux) —
or `cd apps/mobile && npm run dev`. The launcher **auto-detects your computer's IP** (so a
phone on the same Wi-Fi reaches your API — no more looking up your IP address), installs the
app the first time, and starts Expo; then press `i`/`a` or scan the QR code with Expo Go.
Full notes (and how to override the API/council) are in `apps/mobile/README.md`.

*What's left for the app stores:* this is the app **source**, runnable now in a simulator or
Expo Go. The final App Store / Play Store binaries are compiled later on a Mac (or Expo EAS)
with the Apple/Google toolchains — that step can't run in this build environment. The
**My Bookings** and **Pay my rates** tiles are present but marked *Coming soon* until their
portal endpoints exist.

## Previous update (Resident self-service portal — the native-app backend)

We've started building the **customer native app**, backend-first. This release adds the
**Resident Self-Service Portal** — the secure API layer the app (and a web PWA) will sit on
top of. It's a completely separate sign-in from staff: residents log in with their **own**
account, and every screen only ever shows *their* data.

What a resident can now do through the portal:

- **Register / sign in as a resident.** A resident account is a login of its own (not a
  staff account, no council permissions). Registering with an email we already hold links
  straight to that customer so their history is there from day one; a new email creates a
  fresh customer. Passwords are bcrypt-hashed and sessions are opaque tokens — the same
  hardening as staff sign-in, plus a failed-attempt lockout.
- **My Account.** View and edit their own contact details — title, name, phone, mobile,
  email, "I am a Pensioner" — and the "Receive email notifications" preference, and change
  their password. (Matches the *Account Details* screen in the app design.)
- **My Properties.** Only the properties they're linked to, each showing the address, the
  title (Lot/DP), zoning, bin collection day, collection zone, and the current **rates
  balance** ready for a future "Pay my rates".
- **My Service Requests.** See their own requests (privacy-protected), open one, lodge a
  new one online (only self-service request types are offered), save a **draft**, and rate
  a finished request. Anything they lodge is stamped to *them* as the "customer" channel.

**Security is the headline.** The whole layer is scoped to the signed-in resident's customer
record on the server: one resident can never see or touch another's account, properties or
requests, and a forged customer id in a request is ignored — the server forces the signed-in
resident. There's a dedicated 45-check test suite proving all of this, including cross-account
isolation, and the full 23-suite regression stays green.

*Why the app itself isn't in this build:* a true native iOS/Android app needs a device build
toolchain (Xcode / Android SDK, simulators, app-store signing) that this environment doesn't
have — see the note at the end. This portal is the foundation the app calls; next we can
scaffold the app UI (React Native/Expo or a PWA) against these endpoints.

## Previous update (Modern iConcierge-style dashboards)

We've begun rebuilding the module dashboards into a single, consistent, modern look —
matching the iConcierge layout you shared. There's now a shared dashboard kit so every
module reads as one system, and the first three are done:

- **A From/To date range** (with 3M / 6M / 12M / FY quick-picks) that drives every figure
  and chart on the page.
- **Clickable KPI banners** — the big headline numbers across the top. Each one is a
  shortcut: click "Requests Overdue", "Tentative Bookings", "Collected", etc. and you land
  straight on that list.
- **A statistics panel** with a trend line chart and a **searchable stats box** — type an
  officer, request type or venue name and the whole dashboard re-scopes to it.
- **Donut breakdowns** — "Lodged By" (customer vs staff) and a per-type / per-venue split.
- **A shortcuts grid** of the common actions for that module.

Rebuilt so far: **Service Requests**, **Venue Bookings** and **Waste Bookings**. The same
kit will roll out to the remaining modules (Finance, Rates, Property, AR/AP, Assets,
Planning, Permits, Procurement, and the rest) in the next passes — they keep their current
dashboards until then.

## Previous update (User-friendly bookings calendar + tentative holds)

**A proper bookings calendar.** Venues & Fields → *Bookings Calendar* is a clean, mobile-first
calendar that shows every venue, room, facility and sportsfield alongside what's booked and
what's free. Three views:

- **Day** — a resource timeline with each space as a row and the hours across the top. Bookings
  sit as colour-coded blocks (by status), operating hours are shaded so free time is obvious, and
  staff can click any empty slot to start a booking right there.
- **Week** — every space as a row with the seven days across; click a day to drill into it.
- **List** — a tidy agenda grouped by day for quick scanning on a phone.

Filter by facility type or by master venue (to see just one hall's rooms or one sportsground's
fields), jump by day/week, and a legend explains the colours. A live tentative hold shows with a
dashed outline so it reads as provisional at a glance.

**Tentative ("provisional") holds.** A booking can now be placed as a tentative hold that reserves
the slot for a limited time and then, if it isn't confirmed, lapses and frees the slot
automatically. This is configurable because councils run it differently:

- A council-wide default under Venues & Fields → *Settings* — whether holds are allowed, how long
  a hold lasts before it must be confirmed (e.g. 2 hours, or 48), and whether customers may place
  their own holds.
- A per-venue override on any venue's *Details* tab, for spaces that need a different rule.

Placing a hold reserves the slot (it blocks other bookings while live), the booking screen shows a
countdown to expiry, and a "Confirm hold" button turns it into a firm request that then follows the
normal approve → take-payment → complete flow. Expired holds lapse via a sweep (also available as a
schedulable action) and no longer block anything. No money is touched until a hold is confirmed and
approved.

*Noted for the native customer mobile app:* customers will be able to place their own tentative
hold on a space from the app (subject to the council's "customers may place holds" setting), then
confirm and pay — reusing exactly this hold + take-payment machinery.

## Previous update (Staff take-payment on bookings + event-type de-duplication)

Two fixes to the venue booking flow:

**Event type is asked once, not twice.** The booking form was showing both a managed
"Event type" dropdown *and* Town Hall's legacy "Type of event" custom field — the same
question twice. Event type is now a first-class, council-managed lookup on the booking
itself, so the duplicate custom field is gone. The form skips any legacy `event_type`
custom field, a migration copies any answers already captured onto the booking and drops
the field, and the seed no longer creates it.

**Staff can take payment on a booking.** Once a booking is approved (which raises the
hire-fee AR invoice), the booking now has a Payment panel showing the invoice total, paid
and balance, plus a "Take payment" button. A staff member can take a full or part payment
by card, EFTPOS, cash, EFT, BPAY or cheque. Each payment:

- posts to the **payments & transactions register** (with a council receipt number, so it
  appears alongside every other counter/gateway payment and reconciles to the bank),
- settles the **AR invoice** (allocates the receipt, updates the balance and status, and
  reduces the hirer's account), and
- posts the **general ledger** (Dr Bank / Cr Debtors Control — the revenue and GST were
  already recognised when the invoice was raised, so there's no double-count).

Part payments are supported, over-payment is capped at the outstanding balance, and the
panel lists every receipt taken. All money ties out: AR debtors control still reconciles to
debtor balances, and the payments register reconciles to the GL bank movement.

*Noted for the future native customer mobile app:* the customer will be able to make a
credit-card payment for their own booking, settling the same invoice and posting to the same
register and ledger — the take-payment path built here is the shared foundation for that.

## Previous update (Sub-venue clarity, smart customer picker, day/time pricing, Types & Map)

A batch of improvements:

**Clearer sub-venues.** The Master Venues & Fields screen now explains the flow, the button is
labelled "+ Add sub-venue", and the venue editor's "Part of (master venue)" field has a hint —
setting it is what makes a venue a sub-venue (room/field) of a master.

**Smarter customer picker everywhere.** When you search for a customer in any module, each result
now shows a second line with their mobile, email and address — so two people with the same name
are easy to tell apart. (Customer search now returns the address for this.)

**Bookings auto-charge the right day/time rate.** When a venue has the framework day-rates set
(Weekday / Saturday / Sunday × business/after-hours), a booking is now priced straight from them —
a weekday daytime hire uses the weekday business rate, an evening hire uses the after-hours rate,
computed across the exact booking time (with the framework bond applied). Venues without those
rates keep using their simple hourly/daily/session rate.

**Facility Types & Event Types.** Two new configurable lookups (managed on their own screens) feed
the venue "Facility type" dropdown and a new booking "Event type" field, so those lists are the
council's own.

**Venues & Fields Map.** A new map screen plots every venue/field that has coordinates (set on the
Details tab) with clickable pins.

## Latest update (Venue-only fee lists, customer link, shared-availability between spaces)

Three refinements:

**Fee dropdowns are now module-specific.** When linking a venue's hire fees, the pickers show
only venue-related fees (the Venue Hire and Halls & Facilities catalogues) rather than the whole
fees list — fees are always shown for their own module.

**Venue bookings are linked to the customer module.** A customer's Customer 360 now has a
"Venue Bookings" tab listing every hire they've made (reference, venue, event, when, fee, bond,
status) — the same way service requests appear on their record.

**Shared availability between a venue and its sub-spaces.** Booking one space can now tie up
others at the same time. A whole venue and its sub-spaces block each other automatically — book
the Main Room and the whole hall shows as unavailable, and vice-versa. Beyond that, you can
configure extra mutual exclusions on a venue's new "Availability" tab (e.g. two adjoining rooms
that share a divider). Every availability check and booking honours these, and a clash message
names the space that's actually booked (e.g. "clashes with booking VH0007 on Memorial Hall").

## Latest update (Fee config in the Fees module, wizard edit-lines, copy/apply, tabbed editor)

Four venue-management refinements from your feedback:

**Fee-line configuration now lives in the Fees module.** It's no longer a menu item under
Venues & Fields — open Fees & Charges and there's a "Venue Fee Lines" tab with the inline
editor. Central fees are managed centrally.

**Edit fee lines without leaving the wizard.** The Fee Schedules wizard has an "⚙ Edit fee
lines" toggle: flip it and you can add, rename, retype, split or reorder the fee lines for
the section you're on, right there, then flip back to entering amounts — no tab-hopping.

**No more re-entry across similar fields.** In the wizard you can "Copy fees from…" another
venue/field, or "Apply these fees to all fields in this master" in one click. The venue
editor's Hours tab has the same "Copy hours from…" and "Apply to all fields in this master".
Perfect for a sportsground where every field is priced and scheduled alike.

**The venue editor is now tabbed.** Instead of one long scroll, the editor has Details,
Facilities, Pricing, Hours, Contact and Booking-fields tabs — including a new operating-hours
editor (per-day open/close, or closed).

## Latest update (Easier fee-component management)

Managing the venue fee lines is now much simpler. The "Fee Components" screen is a clean,
in-place editor: every fee line shows in a tidy table where you edit the name, sub-heading,
type (amount / bond / percentage) and the business-hours-vs-after-hours split right there —
no more opening a separate dialog for each one. You can add a line, remove a line, and
reorder lines with the arrows, then save everything at once (or discard). It's the same
information as before, just far quicker to set up and maintain.

## Latest update (Venues & Fields — master/sub hierarchy + configurable complex fees)

A big step up for venues, modelled on iConciergeCRM and kept clean and mobile-ready:

**Master venues with sub-venues/fields.** A venue can now be a master container (e.g. a
sportsground) holding sub-venues or fields. You manage the hierarchy under "Master Venues &
Fields", add fields to a master in a click, and residents book a specific field — a master
container isn't directly bookable.

**A fully configurable, complex fee framework.** Venue fees are organised exactly like the
iConcierge wizard — Hire Fees, Sportsfields & Parks, Special Events, Other Fees — held per
financial year. Components can be a flat amount, a refundable bond, or a percentage, and can
split into business-hours and after-hours values (e.g. Weekday $29.19 / $47.25). Every
council can add, rename or remove components under "Fee Components", so the structure fits
each council's process. Fees are entered per venue in a stepped **Fee Schedule wizard**.

**Inheritance.** A sub-venue/field inherits its master's fees for any component it hasn't
set — with a clear "inherited from …" hint — and you override just the ones that differ (so
a premium field can charge more without re-entering the whole schedule).

**Worklists.** "Incomplete Hours or Fees" lists every bookable venue/field still missing its
operating hours or a fee schedule for the current year, and "Breakdown by Field or Venue"
summarises bookings, hire-fee value and bonds held per venue, grouped by master.

The module is now called **Venues & Fields** with its screens in the left menu, and a new
`DESIGN-PRINCIPLES.md` records the whole-system standard: modern, clean, non-gimmicky,
consistent and mobile-first — the look and feel we carry into the native app.

## Latest update (Cleaner, more professional venue cards)

The venue cards have been redesigned to a calmer, more professional look: the photo sits in a
padded rounded frame at the top, the venue name and category are centred beneath it with the
address in a muted teal, and the facilities are shown as a tidy two-column grid of clean
monochrome line-icons (no more emoji or bright gradients). A subtle "Active" pill and a simple
price + "Book now" footer finish it off. When a venue has no photo yet, a neutral placeholder
shows instead of a coloured banner.

## Latest update (Venue fees from the Fees module, rich venue details, menu tidy-up)

Three refinements to Venue Hire:

**Hire fees are now driven from the Fees & Charges module.** A venue links its hourly, daily,
session and bond charges to fee items in the central catalogue, so the amount comes from the
adopted fee schedule (indexed each year, with GST handled centrally) rather than a number typed
onto the venue. The venue editor has dropdowns to pick each fee item (a manual fallback rate
stays available), and the cards show a small "fees ✓" marker when pricing is catalogue-driven.

**Venue records are now extensive and easy to amend.** Alongside the photo, category and tags,
each venue carries a facilities/amenities set — Kitchen, Restroom, Tables, Chairs, Air
Conditioning, Audio Visual, Parking, Disabled Access, Wi-Fi, Stage and more — plus contact
details, hire conditions and access notes, all editable with tick-boxes and fields in the venue
editor. The venue cards now display capacity and the amenity icons (parking, disabled access,
etc.) just like your mockup, and the details panel lists the full facilities.

**The module tabs moved to the left menu.** Dashboard, Bookings, Availability and Venues (and the
same for Waste Bookings) are now proper left-hand-menu items under each module, rather than a tab
strip inside the screen — so navigation is consistent with the rest of the system.

## Latest update (Venue & iWasteless card galleries)

The Venues screen and the iWasteless noticeboard now present as **beautiful cards** rather
than plain tables. Each venue card shows a photo banner (with the venue name and category
overlaid), an Active status pill, the address and capacity with icons, activity tags
(Tennis, Netball, Basketball…), the hire rate and bond, how many bookings it has today, and
a green **Book Now** button that opens a booking pre-set to that venue — plus **View Details**
for the full information. Venues gain three new configurable fields for this: a short
category/subtitle, activity tags, and a photo you can upload right in the venue editor. The
iWasteless noticeboard uses the same elevated card style — a FREE badge, the item photo,
description, kerbside address and collection date, with claim/remove actions. Both modules
remain in the left menu with their own dashboards.

## Latest update (Two new modules — Waste Bookings & Venue Hire)

Two full, modern modules join the system, both **metadata-driven** so each council
configures its own process — custom booking/intake fields, rates and rules — without code.

**Waste Bookings** (bulky/hard-waste kerbside to start). Councils define their own booking
types with configurable custom fields. Each type carries a per-address **annual
entitlement** (e.g. two free bulky collections a year); once it's used up the next booking
is automatically billed as an **AR invoice** that posts to the general ledger. Residents
can be booked into **capacity-limited collection slots** (a full day is refused), an
on-device **AI intake** reads a plain-language description and picks the right booking
type, and an A–Z **"which bin?" guide** answers disposal questions — steering recyclables
to the right bin and only booking a collection when one is actually needed.

The headline is **iWasteless**, an inbuilt sustainability feature: when a resident books a
collection they can opt to **advertise the item on the iWasteless noticeboard** — a photo,
the kerbside address, a description and the proposed collection date — so a neighbour can
claim and reuse it before it ever reaches landfill. Items can be claimed or withdrawn, and
a listing retires itself once the item is collected or the resident opts out.

**Venue Hire**. Councils configure their bookable venues, each with its own hourly / daily /
session **rates**, a refundable **bond** and custom booking fields. The calendar **prevents
double-booking** — an overlapping request is refused — and every booking runs a clean
**request → approve → confirm → complete** workflow. On approval the **hire fee is raised as
an AR invoice** and the **bond is held as a general-ledger liability**; on completion the
bond is **refunded** (or forfeited to income), and a built-in reconciliation proves the
bonds held always tie back to the ledger.

Both modules appear in the left menu with their own dashboards, are permission-gated
(`waste.*` / `venue.*`), and ship with full end-to-end test suites (Waste 33 checks, Venue
22 checks) — the whole system stays green at 21 suites.

## Latest update (Privacy hardening — a resident never sees another resident's details)

Reinforcing the duplicate-report feature so it's safe for residents at go-live. A customer
must never learn who else reported an issue, and this is now enforced at the data layer,
not just the screen:

The duplicate-check flag a resident sees was already de-identified; it's now locked down
by an exhaustive test that fails the build if any reporter identity or private content
(name, contact, description, officer, intake answers, internal notes, comments, history)
ever appears in it. The "add my report" confirmation is likewise verified to carry none.

The "Also reported" entry on a customer's record is fine for staff — Customer 360 keeps
the full picture — but a customer-facing "my requests" view now uses a de-identified
projection: for any request a customer only corroborated, the original reporter's name,
ID, description, officer, rating and intake answers are stripped out entirely, leaving
only the public incident facts (reference, type, location, status, dates) so the resident
can still track it. The redaction happens server-side, so it can't be undone by a screen
that forgets to hide a field. Full request detail remains staff-permission-gated; there is
no resident-accessible endpoint that returns another reporter's information.

## Latest update (Corroborated reports now visible on the reporting customer)

When a resident chooses "Add my report to this" on the duplicate check, the system
deliberately doesn't create a second service request — it records their report against
the existing one. Until now that meant the report they'd added to didn't appear anywhere
on *their* customer record, which looked like it had gone missing. It now shows in that
customer's Service Requests list, tagged **"Also reported"** so it's clear they joined an
existing request rather than raising a new one (the request is still owned by whoever
logged it first, and the original reporter keeps seeing it on their record too). Nothing
about the other reporter is exposed to residents — this is the internal Customer 360
view officers use.

## Latest update (Screens no longer vanish on a stray click + nearby-duplicate flagging)

Two fixes to how service requests (and other screens) behave:

**Your work no longer disappears if you click beside the panel.** Previously, clicking
the dimmed area outside an open screen — while you were part-way through logging a
service request, editing a record, or filling in any drawer or dialog — would close it
and lose what you'd typed. That accidental dismissal is gone everywhere: screens now
close only when you deliberately use the ✕, the ← back button, or Cancel, so a stray
click can't throw away work in progress.

**Duplicate detection now spots nearby reports, not just the exact address.** The
"already reported?" check understands proximity: a report of illegally dumped rubbish
outside *47 Kentucky Street* will now also surface an open report outside *45 Kentucky
Street*, because they're a couple of doors apart on the same street (and, where
properties are properly geocoded, anything within a short radius). Nearby matches are
labelled so it's clear why — *"📍 A few doors away"*, *"Same street, nearby"* or
*"About 40 m away"* — and the wording softens to "a nearby location" when nothing is at
the exact spot. The tight house-number spread means a report far down the same street is
*not* flagged, so there are no nuisance false alarms. As before, matches stay fully
de-identified — only the public location, reference, status and report count are shown,
never the other reporter's name, contact or description.

## Latest update ("Already reported?" — service-request duplicate detection)

When a customer starts logging a service request, the system now quietly checks whether
the **same kind of problem at the same place** has already been reported and, if so,
flags it in a friendly, privacy-safe way — *"🔎 This may already have been reported"* —
before they submit. The flag shows only **de-identified** details of the existing
report: its reference number, the request type, the public location, its current status
and stage, when it was received, and how many people have reported it. It never exposes
the original reporter's name, contact details, description or the officer handling it.

Matching is deliberately tight to avoid false alarms: same request type, same property
(or the exact same typed location), still open, and reported within the last 90 days.
The customer can either **"Add my report to this"** — which *corroborates* the existing
request (recording their report against it, bumping its report count as a prioritisation
signal for the officer, and adding a private internal note) instead of creating a
duplicate — or say **"No — this is a different issue"** and carry on submitting their own.
Officers see the running count of additional reports on the request, so a pothole ten
residents have flagged rises above one nobody else has. The corroboration note is
internal only and never visible to any reporter.

## Latest update (Clone a rates hardship application)

Rates hardship applications can now be **cloned** too — from the ⚙ action menu on the
Rates · Hardship register, or the "Clone" link on the customer's Applications & Permits
tab. The clone copies the same assessment, applicant and pensioner status, hardship
circumstances, the full financial position (income, expenses, assets, liabilities and the
rates-to-income test) and the relief sought, reset to "awaiting decision". None of the
officer's assessment, decision, reasons, conditions, review date or ledger posting is
carried — handy for an annual review or a re-application. The original is untouched.

## Latest update (Clone a permit or an application)

You can now **clone a permit or a development application** with the same details, from
the ⚙ action menu on the register (or right-click the row). Cloning a permit creates a
new **draft** with the same type, applicant, property/location, description and
conditions — a fresh number, no fee yet receipted and no lifecycle history — ready to
lodge. Cloning a development application lodges a **new application** with the same type,
property (and any additional properties), applicant/owner and every party (builder,
certifier, surveyor…), description, figures and custom fields — a fresh number with the
statutory clock restarted, carrying none of the source's assessment history, referrals,
conditions or determination. The original record is never touched.

## Latest update (No-ABN withholding posted as a real GL liability)

When an AP payment is made to a supplier that quoted no ABN (and isn't exempt), the
system now **withholds 47% and posts it as a real liability**, rather than only
reporting it. The payment settles the supplier's bill in full but pays them the net
(Dr Creditors Control, Cr Cash at Bank for the net, Cr PAYG Withholding Payable for the
withheld amount); the remittance advice shows the amount settled, the 47% withheld and
the net paid, and the EFT/ABA file disburses the net. The withheld amount accrues in the
new PAYG Withholding Payable account (2210) and can be **remitted to the ATO** from the
BAS worksheet (Dr 2210, Cr Cash), clearing the liability. The BAS W4 label and the TPAR
now draw on the actual amounts withheld, and the ledger stays balanced and reconciled
throughout.

## Latest update (Five statutory modules: dunning, contributions statement, sale of land, tenders/contracts, TPAR/BAS)

Five backlog sub-systems built out properly, each with tests and the full suite kept green:

- **Sundry-debtor dunning + email/PDF delivery.** A collections register stages every
  overdue debtor (reminder → first → final notice) by how far past due they are; a
  dunning run records an action per debtor and can email each their statement, and any
  invoice or statement can be emailed on demand (HTML body + PDF-able attachment, logged
  to the customer's communications). Under Financials · Accounts Receivable · Dunning.
- **Contributions works schedule + annual Contributions Statement.** Each s7.11/s7.12 plan
  now carries a works program (the works it will deliver, contribution-funded amount and
  status), interest earned is recorded per year, and a statutory Annual Statement of
  Contributions reconciles opening + received + interest − expended = closing (held)
  balance per plan, with a printable statement.
- **Sale of land for unpaid rates (s713).** The recovery endgame: open a sale case against
  an eligible assessment (rates unpaid > 5 years), progress it through the statutory stages
  (resolution → notice → advertising), and on sale the proceeds clear the outstanding rates
  through the ledger with any surplus held in trust. Under Rates · Section 721.
- **Tenders/quotes + statutory contracts register.** Quotations and tenders with LG Act s55
  threshold checks (a formal tender is required at/above $250k; awarding by quotes above
  that is blocked without a recorded override), award creates a contract, and the contracts
  register flags contracts ≥ the GIPA threshold for publication. Under Procurement.
- **TPAR + no-ABN withholding + full BAS.** The BAS worksheet is now the full statement
  (G1, G10, G11, 1A, 1B, plus PAYG W1/W2 recorded per period and W4 no-ABN withholding
  computed from supplier payments); a Taxable Payments Annual Report lists contractor
  payments for the year with GST and any 47% no-ABN amount withheld, exportable to Excel.

## Latest update (In-app report viewer + Excel export, and a production-hardening pass)

- **Reports open in-app now, not a full-screen tab.** Standard general-ledger
  reports (Chart of Accounts, Trial Balance, General Ledger, Income by function)
  open in a contained, centred preview with a toolbar: **Print / Save as PDF**,
  **Export to Excel**, open in a new tab, or close.
- **Export to Excel.** Every one of those reports now has a one-click CSV export
  that opens straight into Excel (with the right encoding), in addition to the
  print/PDF path.
- **Production-hardening pass.** An independent security & hardening audit was run
  across access control, input validation, data integrity and performance. The
  system was already solid; this build fixes the few issues found — customer
  creation is now fully atomic, malformed pagination input can no longer cause a
  500, the journal-list limit is bounded, and the Customer 360 loads its panels
  concurrently. See PRODUCTION-READINESS.md for the full review and the deploy
  checklist.

## Latest update (Cross-module deep links & customer-linked certificates)

- **The Applications & Permits tab now deep-links.** From a customer, click a development
  application or permit number to jump straight into that record in the Planning or
  Permits screen; a certificate's property opens the property record. The reverse
  applicant view is now a true navigation hub, not just a list.
- **Certificates can be linked to a customer.** When you issue a conveyancing certificate
  you can search and link the applicant to a customer record (not just type a name). The
  certificate then appears on that customer's Applications & Permits tab alongside their
  DAs, permits and hardship applications — completing the cross-module applicant model.

## Latest update (Rates on Financials, applicant reverse-view, action menu fix & settlement apportionment)

- **The row action menu no longer scrolls sideways — for real this time.** The list
  menu is drawn by the grid components (not the component fixed last time), so the ⚙▾
  menu on the customer list and every other register now sizes to its content and wraps
  long labels, with no horizontal scrollbar.
- **Rates now show inline on the Financials tab.** Each customer's assessments and their
  notices appear directly under the Financial-position tiles, and the "Rates owing" tile
  links straight there — no tab-hunting.
- **See everywhere a customer is an applicant.** A new **Applications & Permits** tab on
  the Customer 360 lists every development application (as applicant, owner or party),
  permit/approval and rates hardship application tied to that person — the reverse of the
  existing application→customer links.
- **Rates apportionment on settlement is back/finished.** From an assessment you can now
  enter a settlement date and split the year's rates & charges between **vendor and
  purchaser** pro-rata by days (vendor liable to the day before settlement, purchaser
  from settlement to year end), with a printable apportionment statement. Arrears
  outstanding at settlement stay the vendor's responsibility.

## Latest update (Customer 360 rates view, tidy action menu, email auto-capture & instalment-reminder notice)

Four things in this update, driven by a real Canterbury-Bankstown instalment reminder:

- **The Customer 360 view now has a Rates tab.** It lists every assessment where the
  customer is the nominated ratepayer (with the property, category, rateable value and
  balance) and every rates notice issued to them. Each assessment has a one-click
  **Rate notice**, and each issued notice has an **Open** link, so staff can reach the
  actual notices straight from the customer — not just the summary tiles on Financials.
- **The row action menu no longer scrolls sideways.** The ⚙▾ menu on every list now
  sizes itself to its content and wraps long labels, so items like "Show Customer
  Communications" are fully readable with no horizontal scrollbar.
- **Emails to a customer are captured automatically.** Whenever the system emails a
  customer (a certificate, a generated document, or any outbound email), it now logs an
  outbound **email** communication against the matching customer — so the
  Communications tab is a complete record without anyone having to note it by hand. It's
  best-effort: an email is never blocked if the logging can't run.
- **The instalment / reminder notice matches a real reminder.** A per-instalment or
  reminder notice has no statutory back page, so the hardship & payment-arrangement
  text, the "the due date **does not apply to overdue** rates and charges — additional
  recovery costs may be charged" clause, the deduct-payments-since-issue note and the
  full payment options now all print on the **front** of that notice, exactly as a NSW
  instalment reminder does.

## Latest update (Rates notice rebuilt to match a real NSW notice)

Checked against a real City of Sydney rate notice, the printable rates notice now
includes everything a NSW notice must:

- the rating-period header and separate **posting date / due date**;
- the council **correspondence block, ABN, phone and website**;
- the **legal land description** (e.g. "Lot 7 SP 66375") alongside the address;
- the charge columns **Particulars · Rate · Rateable Value (with the valuation base
  date) · Amount**, and the rating category;
- **instalments rounded the NSW way** — the later instalments are whole dollars and
  the first carries the remaining cents (e.g. $417.00 / $416.00 / $416.00 / $416.00);
- the **interest rate disclosed** with its period;
- a **tear-off payment slip with a QR code**; and
- the full statutory **"Important information" back page** — payment options,
  hardship, pensioner rebate, deferred rates, valuation objection rights, land
  categorisation (s520/525/526), the domestic-waste explanation and appeals.

## Latest update (Fund-accounted rates, permissible income & business-activity statements)

- **Rates now post to the right fund.** When you post the rates activity to the
  general ledger, each charge lands in its fund — the Domestic Waste charge goes
  to the DWM fund, ordinary rates to the General fund — and payments and interest
  are split across funds proportionally, so each fund balances on its own with no
  cross-subsidy.
- **Special Schedule 1 (permissible income).** A new statement reconciles the
  general rates you actually levied to your IPART-permissible income (last year's
  permissible income grown by the rate peg, plus approved variations and
  adjustments), and flags whether you're within the cap.
- **Special Purpose Financial Statements.** Income statements for your declared
  business activities (Water, Sewer, Domestic Waste) drawn from the fund-tagged
  ledger, with the National Competition Policy notional tax adjustment. Both are
  under Financials → Permissible Income & SPFS, and in the annual statements pack.

## Latest update (Grants register, restricted reserves, and a rates-notice check)

- **Grants register.** Track every operating and capital grant — funder,
  agreement, purpose and conditions. Receiving funds posts to your ledger,
  expenditure is recorded against the grant for acquittal, and unspent grant money
  is reported as externally restricted. Under Financials → Grants Register.
- **Restricted reserves register.** Your externally restricted reserves
  (developer contributions, unspent grants, water/sewer/waste surpluses) and
  internal reserves (plant replacement, leave, elections) with opening, transfers
  and closing balances, reconciled to the ledger's reserve accounts. Under
  Financials → Restricted Reserves.
- **Rates notices double-checked.** I verified end-to-end that running a rates
  levy raises the charges, produces the four quarterly instalments that sum to the
  net levy, and that the annual and per-instalment notices print correctly with
  live balances — including a part-payment carrying its remainder to the next
  instalment.

## Latest update (Corrective fixes: live s603 balances, indexed contributions, loans reconciled to the ledger)

- **Section 603 certificates now show the live rates balance.** The rates figure
  on a s603 certificate is read straight from the property's active assessment at
  the moment of issue, so a certificate relied on at settlement is never based on
  a stale cached figure.
- **Developer contributions are now indexed.** A contribution levied at consent is
  automatically indexed to the payment date using a quarterly index series, so you
  collect the correct (indexed) amount — not the original figure — as the plans
  require. The outstanding figure shows the indexed payable.
- **Loans now reconcile to the general ledger.** Raising a loan posts the drawdown
  to the ledger (cash and borrowings), so the loans register ties back to the
  borrowings account; the summary flags any pre-existing loan not yet recognised.

## Latest update (Quarterly budget reviews, fund accounting, and borrowings in the annual statements)

- **Quarterly Budget Review Statement (QBRS).** Your budget now keeps the adopted
  (original) figure separate from the revised figure, you record approved changes
  (revotes) each quarter with a reason, and the QBRS shows original vs revised vs
  actual-to-date by account with the projected result — plus the responsible
  accounting officer's "satisfactory / unsatisfactory" statement. Under
  Financials → Quarterly Review (QBRS).
- **Fund accounting.** Every ledger entry now belongs to a fund — General, Water,
  Sewer or Domestic Waste — and the new Funds screen shows each fund balancing on
  its own, so there's no cross-subsidy between them.
- **Borrowings now flow into the annual statements** — the loans register feeds
  Note 17 (borrowings) and the debt-service-cover ratio in the GPFS.

## Latest update (Investment & loan registers + a coverage check across every module)

- **Cash & Investment register** (LG Act s625 / Ministerial Investment Order).
  Record every investment — institution, credit rating, instrument, principal,
  rate, maturity, fund — capture interest received (which posts to your ledger),
  and produce the monthly investment report councils table, with the
  weighted-average yield, maturity profile and MIO-compliance position. Find it
  under Financials → Investment Register.
- **Loans & Borrowings register.** Enter each loan and the system builds the full
  amortising repayment schedule (principal vs interest); recording a repayment
  reduces the balance and posts to the general ledger. A summary shows total
  outstanding and annual debt service. Under Financials → Loans & Borrowings.
- **Coverage audit.** I went back through every module and compared it against
  what a NSW council actually does; the write-up (MODULE-COVERAGE.md) lists what's
  strongly covered and a prioritised backlog of what to build next (e.g. quarterly
  budget reviews, fund accounting, a companion-animals register, infringements).
- Behind the scenes: CORS origin restriction and request validation added for
  production hardening.

## Latest update (Certificate fees post to the ledger + safer download links)

- **Certificate fees now come from your Fees & Charges schedule and reconcile.**
  Issuing a property certificate (s10.7, s603, s735A and the rest) takes the fee
  straight from the adopted schedule instead of you typing it, receipts it to the
  Payments register, and posts it to the general ledger — cancelling a certificate
  reverses it. There's a "waive fee (concession)" tick for pensioner/hardship
  cases, which issues at $0. So certificate income now appears in your books
  exactly like permit and planning fees.
- **Safer print/export/download links.** Links you open in a new tab (printable
  notices, CSV exports, attached documents) no longer carry your full login token
  in the address — they use a short-lived, read-only ticket instead, so a copied
  link can't be used to sign in or change anything. This is invisible in day-to-day
  use.

## Latest update (Upload documents on hardship applications + Service Request auto-fill)

- **Attach supporting documents to a hardship application.** The Financial
  Hardship Relief Application's *Supporting documents provided* section now takes
  real file uploads, not just the evidence checklist. You can add files straight
  away while filling out a brand-new application — they're held with an "attach on
  save" tag and uploaded automatically the moment you save (on an existing
  application they upload immediately). Upload the Centrelink income statement,
  bank statements, medical certificates and so on — each file is listed with its
  size and can be downloaded or removed. Accepts images, PDF, Word/Excel, CSV and
  text up to 15 MB a file.
- **Contact details and ownership auto-fill from the customer.** Picking the
  assessment or linking a customer now also defaults the applicant's phone, email
  and a suggested ownership type — all still editable.
- **Service Requests now flow the linked details through, like the rest of the
  system.** Pick a customer and the request defaults to their current property;
  pick a property and it fills in the owner/customer. Everything is a sensible
  default the officer can still change.
- Under the hood this is a reusable attachments store that any record can use, so
  document upload can be extended to other screens next.

## Latest update (Subdivision proposals + rates assessments per new parcel)

Three additions around subdividing a property:

- **Subdivision / Consolidation Proposals** (Property → Subdivision Proposals) — a
  new register + form that captures the *proposed* plan before it's registered,
  matching the fields you'd expect: Proposed Plan Title Type (Lot/Sec/Por/Sheet,
  Reserve, Crown Lease, Proposed Subdivision, Other), Consent Type / Year / Number
  / Part, Proposed Plan Number, Subdivision Name, Number of Lots, Start & End Lot
  Number, the Parcel Attribute Title (parent parcel), and Other Parent Titles.
  **Register subdivision** turns the proposal into real lots (parcels + properties)
  and supersedes the parent titles.
- **A rates assessment for each new parcel** — after any subdivision (from the
  Subdivide screen or when registering a proposal) you can now set a rating
  category and rateable value and apply a rates assessment to *every* new parcel at
  once. The Subdivide screen now also lists the new parcels it created.
- **Parcel maintenance** — parcel search and a delete/retire operation (a parcel
  with history or an assessment is retired rather than hard-deleted, preserving
  provenance), alongside the existing add/edit of a property's parcels & titles.

Covered by 12 new checks in the Property suite (subdivide → assessment per parcel;
proposal create → read → register → lots + assessments; parent superseded; parcel
search). All 13 suites green (496 checks).

## Latest update (Service Requests / CRM — a whole new module)

Customer request management is now a first-class module, linked to Customers and
Properties throughout. **Service Requests** in the left menu opens:

- a **Dashboard** — Received / Currently Open / Nearly Due / Overdue / Finalised /
  Group tiles, a received-vs-finalised-vs-open trend chart, and donuts for who
  lodged requests and how many finalised within SLA;
- **Search** — every request in a filterable list with a per-row action menu
  (View, Comment, Change Status, Finalise, History, Assign to me, Reallocate,
  Customer Details, Communication, Edit, Delete);
- a **Kanban Board** — Received / Under Investigation / Being Actioned / Finalised
  lanes, cards colour-coded red when overdue;
- scoped views — My Open, Drafts, Group, Created By Me / All Staff / Customers,
  Submitted By Staff, Possible Claims, Possible Hazards;
- **Manage Request Types** — the full catalogue, each type with its category,
  public description, synonyms, fee, SLA/business-days, responsible email, action
  group, third-party vendor and workflow;
- **Requests Ratings** and the **Statistics** breakdowns (by division, department,
  section, request type, a monthly bar chart, and service-standards/SLA reporting).

Every request hangs off a customer and (usually) a property, is classified by a
request type that sets its SLA due date and routing, and moves through a per-type
**workflow** with a full audit trail — status history, comments and communications
on a timeline, plus a satisfaction rating. The **Customer 360** now has a live
Service Requests tab so you can see everything logged against a customer.

A new 36-check self-test proves it writes correctly to the database and links to
customer and property; all 13 suites stay green (481 checks). One real bug the
tests caught and fixed: the reference-number sequence was truncating multi-digit
numbers to a single digit — new requests now number cleanly from 1041 onward.

## Latest update (Statutory performance ratios)

The GPFS package now finishes with the **Performance Ratios** the NSW Office of
Local Government publishes in its "Your Council" report. On the **Annual Statements
(GPFS)** screen there's a new Performance Ratios tab (and a section in the printable
package) showing, for the selected year:

- **Financial** — operating performance, own-source operating revenue, unrestricted
  current ratio, debt service cover, rates & annual charges outstanding %, and cash
  expense cover.
- **Infrastructure (Special Schedule 7)** — asset renewals, infrastructure backlog,
  and asset maintenance ratios.

Each ratio shows its value, the OLG benchmark, and a Meets / Review result at a
glance. Where a ratio depends on data the system doesn't yet capture — borrowings,
a maintenance register, or a cost-to-bring-assets-to-a-satisfactory-standard
estimate — it's marked **Needs data** and shown honestly rather than guessed. The
GPFS self-test now proves the ratio maths (e.g. operating performance = 55.83% on
the test scenario, rates outstanding = 20%) — 39 checks, all 12 suites green (439).

Committee note: the **Service Requests / CRM module** is now locked into the roadmap
as the next major module so it isn't missed.

## Latest update (Annual Financial Statements — the full GPFS package)

The council's statutory year-end reporting now comes straight out of the ledger.
**Financials → General Ledger → Annual Statements (GPFS)** produces the NSW
general-purpose financial statements, each with a prior-year comparative and each
reconciling back to the general ledger:

- **Income Statement** and **Statement of Financial Position** — income, expenses,
  the net result, and assets = liabilities + equity.
- **Statement of Cash Flows** (direct method) — receipts and payments from
  operating activities, investing and financing, tying to the movement in cash &
  cash equivalents.
- **Statement of Changes in Equity** — opening balance, net result, asset
  revaluations and transfers rolling to the closing balance, which ties to the
  balance sheet.
- **Special Schedule 2** (income & expenses by function) and **Special Schedule 7**
  (asset condition & replacement cost).
- **Notes** — cash, receivables, payables, the IPP&E movement (opening, additions,
  revaluation, disposals, depreciation, closing), and restricted reserves.

Pick any financial year, review each statement on screen, and **Print the full
package** to a clean HTML document ready to save as PDF. A new self-test suite
(**Annual financial statements (GPFS)**, 30 checks) posts a known set of
transactions and proves every statement foots and reconciles — the cash flow to
the cash movement, the equity statement to the balance sheet. All 12 suites remain
green (430 checks).

## Latest update (Set Up Your Council — guided data migration)

New councils don't start from a blank ledger — they arrive with years of legacy
data. **Administration → Set Up Your Council** is a step-by-step wizard that loads
each dataset in the correct order and proves it ties to the general ledger before
go-live:

- **Ordered steps** — chart of accounts → properties → customers → rate
  assessments → sundry debtors → creditors → fixed assets → verify. The left-hand
  tracker shows where you are and which steps are done.
- **Upload → auto-match → preview → load** — drop in a CSV and the wizard matches
  your columns for you. **Preview** validates every row without writing anything
  (bad rows are flagged with plain-English reasons); **Load** commits the good
  rows and posts the opening balances.
- **Reconciled to the cent** — every money dataset posts a balanced opening
  journal (rate balances → Dr 1200, debtors → Dr 1210, creditors → Cr 2100,
  assets → Dr 1400 / Cr 1490) and shows the reconciliation so you can see the
  sub-ledger tie to its GL control account.
- **Verify & finish** — a final health-check confirms the trial balance is in
  balance and every migrated sub-ledger reconciles, with live record counts.
- **Templates** — a blank CSV template is a click away for each dataset.

A new self-test suite (**Onboarding / migration wizard**, 45 checks) proves each
loader previews, commits and reconciles; all 11 suites remain green.

## Latest update (Report drill-downs + Special Schedule 7 condition editing)

The financial reports are now a way *in* to the detail, without ever letting you
type over a report figure:

- **Balance sheet & income statement** — click any account line to open the
  journals behind it (every posting, with a running balance), so you can trace a
  figure straight back to its source.
- **Special Schedule 7** — click a class to review the assets in it, and update
  each asset's **condition rating** and **current replacement cost** inline (cost
  and carrying stay report-only, since they come from the register). Updating
  condition is a recurring asset-management job, so it's now a quick in-place edit
  rather than opening each asset one at a time.

New asset checks cover the condition/replacement-cost update and the class
drill-down — the system is at **355 automated checks, all green** across 10 suites.

## Earlier update (Consistent list screens across the whole system)

Every list/register screen now behaves the same way — the pattern set by the
Rates Assessments screen. A new shared grid gives all of them a **filter header**
(a search box under each column), a **▦ Columns** button to show, hide and reorder
columns (your choice is remembered), and a per-row **⚙ cog** menu to open or edit
a record, plus paging.

This was rolled out to the screens that were inconsistent — the whole of
**Financials** (Chart of Accounts, Journals, Standing Journals, Commitments, Cost
Centres, Bank Reconciliation), **Accounts Receivable** (Debtors, Invoices),
**Accounts Payable** (Creditors, Bills), **Assets** (Register, Classes) — and the
**Rates** registers (rating configuration, arrears, Section 721, exempt land, debt
recovery) also gained the filter header and Columns button to match. Nothing in
the accounting changed; this is purely making the system feel like one product.

## Earlier update (Assets — the fixed-asset register with depreciation)

A whole new module: **Assets** — the council's non-current assets (land,
buildings, roads, bridges, plant), accounted for under AASB 116. It's a real
sidebar module now, not a "coming soon" placeholder.

- **Asset register** — every asset with its cost, accumulated depreciation and
  carrying amount. Open one to see its components, condition, history, and to
  revalue or dispose of it. Capitalising a new asset posts to the ledger.
- **Componentisation** — an asset can be split into components, each with its own
  useful life and depreciation (the AASB 116 approach for infrastructure).
- **Depreciation run** — charge straight-line depreciation up to a date; it's
  computed per component, posts one journal **split by function**, and is
  idempotent (running again to the same date does nothing).
- **Revaluation** — revalue an asset to fair value; under the net method the
  increment goes to the Asset Revaluation Reserve.
- **Disposal** — dispose of an asset; the cost and accumulated depreciation are
  removed and the gain or loss on sale is booked.
- **Special Schedule 7** — infrastructure by class with carrying amount, current
  replacement cost and average condition — the basis of the NSW renewals report.
- **It reconciles to the general ledger, always.** GL cost (PP&E) − accumulated
  depreciation = Σ carrying amounts, at every step — acquisition, depreciation,
  revaluation, disposal. The dashboard shows a live "Reconciled" badge, and
  depreciation flows into the by-function view built last round.

This is the module the statutory annual financial statements will build on next.
New 27-check asset suite proves the double-entry integrity and reconciliation at
every step, bringing the system to **351 automated checks, all green** across 10
suites.

## Earlier update (Dead "coming soon" clicks wired to real features)

A pass over the customer screens to make sure nothing that *looks* like a feature
is a dead click. Where the data already existed, the placeholder is now a real
feature:

- **Show Customer Payments** (the cog action) now opens the customer's 360° view
  on a live **Payments** tab — every payment they've made, rates receipts (as
  ratepayer) and sundry-debtor (AR) receipts, in one dated list with a total.
- **Show Customer Communications** (the cog action) now opens straight to the
  live Communications tab instead of a "coming soon" message.
- The **merge review** now lists both customers' communications and shows they'll
  be carried to the survivor (the backend already did this; now you can see it).

Placeholders that genuinely need their own module (service requests, venue
bookings, waste, animals, portal, councillors, assets, permits) still show a
clear "coming soon" — that's deliberate, and the full map of what's a placeholder
versus what's live is now recorded in `ROADMAP.md` so it's never a surprise.

## Earlier update (Finance core completed + Customer gaps closed)

Before moving on to the next module, we closed the remaining gaps in the four
built modules. This round finishes the **finance core** and rounds out the
**Customer** record.

Financials — three additions that take the books from "a working ledger" toward
"a council's statutory books":

- **Cost centres / functions** — a second reporting dimension on every ledger
  line. The standard NSW functions (governance, transport, environment, water,
  sewerage, recreation and so on — the Special Schedule 2 principal activities)
  are provided; journal lines and AR/AP postings carry a function, and a new
  **Income by Function** report shows the result split the way councils report
  it. This was the one architectural piece that's much cheaper to put in now than
  to retrofit later.
- **Bank reconciliation** — prove the general ledger's bank account agrees with
  the bank statement. Paste or import the statement, auto-match it to the ledger,
  and anything left over is shown as an unpresented item; the reconciliation
  completes only when it balances.
- **BAS / GST worksheet** — the GST the council owes and reclaims for a period
  (G1, 1A, 1B and the net), ready to transcribe onto the Business Activity
  Statement, printable.

Customer — the record now shows the whole picture:

- **Financial position** on the 360° view — what a customer owes across rates
  (as ratepayer) and sundry debtors (AR), in one place.
- **Related contacts** — managing agents, power of attorney, solicitors, company
  contacts and next of kin hang off the customer.
- **Merge no longer loses history** — merging a duplicate now carries its
  communications, and re-points its debtor and rates-ratepayer identities, to the
  surviving customer (previously the communications were left orphaned).

New checks across the finance and customer suites bring the system to **323
automated checks, all green** across 9 suites.

## Earlier update (Accounts Payable — the full creditors module)

The third Financials sub-module is built: **Accounts Payable** — the money the
council owes its suppliers. It's the mirror of Accounts Receivable, and it lives
under **Financials ▸ Accounts Payable** with its own left-menu screens, styled
exactly like everything else.

- **Creditors** — a supplier register (searchable, with a 360° view of bills,
  transactions, aging and EFT bank details for payment).
- **Bills** — enter a supplier invoice with line items; GST is worked out per
  line, and every bill posts a balanced journal to the ledger: expense, GST paid
  (the input credit the council reclaims), and creditors control. Print any bill.
- **Payments** — pay a single creditor; the payment is allocated to their oldest
  open bills first (open-item matching) and posts to the bank and creditors
  accounts. Every payment produces a printable **remittance advice**.
- **Payment run** — the batch that councils actually run: pick a date, see every
  approved bill due, tick the creditors to pay, and post them all at once. Then
  download an **ABA (Cemtex) bank file** to upload to online banking for the EFT
  creditors — no cheque-writing by hand.
- **Aged creditors** — the payables view: every balance split by 30/60/90 days.
- **It reconciles to the general ledger, always.** The Creditors Control account
  in the GL equals the sum of creditor balances at every step — bill, payment,
  payment run, cancellation. The dashboard shows a live "Reconciled" badge, and
  GST paid is tracked as an input credit for the BAS.

New 29-check AP test suite proves the double-entry integrity, the GST input
credit, the ABA file and the reconciliation. The whole system is now at
**299 automated checks, all green** across 9 suites.

## Earlier update (Accounts Receivable — the full debtors module)

The second Financials sub-module is built: **Accounts Receivable** — billing for
everyone who owes the council money other than rates (sundry debtors, hire fees,
commercial charges). It lives under **Financials ▸ Accounts Receivable**, a full
sub-module with its own screens, exactly like the General Ledger.

- **Debtors** — a debtor register (searchable, with a 360° view of invoices,
  transactions, aging and a printable statement).
- **Invoices** — raise a tax invoice with line items; GST is worked out per line
  (only on taxable lines), and every invoice posts a balanced journal to the
  ledger: debtors control, revenue and GST. Print it as a proper tax invoice.
- **Receipting** — take a payment; it's allocated to the debtor's oldest open
  invoices first (open-item matching) and posts to the bank and debtors accounts.
- **Credit notes** — correct or credit a debtor; reverses the revenue and GST.
- **Write-offs**, **standing (recurring) invoices**, and **interest on overdue
  accounts** are all there too.
- **Aged debtors** — the collections view: every balance split by 30/60/90 days.
- **It reconciles to the general ledger, always.** The Sundry Debtors Control
  account in the GL equals the sum of debtor balances at every step — invoice,
  receipt, credit note, write-off, interest. The dashboard shows a live
  "Reconciled" badge.

Because the GL now lives under **Financials** as a proper sub-module (you click
"General Ledger" to enter it, with its own tabs inside), Accounts Receivable
follows the same pattern — and Accounts Payable now sits beside them.

New 29-check AR test suite proves the double-entry integrity and reconciliation.

## Earlier update (General Ledger — completed to a full operational module)

The General Ledger is now built out to everything a council actually uses through
the year, not just the core. New this round:

- **Year-end close** — close the books for the year: the operating surplus/deficit
  is rolled into accumulated surplus, the year is locked, and you can appropriate
  part of the surplus into reserves at the same time. The year's income statement
  still shows its real activity afterwards; the balance sheet stays balanced.
- **Standing (recurring) journals** — set up depreciation, accruals or internal
  recharges once and post them each period, or run every journal that's due in one
  click.
- **Batch journal import** — paste many journals as CSV; a preview shows an edit
  list with each journal's balance, and only a fully-balanced batch can post.
- **Commitments** — purchase-order commitments reserve budget before the invoice
  arrives, so Budget vs Actual now shows what's truly left to spend (budget −
  actual − committed).
- **Printable reports** — chart of accounts, trial balance, and a full general-
  ledger transaction listing, each opening ready to print or save as PDF.

Building these turned up (and fixed) three real accounting bugs before they could
ever reach a council's books — a balance that double-counted filtered-out
transactions, a date-format crash on close, and a close that disagreed with the
income statement by exactly one reversed journal. All caught by the tests. The
finance suite is now **42 checks**, and the whole system is at **241 checks, all
green**.

## Earlier update (new Finance module — the General Ledger core)

The Financials build began with its spine: a proper double-entry **General
Ledger** that the rest of the council's finances hang off. There's a new
**Finance** section in the left menu, styled exactly like the rest of the system.

- **Chart of accounts** — a full local-government chart (assets, liabilities,
  equity, income, expenses) with control accounts the subledgers post to.
- **Journal entry** — post a manual double-entry journal; it can only be posted
  when the debits equal the credits, and every posting is recorded against you.
- **Journals & reversals** — every journal that hits the ledger, from your manual
  entries to the automatic postings the rates module makes, with a one-click
  reversal.
- **GL enquiry** — trace every posting to any account with a running balance.
- **Trial balance & financial statements** — a trial balance, an income
  statement (the operating surplus/deficit) and a balance sheet, each showing a
  live "balanced" badge.
- **Fiscal periods** — monthly periods you can close to stop a reported month
  moving after the fact.
- **Budget vs actual** — how income and expenses are tracking against budget,
  with variances.
- **One ledger.** Rates already posts into this same ledger — so the rates income
  and rates debtors show up on the council's financial statements automatically.
  Accounts Receivable and Accounts Payable are the next slices and will post here
  too.

This is covered by a new 24-check finance test (double-entry integrity,
statements reconcile, reversal, period locks, rates posting into the ledger).
The whole system is now at **223 automated checks, all green**.

## Earlier update (proven migration + statutory maths checked against worked examples)

- **A whole council roll can be migrated in and it reconciles to the cent.**
  Standing in for a real council's data, there's now a realistic sample export
  from a fictional NSW council — 2,000 assessments, about $1.93 billion in land
  value and $1.5 million in opening arrears, with the old system's control totals.
  The migration loads properties, owners, assessments, pensioner concessions and
  the balances brought forward, and a new 28-check test proves the migrated totals
  **exactly match** the source — every category and the grand total, to the cent —
  then confirms the new year's levy runs correctly on the migrated roll (each
  ratepayer's balance = what they owed + this year's rates).
- **The NSW rating maths is validated against hand-worked examples.** A new
  reference document (`STATUTORY-WORKED-EXAMPLES.md`) shows, in plain arithmetic
  with the Local Government Act sections, how each figure is calculated — the
  ordinary rate and minimum, the pensioner concession and its 50% / $250-cap /
  55%-government split, rate-peg capping, full and partial exemptions, postponed
  rates, and the Section 721 overdue register. A 24-check test runs the real
  engine on a controlled scenario and confirms every number to the cent. It's a
  maths check, not a legal sign-off — a rating professional should still review
  the interpretation — but it's a ready-made document for them to do that from.
- **199 automated checks, all green** (Property 34, Rates 64, Customer 22, Access
  27, Migration 28, Statutory 24).

## Earlier update (access locked down — permissions on every change, login lockout, optional HTTPS)

- **Every action that changes data now requires the right permission.** Before,
  only the most sensitive rates actions were gated; now the whole system is —
  each screen's create/edit/delete checks the signed-in user's role. A **Read-Only**
  user can see everything but is refused (with a clear message) if they try to
  change anything, anywhere. This is proven by a new 27-check access-control test:
  a Read-Only user is blocked from creating customers, editing properties, running
  levies, taking receipts, posting to the ledger, importing — everything.
- **Roles do the right thing.** A **Finance Officer** can take receipts and manage
  write-offs, refunds, the ledger and hardship, but can't run a levy or change the
  rate configuration; a **Rates Officer** runs rates; **Records** maintains the
  registers; the **Administrator** does everything. The permissions are checked in
  one place, consistently, for all 225 endpoints.
- **Login lockout.** Five wrong passwords in a row locks that account for 15
  minutes (an administrator can clear it instantly with a password reset). The
  lock is per-account, so one person fat-fingering their password never affects
  anyone else. There's also a quiet per-account throttle against rapid guessing.
- **Optional HTTPS.** Point the two new settings at a certificate and the API
  serves HTTPS, so passwords and sign-in tokens are never sent in the clear —
  important before the system is reachable beyond a single trusted machine.
- **147 automated checks, all green** (Property 34, Rates 64, Customer 22, Access
  control 27) — the new access rules didn't break anything.

## Earlier update (proven at scale — levy made ~8× faster on a 50,000-property roll)

- **The rating engine now handles a real-council-sized roll.** A new bulk data
  generator (`db/genroll.js`) loads tens of thousands of realistic assessments so
  the engine can be tested at true size rather than on the ~34-record demo.
- **A performance bottleneck was found and fixed.** On a **50,000-property**
  roll the annual levy took **~5.4 minutes** because it processed assessments one
  at a time (about 22 database round-trips each). It was rebuilt to calculate in
  memory and write in bulk, and now runs in **~40 seconds — roughly 8× faster** —
  with **every financial figure identical** (the levy totals still reconcile, the
  ledger still balances to the cent, the pensioner subsidy still splits exactly).
- **The everyday screens are fast at that size too:** the assessment register
  lists in **23 milliseconds**, the revenue report in under a second, the
  statutory statement in under a second. End-of-year roll-over of the whole
  50,000-property roll takes about 19 seconds.
- **Proven, not just claimed.** A new scale test (`db/scaletest.js`) re-checks the
  core financial invariants against the big roll (16/16 pass), and the full
  120-check suite still passes, so the speed-up didn't cost any correctness.

## Earlier update (automated rates tests + a real EOY bug fixed + readiness review)

- **The rates module now has a full automated test suite** (`db/ratestest.js`) —
  **64 end-to-end checks** covering the whole rating lifecycle: the rating
  calendar, levy raising and totals that reconcile, the balance formula (arrears
  + current − payments), the pensioner rebate and its government/council split,
  receipting → ledger → balance (and reversal), instalments summing exactly to
  the net levy, interest, arrears aging and Section 721, exemptions excluding
  non-rateable land, postponed rates reconciling (payable + postponed = the full
  charge), refunds and credits, hardship remission, payment arrangements,
  supplementary levies (pro-rata to the day), the general ledger balancing
  (debits = credits), the statutory rating statement, end-of-year roll-over, and
  notice generation.
- **Writing the tests found and fixed a genuine end-of-year bug.** The EOY
  "carry the rate configuration forward to the new year" step used a
  three-column matching rule where the table's rule is four columns (it includes
  the rating zone), so **the year roll-over failed with an error the moment you
  ran it**. It's fixed and now covered by a test — the kind of fault that never
  shows in a demo but would bite on 30 June.
- **The customer test suite is now part of the system** (`db/custtest.js`, 22
  checks) instead of living outside the repo, so it ships and runs like the
  others.
- **One command tests everything.** Double-click **Test.bat** (or run
  `node db/testall.js`) and all three modules run in turn — **Property 34,
  Rates 64, Customer 22 = 120 checks**, each against its own throwaway database
  so your real data is never touched.
- **A production-readiness review** (`PRODUCTION-READINESS.md`) benchmarks Rates,
  Property and Customer against the Civica Authority 6.10 End-of-Year Revenue
  (Rates) guide — an honest map of what's covered, what's partial, and what's
  left (mostly formal reconciliation reports and mailhouse extracts, several of
  which are best built alongside the coming Finance module).

## Earlier update (consistent screen chrome everywhere)

- **Every screen opened from the left-hand menu now looks and behaves identically.**
  The menu-launched screens that used to open differently — Configure Fields, Import
  Titles, Import / Export, Create Customer, Merge Customers, Duplicate Detection —
  now render as the exact same **inset card** as Search Properties, Debt Recovery
  and every other screen: the same rounded, centred card with the purple title bar
  and **pop-out / pop-in** control, and no close "×". Previously some of these
  opened edge-to-edge (full-bleed) while the base screens were cards; they are now
  one and the same. You leave a screen by choosing another menu item, and any screen
  can be popped out to fill the window. Forms keep their action buttons (Create, Run
  import, …) in a footer.

## Earlier update (staff logins, roles & permissions)

The system now has proper authentication and role-based access control — the
foundation that makes the audit trail meaningful and gates sensitive actions.

- **Sign-in.** LGERP now opens to a **login screen**. Staff sign in with a
  username and password; the session keeps you signed in across a refresh and
  expires after 12 hours. The default administrator is **`gloria` / `lgerp`**, and
  you're prompted to choose a new password on first sign-in.
- **Roles & permissions.** Five roles are seeded — **Administrator, Rates Officer,
  Finance Officer, Records Officer, Read Only** — each granting a set of
  permissions. Sensitive actions are gated: a Read Only user can view everything
  but change nothing; a Finance Officer can receipt, write off and refund but not
  run the levy; only an Administrator manages users. The **left-hand menu adapts to
  your permissions** — you only see what you're allowed to do.
- **User administration.** A new **Users & Roles** screen (Administration menu, for
  administrators) creates staff accounts, assigns roles, resets passwords and
  deactivates accounts, and lets you build custom roles with a permission
  checklist.
- **Real audit attribution.** Every change is now recorded against the person who
  made it — the audit trail we've been keeping all along finally says *who*, not
  just "System". The greeting ("Hi Gloria Jean") and the role shown in the menu are
  the actual signed-in user.
- **Security.** Passwords are hashed with **bcrypt** (via pgcrypto, in the
  database) — a plaintext password is never stored. Session tokens are opaque and
  only a hash of the token is kept, and the whole API requires a valid session
  (except the login and health checks). Migration 0055. Property self-test
  **34/34**, customer **22/22** green (both now sign in first); clean-room fresh
  install verified.

## Earlier update (Tier-4 — completing the rates module)

Six more functions that round the rates module out to production-complete, each
grounded in the Local Government Act.

- **Rate exemptions / non-rateable land (s555–556).** Mark land that's exempt from
  rates — churches, schools, public hospitals, Crown land, public charities — as
  fully exempt (s555) or exempt from the ordinary rate only (s556). Exempt land is
  excluded when the levy runs, and the screen doubles as the **exempt-land
  register** councils are required to keep.
- **Postponed / deferred rates (s585–595).** Where land is valued above its current
  use, set a lower **attributable value**; rates are charged on that and the
  difference is **postponed** (tracked per year), with a **write-off run** for
  postponements older than five years (s591). The postponed amount is deferred, not
  part of the payable balance.
- **Refunds & credit management.** A register of assessments carrying a **credit**
  (a negative balance after overpayment). Refund the credit back to the ratepayer,
  or **transfer it to another assessment** — both post to the ledger with an audit
  trail.
- **Hardship & interest remission (s564–567).** Log hardship applications (payment
  plan, interest waiver, extension, write-off) and approve or decline them.
  Approving an interest waiver or write-off **posts the relief straight to the
  ledger**.
- **Statutory Rating Statement.** The whole rating picture for a year in one page —
  revenue by category and charge, rebate government/council split, exempt and
  postponed land, the outstanding balance **aged into buckets**, and the
  **collection rate** — the figures behind the annual OLG return.
- **Assessment Sync (subdivision / consolidation).** Reconciles the rate roll to the
  property register: **opens** assessments for properties that have none (e.g. new
  subdivision lots) and **closes** assessments whose property has become historical
  (e.g. after a consolidation) — closing is blocked while a balance is outstanding.
- The levy and single-assessment raise were refactored onto one shared engine so
  exemptions and postponement apply identically everywhere. Verified end-to-end
  (including that postponement reconciles exactly against the minimum rate);
  property self-test **34/34**, customer **22/22** green; clean-room fresh install
  builds it all. Migrations 0052–0054.

## Earlier update (consistent pop-out / pop-in on every screen)

- **Every screen now opens the same way**, with the pop-out / pop-in control in
  its purple title bar — the same chrome the Create Customer and other action
  panels already had. Click **⛶** to pop a screen out to full screen (the left
  menu tucks away and the content fills the whole window); click **❐** to pop it
  back in and bring the menu back. This works on the list screens, the rates
  functions, the configuration and administration screens — everything — so the
  whole system feels consistent.

## Earlier update (left-hand menu — clicking always lands you there)

- **Every menu click now closes whatever was open and takes you to what you
  clicked.** The remaining issue was that opening a screen (e.g. a property grid)
  while a wizard or drawer was already open in the same module left the old drawer
  on screen — so clicking, say, Search Properties while the Import Titles wizard
  was open appeared to "do nothing". Now each menu click gives you a fresh view of
  the destination, clearing any open wizard/drawer first. Verified across
  same-module navigation, switching modules, and the config/import actions.

## Earlier update (left-hand menu — highlight, search & greeting)

- **The menu highlight now follows what you click.** Previously the highlight
  stuck on the "Search …" item, so opening Configure Fields (or Import / Export,
  Create Customer, a Rates function, etc.) left the wrong item highlighted. Every
  menu item now tracks its own selected state, so the item you clicked is the one
  that's highlighted.
- **A search box at the top of the menu.** Type to filter the menu to matching
  items across every module (sections with no match are hidden, and matches are
  expanded automatically); clear it with the ✕.
- **A greeting at the top.** The menu header now shows **"Hi Gloria Jean"** above
  the search box. The name comes from the configuration (it's a placeholder until
  staff sign-in / SSO is wired, and can be changed in the council settings).

## Previous update (Tier-3 — finalising the rates module)

Four operational features that close the loops on everything built so far, so the
rates module now covers the full cycle from levy to receipting to recovery.

- **Receipting.** A new **Receipting** screen takes a payment over the counter (or
  by phone/mail) against an assessment — pick a tender (cash, cheque, EFTPOS, card,
  BPAY, EFT, money order), and it posts the payment to the ledger, reduces the
  balance and prints a **numbered official receipt**. A dishonoured payment can be
  **reversed** (which posts the offsetting entry and marks the receipt reversed).
- **Direct Debit Run + bank file.** A **Direct Debit Run** processes every direct
  debit that's due — recording a payment against each and advancing its schedule —
  then lets you **download the bank direct-entry (ABA) file** to lodge with your
  bank. Preview first to see exactly what will be debited; past runs keep their ABA
  file for re-download. The council's own bank details (BSB / account / APCA user
  ID) are set on the Payment Methods screen.
- **Pensioner rebate subsidy claim.** A **Subsidy Claim** screen totals the
  **government-funded portion** of pensioner and special rebates for a year — the
  amount the council claims back from the state — with each rebated assessment
  listed and the total split into government-funded and council-funded shares, and
  a **CSV export** for the return. (A demo pensioner is now seeded so this shows
  real figures out of the box.)
- **Debt Recovery.** A **Debt Recovery** register lists every assessment with an
  overdue balance, its arrears age and the last recovery action taken. Escalate an
  account through the stages — **reminder → overdue notice → final notice → legal
  referral** — each generating a printable notice and logging a dated action, or
  **run a stage in bulk** across all overdue accounts.
- Verified end-to-end: a $100 cheque receipt reduced the balance and printed, then
  reversed cleanly back; a due direct debit processed into run DD00001 and produced
  a valid ABA file (type 0/1/7 records); the subsidy claim reported the $137.50
  government-funded portion of the demo pensioner's $250 rebate; and a reminder
  action generated an overdue notice and updated the register. Property self-test
  **34/34**, customer **22/22** green; a clean-room fresh install (createdb →
  migrate → seed) applies all of it. Migrations 0049–0051 + seed 0023.

## Previous update (Tier-2 #4 — direct debit & payment arrangements)

- **Ratepayers can pay off rates by instalments.** A new **Payment Arrangements**
  screen (Rates menu) sets up either a manual **arrangement** or an automatic
  **direct debit** on an assessment — a per-payment amount, a frequency (weekly,
  fortnightly, monthly, quarterly), an optional target total, and (for direct
  debit) the bank account details.
- **Recording a payment does the right thing.** Each payment you record **posts to
  the assessment's ledger**, reduces the balance, advances the **next due date**
  by the frequency, and clears any default. The arrangement **completes
  automatically** once the target is met or the balance clears.
- **Defaults are surfaced.** A **Review defaults** button flags any active
  arrangement whose payment is overdue (with a missed-payment count), so recovery
  can follow up. Filter the list by Active / Defaulted / Completed / Cancelled.
- **Bank details are stored safely.** For direct debit, only the **last 3 digits**
  of the account number are retained (e.g. `***678`) alongside the account name
  and BSB — never the full number.
- **Visible on the assessment.** The 360° view shows the active arrangement — its
  type, schedule, next due, paid-to-date and status.
- Verified end-to-end: a monthly $150 direct debit on the demo assessment masked
  the account to `***678`, a recorded payment dropped the balance by exactly $150
  and advanced the next due date one month, and review-defaults correctly found
  nothing overdue. Property self-test **34/34**, customer **22/22** green.
  Migration 0048.

## Previous update (Tier-2 #3 — General Ledger posting)

- **Rates now post to a general ledger.** A new **General Ledger** screen (Rates
  menu) summarises a rating year's activity into a **balanced double-entry
  journal** — levy, rebates, payments, write-offs, interest, legal fees and
  refunds each debit/credit the configured accounts. Preview first, then post
  (re-postable per year).
- **Trial balance + reconciliation.** See the **trial balance** across all
  accounts (with a balanced ✓ check), and a **reconciliation** of the Rates
  Debtors **control account** to the sum of assessment balances — the difference
  highlights any activity not yet posted.
- **Configurable chart of accounts.** A new **GL Accounts** tab (Rate
  Configuration) holds the chart of accounts and the per-event posting rules
  (which account to debit/credit). Seeded with a standard rates chart.
- Verified end-to-end: posting 2025/26 produced a balanced journal (Dr = Cr =
  $12,354.80); the trial balance balances; the control account reconciles to the
  debtors ledger. Property self-test **34/34**, customer **22/22** green.
  Migration 0047 + seed 0022.

## Previous update (Tier-2 #2 — printable rate notices)

- **Full rate notices you can print.** Generate notices in bulk for a year (or
  print one from an assessment) and open a proper **Annual Rates & Charges
  Notice** — council header, ratepayer + postal address, property, the year's
  charges (with per-service, minimum and pegged annotations), the pensioner/
  special **rebate** line, **arrears brought forward** by year, the **total
  amount due**, and the **instalment schedule** with due dates, plus how-to-pay
  (BPAY). One-click **Print / Save as PDF**.
- **Where to use it.** Notice Dispatch generates and lists notices with a **Print**
  action; the assessment 360° view has a **🖨 Print notice** button. Notice types:
  annual, instalment, supplementary.
- Verified end-to-end: a notice for the demo assessment rendered every section
  correctly (charges → net $1,665, arrears $2,580, total due $4,145, four
  instalments). Property self-test **34/34**, customer **22/22** green.

## Previous update (Tier-2 #1 — differential rating by zone / locality)

- **Rate differently within a category by locality.** A new **Zones / Localities**
  screen (Town, Village, Rural, Central Business, Industrial seeded) lets you set
  a zone on an assessment, and add **zone-specific rate rules** under Rate
  Configuration. At levy time the zone-specific rule is used when it exists,
  otherwise the category default — so, e.g., Business in the CBD can be rated
  higher than other Business land.
- **Configured and shown everywhere.** Rate Configuration has a **Zone** column
  and a zone picker (blank = applies to all localities); the assessment Edit
  screen has a **Zone / locality** picker; the 360° view shows the zone next to
  the category.
- Verified end-to-end: a Business assessment in the CBD picked up the 0.0057
  differential rate (25% above the 0.00456 Business default). Property self-test
  **34/34**, customer **22/22** green. Migration 0046 + seed 0021.

## Previous update (arrears aging + correct Section 721 recovery)

- **Unpaid rates are now carried forward as dated arrears.** The End-of-Year
  process snapshots each assessment's unpaid rates into an arrears record tagged
  with the origin year and the date they became payable, so debt keeps its true
  age across year rollovers (and the balance no longer “resets” at year end).
- **Section 721 recovery is now legally correct.** Instead of flagging any old
  assessment with a balance, it identifies assessments whose **oldest rates have
  actually remained unpaid for more than the threshold** (5 years for NSW, from
  when they became payable) — applying payments to the oldest debt first. It shows
  the genuine “unpaid since” date and the arrears outstanding, with a
  year-threshold selector.
- **On the assessment.** The 360° view now shows **arrears carried forward** by
  year (with the “became payable” date), and the balance breakdown uses the real
  dated arrears. A demonstration long-term defaulter is seeded so the recovery
  screen has an example — clear it by paying it off or deleting those arrears.
- Verified end-to-end: EOFY carried $12,255 of unpaid rates into arrears across 6
  assessments with balances preserved; a $2,000 payment cleared a defaulter from
  the recovery list; Section 721 reports “unpaid since 2020-06-30”. Property
  self-test **34/34**, customer **22/22** green. Migration 0045 + seed 0020.

## Previous update (clearer, less-strict config deletes)

- **Delete now tells you exactly where something is used.** Instead of a generic
  “in use” message, deleting a financial year, category, charge, rebate or
  instalment plan that’s referenced now names what and how many — e.g. “used by
  24 rate rules, 3 assessments and 45 raised charges. Remove or reassign these
  first.”
- **A financial year that was only *configured* (never levied) can now be
  deleted.** Its rate rules are configuration and are removed with the year, so
  they no longer block deletion — only real data (levied charges, instalments,
  ledger entries) does. Deleting the **current** year is still blocked with a
  clear message (“make another year current first”).
- Tests 34/34 + 22/22 green.

## Previous update (left-menu screens fill the content area, menu stays visible)

- **Screens launched from the left-hand menu now fill the main content area**
  (not a narrow side drawer) **while the left-hand menu stays visible and
  clickable** — you can switch straight to another menu item without closing
  first. Applies to Configure Fields, Import / Export, Import Titles, Create
  Customer, Merge Customers and Duplicate Detection. Record screens opened from a
  row/cog (view/edit an assessment, a customer, etc.) stay as side drawers.
  Tests 34/34 + 22/22 green.

## Previous update (fix — Rates “Configure Fields” opens from any function)

- **Fixed:** clicking **Configure Fields** under Rates did nothing if you were on a
  Rates function other than Assessments (e.g. Interest Run, Levy Run). The field
  designer only mounts on the Assessments screen, so the action wasn’t received.
  It now switches to Assessments first and opens the designer reliably from
  anywhere. No data or calculations were affected. Tests **34/34 + 22/22** green.

## Previous update (Rates Tier-1 #6 — Structured balance fields)

- **The balance is now broken down.** Each assessment’s single balance is split
  into the NSW balance fields — **current levy, arrears, interest, legal fees**
  (and other) — shown on the 360° view with what was raised and what’s
  outstanding for each, reconciling exactly to the balance.
- **Configurable payment allocation.** A new **Payment allocation** order (Rates
  Configuration → Interest) controls how payments and write-offs are applied
  across those fields — a credit waterfall in the council’s chosen sequence
  (default interest → legal → arrears → current). Reorder with up/down controls.
- **Legal fees.** The ledger now supports a **legal fee** transaction type
  (recovery costs), which appears as its own balance field.
- Verified end-to-end: with a $50 interest charge, $150 legal fee, $1,665 current
  levy and $400 in payments, the waterfall clears interest and legal first, then
  applies the rest to the current levy — total outstanding reconciles to the
  balance to the cent. Property self-test **34/34**, customer **22/22** green.
  Migration 0044.

This completes **Tier-1** of the rates gap analysis (rebates, instalments,
interest, rate-peg capping, per-service charges, structured balances).

## Previous update (Rates Tier-1 #5 — Per-service annual charges)

- **Charge × number of services.** Annual charges can now be levied per service —
  the new **per-service** calculation method multiplies the charge by the
  assessment’s **number of services**. The **Domestic Waste Management Charge** is
  seeded as per-service; a property with two waste services pays twice.
- **On the assessment.** The Edit screen has a **Number of services** field
  (defaults to 1); the 360° view shows the count and, on the charge line, the
  per-service breakdown (e.g. “$480.00 × 2 services”).
- Verified end-to-end: the $480 waste charge becomes **$960** at 2 services.
  Property self-test **34/34**, customer **22/22** green. Migration 0043 + seed 0019.

## Previous update (Rates Tier-1 #4 — Rate-peg capping)

- **The rate peg is now applied.** Each rate rule (Rate Configuration) has a
  **“subject to the rate peg”** flag — the ordinary/general rate is seeded on. At
  levy time, a pegged charge’s increase over the **same charge in the prior year**
  is capped at the year’s **rate-peg %** (IPART’s figure, held on the financial
  year). New assessments (no prior charge) aren’t capped.
- **Transparent.** A capped charge records what it **would have been** — the 360°
  view shows “(pegged from $X)” on the line, and Levy Run reports how many charges
  were capped and at what peg %.
- Verified end-to-end: a prior ordinary rate of $1,131 with a 3.8% peg caps an
  uncapped $2,760 down to **$1,173.98** (= 1131 × 1.038). Property self-test
  **34/34**, customer **22/22** green. Migration 0042 + seed 0018.

## Previous update (Rates Tier-1 #3 — Overdue interest)

- **Overdue interest, NSW-first.** The interest **rate** is set per financial year
  (Financial Years → “Overdue interest %”, NSW uses the Minister’s annual
  maximum — seeded at 10.5%). A new **Interest** settings tab controls the
  method (daily/simple or monthly), minimum balance and grace days.
- **Interest Run.** A new left-menu function accrues overdue interest across every
  assessment **as at a date**. Interest is charged on the outstanding balance
  **less the instalments not yet due**, from the date last accrued (or the first
  overdue instalment) up to the run date, then posted to the ledger. **Preview**
  shows the figures without posting; the run is **safe to re-run** (it only
  accrues the days since the last run, tracked per assessment).
- Verified end-to-end: a $1,565 overdue balance, 320 days at 10.5% daily →
  **$144.07** interest, posted to the ledger and reflected in the balance.
  Property self-test **34/34**, customer **22/22** green. Migration 0041 + seed 0017.

## Previous update (Rates Tier-1 #2 — Instalment schedules with due dates)

- **Instalment plans, NSW-first.** A new **Instalment Plans** screen (under Rates
  Configuration) defines the due dates and the share of the year’s net levy
  payable at each instalment, plus grace days. Seeded with the **NSW Quarterly**
  plan — four equal instalments due **31 Aug, 30 Nov, 28 Feb and 31 May**.
- **Generated automatically.** When a year is raised (levy run or per-assessment),
  the instalments are generated from the assessment’s plan (or the council
  default) against the **net** levy. Amounts sum exactly to the net (the last
  instalment takes the rounding remainder), and Jan–Jun due dates correctly roll
  into the next calendar year.
- **On the assessment.** The 360° view shows the instalment schedule — each
  instalment’s due date, amount and whether it’s **due** or **upcoming** — plus
  the total **due to date** and the next instalment. The Edit screen has an
  **Instalment plan** picker (defaults to the council plan).
- Verified end-to-end: a $1,665 net levy → 4 × $416.25 due on the right dates,
  summing exactly to the net. Property self-test **34/34**, customer **22/22**
  green. Migration 0040 + seed 0016.

## Previous update (Rates Tier-1 #1 — Pensioner & special rebates / concessions)

- **Rebate engine, NSW-first.** A new **Rebates & Concessions** screen (under Rates
  Configuration) lets you define rebate groups — pensioner, special/hardship or
  extra-pension — as a percentage of eligible rates, a flat amount, or a
  combination, with a **cap** and a **government vs council funding split**. Seeded
  with the **NSW Pensioner Concession** (50% of ordinary rates + domestic waste,
  capped at **$250/year**, 55% state / 45% council) and a hardship rebate.
- **Which charges are rebated is configurable.** Each rate rule (Rate
  Configuration) has a **“rebate-eligible”** flag — the pensioner concession
  applies to ordinary rates and domestic waste, not stormwater, exactly per NSW.
- **Granted on the assessment.** The assessment Edit screen has a **Rebate /
  concession** picker; the 360° view shows the granted rebate and, per year, the
  gross charge, the rebate, and the **net owing** (with the rebate shown against
  each eligible line).
- **Flows through levy + reporting + balances.** The rebate is applied when a
  year is raised (levy run or per-assessment), the **balance is net of the
  rebate**, and Levy Run and Reporting now show **gross levied, rebates, and net
  levied**, plus the government/council funding split.
- Verified end-to-end: a $1,640 eligible base → $250 rebate (capped), split
  proportionally across the ordinary rate and waste charge. Property self-test
  **34/34**, customer **22/22** green. Migration 0039 + seed 0015.

## Previous update (Property cog → “Show Customer” opens the linked customer)

- **Property → Customer link is live.** The property action menu’s **“Show
  Customer”** used to show a “coming soon” message. It now opens the property’s
  linked customer in the full **360° View** (Details, Properties, Payments,
  Communications, Audit — with Edit), exactly the way “Show Rates” opens the
  assessment. Property, Customer and Rates are now all linked to each other.
- It opens the property’s **owner** (falling back to the current, then primary,
  then first party on the property). If a property has no party linked yet, it
  says so — “add an owner on the property first” — instead of erroring.
- Verified end-to-end: from *2 Worth St Chullora* → Show Customer opens *Beardy
  Holdings Pty Ltd*’s 360° view; a property with no owner shows the guidance
  banner. Property self-test **34/34**, customer self-test **22/22** green.

## Previous update (BPAY & VG import — spreadsheet upload with column mapping)

- **BPAY Import and VG Import now take a spreadsheet file**, like every other
  import in the system. Choose a CSV (export from Excel as CSV), and it **matches
  the columns automatically** — you confirm the mapping (Assessment number,
  Amount, Date for BPAY; Assessment number, Land value for VG), then import. A
  downloadable template and a row-count preview are included, and there's no more
  paste-into-a-box step. Verified: uploading a payment CSV posts the receipts to
  the ledger.

## Previous update (reverse levy, sticky menu, alphabetical items)

- **Reverse a levy.** The Levy Run screen now has a **↩ Reverse levy** button (for
  authorised users, with a confirm). It removes the ordinary rates & levies raised
  for a year across all assessments — keeping supplementary charges — and adjusts
  balances. Audited like everything else.
- **Left menu is easier to use.** The sidebar is now **pinned and scrolls on its
  own**, so the long Rates list no longer pushes the page around — the menu stays
  put while the content scrolls.
- **Menu items are alphabetical** within every module (Property, Customers, Rates,
  Streets, Suburbs, Administration).

## Previous update (three fixes: Levy Run after rollover, S603 search, Show Rates)

- **Levy Run after an EOFY rollover.** Rolling over the year left the new year with
  no rates, so Levy Run dead-ended with “No rate configuration for this year.”
  **EOFY now carries the rate configuration forward** to the new year (the council
  then adjusts it), so the levy runs straight away.
- **Every property now has an assessment.** Only the six sample properties had
  assessments, so searching the S603 (and other) pickers for a property like “9
  Poplar” found nothing. Every property now gets a rate assessment (existing ones
  backfilled; new ones created automatically), so the pickers find any property.
- **Property cog → “Show Rates” works.** It used to show a “coming soon” message;
  it now opens that property's rate assessment (View → Edit, set category, raise
  charges). “Pay Rates” and “Show Payments” open it too.

## Previous update (left-menu tidy-up + everything is editable)

- **No more totals in the left menu** — the Rates items no longer show counts.
- **The read-only screens are now actionable.** Arrears, Section 721 and Notice
  Dispatch rows are clickable — they open the full assessment (View → Edit, raise
  charges, post payments/write-offs). **Classifications** lets you change a
  category directly in each row (as well as in bulk). **S603 Certs** now issues a
  real, numbered, printable certificate against the property (applicant, reference
  and fee captured), and lists previously-issued certificates with a Print link.
- **Fixed:** editing a dispute failed with “Choose an assessment”; disputes now
  edit correctly (status/outcome/resolved date).

Editability audit — confirmed working: Assessments (cog View/Edit/Cancel + New),
Levy Run, Classifications (inline + bulk), Arrears (drill-in), S603 (issue/print),
Write-Offs (ledger), Disputes (add/edit), Supplementary, Payment Methods,
Modelling, EOFY, Section 721 (drill-in), BPAY/VG import, Notice Dispatch (generate
+ drill-in), Reporting.

## Previous update (Rates functions in the left menu — all built out)

The rates functions now live in the **left-hand menu** under Rates (with live
counts on Assessments and Arrears), and every one is a working screen:

- **Write-Offs & Adjustments** — post write-offs, payments, interest and
  adjustments to an assessment's **ledger**; the balance updates automatically and
  everything is audited.
- **Classifications** — tick assessments and assign/change their rating category.
- **Disputes** — log valuation/rating objections against an assessment, track
  status and outcome.
- **Supplementary** — raise a pro-rata interim charge (days/365) for a mid-year change.
- **Payment Methods** — configure the channels (BPAY, Australia Post, direct debit,
  Centrepay, card, EFT), biller code and instalment plan.
- **Modelling** — adjust the rate-in-$ per category and see the projected yield vs
  current, without touching live charges.
- **Section 721** — long-outstanding assessments eligible for recovery.
- **EOFY Process** — close the current rating year and open the next.
- **Notice Dispatch** — generate numbered rate/instalment/reminder notices for a year.
- **BPAY Import** — import a payment file and post receipts to the ledger, matched
  by assessment number.
- **VG Import** — import Valuer General land values onto assessments.
- **S603 Certs** — the rates-and-charges-owing certificate for an assessment.
- **Import / Export** — export the rate roll (CSV).

Backed by a new financial **ledger** (assessment_transaction), plus disputes and
notices tables. All verified writing/computing correctly; property 34/34,
customer 22/22.

## Previous update (Rates workspace — all functions, one screen)

The Rates module is now a single workspace with a **top tab-bar of every rates
function**: Assessments, Levy Run, Classifications, Import/Export, Arrears, S603
Certs, Write-Offs, Disputes, Supplementary, Modelling, Payment Methods, EOFY
Process, Section 721, BPAY Import, VG Import, Notice Dispatch and Reporting. The
Assessments and Arrears tabs show live counts.

Live now (build directly on the existing rating engine):

- **Levy Run** — raise (or safely re-raise) a whole financial year's rates and
  charges across every active assessment in one batch (the “making of the rate”),
  with a summary of assessments processed, charges raised and total levied.
- **Arrears** — every assessment with an outstanding balance, highest first, with
  the count and total outstanding.
- **Reporting** — revenue levied by category and by charge for the selected year,
  plus total outstanding.

The remaining tabs are framework panels that state exactly what each will do (and
its NSW legislative basis) — they'll be built out wave by wave. Next up: the
calculation depth (differential/special levies, concessions/pensioner rebates),
then Notice Dispatch and the payments/receipting engine that Arrears feeds.

## Previous update (adding a financial year — validation fixed)

- **Adding a financial year now validates properly.** The start/end date columns
  are required, but the form previously let you submit without them, which caused
  an ugly server error and no clear reason. Now the required fields (Code, Start
  date, End date) are marked with a red asterisk, and if any are missing you get a
  clear in-drawer message (“Please fill in: …”) instead of a failed save. The
  server also validates (dates required, end after start) so it can never error
  out. The same required-field validation was added to the Categories, Charges and
  Rate Configuration editors.

## Previous update (“Create new customer” opens the real form)

- **The customer type-ahead now creates a proper customer.** When linking a
  ratepayer (or a property owner) and nobody matches, the option now reads
  **“Create new customer”** and opens the **full Create Customer form** — Person/
  Business, contact details, account, linked properties, postal address, consent,
  custom fields — instead of stashing a bare name. Whatever you'd typed carries
  into the name, and once you press Create the new, complete customer is linked to
  the assessment (or property). This applies everywhere the type-ahead is used, so
  every linked ratepayer/owner is a legitimate customer record.

## Previous update (cog button never wraps)

- **The ⚙ cog button now always sits on one line** (gear + arrow side by side)
  across every grid and list in the system, instead of occasionally wrapping to
  two lines in a narrow column. Fixed once in the shared style so it stays
  consistent everywhere, now and on any new screen.

## Previous update (Rates Configuration — cog menu + working edit)

- **Cog action menu on the configuration tables.** Financial Years, Rating
  Categories, Charges & Levies and Rate Configuration now use the standard **⚙
  cog menu** (Edit / Delete) on each row, matching every other screen — no more
  plain “Edit” buttons.
- **Edit now clearly works.** Previously “Edit” quietly populated a form at the top
  of the page, which was easy to miss (it looked like nothing happened). Edit (and
  Add) now open a proper **editor drawer** with the values pre-filled, exactly like
  editing elsewhere. Delete is guarded — anything already in use (a charge on a
  rate rule, a year with charges raised) can’t be deleted, with a clear message.

## Previous update (Rates register — configurable columns)

- **Columns button on the Rate Assessments register.** Just like the Property and
  Customer grids, there's now a **▦ Columns** control to choose which columns
  show. It uses the same column manager and the register renders the columns you
  pick, in order. **Custom fields — including calculated ones — can be added as
  columns too** (e.g. show the calculated interest estimate right in the list),
  and every visible column header stays a working filter.

## Previous update (Rates register brought in line with the rest of the system)

- **Action menu (cog) on every row.** The Rate Assessments register now has the
  same **⚙ cog menu** as the other grids — View / Edit / Cancel (or Reactivate) —
  floating and non-clipping, consistent across the system.
- **Every column header is a filter.** The Current balance column is now a working
  filter (enter a minimum, “≥ $”) instead of an empty header — no static headers.
- **Configurable custom fields on assessments.** Rates now supports custom fields
  through the **same metadata engine** as Property and Customer (Rates → Configure
  Fields). Add any field — text, number, date, dropdown or **calculated** — and it
  appears on the assessment form and 360° view. **Calculated fields compute
  correctly** (verified): a seeded example, *Annual Interest (est. @ 9%)*,
  recalculates from the assessment balance on every save. Custom values are stored
  in the assessment's `custom_data` and audited like everything else.

## Previous update (Rates module — Phase 1: rating foundation + register)

The Rates module has started. This first phase lays the foundation the rest of
the module (calculations, notices, payments, debt) builds on, configured for NSW.

- **Rate assessments.** A new **Rates → Rate Assessments** register. Each
  assessment has a **permanent, unique number that is NOT tied to a financial
  year** (as required), links to a **property** and a **ratepayer (customer)**, and
  carries a rating category and status (active / inactive / proposed / cancelled).
- **Per-year rates with full history.** Rates are raised **per financial year** and
  every year is kept — the assessment's 360° view shows a **7-year history** with a
  per-charge breakdown (ordinary ad-valorem rate, domestic waste, stormwater levy),
  showing the value and rate-in-$ used and flagging where the **minimum rate** was
  applied.
- **Configurable rating engine (NSW).** Everything is data-driven under **Rates →
  Rates Configuration**: financial years (with the IPART rate peg), rating
  categories (Residential / Business / Farmland / Mining / Mixed), charge & levy
  types, and the **per-year rate rules** (rate-in-$, base amount, minimum) — all
  editable without a code change, so other states/charges can be added later.
- **Raise / recalculate.** From an assessment you can raise (or safely re-raise) a
  year's charges; the ad-valorem + base + minimum calculation runs from the
  configured rules. Everything is audited.

Still to come in later phases: the full legislative engine for other states,
billing/notices, payments & receipting, debt management, objections, and the
customer portal.

## Previous update (removed the redundant Owner Contact Phone)

- **The "Owner Contact Phone" field is gone from the property Owner section.** The
  owner's phone now lives on their linked customer record, so a separate
  property-level phone box was redundant. It's hidden from the Details form, the
  read-only view and grids (migration `0034`). The field and any data are kept in
  the metadata, so a council can re-enable it under Configure Fields if they ever
  want it back.

## Previous update (postal address has Google quick-find)

- **The customer postal address now has a Google address search.** Previously the
  Postal Address section was plain text boxes with no lookup. It now has a **Quick
  find postal address** box at the top: start typing and pick a suggestion, and
  Address line 1, Suburb, State and Postcode fill in automatically — the same
  Google Places search used on the property screens (it uses your configured
  Google key, and falls back to the council address register if no key is set).
  You can still type any field by hand.

## Previous update (Owner section links to the customer register)

- **The Owner section on a property's Details tab now shows the real owner(s).**
  Previously, when editing a property, the "Owner" section only offered an *Owner
  Contact Phone* box — the linked owner from the customer register wasn't shown
  there. Now it lists each linked owner by name and customer number, and **clicking
  an owner opens their full customer record** (the 360° view) right over the
  property. A **Link / manage owners** button jumps to the Owners tab to add,
  remove or transfer owners, and if no owner is linked yet it says so plainly. The
  contact-phone field is still there but sits underneath as a secondary detail.

## Previous update (consistent customer numbers + full write-verification pass)

- **Customer numbers are now consistent.** New customers were coming out as
  `000001`, `000002`… with no leading letter, while the sample customers read
  `C000001`, `C000002`. The number generator now prefixes every customer with
  **`C`**, and any existing prefix-less numbers were renumbered into the C-series
  (no duplicates), so the whole register reads the same. Migration `0033` handles
  existing databases; a fresh install is consistent from the first customer. (You
  can still change the prefix yourself under Administration → Number Formats.)
- **Full database write-verification.** Re-ran the automated suites on clean data
  (**property 34/34, customer 22/22**) and hand-checked every newer feature writes
  a real row: issuing a certificate, generating a document from a template (with
  the merge fields filled in), logging a communication/note, saving Australia Post
  settings, and a one-step change of ownership (ends the old owners, records the
  new owner with the sale detail, refreshes the owners shown on the property). All
  confirmed persisting to the database.

## Previous update (row action menu no longer cut off)

- **The cog (⚙▾) menu now opens in full.** On the property and register grids the
  row action menu was being clipped by the table's scroll area, so its lower items
  were cut off unless you filtered the list down to a few rows. The menu now floats
  above the grid, anchored to the cog you clicked, so every action is visible and
  the list scrolls on its own if it's long. Click anywhere outside it, or scroll the
  page, to close it. Same fix applied to the Streets and Suburbs grids.

## Previous update (phone validation relaxed)

- **Owner Contact Phone no longer blocks.** The demo phone field shipped with a
  strict landline mask that only accepted `(02) 1234 5678` and was rejecting valid
  numbers (and failing imports). It now accepts any common Australian format —
  landline or mobile, with or without spaces/brackets — and the forced input mask
  is removed. (It was never a mandatory field.)

## Previous update (Property Register completeness — pre-Rates)

Closed the small gaps found when checking the modules against the Rates
requirements catalogue, so the Property Register is complete before the rates
engine:

- **New property fields:** Property Description, Valuation Number, GIS Reference,
  and Effective Date.
- **Primary owner.** Ownership links now have a **Primary owner** flag (one per
  property). Add an owner as primary, or “Make primary” on the Owners tab; the
  first owner on a new property is set primary automatically.
- **“Cancelled” property status.** Alongside Active / Inactive / Proposed, a
  property can now be **Cancelled** (cog → Cancel property). Cancelled and retired
  properties both appear under “Show retired”, and can be restored.
- **New owner/land types:** “Retirement Village” (land classification) and
  “Incorporated Association” (owner/company type).

## Previous update (Owners on new property, council defaults, pop-out)

- **Owners on the New Property screen.** The old “Contact” section is now
  **Owners**: link the owner(s) to the customer register, with **more than one
  owner** allowed. Every property must have an owner (Create is disabled until one
  is added). Search an existing customer, type a new owner’s name, or press the
  **＋** next to a row to create a full customer record without leaving the screen.
- **Council defaults auto-fill the location.** A new **Administration → Council
  Details** screen holds your council’s standard details (State, Country, LGA,
  County, Parish, Locality, Riding, default Ward). New properties **pre-fill**
  these Location fields automatically (still editable per property).
- **New Property pops out to full screen** like the other screens (the ⛶ button
  top-right).

## Previous update (Lot/Plan on new property, Word templates, email)

- **Enter the Lot / Plan when creating a property.** The New Property screen now
  has a **Title & Parcel** section — pick the title type (DP, SP…) and enter the
  Lot, Plan, LPI Lot ID and land area as you create the property. You can still
  add more parcels/titles later from the Parcels & Titles tab (which now also has
  an “Add a parcel” button).
- **Upload Word templates.** Document Templates now accepts **.docx** uploads —
  the Word document is converted to an editable template automatically, and any
  merge fields you typed in Word (e.g. `{{propertyAddress}}`) are kept.
- **Email a certificate or document.** Certificates and generated documents now
  have an **Email** button — send them straight to a recipient (the document is
  attached and shown in the email). Set up your council’s mail server once under
  Administration → GIS Integration → **Email (SMTP)**, with a test-send button.

## Previous update (editable certificates + document templates)

- **Add your own content to a certificate.** When issuing a certificate you can
  now add extra matters (heading + detail) and a free-text “Additional
  information” block — and you can **Edit** an issued certificate’s content later
  and re-print. Planning certificates still auto-list the property’s flagged
  notations; your additions appear alongside them.
- **Document templates.** A new **Administration → Document Templates** library:
  create or **upload** documents (letters, notices, forms) with merge fields like
  `{{propertyAddress}}`, `{{owners}}`, `{{zoning}}`, `{{today}}`. Buttons insert the
  fields for you.
- **Generate, edit and save documents on a property.** On a property’s
  **Documents** tab, “Create from template” fills the merge fields from that
  property, opens the document for you to **edit freely**, then save (draft or
  final) and print. Uploaded file attachments still live in the same tab.

## Previous update (module completeness: certificates, comms, more)

A full check of the Property and Customer modules (property tests 34/34, customer
22/22, plus targeted checks — all writing to the database correctly), then four
additions to round them out for council use:

- **Property certificates.** A new **Certificates** tab on a property lets you
  issue and print the full NSW conveyancing set — **Section 10.7(2)** and
  **10.7(2) & (5)** planning certificates, **Section 603** rates, **735A** and
  **121ZP** outstanding notices, **88G** positive covenants, **Building
  Information** and **Swimming Pool** certificates. Planning certificates
  automatically list the property’s attributes flagged “show on certificate”, and
  each certificate is numbered, captures a point-in-time snapshot, and opens a
  ready-to-print page (Print / Save as PDF). The list is council-editable, so you
  can add more types.
- **Communications & notes.** A new timeline to log letters, emails, SMS, phone
  calls, meetings, notices and free-text notes — on **both** customers (360° View
  → Communications) and properties (View/Edit → Notes), with direction and who
  logged it. The customer Communications tab is now live.
- **Customer completeness.** Added ABN / ACN / GST for businesses, a preferred
  contact method + “do not contact”, concession-card details (type / number /
  expiry) for pensioner rebates, and date of birth / deceased fields.
- **Audit coverage.** The audit log now also records changes to improvements,
  valuations, ownership links, documents, certificates and communications (it
  previously tracked only the property, parcels and attributes).

## Previous update (zoning classification now holds)

- **Classification is remembered.** Fixed a bug where a property’s zoning
  Classification opened blank in the Edit form even when it was set. It’s a
  column-backed lookup, and the form was loading it by label instead of by code,
  so the dropdown never matched. The form now pre-selects the saved zoning, and
  saving keeps it. (Saving was already fine; the value just wasn’t showing.)

## Previous update (tidier property action menu)

- **Slimmer cog menu.** The property row menu (⚙) now shows just **View, Edit
  Property, Subdivide, Retire and Delete** (plus the coming-soon cross-module
  links). The detail shortcuts — Parcels & Titles, Attributes/Messages,
  Improvements, Attach Document, Change of Ownership, Audit History — and the
  “Add/Edit address” item have been removed, because they’re all reachable as tabs
  once you open **View** (read-only) or **Edit** (editable).
- **No icons in the menu.** The little symbols next to Retire/Delete are gone —
  the menu is clean text.

## Previous update (Australia Post address validation + mail-out barcodes)

- **Validate customer postal addresses with Australia Post.** On a customer’s
  360° View → Details, there’s now an **Australia Post** panel: press
  **Validate**, and the postal address is checked, the **DPID** (Delivery Point
  Identifier) is stored, and the **4-State Customer Barcode** is generated and
  shown — ready for mail-outs.
- **Ready to connect.** Under Administration → GIS Integration there’s an
  **Australia Post** panel to plug in your AMAS-certified provider (Australia
  Post’s own API, or a certified provider such as DataTools/Melissa): pick the
  provider, paste the endpoint + key, switch it on, and test an address. Until a
  provider is connected the system says “not connected” rather than inventing a
  DPID — because a real DPID can only come from a certified match against
  Australia Post’s Postal Address File.
- **Validate from the Edit screen too.** The Edit Customer postal section now has
  a **📮 Validate with Australia Post** button, so you can check an address right
  where you type it (as well as on the 360° view).
- **Note on barcodes.** The barcode is built to Australia Post’s published 4-State
  spec, but (as with any barcoding software) it must pass Australia Post **AMAS
  certification** before you can lodge discounted barcoded mail.
- **Google “Test key” button.** The Google Maps settings panel now has a **Test
  key** button that runs a real address search with your key and reports exactly
  what Google says (e.g. “Places API (New) isn’t enabled”) — no need to open the
  browser console.
- **Google loader fix.** Fixed a bug where Google loaded in a way that didn’t
  expose the Places search (the “importLibrary is not a function” error) — the
  Maps script now loads so both the map and Places API (New) work with a valid key.
- **Map falls back gracefully.** If the map can’t load from Google (usually the
  **Maps JavaScript API** isn’t enabled on the key — it’s a separate API from the
  one address search uses), the app now quietly shows the free OpenStreetMap map
  instead of Google’s “Something went wrong” box, and tells you why.

## Previous update (Google Maps address search fixed)

- **Why it wasn’t working.** The address suggestions used Google’s old
  `Autocomplete` widget, which Google switched off for newer keys on 1 March 2025 —
  so it failed silently. And the property “Quick find address” box had never
  actually been wired to Google; it only searched the council register.
- **Now on the modern Google API.** The property Quick-find address now pulls
  suggestions straight from Google (the new Places API), and picking one fills in
  the address fields **and drops the map pin** automatically. If Google can’t be
  reached it quietly falls back to your street register so entry never breaks.
- **A place to manage the key.** Administration → GIS Integration now has a
  **Google Maps** panel where you can paste/replace the API key and switch Google
  on or off — no more editing the database. The key needs **Maps JavaScript API**
  and **Places API (New)** enabled on it.
- **Clearer diagnostics.** If Google can’t start, the address box now names the
  likely reason (e.g. “Places API (New) isn’t enabled on this key”) and points you
  to the browser console (F12) for Google’s exact error, instead of a generic
  message. NOTE: the key that shipped in the original setup was only a **sample
  placeholder** — paste your own Google Cloud key in the new panel.

## Previous update (link properties while creating a customer)

- **Link properties on the Create screen.** The “Linked properties” section now
  appears on the **Create Customer** screen too (above Postal Address, same as
  Edit) — search an address and add it right there. The chosen properties are
  linked the moment you press **Create**.
- **Postal address remembers the linked property.** As soon as you add the first
  property, the postal address defaults to that property’s address (you can still
  open Postal Address and change it if their mail goes elsewhere).

## Previous update (consistent section headers)

- **Purple section headers.** The dark charcoal “Properties: 1” style header on
  the 360° View (Properties, Audit Trail and the coming-soon module tabs) and on
  the Customer Merge screen has been restyled into the LGERP purple design
  language — a light-lavender bar with an uppercase purple label, a purple count
  badge, and a purple-outline “Manage” button — so it matches the rest of the
  screens instead of standing out.

## Previous update (Audit Trail tab + Waste Collection naming)

- **Audit Trail tab.** The customer’s change history moved out of the Details tab
  into its own **Audit Trail** tab (after Communications) on the 360° View — the
  Details tab is now just the contact card.
- **“Waste Collection” everywhere.** Every “Recycling Pickups” reference is now
  **Waste Collection** (the 360° View tab and the merge screen tab), consistent
  with the “Book a Waste Collection” action.

## Previous update (cross-linking + customer edit fixes)

- **Owners link to real customers.** On a property’s Owners tab, “Add an owner /
  occupier / contact” and “Transfer ownership” now use a **customer type-ahead** —
  search an existing customer and the ownership record links to that customer
  (🔗), keeping the modules joined up. If nobody matches you can still add a new
  contact by name (it gets a proper customer number).
- **Edit Customer saves again.** Changing an email (or editing a business with no
  mobile) no longer blocks Save: **consent is only required when creating** a
  customer, and **mobile is now optional** (email stays the required contact).
- **Linked Properties now sits above Postal Address** on the customer form.
- **Postal address defaults to the linked property.** If a customer has a linked
  property and no postal address yet, the postal address pre-fills from it (with a
  note) and you can edit it if it differs.
- **Merge moved to the left menu.** “Merge Customers” is now under the Customers
  menu (both keep/delete pickers start empty), instead of the per-row cog.

## Previous update (consistent Edit button + richer merge screen)

- **One Edit style everywhere.** Every view/detail screen now uses the same
  **✎ Edit** button in the top-right of the header (next to full-screen/close).
  The customer 360° View’s Edit moved up there to match the property View; the
  360°’s action row keeps its module buttons (Create Service Request, etc.).
- **Merge screen rebuilt as “Customer Merge Details”** (matching iConcierge):
  - **Customer to keep** and **Customer to delete** pickers (searchable).
  - **Match confidence rating** — a High/Medium/Low score (0–100%) with a bar and
    the exact signals behind it (✓/✗ Email, Mobile, Last name, First name,
    Business name, Shared property). Mobile matching ignores formatting.
  - **Tabs** — Recycling Pickups, Properties, Service Requests, Payments,
    Communications. Properties is live (shows which records belong to Keep vs
    Delete and that Delete’s move to Keep); the others show a “coming soon” panel.
  - **Continue** performs the merge (the delete customer’s records move to keep;
    the duplicate is retired for history).

## Previous update (Back arrow on secondary screens)

Screens opened from another screen now have a **← Back** arrow in the header that
returns you to where you came from — instead of the × dropping you all the way
back to the list. For example: a customer's 360° View → **Manage** properties now
shows Back, which returns you to the 360° View (the × still closes everything).

- The Back arrow only appears on **secondary** screens (those opened from another
  screen); screens opened straight from the grid don't show it.
- Built on a small navigation **stack**, so it also works several levels deep and
  refreshes the screen you return to. Clicking the dimmed background steps back
  one level too.
- Applied across the customer screens (360°, Edit, Properties, Merge, Duplicate
  settings); the reusable `Drawer` now supports `onBack`, so any future
  secondary screen gets the same behaviour for free.

## Previous update (retire / delete a property + fix imported addresses)

Answers "so this property never gets removed?" — properties can now be removed,
two ways, and imported placeholder properties can be fixed.

- **Retire property** (property cog) — hides it from the active list but keeps it
  for audit/history. Reversible.
- **Show retired** (toolbar toggle) — lists retired properties; each offers
  **Restore** or **Delete permanently** from the cog.
- **Delete permanently** — fully removes the property and its parcels, links,
  attributes, improvements, valuations and documents. It **refuses if the
  property still has current owners/occupiers** (a safety net for live records)
  and offers a "Delete anyway" override; orphaned parcels are cleaned up too.
- **Add / edit address** (property cog) — for LPI/title-import properties that
  came in with only a Lot/DP and a placeholder name, a direct way to give them a
  real street address (it opens the address entry; the placeholder is replaced on
  save).

Note: on the customer's Properties screen, **Remove** still only detaches the
property *from that customer* — deleting the property itself is the new
Property-cog action above.

## Previous update (edit & remove any linked property)

Fixes a gap where a property linked to a customer couldn't be changed or removed
if it wasn't a "current" link — which happened for ownership records that arrived
from a title/LPI import (they show the role, e.g. "Owner", and an "ended" status
rather than a residential status).

- **Every linked property is now manageable** — current or ended. In the
  Properties manager (Edit Customer → Linked Properties, or 360° → Manage) each
  row has **Edit** and **Remove**.
- **Edit** sets or changes the **residential status** and whether the link is
  **current** (so you can turn an imported "Owner" role into "I own and do not
  live in this property", or mark it current again).
- **Remove** fully detaches the property from the customer.
- Ended links now read clearly — e.g. "Owner · — ended 2026-07-15" — instead of a
  bare, un-actionable row.

## Previous update (Customer 360° View — tabbed record view)

The Customer 360° View is rebuilt to show everything about a customer in one
place, in our modern style:

- **Action bar** — Edit Customer, Create Service Request, AI Service Request,
  Book a Waste Collection (the last three note "coming soon" until those modules
  exist).
- **Tabs** — Details, Service Requests, Recycling Pickups, Properties, Payments,
  Communications, each with a counted section header (e.g. "Properties: 2").
- **Details** — contact, account, consent and recent changes at a glance.
- **Properties** — live: the customer's linked properties with residential status
  and a Manage button.
- **Service Requests / Recycling / Payments / Communications** — these modules
  aren't built yet, so each tab shows a tidy "wired, coming soon" panel. The 360°
  view is already plumbed for them, so they light up automatically once each
  module ships — no rework.
- Full-screen capable like every other action screen.

## Previous update (edit-screen property links + full-screen pop-out + mobile-first)

- **Link properties from inside Edit Customer.** The customer edit screen now has
  a **Linked Properties** section — add a property (with its residential status)
  or unlink one without leaving the edit form. The standalone "Show Property
  Information" screen still exists; both use the same panel.
- **Pop out any action screen to full screen.** Every screen opened from a cog /
  action menu (customer create/edit/360/properties/merge and the property drawer)
  now has a **⛶ full-screen** button in its header — one click makes it edge-to-
  edge, and back again. Handy on big monitors and essential on small ones.
- **Built mobile-first.** These changes follow a new `MOBILE.md` strategy: all
  logic lives in the API (so a future native app reuses the exact same endpoints
  and metadata), screens open through one shared full-screen-capable **Drawer**,
  and we embed related editing (like property links) instead of stacking modals,
  which read badly on a phone.

## Previous update (Customer module)

The first release of the **Customer module** — built on the same metadata engine
as Property, so it has a configurable grid, editable dropdowns, custom fields and
a council-controlled number format from day one.

- **Customer register.** A Customers list (ID, Title, Name, Phone, Mobile, Email)
  with per-column filters, reached from the new **Customers** menu. Sequential,
  council-controlled customer numbers (change the format in Number Formats).
- **Create / edit — person or business.** One form with a **Person / Business**
  toggle: a person has Title/First/Middle/Last; a business has a Business /
  Trading name and Company Category. Plus phone, mobile, email, customer type
  (ratepayer, renter, business…), debtor number, subsidy %, pensioner flag,
  a **postal address** (for customers with no linked property), and the consent
  agreement.
- **Duplicate detection — councils control it.** As you type an email or mobile,
  the form checks for an existing customer (mobile matching ignores spaces and
  formatting). Councils choose the behaviour in **Duplicate Settings**: *warn but
  allow* (default), *block until resolved*, or *off*, and whether to match on
  email, mobile or both.
- **Merge / de-duplicate.** A **Merge duplicate…** action picks a survivor and
  folds one or more duplicates into it — their property links move across and the
  duplicates are retired (kept for history).
- **Linked properties with residential status.** A **Show Property Information**
  screen links a customer to one or many properties, each with a residential
  status ("I live in and own this property", "I own and do not live in this
  property", "I rent and live in this property"…). Customers can also exist with
  **no property at all** (postal address only).
- **360° View.** A read-only overview: who they are, contact details, account
  flags, consent, linked properties and recent changes.
- **Custom fields.** Customers → Configure Fields adds your own fields, exactly
  like Property.
- **Cog actions for other modules** (service requests, venue/waste bookings,
  payments, communications, generate password, councillors) are wired to each
  customer and show a "coming soon" note until those modules are built.

Nothing in Property changed — the shared customer records that back property
ownership keep working, and the full property self-test still passes.

## Previous update (database check tool)

- **Check-Database.bat** — a one-click, read-only check that confirms the app is
  saving to your real PostgreSQL database. It shows what it connected to, a count
  of everything stored (properties, parcels, owners, buildings, valuations…), and
  the most recent changes from the audit log. Run it, add or edit a property, run
  it again — the counts move and your change shows at the top. See `TESTING.md`
  section B. (This complements Test.bat, which uses a throwaway copy so it never
  touches your real data.)

## Previous update (proper View screen + a calmer property form)

- **View is now a real view screen.** Opening a property with the **View** cog
  shows a clean, read-only overview — the address, property number, classification,
  rate assessment and current owner up top; an "at a glance" count of parcels,
  attributes and buildings; then the filled-in details grouped and labelled. No
  input boxes, no editable map, no save button. Every tab (Owners, Improvements,
  Valuations…) is read-only in View, so nothing can be changed by accident.
- **One click to edit.** A **✎ Edit** button sits in the View header (and at the
  bottom of the overview) — press it and the same drawer switches into full edit
  mode. **Edit Property** from the cog still opens straight into edit as before.
- **The edit form is far less overwhelming.** The property Details form is now
  organised into **collapsible sections** — Address, Planning, Land, Location/map
  and so on — so you open only the part you're working on. Each panel shows how
  many fields it holds (and how many are already filled).
- **Address entry is calmer.** The address section opens with just the
  **quick-find** box and the composed-address preview; the detailed grid of
  unit/level/house-number boxes stays tucked behind an **"Enter / adjust address
  manually"** toggle until you actually need it.

## Previous update (buildings depth + one-step change of ownership)

- **Deeper building / improvement detail.** Each improvement now records
  **building use** (Residential, Commercial, Retail, Office, Industrial, Mixed
  Use, Public, Community, Rural, Storage), **NCC / occupancy class** (the full
  Class 1a–10b classification), **number of storeys**, **footprint (m²)**, an
  **accessible / disability-access** flag and a **demolished / demolition date**
  status. The improvement types list is expanded (dwelling, unit block,
  townhouse, garage, carport, shed, pool, commercial, retail, office, industrial,
  warehouse, public, community, farm). Every one of these lists is editable via
  the lookup editor — add, rename or deactivate options as your council needs.
- **Change of ownership in one step.** The Owners tab now has a **Transfer
  ownership** action that records a sale properly in a single move: it ends the
  current owner(s), creates the new owner (person or entity, inferred from the
  ownership type) and captures the **transfer/settlement date, sale price, share
  and land registry reference** together — instead of two disconnected edits.
  You can untick "end the current owner(s)" to add a co-owner instead.

## Previous update (edit dropdown options + alphabetical lists)

- **Edit a dropdown field's options in Configure Fields.** Editing any
  dropdown/lookup field (e.g. Classification, Ward, Bin Collection Day) now shows
  a **Dropdown options** panel where you can **add, rename and deactivate** the
  choices — no need to recreate the field.
- **Alphabetical everywhere fields/attributes are listed.** The Configure Fields
  list, the Property Attributes screen, the attribute pickers (single & bulk) and
  the Columns chooser are now sorted **A→Z** by name.

## Previous update (register depth: valuations, ownership, register fields)

- **Requirements traceability matrix** (`REQUIREMENTS.md`) — every one of the 28
  functional/technical requirement areas is mapped to Built / Configurable /
  Partial / Planned, so nothing gets lost or overwritten as we go.
- **Valuations tab** — record Valuer General / council valuations (land value,
  capital improved value, site value, effective date, VG reference) with full
  **history**; marking a new one "current" supersedes the previous.
- **Register & land fields** — Section, Portion, Community Title No., Crown Land
  Ref, Ward, Riding, Locality, LGA, Parish, County, State, Country, Postal &
  Alternate address, Frontage, Depth, Land Classification, Occupancy Status —
  all data-driven (editable/hideable via Configure Fields).
- **Ownership & occupiers** — role types expanded (Owner, Ratepayer, Occupier,
  Tenant, Leaseholder, Commercial Tenant, Government Agency, Community
  Organisation, Mortgagee, Trustee, Agent, Notice) with **ownership type,
  share, purchase date and sale price**.

## Previous update (one-click address quick-find)

- **Type the address once, fill everything.** The address section now opens with a
  **Quick find address** typeahead. Type an address (e.g. `5/12-14 Rusden
  Armidale`), pick the match, and the structured fields fill themselves in one
  click — Unit 5, House 12–14, Street linked to the register — with the composed
  address generated automatically. You can still adjust any field afterward.

## Previous update (multi-attribute bulk + GIS connector)

- **Apply several attributes at once.** The bulk panel now lets you add
  **multiple attributes** (each with its own optional message and "show on
  certificate") to all the selected properties in one action — click
  **+ Add another attribute** to stack them. It reports e.g. "Applied 3
  attributes to 5 properties".
- **GIS integration (Esri ArcGIS, IntraMaps & others).** A new **Administration →
  GIS Integration** screen configures the council's GIS address service:
  - **Esri ArcGIS REST geocoder** — point it at a published `GeocodeServer` URL;
    the system calls `findAddressCandidates`.
  - **IntraMaps / Generic REST** — any REST search URL (use `{q}` for the search
    text, or it's appended as `?q=`).
  - **Internal register** — the default; the register is itself populated from
    the GIS via import/sync.
  There's a **Test the connection** tool, and if a live call ever fails the
  system falls back to the register so address entry keeps working.

## Previous update (structured GIS-style address)

- **Structured property address.** The address section is now a proper G-NAF /
  GIS-style structured entry — **Building Name; Level Type + Level No.; Unit/Flat
  with a prefix–number–alpha range; House number with a prefix–number–alpha
  range; Street (searched from the register); Block/Lot No.** — styled in the
  same modern look as the rest of the system, with a **live "Composed address"
  preview** underneath.
- **Composed automatically & consistently.** A database trigger builds the
  display address from the parts (e.g. *"Rialto Tower, L 2, 12-14 Rusden St,
  Armidale"*), so the list and search always match — no matter whether the
  address was typed, imported, or supplied by the GIS. Plain one-line addresses
  (simple imports) are left as-is.
- **GIS integration point.** The Street field is linked to the **Streets/Suburbs
  register**, which is where a council's GIS feeds addresses in (via import/sync).
  A `gis` connection setting is in place on the council config for wiring a live
  GIS address service later. Extra unit/level types from the standard AU list
  were added (Apartment, Townhouse, Factory, Villa, Mezzanine, Rooftop, …).

## Previous update (numbering admin + smarter imports)

- **Configurable number formats.** A new **Administration → Number Formats**
  screen lets you set how each number is generated — **prefix, next number,
  zero-pad width, increment, suffix** — for Property Number, Parcel Number and
  the Subdivision/Consolidation number, with a **live preview** of the next value.
  Numbers are generated automatically and safely under load.
- **Left-menu Administration section.** Number Formats and Property Attributes now
  live under a dedicated **Administration** group (the maintenance/admin tasks).
- **Property import — match or generate.** The property import now has a
  **Property Number** column: leave it blank to auto-generate the next number, or
  put an existing number to **match and update** that property instead of
  creating a duplicate. It reports how many were added vs updated.
- **Property import can create the title.** Optional **Lot / Plan / Title Type**
  columns create the property's title/parcel during import — so imported
  properties are no longer left without a title.
- **Title/LPI import — classification + fixed comma handling.** The title import
  accepts an optional **classification** column (so imported parcels get their
  zoning), and a parsing fix means owner names containing commas (e.g.
  `"Smith, John"`) no longer shift the other columns. LPI records carry no street
  address, so the imported address now reads e.g. *"Lot 2 DP 300001 (address to be
  added)"* — a clear prompt to add the real address later (previously it said
  "(LPI import)").

## Previous update (consistent tabs, cleaner titles)

- **"All" removed** from the **Streets** and **Suburbs** screen titles — they now
  simply read "Streets" and "Suburbs".
- **Every tab in the property view/edit drawer now matches the Details tab.**
  Parcels & Titles, Attributes, Improvements, Owners, Documents and Audit all use
  the same clean layout: an uppercase **section heading**, a tidy **card** for
  adding a record with proper field labels (instead of the cramped inline row),
  right-aligned action buttons, and a consistent list underneath.

## Previous update (full field configuration on every field)

- **The "Required field" and "Show as a column" options now appear on every
  field** in the field editor. For fields that are filled in automatically
  (Title, Owners, Property Number), the "Required" box is shown but greyed with a
  note, since a value the system fills in can't be made mandatory.
- **Every field now has the full set of settings** — click **Advanced settings**
  in the field editor to set an **initial value** (with `{TODAY}`/`{NOW}`/`{USER}`
  tokens), **empty text** (what the list shows when the field is blank), an
  **input mask**, a **display format** + **format error message**, a **validation
  pattern (regex)** + **error message**, and **min/max** length or value. These
  apply to both new fields and existing ones, on Property and the registers —
  matching the original "everything configurable, nothing hardcoded" goal.

## Previous update (edit fields, attribute maintenance, bulk attributes)

- **Configure Fields now lists every existing field** so you can edit it — not
  just add new ones. Each field shows its type, group, whether it's required and
  whether it appears as a column, with an **Edit** button. Editing lets you
  change the **label**, **hint**, **required** flag and **show-as-column** for
  any field (built-in or custom) — so you can rename "Classification" to "Land
  Use Zone", make a field mandatory, or add/remove it from the list, all without
  code. (Type and internal code stay fixed once a field is created.)
- **Attributes are maintained from the left-hand menu.** A new **Attributes**
  item under Property opens a maintenance screen for the whole attribute list:
  add a new attribute, **rename** any of them, and **deactivate / reactivate**
  ones you don't use (inactive ones stop appearing in the pickers but existing
  records keep them).
- **Apply attributes in bulk.** Tick one or more properties in the list and a
  **Apply attribute to N** button appears. Choose an attribute (plus an optional
  message and "show on certificate"), and it's added to every selected property
  in one step.

## Previous update (attributes, import fixes, Additional Information)

- **Standard attributes list.** The Attributes tab now offers an extensive set of
  standard property attributes a council records — Flood Affected, Heritage
  Listed/Conservation Area, Bush Fire Prone, Acid Sulfate Soils, Contaminated
  Land, Land Slip, Mine Subsidence, Easement, Sewer/Water Main, Building Line,
  Onsite Sewage, Swimming Pool, Dangerous Dog, Development Consent, Outstanding
  Notice, and many more (~45 in all).
- **Define your own attributes.** Next to the attribute picker there's a **＋ New
  type** button — type a name, Save, and it's added to the list and selected,
  ready to record against the property. The list is data, so it keeps growing as
  you need.
- **Import / Export fixed for registers (and checked on every module).** When
  importing **Streets**, the "Imports into" options now correctly include
  **Street Name, Street Type, Suburb, Post Code and State** — not just Street
  Name. Street Type is matched by name or abbreviation ("Avenue" or "AVE"), the
  Suburb is matched by name (and created from the Post Code if it's new), and the
  derived Full Street Name is left out. Any row that can't be matched is reported
  with the reason. Suburb and Property imports were verified the same way.
- **"Additional Information".** The custom-fields section on the property view is
  now titled **Additional Information** instead of "Custom".

## Previous update (cross-module cog links + Import/Export wizard)

- **Property cog menu now links to other modules.** Alongside the property
  actions, the ⚙ menu now shows **Show Customer, Show Rates, Pay Rates, Show
  Payments, Show Service Requests, Show Waste Bookings, Add a Dangerous Dog** and
  **View Dangerous Dog**. Those modules aren't built yet, so clicking one shows a
  short note ("…opens in the Customers module, which is coming soon — this action
  is already wired to the property, so it will work as soon as that module is
  switched on"). The scaffolding is in place; when we build Customers/Rates/etc.
  each link comes alive with no rework. (Defined as data on the grid view, so you
  can add/rename/re-order these without code.)
- **Import / Export is now a proper wizard.** Instead of just downloading a CSV,
  the menu item opens a two-way wizard: **Export** (all records, or only the rows
  matching your on-screen filters) **or Import** (upload a CSV, we auto-match the
  columns to fields, you confirm the mapping, then it loads the records). It
  reports how many were imported and lists any rows that couldn't be, with the
  reason. There's a **blank-template** download so the columns line up. Works for
  **Property, Streets and Suburbs** (and any future module) using the same
  metadata-driven engine as the on-screen forms — so every validation, default
  and calculated field behaves identically. Dropdown values accept the label
  (e.g. "Rural") or the code.
- **Fixed: property creation required a Bin Collection Day.** "Bin Collection
  Day" had been set as a mandatory field, which blocked creating a property
  (form *and* import) unless a bin day was entered. It's now optional; only the
  address is required.

## Previous update (subdivide fix + menu tidy-up)

- **Fixed: "Execute subdivision doesn't work."** Two things were happening.
  (1) The button was correctly **waiting for the required Deposited/Strata Plan
  number**, but it stayed solid-purple and gave no reason, so it looked broken.
  It now **greys out and shows exactly what's missing** (e.g. "To subdivide,
  please enter a Deposited Plan number"), and enables the moment the form is
  complete. (2) A hidden fault made any write **fail with a 500** if the browser
  ever sent a non-UUID user id; that's now handled safely everywhere (subdivide,
  create, edit, import), so writes no longer error on that.
- **Module actions are now only in the left-hand menu.** Import Titles, Import /
  Export and Configure Fields have been **removed from the top of the screen** —
  they live under the module name in the left menu, as you asked. The screen
  keeps just **Columns** (a per-list control) and **+ New Property / Create**.
- **Custom fields are per-module.** A field you add under Property belongs to
  Property only; one added under Streets belongs to Streets only. They are not
  shared across modules.

## Previous update (module actions in the left menu)

- **Each module lists its actions in the left-hand menu**, under the module
  name. For **Property**: **Import Titles**, **Import / Export**, **Configure
  Fields**. **Streets** and **Suburbs**: **Import / Export** and **Configure
  Fields**. Configure Fields now works on the Streets and Suburbs registers too,
  not only Property.

## Previous update (shell, registers, columns, export)

- **Left-hand menu.** The app now has an iConcierge-style left navigation with
  Property, Streets and Suburbs (and a "Coming soon" list for future modules).
- **Streets register & Suburbs register.** New screens (Search + Create/Edit)
  that reuse the same grid engine and are linked to the Property module. Streets
  show Name, Type, Suburb, Post Code and Full Street Name.
- **Add/remove columns.** Every list has a **▦ Columns** button — tick a field to
  show it as a column, untick to remove it (this fixes not being able to remove a
  custom field you'd added to the list).
- **Export.** The **Excel** button now downloads the current list as a CSV
  (respecting your filters), on any grid.

## Previous update (import identifiers)

- **LPI Lot ID vs parcel number.** The **LPI Lot ID is supplied by NSW LPI** and
  is the key we match imports on — it is *not* generated by us. The system
  generates its own **unique parcel number** for every parcel. The Lot ID is now
  enforced **unique among active parcels**, so imports can never land on the
  wrong parcel or duplicate.
- **Unmatched rows can create parcels.** The Import dialog has a new checkbox —
  "Create a new parcel for any LPI Lot ID that doesn't match" — which creates a
  fresh parcel with a system-generated, unique number and stores the LPI Lot ID.
- The import result now reports matched / **created** / unmatched / errors.

## Previous update (LPI import + fixes)

- **Title / LPI bulk import** — new **⭳ Import titles** button. Choose a source
  format, upload or paste a CSV, and it matches rows to parcels by **LPI Lot ID**
  and updates title/area/owner. Column mapping is configuration, not code. Try
  *Insert sample* to see it work.
- **Subdivision types are fully independent** — switching between Torrens /
  Strata / Company / Part-strata resets the lots, so entering lots for one type
  never affects another.
- **Part-strata is greyed out** unless the property is an existing strata scheme.
- **Search grid trimmed** — Resident Parking Area, Bin Collection Day and
  Collection Zone are no longer columns (still editable/viewable on the property).
- **Google Maps/Places hardened** — if the key can’t load (APIs not enabled or
  referrer blocked) the map now falls back to OpenStreetMap and shows a note,
  instead of appearing broken. To use Google: in Google Cloud enable *Maps
  JavaScript API* + *Places API* and allow `localhost` in the key’s referrers.

## Earlier update

- **Fixed: "Subdivide not working."** The likely cause was a failed build on your
  PC (a newer TypeScript turned warnings into errors). TypeScript is now pinned,
  so the next **Setup.bat** rebuilds cleanly and Subdivide works. Subdivision is
  always a **single type** — Torrens, Strata, Company or Part-strata, never mixed.
- **Entitlements auto-fill.** When you set the aggregate and click *Generate rows*,
  each lot's entitlement/shares fills evenly; you can then change any of them.
- **Edit is now a full tabbed editor** — the Edit drawer shows **Details, Parcels
  & Titles, Attributes, Improvements, Owners, Documents and Audit** together.
- **Consistent font** across the whole app, including dropdowns and their options.
- **Calculated custom fields** now compute. In *Configure fields*, tick
  "Calculated" and enter a formula (e.g. `rateable_value * 0.005`); it recalculates
  on every save.
- **Google Maps + Places are ON** using your key — the map uses Google and the
  address field uses Google Places autocomplete. (If the map is blank, the key
  needs *Maps JavaScript API* + *Places API* enabled and `localhost` allowed in
  its referrer restrictions.)

The Property module is now feature-complete except for the bulk **title/LPI
import**, which is the one remaining piece.

## What the module does

- **Property list** with per-column filters and the cog menu. New columns:
  **Title (Lot/Plan)** and **Owners**.
- **Formatted-title search** — filter the Title column to find a property by
  **lot and/or DP/SP number** (e.g. type `245114`, or `Lot 21`).
- **Concatenated owners** — when a property has multiple owners they show joined
  (e.g. “Smith, J & Jones, K”).
- **Create / Edit** — metadata-driven form (address typeahead + map). Derived
  fields (Title, Owners) are read-only and don’t clutter the form.
- **Custom-field designer** — the **⚙ Configure fields** button (top right) adds a
  new field to the Property module at runtime (text, number, currency, date,
  yes/no, rich-text or a dropdown list), optionally shown as a list column. No
  code, no SQL.
- **Configurable title types** — Type 1 Torrens, Type 2 Strata, Type 3 Company
  Title, Type 4 Part-Strata, Type 9 Crown (all editable data).
- **Subdivision** with a chosen **number of lots** and **values that may vary**:
  - **Torrens** — new Deposited Plan, N lots.
  - **Strata** — unit lots each with a unit entitlement (must sum to aggregate).
  - **Company title** — owners hold **shares** (not unit entitlement).
  - **Part-strata (strata-on-strata)** — subdivides a lot inside an existing
    strata scheme into a self-managed **sub-scheme** under the master owners
    corporation (linked to the parent scheme).
- **Consolidation** — merge selected properties’ parcels into one.
- **Editable Parcels & Titles** — authorised users can change a parcel’s title
  type, lot/plan, land area and LPI Lot ID (the formatted title updates).
- **Cog screens**: View (+map), Parcels & Titles, Attributes, Improvements,
  Owners, Documents, Audit History.
- **Maps** — free OpenStreetMap now; switch to Google Maps by adding a key.
- **Cross-module links** to Customer and Rates.

## What’s left

- The **title / LPI import** worker (bulk-load NSW LPI + other-state title
  particulars via the configurable mapping tables). Schema is already in place.

## Updating your running copy

Re-download and unzip, double-click **Setup.bat** (re-uses your `LGERP`
database, applies only the new changes — you’ll see the older items marked
`skip` — and rebuilds), then **Start.bat**. Your data is preserved.

## Switching maps to Google (optional)

In the Google Cloud Console create an API key (enable *Maps JavaScript API* +
*Places API*), then:

```sql
UPDATE platform.council
   SET settings = jsonb_set(jsonb_set(settings,'{maps,googleApiKey}','"YOUR_KEY"'),
                            '{maps,provider}','"google"');
```
