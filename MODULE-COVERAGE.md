# LGERP module coverage

**This record matches build crm-2026-11-66.** It is updated with every release, and
the release check refuses a build whose coverage record names a different build
(ML-09), so every sales claim can be checked against the build it is made about.

An honest map of what this product does, for anybody who has to answer for it in
front of a council. Every line is meant to be defensible on its own, because the
people who read this document are the people who make promises with it.

## How to read this

Every entry carries one of three verdicts, and they mean exactly what they say.

**Real.** It does the thing. A council can use it to do the work, end to end,
with nothing else attached.

**A seam.** It is deliberately built to the shape an integration would plug into,
and the last hop does not exist in this build. The data model, the screens and
the record-keeping are real; the connection to the outside party is not. A seam
is legitimate work and it is not a capability. It must never be described as one,
and the screen that owns it has to say so where the officer reads it, not only in
a document.

**A connector.** Defined under Connections to outside parties: the sending code
exists and is tested against a stand-in, and it is off until a council sets it up.

**Not built.** There is nothing there.

### The rule this document exists to enforce

> The product never reports success for something that did not happen.

This document was wrong in exactly that direction and it was found by an audit,
not by us. It said *"Payroll/HR is intentionally out of scope (councils run it in
a separate system)"* while the code shipped nine HR modules and around 96 routes,
including a Single Touch Payroll module that showed a green **Lodged** chip and a
submission identifier for a lodgement that never left the machine. A coverage
document that understates the product is not modesty. It is how a claim like that
one goes unnoticed, because nobody is reviewing a module the document says is not
there.

So: when a module changes, this file changes with it, and a seam is called a seam.

---

## Real

### Rating and revenue
Rating calendar and categories; ad-valorem, base, minimum, fixed and per-service
charges; rate peg; pensioner and special rebates with the government-subsidy
claim; levy runs producing instalments that sum to the net levy; annual and
per-instalment notices; interest; s603 certificates, fee-linked, GL-posted and
reporting the live balance; hardship on the full NSW form; arrangements; direct
debit and ABA; arrears ageing and a recovery register; exemptions and
postponements; refunds and credits; sale of land for unpaid rates (s713); GL
posting and reconciliation, with per-fund journals so each fund balances
independently.

### Property and land
Property, parcel and title register; structured addressing and a streets
register; subdivision and consolidation; GIS; metadata-driven custom fields;
certificates.

### Corporate finance
Double-entry GL with periods, manual, standing and batch journals, reversals,
accruals and year-end close; trial balance, income statement, balance sheet and
GL-by-function; AR and AP subledgers with control reconciliation; AP payment runs
with ABA/EFT and remittances; procurement Req to PO to GRN with three-way match
and commitments; a statutory contracts register (GIPA s.27E); bank reconciliation;
cost allocation; fixed assets with componentisation, revaluation, WIP, impairment,
depreciation and disposals, plus IP&R asset management; cash and investment
register (s625 / Ministerial Investment Order); loans and borrowings with an
amortising schedule posting to the GL; grants and restricted reserves registers;
QBRS with original versus revised budget; fund accounting across General, Water,
Sewer and DWM; GPFS including Special Schedules 1, 2 and 7; SPFS per business
activity with the NCP notional tax adjustment; GST/BAS worksheet including PAYG
W1/W2 and no-ABN withholding; TPAR; developer contributions with quarterly
indexation.

The statutory finance set is complete. Corrected at build 56 (this paragraph had
gone out of date): capital grants under AASB 1058 are held as a liability and
recognised as they are spent, and AP bill lines and supplier credit notes carry
their fund, with a report of lines in no fund. Still open: the rate-peg model has
not been taken all the way to the full IPART permissible-income framework (SS1
captures the reconciliation), which waits on a practitioner's specification (see
COMPLIANCE-REGISTER.md).

### Developer contributions
Built to BTC-SPEC-DC-01. Contribution plans (s7.11 and s7.12) with rate schedules;
levies raised on a consent, numbered, with a payment reference, the land they sit
on and the certificate that makes them due; indexation, deferrals, instalments,
waivers and refunds through the general ledger. A works schedule by plan and year
with works in kind, and the Annual Statement of Contributions including planning
agreements. A planning agreements register with parties, applications, land,
plans (excluded, offset or additional), status history, obligations (monetary,
land, works and other public benefits, each with its trigger) and securities with
their release and call history; the published register in print and PDF.
Infrastructure projects funded from several sources by year, with spending split
across those sources. Outstanding contributions with ageing and the indexed amount
payable today; a ten year income forecast from four sources with base, low and
high scenarios and actual against last year's forecast; the funding gap by plan
and project with works behind schedule. TechnologyOne interfaces by file or API:
receipts matched and receipted, properties and parcels with subdivision lineage,
applications, consent conditions proposing levies, certificates setting due
dates, the journal export coded by plan, account and project, and a
reconciliation against the reserve ledger. Dashboards whose tiles match their
lists, compliance alerts with a worklist and one email per item, audit history on
every record, and nine standard reports in Excel and PDF, in the Query Builder
and schedulable by email.

### Regulatory
Full DA lifecycle: lodgement, referrals and concurrence, submissions and
notification, assessment with the statutory clock and stop-the-clock days,
conditions, determination and a public register; CC, OC and SC child
certificates; statutory fee scales; s7.11 and s7.12 contributions (see Developer
contributions below). A configurable
Permits and Approvals register covering health, food, animals, parking, events,
s68, signage, water and plumbing, cemetery and trade, with fees flowing to
Payments, plus conditions and inspections.

Companion animals, as a council keeps them: an animal register holding
identification and registration as two separate facts, because a microchip by
twelve weeks and a registration by six months are two obligations with two
deadlines; the ten registration categories the Regulation distinguishes,
including the working dog and the assistance animal, which are nil; a lifetime
registration taken once, and the annual permit, which is the only thing that
expires and which renews from where the old term ended; dangerous, menacing and
restricted dog declarations run as a **process**, with a notice of intention, a
real objection period, the controls, the revocation and the appeal to the Local
Court, still reached from the property record and now writing the same register
the module reads; attacks and nuisance, where the animal is optional because the
commonest report is about a dog nobody can identify; and the pound, from seizure
through identification and owner notification to reclaim, rehoming, transfer or
euthanasia, with the holding period the Act puts a floor under, a floor the
council may raise and may not lower, and nothing irreversible before it runs out.
Identifying an animal after it arrives **lengthens** its holding period. Keeping
the register, making a declaration and deciding a seized animal's outcome are
three separate authorities. The annual return is counted off the records.

Regulatory orders and notices, council-wide rather than inside planning, because
the health inspector, the ranger and the building surveyor all give them under
their own Acts. A catalogue of order types carrying the Act and the provision
each is given under, which **a council confirms against the Act before an order
can be given from it**. The process the Acts require, run as a process: a notice
of intention carrying the proposed terms, the period for compliance and the right
to make representations; a period with a floor the council sets itself; the
representations recorded and **considered before the decision**, which is one of
the three the Act contemplates, including the decision not to give an order at
all; and the **reasons given with the order** rather than afterwards, because the
Land and Environment Court has held an order lacking sufficient reasons to be
unlawful. Two ways past the notice and no third: an order type the council has
marked exempt, and an emergency, which demands its grounds in writing. Service of
each document on each party, because the owner and the occupier of one lot are
two recipients. Compliance inspections, where an inspection that could not happen
is **not** non-compliance. A compliance period that may be extended and never
shortened. The appeal to the Land and Environment Court. The work the council
carries out itself, with the cost recovered as a charge in the one ledger and
payable by card in the resident app. And the resident side where it matters most:
a recipient reads the whole document served on them and answers it in the app
inside the period, and what they write blocks the order until the council has
considered it.

Penalty notices, across everything a council enforces: parking, companion
animals, waste and littering, the environment, food and health, and its own
local approvals. An offence catalogue naming the Act and the provision each
notice is issued under, with the statutory penalty held per financial year as a
fee, so a notice carries **the amount that applied on the day of the offence**
rather than today's figure. Issuing and serving are separate acts and the time to
pay runs from service, which a council may extend and may not shorten below the
28 days the Fines Act gives. The statutory review under Fines Act s.24 on the
grounds the Act names, which stops the clock: nothing is reminded or referred
while a review is open. Driver nomination, which on acceptance withdraws the
notice and issues a fresh one to the person named carrying the same offence date.
Cautions, court elections, withdrawal with a required reason, a reminder before
the due date, and a withdrawal rate on the dashboard. Issuing and deciding are
different permissions: the officer at the kerb writes notices and does not
withdraw their own or decide the review of it. The money is a fee charge through
the one payments ledger, and a resident reads their own notice in the app and
pays it by card with **no surcharge**, because the penalty is fixed by regulation
and a council may not collect more than the penalty. Referral for enforcement
is a connector, below.

### CRM, service requests and the resident portal
Workflow builder, editable SLA, satisfaction ratings, hazard and claim flags,
customer 360 across properties and finances; served notices with the privacy
rules about who may file on a rate assessment; a resident self-service portal
with strict per-resident scoping; a resident PWA; appointments; waste bookings
and an A to Z disposal guide; venue hire; a knowledge base; councillor requests
kept separate from the service catalogue.
The contact centre screen pop works with NICE CXone, Genesys Cloud and Microsoft
Teams Phone (adapters since build crm-2026-11-13c), each tested against the
platform's own event shape; a platform's events reach the council through the
signed events address.

Workflow engine (since build crm-2026-11-32): rules on each move decide where a
finished stage goes; allowed moves are enforced on every path, with an audited
override; reopening needs its own permission and is counted; stages can split
into parallel branches; workflows are versioned, with running requests kept on
their version; actions can wait for one another, and work orders can wait for
an action. Assignment: round robin and fewest open requests (weighted by
priority if wanted), skipping officers on leave or away with a colleague acting (from My Workspace); officers can
reject an assignment with a reason, the leader is told and rejections are
reported; requests are routed by zone or ward loaded from GeoJSON or a layer in the GIS Layers register.

Related requests and more (since build crm-2026-11-33): requests are linked
(related, duplicate of, caused by) and grouped under a parent by hand as well as
by triage, and finalising a parent can close its children with each customer
told; knowledge articles can need approval before publishing, on a permission of
its own; staff are mentioned in internal notes; a request's automated customer
messages can be stopped with a reason; a late request carries a breach reason,
reported by type, team and reason; messages to the council's Facebook page, or
any platform posting to the generic channel, become requests and are answered
from the request; every list exports to Word; configuration is promoted from
test to production with a preview, all or nothing, and reversible; and a
resident sets a report's location by a pin on a map.

Field inspections offline (since build crm-2026-11-13c): building, ranger,
food, pool and fire safety visits captured on a phone or tablet with no signal,
with photographs and location, sent when back online and filed once. Building
and ranger results file into their records; the others wait for the office.

### Deploy fix (build crm-2026-11-57)
Build 56 could not be deployed: it had edited migration 0187 (to take out a Google
Maps key shipped in earlier packages), and the live server refuses any edit to a
migration it already holds, so the release stopped before changing anything.
Migration 0187 is back exactly as released; every migration now matches what the
servers hold, apart from the new 0516. The key must be revoked at Google instead.
Everything else in build 56 is unchanged.

### Development and Remediation Plan (build crm-2026-11-56)
Every task in the plan (written against build 51) was checked against build 55;
docs/REMEDIATION-STATUS-56.md records each one. Done in code: TLS that stops on an
unreadable certificate; a CORS allow-list by default; the staff session in an
HttpOnly cookie with a CSRF header and an automatic fallback; small bodies for
requests with no session; development and production compose files with no
default secrets in production; transport and secret faults on System Health;
isolation between councils, deactivation and every write gated, all tested; a
secret scan, which found a Google key earlier packages shipped (it must be revoked); supplier credit
notes by fund and a report of bill lines in no fund; a near-duplicate bill
warning; one rounding rule for money across the API; locked dependencies in the
API image; a compact view; and a tool that makes a new, clean council (first for
Lockhart Shire Council, moving from Practical). Items that need a specialist
(AASB, IPART, ATO STP, payroll, penetration test, restore drill) are recorded in
COMPLIANCE-REGISTER.md as waiting on that sign-off.

### The test deploy fix (build crm-2026-11-62)
Build 61's test deploy repaired the server's release script and then stopped at
"tar.exe: could not chdir to '/opt/lgerp-test'": PowerShell variable names ignore
case, and the new check stored the server copy's folder in a variable with the same
name as the deploy script's own repository-folder parameter. Renamed, and db/mlr62test.js
refuses any deploy script variable that reuses a parameter's name in another case.
Nothing reached the server in the stopped deploy.

### Changes for Claude version 21 and the design brief (build crm-2026-11-61)
Data migration: Set Up Your Council, Before you start, has Download the whole
migration package (zip): a numbered CSV for every step the council runs, in load
order, with the step's own headings and any records already loaded, a READ ME and a
manifest. It is made each time from the loader registry and each step's own export,
so a new step or column is in it from the build that adds it. Deploy: the release
script now works on the copy whose folder it sits in and reads that copy's
release.env, so the test copy's script can no longer act on live (build 58's deploy
had replaced the test wrapper with the full script, which made deploy-test.bat
compare with live and -All release to live); a test deploy keeps an old wrapper's
settings, updates the script, and goes ahead only when the server says it is the
test copy. Design (from the styling recommendations and the design brief): card,
primary and secondary button, semantic chip, action bar and empty state classes;
grid rows show hover and a ticked row; High density beside Comfortable and Compact;
44px targets for the staff phone screens' primary actions; status colours fixed in
council themes (refused by the server, shown as Fixed in the editor); and an Overview
tab first on Home with the officer's permitted figures, requests by status, a six
month rates trend, quick actions and their own recent changes. Every grid keeps its
row action menu unchanged.

### Changes for Claude version 20 (build crm-2026-11-60)
Administration: System Health, Backups and Restore are one folder, System Health and
Maintenance, each keeping its permission. The Backups and Restore warnings came from
servers whose deploy could not set BACKUP_DIR; the API now finds a folder from the
server itself (a folder mounted at /backups, a mounted folder named for backups, or a
_lgerp-backups folder on the server folder that holds the attachments), says on both
screens where backups are kept, and warns only when nothing would keep them. Council
Details is part of Council Identity as its Location defaults (country, LGA, county,
parish, locality, riding, default ward); its State box is gone, because a new
property's State is now the council's Jurisdiction. Council Identity offers Guided
steps (The council, Contact details, How ratepayers pay, Location defaults, Check and
save) or List, like the other long forms.

### Changes for Claude version 19 (build crm-2026-11-59)
Receipting: Receipt Types are renamed Receipting Codes, and the council's list of
294 codes is in the base data (migration 0518, never over a council's own), so a
server that only runs migrations has them; the Receipting Codes query views, adds,
edits and deletes one code, and changes, marks in or out of use, or deletes any or all
of them together (a code already on a receipt is kept and marked not in use). Over the
counter, the payer is always a customer record, found by name, number, email or phone
or added there and then; a credit card is charged live through the payment gateway
before the receipt is written, with the bank's approval on the receipt and a decline
writing nothing; EFTPOS goes to the counter's PIN pad, or is recorded as a separate
terminal; the Printer label is gone and the amount headings sit on the left. Against a
debtor, each open invoice shows its reference (a booking number) and what it was for,
the cashier ticks the invoices being paid and how much of each, and a difference
between the payment and the invoices is shown and confirmed. Banking Reconciliation
is for one cashier or all of them, and prints every payment taken on the day by
cashier and tender. Procurement: labels and table headings are left aligned across
the application, and the requisition line headings no longer overlap; documents are
attached to a new requisition before it is saved, an existing document (another
procurement document, a Content Manager record found by title, a record number or a
web address) is linked to a requisition or order, and the approver sees them all from
Approvals; requisitions and purchase orders are edited after submission (back to
draft, out of Approvals, amendments counted); a rejected requisition goes back to the
requisitioner as a draft with the reason and they are emailed. Menu: 350px wide;
Collapse all closes every folder; a heading opens with its folders closed; Cost
Allocation is a folder of Financials, Service Request Statistics of Service Requests,
and Streets and Suburbs of Properties.

### Changes for Claude version 18 (build crm-2026-11-58)
Backups: the deploy now gives the API container the server's backup folder and
BACKUP_DIR (release.sh writes docker-compose.override.yml, never changing one the
council already has, and deploy-live.bat puts the new release.sh on the server), so
the warning on Administration, Backups clears; Administration, Restore restores a
backup from the server's folder after checking it opens and taking a safety backup,
puts the safety backup back if the restore stops part way, and records who and why.
Languages: French, Japanese, German and Portuguese, with flags; translation packs
travel inside the API (the menus, tabs and common buttons in those four to start),
a language's translations export from one server and import on another, and every
offered language can be translated in one press. Receipting: receipt types each
council configures (destination, ledger account, default amount, GST code, loaded
from CSV), over the counter receipts with several lines and several tenders, printed
on a slip printer or A4 and emailed, rates and debtor lines receipted in their own
ledgers and counted once in the session, the close-off report, the banking
reconciliation and a receipt enquiry across every ledger. Structures: Structures and
Org Structure are one screen with tabs, each structure has its own unique level
names, used on Cost Centres, and the buttons are lined up.

### Styling fixes (build crm-2026-11-55)
Fixed once in the shared pieces so the faults do not come back: one font and one
control height for every input and select (no monospace in a form field), one
checkbox (16px, the theme colour, an 8px gap, the box on the first line of its
words), one read-only style for every field and line grid on a record that can
no longer be changed, with its edit buttons hidden, one form row for settings
pages (a label column that does not wrap, set widths for numbers and units) and
a content area that fills the window. Shown first on the requisition lines, the
Venues & Fields dashboard (legend, segment names, tiles, the menu), Service
Requests, Org Structure, and the Timeframes and Service Levels settings.

### Changes for Claude version 17 (build crm-2026-11-54)
The API's container now carries the list of the product's wording, the award
packs and the user manuals (the Dockerfile copies i18n, award-packs and docs,
and packaging copies docs/manuals beside the API and refuses a package without
the wording list), which is why Translate everything now found nothing to
translate on the server. The staff mobile view has Waste collections (the day's
bookings in route order, mark collected, photo, could not collect, directions)
and Waste bookings, and its tiles are ordered by the council on Administration,
Modules and by each officer on their phone.

### Changes for Claude version 16 (build crm-2026-11-53)
The resident app's Report from a photo reads the location from iPhone HEIC
photos as well as JPEG, and uses the phone's position for a photo taken in the
last twenty minutes with no location in it. Use where I am now keeps the best of
several fixes rather than the first, never a cached one, and names a property
only when it is close enough to be the place, offering nearby addresses (and,
with Google Maps chosen, Google's address) otherwise. More than a hundred
registers offer Edit and Delete beside View, by role, with records in use
switched off rather than deleted. Service Requests and each kind of approval can
follow any organisation structure, chosen on People & Payroll, Structures. A
staff mobile view at /mobile offers field tiles chosen on Administration,
Modules, filtered by the staff module switches and each officer's role. Set up
your council has double line spacing on each step's Export, Import and Choose
file and on Before you start's workbooks. With Google Maps chosen every map draws
Google's tiles through the council's server. Translate everything now finds (or
makes) the catalogue, times out and retries batches, and reports why a run
stopped.

### Changes for Claude version 15 (build crm-2026-11-52)
Financials is arranged in folders: Budgeting (Budget Preparation, Budget vs
Actual, My Budgets, Quarterly Review (QBRS), the Long Term Financial Plan), GL
Setup (accounts, cost centres, projects and sub projects, fiscal periods,
finance controls, account number parts, tracking categories, funds) and
Financial Statements (statements, annual statements, schedules, trial balance,
BAS and GST, TPAR, FBT, statutory reports). Budget vs Actual and My Budgets read
the Budget Preparation budget at the same parts of the account number and the
ledger's periods; the Budgets screen that changed the ledger budget directly,
and the second, account-based quarterly panel, are gone. The financial year
starts on a council setting (1 July), and each year's twelve calendar-month
periods are built from it; a year dated 29 June to 28 June was corrected.
Payroll codes wages to the four-part account number, with project and sub
project optional, or by percentage splits. The four parts are named by the
council. Tracking categories (fund, grant, asset, ward, work type, fleet and
the council's own) carry values with parents, valid dates and a switch, rules
per natural account (hidden, optional, required, default), validation when a
line is posted, balancing per fund value, flow from requisition to order to bill
to ledger and from invoices and payroll, and an enquiry with AND or OR, roll-ups
and CSV. Buttons line up in a row of boxes, and drop-downs with more than ten
choices search as you type.

### Changes for Claude version 14 (build crm-2026-11-51)
Budgets run across the year's own General Ledger periods and are worked on a
worksheet at the parts of the four-part account number the council switches
on, with subtotals and totals that follow them; a year with no budget offers to
start one from General Ledger, Budgets, last year's actuals or empty. Quarterly
(or monthly, or annual) review rounds hold the variations managers ask for, and
each cost centre's review goes up a chain the council configures (by default
the unit's manager, then the directorate head, who approves last), or first to
a nominee. The budget changes at the final approval. The Quarterly Budget Review
Statement is produced in the Office of Local Government's layout from the
ledger, the budget, the variations, reserves, investments, loans and developer
contributions, and prints landscape in $000's. The left menu's second level is
emphasised; an implementation guide for consultants sits in Before you start,
with each step's section beside it; the default map is a choice; grids view a
record and keep their pager at the foot of the page; System Health can be
cleared for go-live and backup records deleted from the list.

### Changes for Claude version 13 (build crm-2026-11-50)
Service Request Types have one Responsible Officer box (no search, no email
control). Procurement's unit is the Organisational Unit, defaulted to the user's
own. A requisition is routed to the next level up of the Org Structure whose
purchase limit covers its total, a nominee short of it is passed over with a
warning, and one nobody above can approve is refused at submit; the form shows
the route and the warning before submitting. Set Up Your Council is grouped by
what the data describes and ordered by dependency, with a Before you start entry
(module setup, Civica Authority, workbooks for every group and all datasets),
Export current and Import on every step, accept or rewind after an import, every
other column of a step's table including links by the linked record's code, and
new Cost Centres, Projects, Sub Projects, Property and Parcel Links and Parcel
Owners steps. The ledger codes lines Cost Centre-Natural Account-Project-Sub
Project (four digits each); cost centre codes are numeric with legacy codes kept,
Org Structure units with a cost centre number have it, linked; projects and sub
projects are kept with their spend and commitments; requisition, order, bill,
journal and budget lines take the four parts. Budgets: four-part lines, month by
month entry, clone with uplift, cost centres by Org Structure unit for managers
and team leaders, variations at monthly, quarterly or annual reviews approved by
the unit's manager through Approvals, and a grouped council budget report with
subtotals, months, the year, variations, actuals and commitments, printable.

### A faster release check (build crm-2026-11-49)
The automated test run behind the release check takes about a third of the time,
to the same standard. testall.js applies the migrations and seeds once, for real,
into two template databases (rebuilt every ten minutes so dated sample data stays
current), and run.js lets each suite's migrate and seed copy them when the
database is local, empty and built in the same environment, carrying over
anything the suite set on the database; the fresh-install release check always
runs the real migrations. Up to three or four suites run side by side, never two
that share a port, a database name or a temporary file, and anything that builds
or writes into the repository runs alone; output is printed whole and in order,
and every suite must still pass. Three suites that waited for any new email now
wait for their own. On the build machine the run went from about 95 to about 28
minutes.

### The Org Structure everywhere (build crm-2026-11-48)
Changes for Claude version 12. Service Requests use the Org Structure set up in
People & Payroll (the operational structure) and nothing else: the module's own
Division, Department, Section and Team (sr_org_unit) are no longer shown or
read. A request type's unit is where its Responsible Officer's position sits
(or its action group's unit with no officer), shown read-only as Directorate,
Department, Section and Team under the names People & Payroll gives its levels,
and it follows the officer through the structure, with the type's open
requests. Every request carries its type's unit (a trigger on insert and on a
change of type). The register's Department is that department and its Officer
is whoever has the request; a request nobody in the team takes goes to the
Responsible Officer. The dashboard filters by each level and breaks down by
Department; the breakdowns are by Directorate, Department, Section and Team;
the register can be scoped to a unit. With visibility on, a unit's manager sees
every request in the unit and below it, besides a leader's reports' requests.
Escalation rules are limited to an Org Structure unit and tell the officer's
manager, the unit's manager and the manager above. Action groups belong to an
Org Structure unit. Many types can be given a Responsible Officer at once.
Requisitions carry the raiser's unit and go to Approvals up the structure (now
on); a purchase order can be sent for approval up the structure by purchase
limit and is approved when its request is.

### Customer app testing, 26 November 2026 (build crm-2026-11-47)
Fixes from the customer app testing of 26 November. A service request's address
is chosen from the council's property register as the resident types (the same
address search the location step already used), and a draft can be deleted from
its edit screen with a confirm step. Told a bin was not collected, the
concierge offers to lodge a missed bin request (the council's missed bin type,
with the bin stream and the next collection date) and lodges it on yes; a
question about bin days still answers with the dates. The venue lists read
"Select all" and the server treats it, and the older "Show all", as no filter.
Venue fees are said the same way at every step: the fees to pay, with the
refundable bond shown apart because it is not part of the card payment; a series
shows the same fee for every date with the one-off fees (application and
insurance) said once, and the dates and one-off fees add up to the total. The
booking no longer asks whether the application fee was already paid. A typed
date of birth is read when the slash is typed after the one put in
automatically. A waste booking's placement question is no longer taken as the
item list. A resident can pay one invoice on its own, allocated to that
invoice. On duplicate reports, staff see how many people reported the issue,
finalising ticks the linked requests by default, and every resident who added
their report is told of each status change in words that name nobody else.

### Structures, approvals, paper timesheets, purchase orders and invoice capture (build crm-2026-11-46)
Changes for Claude version 11 and the iConciergeCRM demo requirements. Service
Requests follow the Operational structure unless another is chosen; a request
type names a Responsible Officer from the structure's staff, whose placement
fills the Division, Department, Section and Team and whose email is the
responsible email; the officer is emailed each new request with the type's
intake answers (logged as off while email is not set up). A switch makes
visibility follow the structure on every list, count, the Kanban board, the
dashboard and the breakdowns: an officer sees their own and what they created,
a leader also their direct and indirect reports' (the operational reporting
lines, or the units they manage in another structure), and an administrator of
Service Requests everything. My Requests, Requests Created by Me and My Team's
Requests are offered everywhere. Approval kinds can follow any structure,
allow a nominated approver (climbing past a nominee's purchase limit) and end
with a verification step. A submitted requisition raises a purchase approval
with a cost centre budget warning, and can become an approved order by itself.
Timesheets route through the same rules, can cover the pay group's period
(overtime per week inside it), and can be verified by payroll, accepted or
returned on the same approval. Paper timesheets print for a person or a crew
with a QR code and sheet code; scans are read by the shared OCR service,
matched by the sheet code and reviewed beside the image before filing. A plant
item's charging basis has a dated history. The purchase order prints portrait
or landscape with requisitioner, authorised officer, delegation, terms and the
receipt block; it is emailed to the creditor's orders email (auto, manual or
held), logged, filed and listed when it fails. Receipts can be for a service
and signed for by name; a bill can be held until then, and shows both
signatures. An invoice carries order lines and direct lines with account and
cost centre. An order shows what is outstanding per line. Supplier invoices
arrive in a capture queue (drag and drop, or an Email In mailbox with the
purpose Supplier invoices), are read to their lines and matched to the
supplier's open order lines, with who is working on each. Assessment and
property numbers have a prefix, length and check digit. Payroll, Creditors and
Rates workbooks come from the loaders; the migration wizard reads .xlsx; two
new loaders take the standard week and the purchase delegation. Ask iConcierge
fills Create Customer from a pasted email and walks through a rates
assessment. Capital job costs move to the WIP asset. The serve files ship with
every release (Google Maps and tiles), and backups explain a client and server
version mismatch.

### Signatures, form insights, mail-out approval and sign-in providers (build crm-2026-11-45)
Electronic signatures (FRM-05): a letter template on a service request,
complaint or venue booking (venue_booking is now a letter entity, with booking
merge fields and a seeded hall hire agreement) is sent for signature as a
fourth channel beside email and PDF. Parties sign in order: a resident in the
app, an officer in My Workspace, Documents to Sign, or anyone else by a
one-person link sent by email. A signature is drawn (strokes sent, picture
drawn by the server) or typed, with an agreement tick; each is hashed into a
chain over the document's SHA-256 with the signer, time, method, signature, IP
address and device. The signed copy (the document, a signature page and a
certificate with every hash) is filed on the record it came from, which takes
it to the EDRMS with that record; Verify recomputes every hash. Decline with a
reason, reminders on a schedule, withdraw with a reason, expiry. DocuSign
(eSignature REST v2.1 envelopes) or Adobe Acrobat Sign (REST v6) is used only
when chosen in Signing Settings, with the signed copy brought back by polling
and filed the same way. Council forms: a signature field in the Form Builder
and both runtimes, with the signature record and picture kept beside the
submission. Form analytics and processing (FRM-07): sessions report view,
start, page, field, save and submit with no answers; drafts saved for later in
the app and the staff runtime (never with a signature); views, starts, saves,
sends, completion rate, average time, drop-off by page and by field, the most
abandoned page, by version and dates; stages per form (two to ten), a service
level in days, each submission moved with a note and an outcome, time at each
stage and service level compliance. Mail-outs (MKT-02, MKT-04, MKT-05):
approval before send or schedule (off by default), a two-person rule, comments
and a history; scheduled sending; a seed list for tests; a newsletter designer
with heading, text, picture (inline attachment), button, news item and coming
events blocks, rendered as email-safe HTML; a preview; tracking off until
switched on, then counted links (only to addresses the mail-out held) and an
open picture, with a notice in the footer; per-recipient unsubscribe and a
preference centre with public lists, and RFC 8058 one-click headers;
suppression of hard bounces, complaints, unsubscribes and repeated soft
bounces, fed by Amazon SES, SendGrid and Mailgun webhooks (each with the
council's token) and a Microsoft 365 bounce mailbox read through Graph;
results by list with a click map; list growth and best send times; an SPF,
DKIM and DMARC check against public DNS. Identity providers (NF08, NF09): any
number of further OpenID Connect or SAML providers, each with its own button,
domains, account rules, metadata and assertion address and group to role
mappings, beside the council's own; the sign-in page asks for an email address
and sends it to its provider by domain, then by the provider the account last
used, otherwise to a password or a choice.

### Surveys and sub-brands (build crm-2026-11-44)
Customer experience surveys (Community Engagement, Surveys), separate from the
five question survey after a request (CRM-10) and from a consultation's survey:
a builder with pages, section headings, a question library (seeded, per brand
or shared) and ten question types (rating scale of 3 to 10 points, NPS 0 to 10,
single and multiple choice, matrix, ranking, free text, date, file upload of a
photo or PDF up to 5 MB, location pin by device position or typed address);
display conditions on earlier answers (every or any), skip rules that only go
forward, piping of earlier answers as {{code}}; one page at a time or all on
one page, progress bar, brand colour, preview on a phone and a desktop;
translations of every survey, page and question with the respondent choosing.
The public page (served by the API with its script from the same origin) and
the resident app are WCAG 2.2 AA by construction. The server checks every page
against the logic. Answered questions are retired, never deleted, and their
type cannot change. Distribution: public link and embed code, QR code PNG and
SVG, portal and app, email and SMS invitations with a personal link, triggers
on finalised requests, completed bookings, issued permits and submitted forms
with sampling and a cross survey frequency cap, reminders to non-responders;
anonymous or signed-in per survey, with an invitation's link to an anonymous
response cut at completion. Reporting: response, completion and NPS figures,
trends, per question summaries, filters (service, request type, team, suburb,
ward from a suburb list, channel, period, a single choice answer), sentiment
and themes by the council's AI provider (logged as survey_sentiment, in the AI
use register, respecting Australian data only) or an on-platform lexicon, with
the engine on every score; export to Excel and CSV; Power BI views svy_answer
(no free text), svy_response, svy_invitation; a signed-in response links to its
request, booking or permit. Sub-brands (SRV-06, MKT-06): logo, colours, email
header and footer (cleaned), sender, reply to, templates; segments, mail-outs
(mail-out or newsletter) and surveys carry a brand; an officer named as a
brand's manager sees and sends only that brand's lists, mail-outs and surveys
and cannot aim at the whole register. A live email mail-out is sent through
EmailService, one queued job per recipient, in the brand's livery and sender.

### Bookings: fleet keys, seasonal allocation, internal rooms, libraries (build crm-2026-11-43)
Pool vehicles (Plant and Fleet): a register of drivers with the licence sighted
and verified by the fleet officer, or read from the council's own Driver
Licences register (status, classes and expiry), and the fleet induction. With
the check on, a booking is refused with every reason when the driver is not
current, the licence class does not cover the vehicle's (a heavier class
covers the lighter ones), or the induction is missing. With maintenance blocks
switched on (they arrive off), a vehicle in the workshop, or with a service
overdue or due before the booking ends (the plant service regimes), cannot be
booked and is shown with the reason. A key cabinet
connection authorises the driver's PIN or card for the vehicle's key for the
booking window, withdraws it on cancellation, reads key out and key in events
back onto the booking every minute and flags a late return; off until
configured, with key issued and key returned recorded by hand. Bookings go to
the booker's Outlook calendar and the vehicle's resource mailbox. Sportsground
seasonal allocation (Venue Hire): seasons with grounds (teams at once, lit,
usable until), the seasonal fee category and required documents; clubs apply
in the resident app with teams, age groups, training or matches, preferred
grounds, days and times, and documents; the officer allocates on a fixture grid
(grounds by days by time slots) with capacity, lighting and existing booking
clashes flagged; allocations are issued as weekly seasonal venue bookings,
approved, raising their invoices; wet weather closures cancel the day's
bookings without a fee and tell each club by app, email and SMS by the
contact's preferences, in one action; ground inspections and condition linked
to Field Inspections captures. Internal rooms: venues marked internal, never
shown to residents, with layouts and equipment, booked from My Workspace; two
way Exchange sync through Microsoft Graph with each room's room mailbox (a
booking here written to Outlook; Outlook read every minute; an overlap from
either side refused or recorded as a conflict); a token protected panel feed
and full screen page with check-in, and no-show release after the room's set
minutes; occupancy of booked against checked in. Libraries: a SIP2 or REST
connection to the library management system validates a member number at
booking and sets the member or guest fee category (an invalid number is offered
guest booking); library loans of laptops, kits and equipment with holds,
waitlists and automatic offers on return; a library event's catalogue
reference on Venue Hire programs. Only the last four characters of a member
number are kept.

### Community grants (build crm-2026-11-42)
The grants the council gives, under Community Engagement. Programs and rounds
with opening and closing dates the round follows by itself, a total budget and
per category budgets, the smallest and largest request, eligibility rules
(kind of organisation, a valid ABN, incorporation, in the council's area, no
overdue acquittal) told to the applicant before they start, required documents,
weighted criteria, a Form Builder application form shown to residents, and
public, invited or internal access. Applicant organisations are the stakeholder
organisations register, extended with ABN, incorporation number and links to
the AP creditor and AR debtor; members are invited by the email they sign in
with, and an owner sees only the emails they invited. Drafts save as they go
(an answer left out is kept, not wiped) so any member carries on from any
device; documents are attachments on the application; a receipt reference and
withdrawal before close. Eligibility stage, then the panel's assessors with due
dates and daily reminders; a conflict of interest declared before reading
closes the application to that assessor and leaves them out of every figure;
weighted scores with comments and a history of every change; moderation for
the chair with the spread flagged and a moderated score recorded with a reason;
ranking, recommendation in full, in part or not, against the budget and each
category; approval by the delegate (community.grantapprove) or by council
resolution linked to a governance meeting. Funding: awards against the budget,
an agreement from the document template with conditions and milestones and its
grant recorded in the Grants register as provided, accepted in the app,
milestones paid in order through GrantsService.payProvided (an AP bill to the
organisation as a creditor), progress reports and an acquittal in the app with
officer review, unspent money invoiced back through AR, a budget that checks
the amount paid against the Grants register and the bills, and a CSV journal.
Assessors work in My Workspace, Grant Assessments, with no permission needed.
The migration wizard loads programs, rounds and applications (history is kept
as a record and never paid again).

### IT Service Management (build crm-2026-11-41)
The council's own IT help desk, for its IT team: incidents, service requests,
problems, changes and releases, each with its own statuses and the moves allowed
between them (administrator configured, with an override that needs a reason),
a priority matrix from impact and urgency, routing rules, triggers on field
changes, service levels on the council's business-hours calendar and public
holidays with the clock paused while waiting for the requester or a supplier,
breach reasons from the council's one list, reopen with its own permission and
count, major incidents that resolve their linked incidents and tell each
requester, links between records, comments with internal notes and mentions,
watchers, time recorded, staged fulfilment tasks, the CAB with any-or-all
approval and a change calendar with clash warnings, post-implementation review,
and an IT dashboard whose every figure opens the list it counts, filtered the
same way on the server. Staff ask IT from My Workspace without any IT permission:
incidents with knowledge suggestions as they type, catalogue orders whose
questions are Form Builder forms, approvals by a named person, a role, the line
manager from the organisation chart, the asset owner or the licence owner (any
or all at each step, honouring acting cover), and their own records only, never
an internal note. The CMDB holds hardware, software, licences, services, network
and cloud items with classes and class fields, lifecycle, owners, links to the
purchase order, supplier invoice, supplier, contract and fixed asset (the fixed
asset register stays where depreciation is worked out), relationships with a
dependency map and impact, licence entitlements against installs, warranty
alerts, and import from SCCM and Intune exports or a CSV matched on serial
number (3,000 rows in seconds). Reuses rather than copies: IT teams are rows of
the council's team register (domain 'itsm') given work by the same assignment
rules; service levels use sla_due and the business-hours functions; knowledge is
the knowledge base's own (with an article type and reuse count); search is the
search-by-meaning index; notifications are the staff notifications, push and
email. The record workflow is ITSM's own small transition table, because the
service request workflow engine is bound to the service request table: that is
a deliberate separation, not a second engine for the same records. Tests:
db/mlr41test.js.

### People and payroll
This is the section the previous version of this document said did not exist. It
is nine modules and roughly 96 routes, and it has ten test suites behind it.

Organisation structure and approvals; positions and employees; recruitment and
onboarding; HR forms online; performance reviews; salary reviews; WHS incidents
and register; time and attendance; rostering; public holidays with the statutory
rules for all eight jurisdictions; payroll with award interpretation; employee
self-service. Single Touch Payroll Phase 2 pay events are assembled here and
lodged with the ATO over SBR, described below.

### Records, EDRMS and disposal
Records metadata capture and classification; the file, meaning a record and
everything raised on it; EDRMS export as a human-readable tree with an index;
an EDRMS drop folder with custody and returns; sentencing and disposal against
ten published NSW authorities and all 1,491 of their classes, transcribed from
the issued exports, with triggers, holds, the two-person rule and a destruction
register.

### Governance
Meetings, business papers, agendas, reports, resolutions, divisions, minutes with
amendment history and a publishing gate, the confidential-business rules
throughout, and councillor and register-of-interest management.
Integrated Planning and Reporting (since build crm-2026-11-13c): the Community
Strategic Plan, Delivery Program and Operational Plan as one traced tree
(outcome, strategy, principal activity, action), measures with targets and the
LGPRF code, progress per reporting period, closed periods kept as the record,
and the progress report as a spreadsheet. The Victorian Council Plan uses the
same tree.

### Process mapping
The council's own processes, mapped, owned and run. A register with an owner, a
function from the council's disposal authority and a review cycle; versioned maps
with lanes, steps, decisions and handoffs, laid out and drawn from the structure
rather than dragged; a publish gate that refuses a map which would leave a reader
stuck and reports, without refusing, a map that reveals something wrong with the
work; the records each step creates, sentenced against a real class and carrying
that authority's retention; business continuity with single points of failure and
the dependencies two processes share; delegations checked against the org chart;
service reviews that compute what a change is worth from the two maps rather than
from a typed number; and live runs of a published version.

### Platform
Metadata-driven screens and a low-code screen builder; the grid and query
runtime; migration, cutover and document migration with revert; imports; brand
and per-council identity; secrets sealed at rest; environments with a production
and test split and an outbound block; job queue and background maintenance;
audit; privacy and erasure; attachment storage with encryption at rest and key
rotation; offline-safe idempotent writes. Power BI: a Power Query script for
the read-only reporting views and an incremental feed for a data warehouse
(since build crm-2026-11-13c).
AI governance (since build crm-2026-11-13e): the AI use register with each
use's purpose, what is sent, how a person checks the result, its use in the
last ninety days and the council's review; triage accuracy from the officers'
decisions; where the provider keeps the data, with a switch that sends nothing
unless it is Australia. Continuous archiving for a one hour recovery point,
reported on System Health, with the script and the restore in RUNBOOK 7.4a.
A load test harness at 150,000 assessments (LOADTEST.md).
State packs (since build crm-2026-11-13d): one council setting, its state,
decides the rating Act and basis, the state levy on the notice, the valuation
file, the fines agency, the animal law, the records authority and the
statement framework, for every state and territory. Each area is shown as
awaiting a practitioner check until the council records one; the levy name on
the notice and the default fines agency follow the state.

### Integrations that genuinely reach the outside world
- **Email.** Real. SMTP through nodemailer, or Microsoft Graph `sendMail`.
  Configured per council; disabled until it is.
- **Web Push and native push.** Real. Real Web Push encryption, APNs and FCM,
  an SSRF guard on subscription endpoints, and lock-screen payload restrictions.
- **AI intake (service requests) and AI minute drafting.** Real when configured.
  The council's own language-model provider is called over HTTP, with a circuit
  breaker and a concurrency cap. With nothing configured, an on-device
  IDF-weighted keyword matcher answers instead and the response says which engine
  produced the result.
- **Australia Post address validation.** Real when configured. The address is
  POSTed to the council's AMAS-certified provider and the returned DPID is turned
  into a 4-State Customer Barcode locally. With nothing configured it returns
  `unconfigured` and says so on the screen. It does not invent a DPID, which is
  the thing that would matter, because a fabricated DPID is a mail-out that is
  charged at full rate or returned. Barcodes are produced to the published
  4-State spec and still need AMAS certification before discounted lodgement, and
  the settings screen says that too.
- **Public holiday sync.** Real when configured, against the published feed.
- **SMS and Single Touch Payroll.** Real; see Connections to outside parties.
- **Planning Portal outbound, fines enforcement referral, the Pet Registry and
  meeting speech to text.** Connectors since build crm-2026-11-13b; see
  Connections to outside parties.

### Bespoke
A driving range module (bays, ball-credit ledger, bookings, bay board) built for
Hudson Park. It is real and it is specific to one facility. Worth knowing about
before it appears in a demonstration to a council that does not have one.

---

## Connections to outside parties

This section used to be called Seams, and most of what was in it is no longer a
seam. It now says, connection by connection, what is real, what is built and
switched off until a council sets it up, and what is still a seam. A fourth
verdict is used here and nowhere else:

**A connector.** The code that sends to the outside party exists, is tested
against a stand-in for that party in the release check (it sends, is answered,
records the reference, retries a failure and shows a refusal), and is switched
off until a council enters the address and credential the agency gave it. It has
not been certified against the agency's live service, because that needs the
council's own registration with the agency. A connector is more than a seam and
less than a proven integration, and it must be described exactly that way.

Every connector shares one queue (Administration, Integrations, then the
connection): each message is sent once, with its own id as the agency's
idempotency key; an agency that does not answer is tried again after 30 seconds,
2 minutes, 10 minutes, 30 minutes, 2 hours and 6 hours; an agency that refuses a
message is not sent it again, and its reason is shown on the record and on the
connection's log, where an officer can send it again once the cause is fixed.
While a connector is off, the screens behave exactly as they did before it
existed: an officer records what they lodged in the agency's own system.

### Single Touch Payroll lodgement: real, with production waiting on the ATO
LGERP builds the Phase 2 pay event and the year-end finalisation declaration,
signs them with BTC's machine credential and sends them to the ATO over the SBR2
ebMS3 channel, to the ATO's test environment (EVTE) or to production. The ATO's
answer is stored as it came: the receipt, a partial rejection naming the payees,
or a rejection with the ATO's reasons. Only a receipt from production marks a
pay event lodged. Production stays shut until BTC has passed the ATO's
conformance testing, the council has told the ATO that BTC's software lodges for
it, and a current machine credential is loaded, each recorded with who and when.
Tax file numbers are never stored in the lodgement record. What is still to do
is BTC's registration and conformance testing with the ATO, which is not code.

Until migration 0251 the lodge button marked a pay event lodged with an
identifier this product made up. That history is kept in migration 0251 and in
the release notes, because it is the reason this record exists.

### NSW Planning Portal: real inbound, a connector outbound
**Real:** inbound. When the Portal posts an application, LGERP creates it with
its PAN reference, idempotently on the PAN.
**A connector:** outbound. A determination, a request for further information
and a status change on an application that came from the Portal are sent back
to it, with the Portal's reference stored against the application, and a failure
is retried and shown to the officer on the application.

### SMS: real
Texts are sent through MessageMedia or another HTTPS gateway the council names,
with the delivery outcome recorded. A council that has not chosen a provider, or
has left it in test mode, sends nothing, and the screens say so.

### Software installation (SCCM and Intune): a connector, off until configured
An approved software request adds the requester's device to the software's
deployment and follows it to installed or failed: Microsoft Configuration
Manager through its AdminService REST API (direct membership rule on the
software's collection, status from SMS_AppDeploymentAssetDetails), or Microsoft
Intune through Microsoft Graph with the council's own app registration (device
added to the app's required-install group, status from the app's device install
statuses, which Microsoft publishes only on the Graph beta endpoint). It is off
(installation by hand, IT given a task) until an administrator chooses SCCM or
Intune, the screen says which mode is in use, failures are retried with backing
off and then handed to IT as a manual task, and nothing leaves a test system
(the outbound gate, channel itsm-provision). Proven against stand-ins of both
services, not against a council's own SCCM or Intune tenant. An SMS Provider on
the council's own network is a private address, which a server reaches only when
ALLOW_PRIVATE_URL_FETCH is set on it.

### Speech to text: a connector
A meeting recording is sent to the transcription service the council names,
which must be one the council has confirmed keeps recordings in Australia: the
connection will not switch on without that statement. The transcript that comes
back is aligned to agenda items by the item number spoken or by the start times
the officer gives, and feeds the existing AI minute drafting, which a governance
officer still reviews and confirms item by item. Supplying a transcript by hand
still works, and is still the way on an offline install.

### Penalty notice enforcement: a connector
An overdue notice referred for enforcement is sent to the agency the council
names (Revenue NSW in NSW; the state's agency elsewhere), and the agency's
reference is stored on the notice automatically when it is accepted. While the
connector is off, a referral is recorded by the officer, as before, and the
notice's history says which of the two happened.
Demerit points remain Transport for NSW's and are not applied here.

### The Pet Registry: a connector, and a file while it is off
Registrations, changes of owner and dangerous, menacing or restricted dog
declarations are sent to the NSW Pet Registry, and the Registry's reference is
stored on the record when it is accepted. A change of owner is queued the moment
the transfer is recorded. While the connector is off, Companion Animals offers
the registry file: everything not yet lodged, in a CSV the Registry can import,
and lodgements are recorded by the officer as before.

### Orders and notices: two seams, and they are different in kind

**What is real:** everything in the paragraph above, which is the whole of what a
council itself does about an order.

**The first seam is the law, and it is not a gap but a refusal.** This product
will not assert what a council's power is. An order names its provision on its
face, provisions are renumbered by amending Acts, the Environmental Planning and
Assessment Act's development control orders were moved wholesale into Schedule 5
in 2018, and an order naming the wrong provision can be set aside with the
council paying the costs of the appeal. So the catalogue ships **unconfirmed**,
most of it without provisions at all, and an order cannot be given from a row
nobody at the council has checked against the Act. A row cannot be confirmed
without a provision on it, correcting a provision afterwards clears the
confirmation, and whoever ticked it is named on the row. It is one tick per order
type, done once, and it is the only place in LGERP that asks a council to confirm
something before it can work. The appeal period is the same decision: it ships
empty, because an order printed with a period this product invented would be
worse than one that says nothing.

**The second seam is the land.** A council whose order is not complied with may
carry out the work and recover the cost, and the recovery is real: a charge in
the one ledger, receipted at the counter, payable by card in the resident app and
chased by the debtors run. Getting onto the land is not this product's. **LGERP
does not go to court and does not enter anybody's premises.** Section 200 of the
Local Government Act prevents a council entering residential premises, and in
Bobolas v Waverley Council [2012] NSWCA 126 the entry that let the council clear
the rubbish was authorised by orders the Land and Environment Court made under
s678(10). So the module records which basis the council had, and refuses to let
the file say the premises were not residential when the property register puts
them in a residential zone. It names the zone in the refusal rather than
asserting the conclusion, and tells the officer to correct the zone if it is the
zone that is wrong.

**And the penalty notice that follows is issued elsewhere.** A failure to comply
is often an offence, and the notice for it is written in Penalty Notices, where
the offence catalogue and the amount for the financial year of the offence live.
This module records which notice followed, by its number. One failure is one
notice, and nothing in LGERP transmits anything to Revenue NSW.

### Native apps per council: a seam
Real: the per-council manifests, identity, icons and asset pipeline, the
validator that catches duplicate bundle identifiers and store-title lengths, and
the build tooling. A seam: producing the binaries and publishing them, which
needs Expo's build service and each council's own Apple and Google developer
accounts. What ships in the zip is the resident PWA, which is real and is what
residents use today.

---

## Not built

Nothing from the earlier list remains open. Each item below was on it and is now
in the release, so this is kept as a record of what changed:

- **A recurring food and health inspection program, and Scores on Doors.** Built:
  Food and Health Inspections, with the premises register, the inspection cycle
  and ratings.
- **A swimming-pool barrier register and Annual Fire Safety Statement tracking.**
  Built: the pools and fire safety registers.
- **Sundry-debtor dunning, and invoice or statement delivery by email and PDF.**
  Built: Receivables collections, with dunning stages and PDF documents.
- **A contributions works schedule and the annual Contributions Statement.**
  Built, together with the rest of BTC-SPEC-DC-01: see Developer contributions
  above.
- **Tenders and quotes.** Built: the tender process in Procurement, ahead of the
  statutory contracts register.

### CRM compliance pack, parts 6 and 7 (build crm-2026-11-34)

Field service connector (work orders out, status, notes, completion and photos back), SFTP push for scheduled exports and integration files, SIEM forwarding (syslog over TLS in CEF, Microsoft Sentinel), the unsaved changes prompt on every staff and resident form, malware scanning of every upload, the security classification band on every staff screen and on every export, and approval for bulk exports. Coverage: docs/LGERP-crm-compliance-pack-coverage.md. Tests: db/mlr34test.js.

### Changes for Claude version 5 (build crm-2026-11-35)

Title types the council defines (fields and a template with optional parts), including Norfolk Island's Lot, Section, Portion and Sheet title, company titles and the historic identifiers of every state; the readable title on every property. The property export and import carry the street type and the address parts and match the street register. Organisation levels named by the council (eight), the wide structure editor (collapse, drag and drop, the form where it was asked for, unit history, any structure), every level on Org Structure with positions and filled counts, restructures planned ahead and applied on their date with the structure history and an as at view, and Service Requests teams that take their members from a unit of any structure. Tests: db/mlr35test.js.

### Changes for Claude version 6 (build crm-2026-11-36)

Collection Zones under Waste Bookings, Setup and Maintenance; the property form's Waste & Parking section chooses the zone and service from the kerbside model and shows each bin's next collection, day and frequency (the free-text Collection Zone and Bin Collection Day fields are retired from the form); scheduled kerbside clean-up dates for each property, with the number a year set in Annual Parameters and shown to the resident for their own property; Bulk update of property data by ticked rows, map area, suburb or street range and side (classification, planning attributes, collection zone, clean-up dates, resident parking area, ward), replacing the attributes-only dialog and the kerbside street assignment; one resident parking area list, taken from the Parking module and honoured for permits. Tests: db/mlr36test.js.

### Changes for Claude version 7 (build crm-2026-11-37)

Real. Zoning held on each parcel, with the property's classification following its largest zoned parcel, a one-parcel property passing its classification to the parcel, and bulk classification setting the zoning of every current parcel. Property attributes and owner links for one parcel or the whole property, a transfer of one parcel that keeps the owners of the others, and the property's owners shown once each across all parcels together with the registered proprietors of a linked Norfolk Island land title. Strata on strata (part-strata) shown on each parcel with its scheme and parent scheme. Rates and the Valuer General valuation stay on the property. Set Up Your Council templates: the Properties template carries every address, title and descriptive column, and new Parcels and Titles and Property Attributes templates, with an optional parcel on Property Ownership & Roles. Report from a photo: the device's preview copy is sent first, the image type is read from the file rather than trusted, photo reads have 45 seconds, Test the AI reads a full-size photo, and the last photo a person sent is shown with its outcome and reason in the AI intake settings.

### Digital services platform gaps, part 22: The test deploy fix (build crm-2026-11-62)

Real. Deploy script only. No migration.

### Digital services platform gaps, part 21: Changes for Claude version 21 and the design brief (build crm-2026-11-61)

Real. As described above. No migration. Seams, stated honestly: the Overview's figures are the four the brief named that the system already holds (outstanding rates, rates collected this month, open service requests, debtors outstanding); "upcoming rate notices" is not yet a figure there. Card treatment is applied to the Overview, the property summary and the customer financial tiles, not yet to every screen; the classes are in place for the rest. Text, muted text and borders remain changeable in a theme, gated by WCAG AA contrast, rather than fixed.

### Digital services platform gaps, part 20: Changes for Claude version 20 (build crm-2026-11-60)

Real. As described under Changes for Claude version 20 above. No migration. Seams, stated honestly: where a server mounts nothing from outside the container at all, the warning stays, because a backup there would be lost; the steps to set BACKUP_DIR are still on the screen.

### Digital services platform gaps, part 19: Changes for Claude version 19 (build crm-2026-11-59)

Real. As described under Changes for Claude version 19 above. Migration 0518 (add-only): the base receipting codes and destinations, ar_invoice.reference, the gateway and PIN pad columns on counter_receipt_tender, rejection columns on purchase_requisition, amendment columns on purchase_order, and property.document_link. Seams, stated honestly: a card is taken through the gateway the council has set up (the simulator until a live gateway is configured); EFTPOS goes to the PIN pad only where Linkly PIN pads are paired, otherwise it is recorded as taken on a separate terminal; Content Manager records can be found to link only where the Content Manager connector is switched on, and a record number or web address can be linked by hand either way.

### Digital services platform gaps, part 18: Changes for Claude version 18 (build crm-2026-11-58)

Real. As described under Changes for Claude version 18 above. Migration 0517 (add-only): receipt_destination, receipt_gst_code, receipt_type, receipting_settings, counter_receipt, counter_receipt_line, counter_receipt_tender, counter_receipt_id on rate_receipt and ar_transaction, platform.backup_restore_run, the four languages, org_structure_level with org_level_name(). Seams, stated honestly: the shipped translations cover the menus, tabs and common buttons in French, Japanese, German and Portuguese; the rest of each language (and the other languages, which stopped when the AI provider ran out of credit) comes from Translate everything now on one server and Export and Import, or a pack sent back for the next release. The GST codes 21, 23 and 25 are seeded with a starting meaning and rate for the council to confirm. A restore over production needs the release script of build 58 on the server for the backups folder; a database restored while the API runs is briefly slow or unavailable. Receipt types whose ledger account is not in the chart post to suspense and are reported.

### Digital services platform gaps, part 17: Deploy fix (build crm-2026-11-57)

Real. Migration 0187 restored byte for byte (its hash matches db/migrations-released.json and the live server); the secret scan lists it as reviewed, with the reason; mlr56 checks the file matches the released hash. No new migration. Seams, stated honestly: the old Google Maps key stays in that migration and in every package, so revoking it at Google is the only remedy.

### Digital services platform gaps, part 16: Development and Remediation Plan (build crm-2026-11-56)

Real. As described under Development and Remediation Plan above. Migration 0516 (add-only): ap_credit_note, ap_credit_note_line, ap_credit_note_seq. API: common/transport-policy.ts (decideTls, corsPolicy and originAllowed, the session cookie, databaseSecretFaults, bodyLimitFor, start-up faults), main.ts using it, auth session/adopt and session (restore) and the cookie cleared on logout, the transport_security watchdog check and securityFaults on /ready, common/money.ts replacing 101 private rounding copies, AP creditInvoice, creditNotes and fundUnallocated with the near-duplicate warning, admin.config on agency retries, Dockerfile npm ci. Web: restoreSession and adoptCookie in the transport, main.tsx restoring before the first paint, density.ts and the account menu item, CreditBillPanel and the Bill lines in no fund report. Tools: db/rbac-scan.js, db/secret-scan.js, db/create-council.js. Docs: docs/REMEDIATION-STATUS-56.md, COMPLIANCE-REGISTER.md, DEPENDENCY-LIFECYCLE.md, docs/LGERP-practical-migration.md, docker-compose.production.yml. Seams, stated honestly: production faults that could stop an existing server are reported rather than refused unless the server sets LGERP_REQUIRE_TLS or LGERP_STRICT_SECRETS; four high dependency findings need the NestJS 12 and nodemailer 10 upgrades; App.tsx and api.ts are not yet split; the Practical kit is generic templates until a Practical extract is seen.

### Digital services platform gaps, part 15: Styling fixes (build crm-2026-11-55)

Real. As described under Styling fixes above. No migration (nothing stored changes). Web: styles/forms55.css (font, height, checkbox, read-only, form row, people picker, full-height content, the menu settling on whole rows), tokens for the control height, checkbox and read-only colours; FormRow.tsx (FormGrid, FormRow, Check, PeoplePicker); AccountCode4 in one grid with AccountCode4Legend; the procurement LineEditor (read-only state, MoneyInput, set widths, top alignment); DashKit SplitMeter (measured segment names, wrapping legend) and KPI tiles from the top; MenuIcons (icons for the four items, the page icon instead of a dot); CrmScreens Timeframes, Service Levels response settings and policy form; Service Requests Org Structure checkboxes. Seams, stated honestly: the form row and the checkbox component are used on the screens named in the request and the Service Levels settings beside them; other settings pages move to them as they are next changed, and in the meantime get the global checkbox size, colour and alignment, the one height and font, and the one read-only style.

### Digital services platform gaps, part 14: Changes for Claude version 17 (build crm-2026-11-54)

Real. As described under Changes for Claude version 17 above. Migration 0515 (add-only): staff_mobile_module sort_order, staff_mobile_user_order. API: Dockerfile copies i18n, award-packs and docs into the runtime image; package.sh copies docs/manuals into apps/api/docs/manuals and refuses a package without apps/api/i18n/catalogue.json or a Dockerfile that does not copy those folders; ManualsService reads the outermost docs/manuals; staff-mobile waste tiles, council order and each officer's order (PUT and DELETE api/staff-mobile/my-order). Web: MobileWasteRun, StaffMobileHome Arrange tiles with pointer drag and arrows, StaffMobileModules ordering by drag and arrows, LanguagesAdmin one red message and the button held until the list is in place. Seams, stated honestly: the fix reaches a container server when this build is deployed there; the crew's photos and notes use the existing booking attachments and comments, so a booking that could not be collected stays open for the office to follow up.

### Digital services platform gaps, part 13: Changes for Claude version 16 (build crm-2026-11-53)

Real. As described under Changes for Claude version 16 above. Migration 0514 (add-only): workflow_structure, workflow_structure(), approval_structure(), user_org_unit_in() and sr_user_unit() (user_org_unit() now calls user_org_unit_in() on the operational structure), v_org_unit_slots over every structure with structure_id, sr_refresh_structure_units() on the Service Requests structure, staff_mobile_module. API: common/image-geotag.ts geotagFromContainer; SrService.reverseGeocode with accuracy, REVERSE_GEOCODE_SURE_M and googleAddress; photo-read external address; grid-records (record-rules.ts, GET actions, DELETE with switch-off on a foreign key); StructuresService usage and saveUsage; staff-mobile (STAFF_MOBILE_FEATURES, me, modules); gis/map-tiles.controller.ts (info, test, tile proxy with a shared Map Tiles API session and the page's Referer); I18nService catalogue search and regeneration, run tracking, per-batch time limit, retry and reasons. Web: DataGrid Edit and Delete, StaffMobile.tsx and App mobile mode, EstablishmentWorkspace WorkflowStructures, MapView Google tiles and mapLink, GisSettings tile test, MigrationWizard spacing, LanguagesAdmin banner and reasons. Mobile: place.ts best fix, NewServiceRequestScreen photo fallback, MapPicker tiles. Seams, stated honestly: registers not in record-rules.ts keep the actions their screens offer, and lists drawn as plain tables rather than registers are unchanged; the photo-time fallback relies on the file time the browser reports; Google's tiles and address need the Map Tiles and Geocoding APIs on the key, and a key restricted to web addresses is used with the page's address as Referer; the mobile view reuses the staff app's screens, laid out full width, rather than separate phone screens.

### Digital services platform gaps, part 12: Changes for Claude version 15 (build crm-2026-11-52)

Real. As described under Changes for Claude version 15 above. Migration 0513 (add-only, with UPDATEs to correct a financial year that starts within a week before its proper start and to re-period its journals): finance_setting (financial year start and the names of the four parts), gl_build_periods() and the trigger that builds a year's periods, tracking_category, tracking_value, account_tracking_rule and transaction_line_tracking (line types GL, AP, AR, PO, REQ and PAYROLL), the six seeded categories with the fund and work type values, employee costing account, project and sub project, employee_cost_split, payslip project and sub project. API: finance/tracking.ts (resolve, rules, prepareLines, value balancing with tagging of untagged subledger lines, save and copy), FinanceSetupService (settings, years and rebuild, categories, values, imports from grants, assets, plant and wards, rules, fields, enquiry and CSV), postJournal and reverseJournal with tags, AP, AR, procurement and payroll with tags and the four parts, budget actuals and mine. Web: GlSetup.tsx, BudgetActualView and QuarterlyReviewsHub, the Financials folders, TrackingFields on journal, requisition, order, bill and invoice lines, PayrollCosting, selectSearch.ts and the row alignment CSS. Seams, stated honestly: the council's four ledger funds keep their existing inter-fund accounts and lines, so FUND tags for those values set the line's fund rather than adding a second balancing rule; other values of a balancing category must balance in the journal; tags are enforced on manual, batch, standing, control, bill, invoice and payroll journals, while older automatic postings (rates, receipting) are not yet tagged; the drop-down search replaces the browser's own list only for drop-downs with more than ten choices; a requisition line type (REQ) was added beyond the specification so tags follow a requisition into its order.

### Digital services platform gaps, part 11: Changes for Claude version 14 (build crm-2026-11-51)

Real. As described under Changes for Claude version 14 above. Migration 0512 (add-only; the held change kind list and the new checks are widened by DROP CONSTRAINT and ADD): budget_setting, budget_approval_step with the default chain, budget_directorate_head() and budget_executive_head(), budget_review_round, budget_review_submission and budget_review_step, budget_variation review_round_id and comment, the budget_review approval kind (nominee allowed), gl_account qbrs_line, gl_project capital_category, funding_source and status_comment, platform.ops_check_ack, job dismissed_at, dismissed_by and dismissed_note, backup_run removed_at, removed_by and removed_note. Seams, stated honestly: the statement's capital funding follows each project's funding source, so net capital is nil unless a project is unfunded; cash at bank is read from asset accounts whose names begin with Cash; consultancy and legal costs are found by account name; implementation guide ticks are kept per computer; Edit and Delete remain the actions each screen offers, by permission, rather than a generic delete on every register.

### Digital services platform gaps, part 10: Changes for Claude version 13 (build crm-2026-11-50)

Real. As described under Changes for Claude version 13 above. Migration 0511 (add-only, with UPDATEs to renumber cost centres and to let purchases take a nominee; the held change kind list is widened by DROP CONSTRAINT and ADD): gl_cost_centre legacy_code, org_unit_id and a numeric code check; gl_cost_centres_from_org_units(); gl_project and gl_sub_project; project and sub project on gl_entry, gl_history_line, gl_commitment, budget_line, budget_adjustment, requisition, order, bill and invoice lines, with a trigger that a sub project is its project's; gl_account_string(); budget_line months; budget_variation and the budget_variation approval kind; import_batch accepted_at and accepted_by. API: finance account-string.ts, codingSegments, checkAccountString, projects and sub projects, resolveLines with the four parts and legacy cost centre codes; AP, procurement and budgets with accountString; ApprovalsService routeFirst and previewRoute, holdChange to a given approver; ProcurementService submit refusal and delegationWarning, requisitionApprovalPreview; BudgetService scope by the Org Structure, months, clone with months and uplift, requestVariation and its applier, variations, councilReport and its page; migration-groups.ts and loadOrder, workbooks for every group and all, exportCurrent, acceptBatch and the revert refusal after acceptance, extras with links by code, savepoints and before snapshots, loaders.ledger50.ts. Web: AccountCode4, GlProjects, BudgetReviews, BudgetPrep, ProcurementWorkspace, FinanceWorkspace, ApWorkspace, ServiceRequestsWorkspace, MigrationWizard. Seams, stated honestly: standing journals, purchasing card coding and payroll still code by account and cost centre (two parts); an export finds each column of a step by its name and leaves blank a column the register has nothing for; Property and Parcel Links are not rewound from the wizard (a link has no record of its own) and are unlinked on the property; an accepted import is corrected rather than rewound.

### Digital services platform gaps, part 9: A faster release check (build crm-2026-11-49)

Real. As described under A faster release check above. No migration. db/run.js templateShortcut; db/testall.js footprint, buildTemplates, the scheduler and the timing summary; passwordlinktest, mlr44test and mlr45test wait for their own emails. Seams, stated honestly: a suite's footprint is read from its source (ports on lines that mention a port, lgerp_ database names, /tmp files, and builds or repository writes), so a resource a suite builds at run time from something else would not be seen; with two processors the gain from running side by side is smaller than the gain from copying.

### Digital services platform gaps, part 8: The Org Structure everywhere (build crm-2026-11-48)

Real. Changes for Claude version 12, as described under The Org Structure everywhere above. Migration 0510 (add-only, with UPDATEs to backfill): sr_request_type, service_request and sr_sla_escalation_rule structure_unit_id (to org_unit); sr_sla_escalation_rule follow_structure; purchase_requisition org_unit_id; purchase_order approval_id; procurement_settings po_approval; operational_structure(), user_org_unit(), unit_manager_position(), position_holder_email(), the view v_org_unit_slots, the trigger trg_sr_structure_unit and sr_refresh_structure_units(); open requests with no officer allocated to their type's Responsible Officer; escalation rules limited to an old unit with no link switched off; requisition approval switched on; the reporting view org_structure_unit. Seams, stated honestly: a request type with no Responsible Officer and no team unit has no place in the Org Structure, so its requests show no Department until one is set; a type follows a moved position on the ten minute maintenance tick or the next save; complaints keep their own unit list, which this change did not touch; the second approval of an order over the dual-approval amount is raised as a second request after the first is approved.

### Digital services platform gaps, part 7: Customer app testing (build crm-2026-11-47)

Real. The ten items of the customer app testing of 26 November 2026, as described under Customer app testing, 26 November 2026 above. Migration 0509 only renames the "Show all" lookup value to "Select all" in the venue type, event type and facility type lists (UPDATE only). No new tables or routes; the invoice payment route takes an optional invoiceId. Seams, stated honestly: the venue fees were already calculated from the same hire fees at every step, and what differed was the wording (the bond in the total, the first date carrying the one-off fees), which is what changed; the invoices of $281.35 in the testing screenshot could not be reproduced on current bookings. The missed bin offer needs a request type whose code or name says missed bin; with none, the concierge answers with the bin days as before. Linked reporters are told through the notification centre, and email and SMS stay off until they are set up.

### Digital services platform gaps, part 6: Structures, approvals, paper timesheets and invoice capture (build crm-2026-11-46)

Real. Changes for Claude version 11 and the demo requirements P1 to P6, C1 to C9, R1, D1 to D3, A1 and X3, as described under Structures, approvals, paper timesheets, purchase orders and invoice capture above. Migration 0508 (add-only, with four check constraints widened by DROP CONSTRAINT and ADD): sr_structure_setting restrict_visibility and notify_officer, sr_request_type responsible_officer_user_id, sr_officer_notice, structure_team_users(); approval_kind structure_id, allow_nominate, final_position_id, final_label; approval_request final_position_id, nominated_employee_id, budget_warning; employee nominated_approver_id; structure_up(); procurement_settings requisition_approval, auto_po_on_approval, po_email_mode, po_layout, po_terms, receipt_signatures_required; purchase_requisition approval_id and nominated_approver_id; purchase_order email_hold; ap_creditor orders_email; po_send_log; goods_receipt receipt_kind, signed_name, signed_at, signed_by; ap_invoice held_reason and receipt_prompted_at; ap_invoice_direct_line; ap_settings capture mailbox fields and cloud_reader; ap_capture_item; payroll_settings timesheet_period, verify_timesheets, timesheet_layout; timesheet period_start, period_days, verified_by, verified_at, captured_from, supervisor_signed and the status verifying; timesheet_scan; plant_basis_history with plant_basis_on(); number_format with number_check_digit(), formatted_number() and number_valid(); job_wip_transfer and job_settings capital_to_wip; inbound mailbox purpose invoices; timesheet_template id. Seams, stated honestly: the scanned page is matched by the sheet code printed under the QR code, read by OCR, because no QR decoder ships with the product (the QR code carries the same code for a phone or scanner that reads it); the scan reader turns a row into cells by its date and times, so a sheet laid out very differently from the printed one needs its rows typed in the review; the line reader is a pattern reader on the council's server, and the optional cloud reader (off, in the AI register as document_reader) sends the text, never the image; the AP mailbox is read through Microsoft 365 (Email In) and an IMAP mailbox is not read; P7, C10 and R2 demo data is the example row in each dataset of the three workbooks, for a test tenant (D4), not a seeded live register; the capital costs reclassify to account 1450 Work in Progress; email stays off until the council sets it up, so every send is logged as off.

### Digital services platform gaps, part 5: Signatures, forms, mail-outs and identity providers (build crm-2026-11-45)

Real. FRM-05, FRM-07, MKT-02, MKT-04, MKT-05, NF08 and NF09 as described under Signatures, form insights, mail-out approval and sign-in providers above. Migration 0507 (add-only, with two check constraints widened by DROP CONSTRAINT and ADD): sign_settings, sign_request, sign_party, sign_event; letter_template entity and letter_sent channel checks; the hall hire agreement template; meta.screen_draft, screen_event, screen_submission_stage, screen_signature; meta.screen sla_days and stages; screen_submission session_id, stage, outcome, closed_at; community_settings approval, tracking, seed list, bounce and domain columns; community_campaign approval, blocks, links and tracking columns; community_campaign_comment, community_block_image, community_campaign_event, email_suppression, community_list_change; recipient tokens and engagement columns; contact preference_token and segment is_public; platform.identity_provider and provider columns on the sign-in tables. Seams, stated honestly: an electronic signature here is a simple electronic signature with an audit trail, not a digital certificate signature, so the PDF carries no PKI signature and Verify is how a change is detected; DocuSign and Adobe are reached with an access token the council supplies and polled each maintenance tick rather than through their webhooks; the open picture is counted only where the reader's email program loads pictures, so opens are a floor; drafts and analytics on the resident app follow the Council forms switch; the bounce mailbox needs the Microsoft 365 connection to be allowed to read that mailbox; home realm discovery reveals only which provider an address goes to, which the sign-in page would show anyway.

### Digital services platform gaps, part 4: Surveys and sub-brands (build crm-2026-11-44)

Real. SRV-01, SRV-02, SRV-04 and SRV-06 with MKT-06 as described under Surveys and sub-brands above. Migration 0506 (add-only): sub_brand, sub_brand_admin; community_segment and community_campaign sub_brand_id; community_campaign kind, delivered_count, withheld_count; svy_settings, svy_suburb_ward, svy_survey, svy_page, svy_library_question, svy_question, svy_trigger, svy_invitation, svy_response, svy_answer, svy_sentiment; the view v_svy_answer_report and reporting catalogue rows. Seams, stated honestly: a location pin is the device's position or a typed address, with no map tiles, because nothing in this product fetches outside map imagery; wards come from a suburb list the council keeps in Survey Settings, because no register here records a ward against an address; the lexicon scorer reads negation and intensifiers but not sarcasm, and its themes are a fixed list of service topics; with Microsoft 365, a brand's sender must be a mailbox the council's app registration may send as; an SMS invitation needs texts switched to live, otherwise it is recorded as withheld; triggers look every maintenance tick, so an invitation follows the event by about a minute once triggers are switched on.

### Digital services platform gaps, part 3: Bookings (build crm-2026-11-43)

Real. BKG-08 to BKG-11 as described under Bookings above. Migration 0505 (add-only): fleet_settings, fleet_driver, fleet_key_event, plant licence_class_required, key_id, exchange_mailbox, pool_vehicle_booking key and calendar columns; sg_season, sg_season_ground, sg_application, sg_team, sg_allocation, sg_ground_condition, sg_weather_closure; venue is_internal, room_mailbox, panel_token, checkin_required, checkin_release_minutes, layouts, equipment, library_rates; room_booking (one room, one time by an exclusion constraint), room_sync_state; library_settings, library_check, library_item, library_loan; venue_booking library_member_mask and library_rate; venue_program library_event_ref; record class and reporting catalogue rows. Seams, stated honestly: the key cabinet connection speaks a generic service contract (authorise, withdraw, read events), so KeyWatcher and Traka are reached through their integration services rather than each vendor's own API; the room panel is a web page and feed, not a device; Outlook bookings are read every minute, so "within a minute" depends on the maintenance tick running; the REST library lookup is a generic patron lookup, so a Spydus or Sierra REST API that differs needs SIP2, which both speak.

### Digital services platform gaps, part 2: Community grants (build crm-2026-11-42)

Real. GRT-01 to GRT-04 as described under Community grants above. Migration 0504 (add-only): community_organisation abn, incorporation_number, ap_creditor_id, ar_debtor_id; cgrant_org_member, cgrant_program, cgrant_round, cgrant_round_category, cgrant_criterion, cgrant_round_invite, cgrant_panel_member, cgrant_application, cgrant_event, cgrant_assignment, cgrant_score, cgrant_score_history, cgrant_award, cgrant_milestone, cgrant_report; the seeded Community grant funding agreement template; record class and reporting catalogue rows. Seams, stated honestly: the payment is an AP bill, so the money leaves through the council's normal payment run rather than at the moment Pay is pressed; the agreement is accepted in the app by a member of the organisation, which records who accepted and when but is not a signature service; the applicant's ABN is checked with the ATO checksum, not against the ABN Lookup service, which stays a connection the council has not configured.

### Digital services platform gaps, part 1: IT Service Management (build crm-2026-11-41)

Real. ITSM-01 to ITSM-07 as described under IT Service Management above, the software installation connector described under Connections, and the CRM Compliance Pack item 27 reach: Export Requests is also a tab of My Workspace, so an officer without the Reporting permissions collects an approved export (the API already scoped the list and the download to their own requests). Migration 0503 (add-only; the search refresh learns IT records by wrapping the existing function rather than rewriting it). Tests: db/mlr41test.js.

### Changes for Claude version 10 (build crm-2026-11-40)

Real. Pages send Referrer-Policy strict-origin-when-cross-origin (the web, resident and API servers; payment and sign-in pages keep no-referrer), so OpenStreetMap tiles and website-restricted Google keys accept them, and the script policy carries Google's documented allowlist for the Maps JavaScript API including 'unsafe-eval'. A Maps load failure distinguishes a policy block (securitypolicyviolation) from a network failure. Clickatell is an SMS provider through its One API (migration 0502 widens the provider check), with a 202 that did not accept the message reported as a refusal. Back up now uses the council's own connection from the tenant service (TENANT_REGISTRY, template or DATABASE_URL), the API image carries pg_dump (postgresql16-client), and the compose file mounts a backup folder at BACKUP_DIR.

### Changes for Claude version 9 (build crm-2026-11-39)

Real. The AI intake sends no temperature, top_p or top_k (newer Claude models refuse them), lists the Claude models the key can use and defaults to Claude Haiku, with retired model names moved on by migration 0501. Integrations has emphasised group headings and numbered connections. Bing Mail is a real connection to all five of Bing's documented APIs (EasyPost Direct Upload, EasyPost Address Check, Returned Mail Listing, Failover Listing, JSON Mailing Queries), its key sealed by the secret store, returned and failover records kept and matched to rates notices. EftSure and Credit Sense publish their APIs to customers only, so the address, paths and key each gives the council are entered on the panel (the address restricted to the provider's own domain) and the answer is read generically; every bank check, by either provider or an officer, is recorded against a fingerprint of the BSB, account and name, so changed details read as unverified, and the payment run shows (and can hold out) unverified suppliers. Language flags in the picker and on Languages. Setup templates carry every fillable column of their table and say how files link. Backups from Administration for the environment's own database. Appointment confirmations carry an .ics invite, and the appointments calendar has an Agenda. Request type guidance is sanitised HTML, sent to residents as plain text, and the request structure follows a chosen organisational structure. Login logo and name centred. Top-level forms open as pages, and Viewing property has Guided steps or List. Title types filter by jurisdiction. Venues: hours are business and after hours only, the bookable window derived from them; Available on public holidays honoured from the Public Holidays register; the Pricing tab removed in favour of Fees; closures taken out of the dates and times offered. The booking form has Guided steps or List, hirer first, attendees required, venue search by capacity, facility and event type, repeat end dates and hand-varied series dates (quoted and booked on the final dates), and alternative times on a clash. Browse Venues has an availability calendar and a From price from Fees; the Bookings Calendar has Month and Agenda. Google Maps' origins are allowed by the content security policy.

### Changes for Claude version 8 (build crm-2026-11-38)

Real. Land parcels recorded on their own with any number of owners (Search Land Parcels, New Land Parcel), and a property made from one parcel or several, taking each parcel's owners and its largest parcel's zoning; an owner of a property of one parcel recorded against that parcel by the database. Owners Name on the Properties register: every parcel's owners, each name once. The property and every metadata export carry every field (import columns first, then hidden, read-only and derived fields, and for a property its parcels, total land area, parcel zoning, LPI Lot IDs, primary owner, kerbside zone and service, map position, status and date created); Excel and CSV from any register carry all its columns, and a register that pages on the server exports every page. Every search screen named Search in the menu, with its create button first on the left and Export and Columns on the right; predefined filters above every register with a Status column, and their own on Search Land Parcels and Search Properties; New Employee and Issue a Certificate on their registers. Every form that makes a new record opens where Create Customer does, and every long form offers Guided or Single form.
