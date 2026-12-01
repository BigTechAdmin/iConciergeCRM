/* =============================================================================
 * LGERP — run every module self-test in turn (Property, Rates, Customer).
 *
 * A convenience wrapper so all suites can be run with a single command on any
 * platform:  node db/testall.js
 * (Test.bat / test-windows.ps1 do the same on Windows with a saved config.)
 *
 * Each suite builds and tears down its OWN throwaway database, so your real
 * data is never touched. Exit code is non-zero if any suite fails.
 * ===========================================================================*/
const { spawnSync } = require('child_process');
const path = require('path');

const SUITES = [
  { name: 'Property', file: 'selftest.js' },
  // Straight after it, and deliberately not folded into it: selftest.js covers
  // the property register's main road, and this one covers the twenty-seven
  // routes the route-coverage ratchet listed as addressed by nothing in db/ at
  // all — the lifecycle and who is recorded as having changed it, the four
  // deletes that reported success for rows that were not there, the current
  // valuation, the primary owner through a settlement, the rate notice's
  // addressee, and a suburb rename reaching the addresses in it.
  { name: 'Property register (the parts nothing was watching)', file: 'propertytest.js' },
  { name: 'Streets register', file: 'streettest.js' },
  { name: 'Rates', file: 'ratestest.js' },
  { name: 'Rates raised outside the current year (refused or explained, never a $0 balance)', file: 'ratesyeartest.js' },
  { name: 'Customer', file: 'custtest.js' },
  { name: 'Access control', file: 'authtest.js' },
  // Straight after access control, because it is the same key and the same
  // threat. authtest proves the five stored SECRETS are encrypted with a key
  // that is not in the database; this proves the same of the ATTACHMENT BYTES —
  // the photographs, certificates and HR documents that are, by volume, the
  // council's personal-data holding. It asserts the claim the way it should be
  // asserted: it runs pg_dump and searches the dump for the plaintext.
  { name: 'Encryption at rest (attachment bytes, backup, key loss, rotation)', file: 'blobcrypttest.js' },
  // Straight after it, because it is the same bytes asked a different question.
  // blobcrypttest proves attachment bytes are ENCRYPTED; this proves they are
  // WHERE THE ROW SAYS THEY ARE — in the database, on a file share or in a
  // bucket — that a council can move a decade of scanned documents between those
  // stores without losing one, and that when the database and the file store
  // drift apart (the failure external storage creates and pg_dump cannot see)
  // somebody is told before a resident is.
  { name: 'Attachment storage (all seven tables, relocation, consistency, backup coverage)', file: 'attachstoretest.js' },
  { name: 'Data migration', file: 'migrationtest.js' },
  { name: 'Statutory worked examples', file: 'statutorytest.js' },
  { name: 'Finance (General Ledger)', file: 'financetest.js' },
  // Straight after it, on the same pattern as propertytest.js beside selftest.js:
  // the twenty-five finance routes the route-coverage ratchet listed as named by
  // nothing at all. Placing a term deposit never reached the ledger, the same
  // ledger entry could clear two bank statement lines, a completed
  // reconciliation could still be re-matched, a commitment that was not there
  // answered "cancelled", and a standing charge three months behind was billed
  // once.
  { name: 'Finance routes (the parts nothing was watching)', file: 'financeroutestest.js' },
  // Straight after the finance routes, because most of the documents this one
  // reads are theirs. Every printable document in the product answers to
  // `?format=pdf` now, and this suite opens the BYTES rather than trusting the
  // status and the content type. The first version of the interceptor answered
  // 200 with application/pdf on it and a JSON-serialised Buffer in the body; the
  // second returned a structurally valid and completely empty PDF, because a CSS
  // comment in the rate notice's own stylesheet quotes the words "<style> block".
  // Neither would have been caught by anything that did not read the file.
  { name: 'PDF output (every document, as a file a council can send)', file: 'pdftest.js' },
  // And the other half of "a council is told in time": until this delivery
  // nothing in this product fired BEFORE a date. Nineteen places compute "due"
  // and all of them only displayed it. Two defects came with that and are
  // asserted here: PermitsService.expireOverdue called itself an overnight sweep
  // and had no caller but a button, and nothing anywhere ever compared
  // procurement_contract.end_date to anything, so the GIPA contracts register
  // published ended contracts as current.
  { name: 'Due-date reminders (something fires before a date)', file: 'duetest.js' },
  /* WATER BILLING — the first money in this product that comes from a
     MEASUREMENT rather than from a resolution, which is why it has a suite of
     its own rather than a few checks inside the rates one. A rate is the same
     answer every time from the same inputs; a water bill is the difference
     between two numbers somebody read off a dial, and a six-digit dial rolls
     over at a million. Most of what is asserted here is REFUSALS: an unconfirmed
     tariff, an open reading exception, a period billed twice, legal action with
     nobody's approval on it. */
  { name: 'Water billing (meters, readings, tariffs and the run)', file: 'watertest.js' },
  /* JOB COSTING — a SECOND DIMENSION ON THE GENERAL LEDGER, which is a different
     kind of risk from everything above it. A water bill that is wrong is wrong on
     one household's invoice and somebody rings up; a job dimension that is wrong
     is wrong in the financial statements and in every works report taken off
     them, and nothing about the output looks wrong. So this suite is mostly about
     arithmetic that must ROLL UP over a subtree, commitments that must be counted
     the moment an order is approved rather than when the bill arrives, and money
     that must not be claimed from a customer or an agency twice. */
  { name: 'Job costing (jobs, budgets, private works and agency claims)', file: 'jobcostingtest.js' },
  /* PLANT AND FLEET — immediately after job costing, because every figure in it
     lands on a job: a machine's cost IS its own maintenance job, and a charge-out
     is a cost coded to the job it worked on. What is asserted is mostly REFUSALS
     THAT NAME THE MACHINE — no rate on the day, a meter that fell, a
     decommissioned machine, a tax-credit rate nobody entered — because every one
     of those goes wrong silently and in the direction of a works cost that is too
     low, which is the direction nobody queries. */
  { name: 'Plant and fleet (rates, meters, services, recoveries and fuel)', file: 'planttest.js' },
  /* STORES AND INVENTORY — after plant, because stores issues are the last
     element of a works cost that used to have to be entered as a supplier bill,
     and because the fuel import issues diesel out of a tank AGAINST A MACHINE,
     so it needs the plant register underneath it. The central assertion is that
     three figures computed three different ways are equal: the quantities on
     hand at their own cost, the sum of the movement ledger, and the balance of
     the inventory account in the general ledger. A store is the one register
     where the numbers can be wrong for a year without anybody noticing. */
  { name: 'Stores and inventory (receipts, issues, returns, stocktakes, fuel and the valuation)', file: 'inventorytest.js' },
  /* CONTRACT MANAGEMENT — after stores, because a contract's financial position
     is purchase orders and supplier bills and a works contract is coded to the
     same job stores issues to. The central assertion is that a contract's value
     is a CALCULATION: the awarded figure is locked, the current value is it plus
     approved variations maintained by trigger, and a variation changes nothing
     until a Director decides it in the ordinary approvals inbox. Most of the
     rest is refusals, because every way a contract goes wrong is quiet: a
     retention nobody gave back, a certificate nobody ever supplied, a contract
     closed over the top of both. */
  { name: 'Contract management (types, variations, retentions, compliance, closure)', file: 'contracttest.js' },
  { name: 'The three registers (cemetery, leases and licences, legal documents)', file: 'registerstest.js' },
  { name: 'Accounts Receivable', file: 'artest.js' },
  { name: 'Accounts Payable', file: 'aptest.js' },
  { name: 'Fixed Assets', file: 'assettest.js' },
  { name: 'Onboarding / migration wizard', file: 'onboardtest.js' },
  // Immediately after the wizard's own suite, and for the same reason it exists:
  // onboardtest proves the MONEY side of a cutover ties. This one proves the
  // rest of it — that every lookup resolves against the reference data we
  // actually ship, that ownership joins the property and customer registers,
  // that a legacy assessment number survives, that re-running a file does not
  // duplicate it, and that a reporting-line cycle and an unbalanced trial
  // balance are refused rather than half-applied.
  { name: 'Council cutover (lookups, ownership, org chart, revert, scale)', file: 'cutovertest.js' },
  // Then the LARGEST register a council holds, which had no way in at all: the
  // service request history, open and closed, and the notes that say what the
  // council actually did about each one. Without it the history stays in the old
  // CRM, which means keeping the old CRM, which means the cutover never
  // finishes. Three of the things it proves are faults nothing would have found
  // until long after go-live: that the derived search column is composed on the
  // bulk path (or a council's whole history is listed and findable by nothing),
  // that a numeric legacy reference pushes the counter past itself (or a
  // resident's request collides with one of these in three years), and that
  // re-running a notes file corrects it rather than adding a second copy of
  // every note — which sr_comment, having no key of its own, could not prevent.
  { name: 'Service request history (the biggest register, and its notes)', file: 'srhistorytest.js' },
  // And the five datasets that decide whether a council's FINANCE screens say
  // anything on the first day: the adopted budget, the restricted reserves, the
  // investments, the loans and the grants. Each of them left a screen that was
  // correct and empty, which in the first month does not read as "not loaded
  // yet" — a budget of zero against real actuals reads as every account being
  // catastrophically over. Three things it holds that nothing else does: that
  // not one of the five posts a journal (the opening trial balance already
  // carries all of it, and a reserve transfer dated at cutover would restrict
  // the same money twice AND land in this year's income statement), that a
  // part-repaid loan arrives with its schedule marked paid up to the lender's
  // own balance rather than starting in the year it was drawn, and that the
  // borrowings counter — a plain sequence rather than a generator row — can be
  // pushed past a council's own loan reference, which RAISED before 0293.
  { name: 'Budget and treasury loads (budget, reserves, investments, loans, grants)', file: 'treasuryloadtest.js' },
  // Then the twenty-seven loaders for the six modules built after the wizard
  // was last looked at: water billing, job costing, plant and fleet, inventory,
  // contract management and the three registers. Sixty-three screens had been
  // added and a council could not load a row of any of them.
  //
  // The suite sits here rather than folded into cutovertest because what it has
  // to prove is not that rows arrive. It is that a water bill has a previous
  // reading to subtract from, that the opening stock is a MOVEMENT so the shelf
  // quantity stays rebuildable from its own ledger, that a contract keeps the
  // value it was awarded at while its variations explain the rest, that a
  // plot's status is computed from who is in it rather than copied from a
  // column, that a live lease's rent knows how far it has been billed — and
  // that no loader anywhere offers a cause-of-death column, because that field
  // is write-gated on a permission a cutover officer does not hold.
  { name: 'Module onboarding (water, works, plant, store, contracts, registers)', file: 'onboardingmodulestest.js' },
  { name: 'Go-live datasets: bonds held, securities, components, pay details, leave, allowances, deductions, risks', file: 'golivetest.js' },
  { name: 'Resident app password: shown on screen, or a one-time emailed link', file: 'passwordlinktest.js' },
  { name: 'CRM: service levels on business hours, complaints and feedback, who viewed a record, letters from a record', file: 'crmtest.js' },
  { name: 'CRM: help and information for residents, search by meaning, suggested replies, triage, the Victorian pack', file: 'crm2test.js' },
  { name: 'CRM: the contact centre (NICE CXone): screen pop, call to case, one communication per call', file: 'crm3test.js' },
  { name: 'CRM: the survey after a request, outbound webhooks, SAML 2.0 single sign on', file: 'crm4test.js' },
  { name: 'Civica Authority migration kit (extract, matching, reconciliation, customer 360)', file: 'civicatest.js' },
  { name: 'Live server safety: released migrations unchanged, add-only, service worker, council code, no remote reset, deploy folder', file: 'livesafetytest.js' },
  { name: 'Account details, sign-up and My Workspace (5 November list): staff record link, phone form, ABN and licence, password eye, DD/MM/YYYY dates', file: 'accountdetailstest.js' },
  { name: 'The 5 November evening list: venue hire on the council clock, hour bands, series priced, moved and paid, seasons, waste photos, direct debit plans', file: 'novembertest.js' },
  // And straight after it, the eighteenth dataset — the one that moves BYTES.
  // Seventeen loaders bring a council's registers across and not one of them
  // carried a file, so decades of scanned certificates, DA files and
  // correspondence had no path at all: the kind of gap a council finds on the
  // cutover Saturday. This proves the manifest resolves files to records by the
  // natural keys the earlier loaders established, that the bytes go through the
  // storage abstraction (onto the share, encrypted), that the migration ledger
  // stays a catalogue card rather than becoming a second copy of the whole
  // document set, that a revert deletes the files that batch created and no
  // others — and that traversal, symlinks and absolute paths are refused,
  // because reading a path the request names is a file-read primitive and
  // `migration.run` is a cutover permission, not root on the machine.
  { name: 'Document migration (manifest, storage, revert, traversal, volume)', file: 'docmigtest.js' },
  // The same loader against the index a council ACTUALLY sends rather than
  // against fixtures: Windows paths and a UNC path in one column, file names
  // with commas, smart apostrophes, ampersands, hashes and accents, CRLF, a
  // byte-order mark, a blank line Excel left in, the old system's column names,
  // four date formats, files deleted in 2011, a scan past the size cap, a
  // zero-byte page, a duplicate index row, the same plan filed against two
  // properties, and padding round every value. The standard is that each line
  // either loads or is refused in a sentence a records officer can act on.
  { name: 'Document migration against a real council export', file: 'docmigexporttest.js' },
  // And the character set that export is written in, which was being assumed.
  { name: 'Import file encoding (what character set an export is in)', file: 'encodingtest.js' },
  { name: 'Records metadata (capture, classification map, backfill, custody)', file: 'recordstest.js' },
  { name: 'EDRMS export (human tree, index, decryption, fencing, verify)', file: 'recordsexporttest.js' },
  // Immediately after the export, because it is the other half of the same
  // market. The export is a MIGRATION — a folder tree somebody loads by hand,
  // once, on a Saturday. Most councils already run Content Manager, Objective or
  // TechnologyOne, and what they need is that a document captured on Tuesday is
  // a record in their EDRMS on Tuesday and LGERP then stops behaving as though
  // it owned it. This suite proves the six rules migration 0238 exists to make
  // structural: that `written` transfers nothing and custody moves only through
  // one transactional function on a return line naming their record number; that
  // nothing half-written is ever visible to the folder watcher their ingestion
  // runs; that a security marking nobody has mapped WAITS instead of arriving
  // with the ingestion's default access, which on most installs is everyone;
  // that every return line is kept, including the ones that matched nothing,
  // whatever encoding Content Manager wrote them in; and that nothing in the
  // module deletes anything.
  //
  // Two of its assertions are why it is in the gate rather than beside it. A
  // test environment is a restored copy of production, so pointing one at the
  // live ingestion folder would push a council's whole corpus through their
  // EDRMS a second time — the claim file on the disk refuses that run, and there
  // is no override. And an erasure against a record the EDRMS now holds is
  // REPORTED with its record numbers rather than certified as done, because a
  // certificate that says "done" while the authoritative document sits untouched
  // in the council's own records system is worse than a refusal: nobody ever
  // looks again.
  { name: 'EDRMS drop folder (custody, claim file, returns, held markings, erasure)', file: 'edrmsdroptest.js' },
  { name: 'Sentencing and disposal (authorities, triggers, holds, two-person disposal, register)', file: 'disposaltest.js' },
  { name: 'Disposal runs (holds, two-person rule, destruction, register)', file: 'disposalruntest.js' },
  { name: 'Disposal integration (class load -> sentence -> due -> hold -> authorise -> destroy)', file: 'disposalintegrationtest.js' },
  { name: 'Authority load (ten published NSW authorities, 1,491 classes, checked against the issued exports)', file: 'authorityloadtest.js' },
  { name: 'Record type mapping (record type -> classification, schedule and EDRMS record type, and the sentence it produces)', file: 'typemappingtest.js' },
  { name: 'Register coverage (every module that holds documents can be mapped, the record shows its sentence, and a per-document override stands)', file: 'registercoveragetest.js' },
  // Straight after it, because it is the same corpus asked the other question.
  // Register coverage proves every register CAN be mapped; this proves the
  // documents are somewhere a person can get to them. A development application
  // could not hold a single document, and the trap in fixing that was a Documents
  // tab listing only what is attached to the application ROW while the referral
  // response, the submission and the inspection report sat on their own tables —
  // four documents shown on a file of eleven, with nothing looking wrong. It
  // asserts the completeness property that stops it rotting (every entity a
  // document can be attached to is a file or resolves to one), that a file of
  // three hundred documents is one walk rather than three hundred, and that no
  // resident can open a file carrying a neighbour's submission.
  { name: 'The file (a record and everything raised on it, its documents, and who may see them)', file: 'recordfiletest.js' },
  // Two gaps this product reported honestly rather than papering over, closed
  // here. A breach recorded no SERVICE at all — no party, no address, no time,
  // no method — so enforcement generated no document, because a served-notice
  // document that cannot name who it was served on is worse than the gap. And a
  // rate assessment's file was drawn read-only because the drawer had no
  // permission to pass: "see, don't file", on half of what this work is for.
  { name: 'Served notices, and who may file on a rate assessment', file: 'servednoticetest.js' },
  { name: 'Outcome sentencing — the class follows the outcome, not the type', file: 'outcomesentencingtest.js' },
  // And straight after the records work, the state none of the suites above
  // build. Every one of them starts from `migrate && seed` on an EMPTY database
  // — a fresh install, which no council after its first day is running.
  // Migrations here are forward-only and applied IN PLACE, so what actually
  // decides whether an upgrade is safe is an OLD database with a council's
  // documents, descriptions and disposal sentences already in it, and every
  // migration since applied on top. Nothing could construct that state, because
  // `migrate` has always meant "apply all of them" — so the upgrade path was
  // reasoned about and never RUN, which is exactly how a migration that is right
  // on an empty database and wrong on a full one reaches a council. This one
  // builds the database at 0213, describes and sentences a council's documents
  // at 0225, upgrades, and asserts that nothing was lost, nothing was
  // re-sentenced, nothing became due, and that the result is identical to a
  // fresh install column for column and index for index.
  { name: 'Upgrade path (an old database upgraded in place loses nothing and lands where an install lands)', file: 'upgradetest.js' },
  { name: 'Annual financial statements (GPFS)', file: 'gpfstest.js' },
  { name: 'Service Requests / CRM', file: 'srtest.js' },
  // Straight after it, because it is the same register approached the way a
  // RESIDENT approaches it: with a phone, a photograph and no idea of the
  // address. srtest covers the request; this covers the reporting of it — five
  // photographs in the order the resident chose them, the position read out of
  // the photograph's own GPS tags, and the council's own address register used
  // as the geocoder instead of a third party.
  //
  // It builds its own JPEGs byte by byte and then breaks them in a dozen ways,
  // because the EXIF parser reads offsets out of a file somebody uploaded and
  // then uses them to read more of that file. Every malformed case has to come
  // back as "this photo does not say where it was taken", never as a throw: a
  // resident whose phone writes odd EXIF must still be able to report a pothole.
  { name: 'Reporting a problem (photos, and where they were taken)', file: 'snapreporttest.js' },
  // Straight after it, because it is the other half of the same resident's
  // question. The reporting suite covers a problem the council WILL take; this
  // one covers the problem it will not, where the useful answer is who does.
  //
  // Its load-bearing assertions are the two omissions: there is no referral
  // method meaning "forwarded", because nothing is forwarded and a status that
  // implied otherwise would leave a council believing a job was dealt with; and
  // referring does not close the request, because whether a referred job is
  // finished is the council's own decision. It also holds the resident
  // projection of an authority to an allow-list, since the register carries an
  // internal notes column and an officers' lodgement mailbox.
  { name: 'Other authorities, and the referral that is recorded', file: 'referraltest.js' },
  // Parking permits: resident, visitor and carer, with the residency proof, the
  // digital permit and the ranger's plate check.
  //
  // Its load-bearing assertions are the ones a standalone permit product cannot
  // make: an owner-occupier named on the council's own rates record is asked for
  // NO document; a street that is in two parking zones makes somebody choose
  // instead of being resolved to the first row; one permit per vehicle holds
  // across the whole council and the refusal does not say whose the other permit
  // is; a visitor day pass is a row a ranger can actually check rather than a
  // scratched card; and the plate check returns no name, no address and no
  // household, asserted as an allow-list on the keys.
  { name: 'Parking permits (areas, residency proof, visitor passes, the plate check)', file: 'parkingtest.js' },
  // Straight after parking, because the kerb is where most of them are written.
  //
  // What this suite is really about is the four facts that make a penalty notice
  // a legal instrument rather than an invoice: the amount is the one that applied
  // on the DAY OF THE OFFENCE and not today; the clock runs from SERVICE and not
  // from the day the notice was typed; a review STOPS that clock, so nothing is
  // referred and no reminder goes out while the council has been asked to look
  // again; and nothing in this product transmits anything to Revenue NSW — a
  // referral is recorded, and the words say so. Issuing and deciding are proved
  // to be different authorities against a real role rather than read off a
  // screen, which is the separation an auditor tests first.
  { name: 'Penalty notices (the offence-date amount, service, review, enforcement)', file: 'infringementtest.js' },
  { name: 'Fees & Charges', file: 'feestest.js' },
  { name: 'Payments & transactions', file: 'paymenttest.js' },
  // Straight after it, because it is the same money asked a different question.
  // paymenttest covers the register — what a payment IS once it has happened.
  // This one covers the BANK: three gateways, each spoken to by a local server
  // that implements its published wire format and counts what it was sent, so
  // "a retried payment charges once" is asserted on the bank's side of the call
  // rather than from the answer our own code chose to keep. It also proves the
  // thing that was wrong before it existed — the gateway credential, the one
  // stored secret in this product that can take money, was plaintext in a jsonb
  // column and in every database backup.
  { name: 'Payment gateways (PayWay, NAB Transact, BPOINT, and the credential)', file: 'gatewaytest.js' },
  // And the only new PUBLIC surface in the product: the payment form a council
  // puts on its own website. Its own suite because it is not really about
  // payments — it is about whether anything else in this system became framable
  // while that was being built, whether a page the council did not register can
  // frame a payment, and whether the frame knows anything it was not handed. It
  // asks the first of those BEFORE the feature is switched on and again at the
  // end, after it has been used.
  { name: 'Embedded payment form (framing, origins, and what the frame knows)', file: 'embedtest.js' },
  { name: 'Cost allocation', file: 'allocationtest.js' },
  { name: 'Procurement & purchasing', file: 'procurementtest.js' },
  { name: 'Building & Planning', file: 'planningtest.js' },
  { name: 'Permits & Approvals', file: 'permittest.js' },
  { name: 'Companion Animals (register, permits, declarations, pound)', file: 'animalstest.js' },
  { name: 'Orders & Notices (catalogue, notice of intention, representations, work)', file: 'orderstest.js' },
  { name: 'Food & Health Inspections (the program, the derived score, the critical floor, the review)', file: 'healthtest.js' },
  { name: 'Pool Barriers & Fire Safety Statements (the clock, the signature, and the figures nobody asserts)', file: 'poolfiretest.js' },
  { name: 'Sundry-Debtor Collections (the ladder, the arrangement, and the two things that stop the clock)', file: 'collectionstest.js' },
  { name: 'Contributions Works Schedule (the programme year, the work that slipped, and the work built instead of a payment)', file: 'contributionstest.js' },
  // BTC-SPEC-DC-01, straight after the works schedule it builds on: planning agreements, securities, projects, the forecast,
  // outstanding and ageing, the funding gap, TechnologyOne, reconciliation, dashboards, alerts, audit history and reports.
  { name: 'Developer Contributions to BTC-SPEC-DC-01 (agreements, securities, projects, forecast, TechnologyOne, reconciliation, alerts, reports)', file: 'devcontribtest.js' },
  { name: 'Waste Bookings', file: 'wastetest.js' },
  // Straight after Waste Bookings, and far bigger in reach: bookings are a
  // handful a week, the kerbside rounds are the service every household has.
  // The assertions worth naming are the two that guard mistakes nobody would
  // see until a resident did — a calendar that works BACKWARDS as well as
  // forwards (a negative remainder from a JavaScript modulo made every past
  // week miss), and the published change beating the arithmetic, because when
  // the calculation disagrees with the fridge magnet the council posted in
  // November, the fridge magnet is right.
  { name: 'Kerbside collections (rounds, calendar, holidays, resident view)', file: 'kerbsidetest.js' },
  { name: 'Venue Hire', file: 'venuetest.js' },
  // Beside Waste and Venues because those two screens — and the asset drawer —
  // are where it was found: all three drew their map by injecting a <script>
  // with an `onload` and no `onerror`, so a council whose proxy blocks the CDN
  // got a blank rectangle for ever with nothing said on the screen. Source
  // analysis, no database, so it costs a second, and it asserts the SHAPE of the
  // bug — an injected script with no error path — not one library's version of it.
  { name: 'Maps say so when they cannot load', file: 'mapofflinetest.js' },
  // Immediately after it, because it is the same kind of suite aimed at the same
  // blind spot: source analysis of the staff app, no database and no server, on a
  // class of defect no behavioural suite can see because it is not a server
  // behaviour. Seventy-six suites proved what the API does when a permission is
  // missing; none of them proved that the MENU offers the right screens to the
  // right people. The gaps that produced it: the go-live checklist's "Fix this"
  // buttons navigated with no permission check at all, and one of them landed on
  // a completely blank page; five configuration screens were offered on
  // admin.config while their endpoints required property.view; the whole of
  // Council Meetings was ungrantable because the role editor had no row for it;
  // `property.import` was a permission the server never read; and Procurement
  // declared seven tabs while the menu listed six. Every one of those lands on
  // ONE person, the officer who is not the System Administrator, and reads to
  // them as the product being broken.
  { name: 'Staff navigation (menu permissions, tabs, headings, grantable roles)', file: 'staffnavtest.js' },
  // And beside it, because it is the same idiom — source analysis, no database, a
  // budget the gate fails if it grows — turned on the gate itself rather than on
  // the product. staffnavtest carries five ratchets over the staff app; this one
  // carries two over this list. An audit counted the API's HTTP routes and then
  // counted how many of them any file in db/ so much as NAMES: 1,732 routes, and
  // 263 of them addressed by nothing at all, 141 of those being POST, PUT, PATCH
  // or DELETE. 263 is too many to test in one round and this suite does not
  // pretend to: it asserts that the number does not GROW, that the gap is
  // visible, and that every movement in it is named, against a committed list at
  // db/routecoverage-uncovered.txt. The second budget is separate on purpose — a
  // new untested WRITE must not be able to hide inside the slack of a large
  // total. Read that file's header before quoting either number: "named by a
  // suite" is a lower bound on "tested", and nothing here claims otherwise.
  { name: 'Route coverage ratchet (every HTTP route, and what no suite names)', file: 'routecoveragetest.js' },
  // Its sibling, and the same idiom for the same reason. That one counts routes
  // nothing tests; this one counts changes to audited records that reach
  // audit.audit_log with no acting user against them. The property register's
  // cancel was one of those and had been since the module shipped: the audit
  // screen showed the heaviest status change in the module as a change by
  // nobody. A list that cannot quietly grow, not a conformance claim.
  { name: 'Audit attribution ratchet (a change with nobody\'s name on it)', file: 'attributiontest.js' },
  { name: 'Knowledge Base', file: 'kbtest.js' },
  { name: 'Resident Self-Service Portal', file: 'portaltest.js' },
  // Migration 0325: the property now, the rates account on proof, never for a renter.
  { name: 'Resident property links (self-linking, rates proof, renters, officer check)', file: 'propertylinktest.js' },
  // apps/MobileApp is the team's folder for the native app; apps/mobile is where
  // the gate builds the PWA. The two src/ trees must stay identical.
  { name: 'Resident app twins (apps/MobileApp and apps/mobile say the same thing)', file: 'mobiletwintest.js' },
  // M01: the audit trail is append-only, sealed, searchable, reported and exported (migration 0326).
  { name: 'Audit trail (append-only, sealed chain, enquiry, reports, exports, Auditor role)', file: 'audittrailtest.js' },
  { name: 'Approvals engine (routing, delegations, raise and approve, second approver, return, bulk, escalation, purchasing limits)', file: 'approvalstest.js' },
  { name: 'Finance access (chart of accounts, finance administration, account ranges, receivables, temporary access, journal approval)', file: 'financeaccesstest.js' },
  { name: 'Changes held for approval (payroll details, positions, supplier bank details, write-offs, capitalisation)', file: 'heldchangestest.js' },
  { name: 'Access reviews, pay runs by delegation and timesheet reminders', file: 'accessreviewtest.js' },
  { name: 'Integration (client credentials, the OpenAPI contract, throughput limits, reporting views)', file: 'integrationtest.js' },
  { name: 'Payment settlements (BPAY and Australia Post files, Payble by signed webhook)', file: 'settlementstest.js' },
  { name: 'Recovery (encrypted backups, the restore test, the exit export, the sign-in log)', file: 'recoverytest.js' },
  { name: 'Entra groups and SCIM (roles from groups, provisioning, leavers switched off)', file: 'entratest.js' },
  { name: 'Service levels (availability measured, planned maintenance, incidents and root cause reports)', file: 'servicelevelstest.js' },
  { name: 'Drill-down (every summary figure to the transactions behind it, any date range)', file: 'drilltest.js' },
  { name: 'Information breach register (PRIS Act WA and NSW mandatory notification)', file: 'breachtest.js' },
  { name: 'User manuals and FAQs (one per module, searchable in the staff app)', file: 'manualstest.js' },
  { name: 'BPOINT payment page (card entered on the bank\'s own page, SAQ A)', file: 'bpointhostedtest.js' },
  { name: 'WA local government disposal authority (DA 2023-005), in force for a WA council', file: 'wadisposaltest.js' },
  { name: 'Victorian disposal authorities (PROV PROS 09/05, 07/01, 25/06 and 24/03, transcribed, in force only in Victoria)', file: 'vicdisposaltest.js' },
  { name: 'Resident photos (the link names its council, so photos show on a multi-council install; a preview drawn on the phone)', file: 'photolinktest.js' },
  { name: 'Pensioner concession (the card a resident sends, checked by staff; a parking concession comes with its card)', file: 'concessiontest.js' },
  { name: 'Branding reaches both apps (the staff app repaints at once and confirms with the API; the resident app follows the API)', file: 'brandsynctest.js' },
  { name: 'Live OpenText Content Manager connector (records created through the Service API, containers, retries, fallback, security, related documents)', file: 'cmlivetest.js' },
  { name: 'The property as the hub, one name and address register, the land registry address and rating reviews', file: 'hubtest.js' },
  { name: 'ArcGIS layers live, selection by drawn area, and updates both ways', file: 'gislayertest.js' },
  { name: 'Closing a period module by module, reconciliations, module trial balances, GST exceptions and FBT', file: 'closingtest.js' },
  { name: 'Push notifications to staff devices for approvals, returns and reminders', file: 'staffpushtest.js' },
  { name: 'Texts sent through the council SMS provider (MessageMedia or a generic gateway)', file: 'smstest.js' },
  { name: 'Appointments into Outlook calendars and documents to SharePoint (Microsoft 365)', file: 'm365test.js' },
  { name: 'Rates notices through a notice production supplier (Zipform print file, returns, resident copy)', file: 'noticeprodtest.js' },
  { name: 'Rates debt recovery on a schedule (stages, fees, arrangements, the daily run)', file: 'ratesrecoverytest.js' },
  { name: 'WA pensioner and senior rebates and the claim to the State (caps, pro rata, rejections, resubmission)', file: 'warebatetest.js' },
  { name: 'Rating scenarios: GRV and UV, minimums, sensitivity, projection and applying one to billing', file: 'ratescenariotest.js' },
  { name: 'WA Emergency Services Levy: categories, GRV minimum and maximum, UV charges, concessions, report and DFES remittance', file: 'esltest.js' },
  { name: 'WA pensioner deferments: an interest-free deferred balance, claimed and reconciled', file: 'wadefertest.js' },
  { name: 'Landgate valuation roll, interim rating, back-rating and UV to GRV reviews', file: 'valuationtest.js' },
  { name: 'WA instalment administration fee and instalment interest', file: 'instalmentchargetest.js' },
  { name: 'Penalty interest by charge type (exempt charges, own rates, legal fees, interest on interest)', file: 'interestbytypetest.js' },
  { name: 'Rates refunds through AP (bank verification, electronic approval, the bill and the ledger)', file: 'refundreqtest.js' },
  { name: 'One-off land charges (fee, income account, interest treatment, GL, reversal)', file: 'landchargetest.js' },
  { name: 'Rates reports as at any date, Excel and PDF, arrangements reconciliation, revenue report', file: 'ratesreportstest.js' },
  { name: 'Settlement statements by jurisdiction (WA orders and requisitions, NSW)', file: 'settlementtest.js' },
  { name: 'Small balance write-offs with approval, prepaid rates to a liability', file: 'smallbaltest.js' },
  { name: 'Debt recovery letters from templates (merge, frozen on file, run print)', file: 'recoverylettertest.js' },
  { name: 'Local government elections (owners and occupiers roll, eligibility claims, nominations)', file: 'electionstest.js' },
  { name: 'WA notice content, presorted mail-house file with 4-state barcode, print batch', file: 'wanoticetest.js' },
  { name: 'Trust module (categories, receipting, historical, partial refunds to a creditor, interest, reconciliation)', file: 'trustmoduletest.js' },
  { name: 'Loans through AP, AASB 16 lease liabilities, period report, proposed loans, interest allocation, maturity alerts', file: 'loanleasetest.js' },
  { name: 'Grants (funders invoiced or direct, lifecycle, provided, acquittal, R2R, roads, Grants Commission, register, commitments)', file: 'grantstest.js' },
  { name: 'Reserves (posted transfers, reserve to reserve, interest, budget statement), AP paying account, retentions through AP', file: 'treasurytest.js' },
  { name: 'Receivables and cashiering (threshold, fee and job lines, unallocated receipts, one-step cashier, split receipts, end of day, BPAY to debtors, debtor reports)', file: 'cashiertest.js' },
  { name: 'Bank statement files (OFX, QIF, CAMT.053, BAI2, CSV), bank rules, debtor direct debit plans and runs', file: 'bankfiletest.js' },
  { name: 'Debtor rules on future bookings (flag, hold, cancel after warning, overrides, run report)', file: 'hirerdebttest.js' },
  { name: 'AP supplier and bill controls (ABN, flags, approval, duplicates, GST, BPAY, bank file, cancelled payments, reports, import, capture)', file: 'apcontroltest.js' },
  { name: 'Procurement lifecycle (quote bands, panels, RFQs to purchase orders, COI, engagement check, multi-PO matching, recoding, reports, contract KPIs, expense claims)', file: 'procurelifetest.js' },
  { name: 'Purchasing cards (statement import, coding with receipts, supervisor then Finance with acting limits, posting, settling, reports)', file: 'pcardtest.js' },
  { name: 'Payroll pay groups, employee fields, cost centre wages, bank file, payslip email, elected members and payroll reports', file: 'payrollreportstest.js' },
  { name: 'Payroll employment history, leave types, super fund details, SuperStream file, remittances and final pay', file: 'payrollfinaltest.js' },
  { name: 'External payroll interface: the switch, pay code map, period export, log, rejections and resend, employee sync, leave balances and payslip portal', file: 'externalpayrolltest.js' },
  { name: 'Payroll back pay, costing correction journal, month-end wages accrual, costing by classification and complete records', file: 'payrolladjtest.js' },
  { name: 'Pay period close: calendar, close workspace, exceptions, totals, lock at export, timesheet corrections, parallel runs and integration outcome', file: 'payclosetest.js' },
  { name: 'Leave: council leave types, part days, evidence and the certificate rule, amending approved leave, team calendar and leave on the timesheet', file: 'leavemoretest.js' },
  { name: 'Award engine: rule sets, daily overtime, shift penalties, call-out and standby, TOIL, RDO, excess time, higher duties, allowances and banks', file: 'awardenginetest.js' },
  { name: 'Crew entry with worker confirmation, recalculating prior periods after a rule change, and the workforce dashboard', file: 'workforcetest.js' },
  { name: 'Flexi-time: schemes, bandwidth and core hours, the balance, flexi days, settlement with carry-over and forfeiture', file: 'flexitest.js' },
  { name: 'Asset register: contributed assets, depreciation methods, movements, forecast, import and plant reports', file: 'assetreporttest.js' },
  { name: 'Stock receipts from supplier bills, the stock trial balance, jobs from requests and CAR systems, and field photographs', file: 'jobstocktest.js' },
  { name: 'Infringement enforcement stages, fees, notices and the print run, the Registry lodgement file, the trial balance and the listing', file: 'infstagetest.js' },
  { name: 'Budget versions, workings and phasing, responsible officers, submission and approval, the salary model, allocations, and the long term financial plan', file: 'budgettest.js' },
  { name: 'Venue hire terms by hirer type, pricing rules, resources, closures, change rules and direct confirmation', file: 'venuehiretest.js' },
  { name: 'Venue events, pipelines, proposals and contracts, catering, event orders and run sheets, and reminder rules', file: 'venueeventtest.js' },
  { name: 'Programs with age limits and waitlists, the public venue view, and bookings brought across from the old system', file: 'venueprogtest.js' },
  { name: 'Statutory and management reporting: list of payments, BAS G3, the WA statements, function and activity, reserves, drill-down and dashboards', file: 'reporttest.js' },
  { name: 'History from the old system: the prior-year ledger, budget amendments, pay history, the legacy archive and WA valuations', file: 'historytest.js' },
  { name: 'Ranger services: licensed premises, the firebreak program, compliance cases, works on the rates and bushfire volunteers', file: 'rangertest.js' },
  { name: 'Risk register: identify, assess, treat and monitor, the heat map and the council\'s appetite', file: 'risktest.js' },
  { name: 'STP Phase 2 lodged through to the ATO: declaration, signed ebMS3 message, receipts, partial rejections and resends', file: 'stplodgetest.js' },
  { name: 'EFTPOS at the counter through Linkly: pairing, approvals, declines, recovery of a lost connection, refunds and receipts', file: 'eftpostest.js' },
  { name: 'Ticketing: types, early-bird prices, box office, seats, QR check-in, printing, wallets, refunds and credits, seasons and bundles, the resident app and another platform', file: 'ticketingtest.js' },
  { name: 'Resident-app module parity (Home / drawer / the switch catalogue)', file: 'residentmoduletest.js' },
  /* The switches themselves: that a council can turn a module off, is told by
     name what that takes with it, and finds it actually off rather than merely
     hidden. It sits beside the parity suite because the two are the same
     subject from different ends — that one asks whether every tile has a
     switch, this one asks whether the switch does anything. */
  { name: 'Module switches (staff and resident, with their dependencies)', file: 'moduleswitchtest.js' },
  /* And the third from the same corner: whether a council can CHANGE the
     resident app's menu — rename a part of it, move it, add one of their own
     published forms — without a new build of the app being installed. The
     parity suite asks whether every tile has a switch, the switch suite whether
     the switch does anything, and this one whether the wording and the
     arrangement are the council's rather than the bundle's. It also holds the
     line that a resident menu may never name a low-code LIST, which is checked
     at the designer, at the runtime and by a database constraint. */
  { name: 'The council\'s own resident menu (rename, reorder, add, and what it may not do)', file: 'residentnavtest.js' },
  /* The shape of what the API hands a client, rather than whether it is right:
     one field one name, and the raw column names that are left counted and
     named instead of worried about. */
  { name: 'API response shape (one field, one name)', file: 'apishapetest.js' },
  /* Straight after the module-parity suite, because the two guard the same app
     from opposite directions: that one checks the resident app shows what the
     council switched on, this one checks it can ASK for nothing but a resident's
     own information. It reads the prebuilt PWA under apps/mobile/dist as well as
     the source, because those two have disagreed in this project before and it is
     the bundle the council actually serves. It exists because the resident app
     shipped a staff login, a staff bearer token in browser storage that survived
     resident sign-out, and an in-app metadata designer. */
  { name: 'Resident boundary (no staff door in the resident app, source or bundle)', file: 'residentboundarytest.js' },
  // Straight after it, because it guards the same app from the other end. That
  // suite checks what the resident app CONTAINS; this one checks what it would
  // be CALLED, and by whom, once each council gets their own app in the App
  // Store and Google Play. It validates every council manifest against the rules
  // the stores actually enforce, proves the validator by feeding it each mistake
  // on purpose, checks the generated icons pixel by pixel, and — the reason it
  // is in the gate rather than beside it — pins the default build's identity, so
  // that a value added for a native feature cannot silently change the exported
  // PWA that every council runs today.
  { name: 'Per-council native apps (manifests, identity, icons)', file: 'nativeapptest.js' },
  // And immediately after it, the one thing the per-council native build is FOR.
  // NATIVE-APP.md says the single capability a store build genuinely buys is iOS
  // push that works without a ritual, so push is the whole case for the decision
  // and the part that has to be right. There is no Apple or Google sandbox
  // reachable from a council's machine, so this suite IS Apple and Google: a real
  // HTTP/2 server that verifies the ES256 provider token, and a real OAuth2 token
  // exchange that verifies the RS256 service-account assertion. It also pins the
  // rule that matters most — what a lock screen, and therefore Apple and Google,
  // may be told about a notice addressed to one resident.
  { name: 'Native push (APNs, FCM, de-duplication, lock-screen privacy)', file: 'nativepushtest.js' },
  { name: 'AI intake — language-model NLU + fallback', file: 'nlutest.js' },
  { name: 'AI intake — pothole classification + address matching', file: 'potholetest.js' },
  { name: 'Low-Code Platform (screens)', file: 'lowcodetest.js' },
  { name: 'Community & Stakeholder CRM', file: 'communitytest.js' },
  { name: 'Customer Appointments', file: 'appointmenttest.js' },
  { name: 'People & Payroll (Org & Approvals)', file: 'orgtest.js' },
  /* Straight after the org chart, because it is the same structure asked four
     harder questions. ESTABLISHMENT: the product counted chairs rather than
     FTE, had no funded flag at all so a seat held open against a saving was
     indistinguishable from a vacancy to recruit to, recursed one level so a
     directorate's figures did not reconcile with the total beside them, and
     — the quiet one — wrote no FTE on save, so an imported 0.5 became 1.0 the
     first time anybody tidied a title. MULTIPLE STRUCTURES: one tree, where a
     council runs an operational one, a cost-centre one and a WHS one over the
     same people. LEAVE: no data model of any kind, so the employee-benefits
     provision in the financial statements could not be produced and STP's
     paid-leave figure reported zero and reconciled perfectly. And the LEAVE
     ANALYSIS rolled up the organisation structure, totalled over the roots
     rather than every row, which is how a hierarchy report triples a
     council's liability and gets believed. */
  { name: 'Establishment, organisation structures and leave', file: 'establishmenttest.js' },
  { name: 'Recruitment & Onboarding', file: 'recruitmenttest.js' },
  { name: 'HR Forms online', file: 'hrformstest.js' },
  { name: 'Performance reviews', file: 'performancetest.js' },
  { name: 'Salary reviews', file: 'salarytest.js' },
  { name: 'WHS incidents & register', file: 'whstest.js' },
  { name: 'Time & Attendance', file: 'timetest.js' },
  // Immediately before payroll, because it is what payroll reads: the statutory
  // public-holiday rules for all eight states and territories, the register they
  // are computed into, and the end-to-end proof that a shift on a COMPUTED
  // holiday is paid at cl. 22's two and a half times — while a bank holiday, a
  // part-day holiday and a suppressed day are not.
  { name: 'Public holidays (statutory rules, all eight jurisdictions)', file: 'holidaytest.js' },
  { name: 'Payroll (Award interpretation)', file: 'payrolltest.js' },
  /* Straight after it, because payrolltest holds the CALCULATION and this holds
     everything after the arithmetic — all of which was missing. Salaried staff
     could not be paid AT ALL (the run selected from timesheets and there was no
     salary column in the schema, so every director and most of the office was
     unpayable); no pay run ever reached the general ledger, though employee
     costs are the largest line in a council's operating statement; there was no
     bank file and no bank fields to build one from; PAYG was the only deduction,
     so no salary sacrifice — which has to come off BEFORE tax or the person is
     overwithheld every pay and finds out at the end of the year; and `paid` was
     a status nothing ever set, so every run was approved for ever. */
  { name: 'A pay run that pays people (salary, ledger, bank file, paid)', file: 'payruntest.js' },
  { name: 'Single Touch Payroll (STP Phase 2)', file: 'stptest.js' },
  { name: 'Rostering / scheduling', file: 'rostertest.js' },
  { name: 'My Workspace (employee self-service)', file: 'selfservicetest.js' },
  { name: 'Offline-safe writes (idempotency)', file: 'offlinetest.js' },
  { name: 'Driving Range (Hudson Park)', file: 'rangetest.js' },
  { name: 'Councillor Requests (resident app + catalogue separation)', file: 'councillortest.js' },
  // Immediately after Councillor Requests, because it is the other half of the
  // same relationship: a councillor request is a matter raised on a resident's
  // behalf, and a council resolution is what sometimes becomes of it. This suite
  // covers the governance module — report drafting and section-level
  // contribution, the review and authorisation chain read from the org chart,
  // the statutory business-paper cut-off and its signed exception, agenda
  // compilation, the live meeting, minutes, and the public decision register.
  //
  // Two of its assertions are the reason it is in the gate rather than beside
  // it: a report cannot reach an agenda after the cut-off without a logged
  // exception signed by somebody whose POSITION carries the delegation, and a
  // confidential item never reaches the public agenda, the public minutes or the
  // public decision register — asserted unauthenticated, against the real
  // endpoints, the way securitytest attacks the resident boundary.
  { name: 'Council Meeting Management (reports, agendas, minutes, decisions)', file: 'governancetest.js' },
  // Straight after it, on the same pattern as propertytest.js beside selftest.js
  // and financeroutestest.js beside financetest.js: the sixteen governance
  // routes the route-coverage ratchet listed as named by nothing at all, five of
  // them writes. Withdrawing an agenda item wrote the withdrawal reason over the
  // item's own summary — the description printed on the business paper that had
  // already gone out; ANY officer holding governance.view could resolve a review
  // comment on a report they cannot read a word of, which is silencing a
  // reviewer's objection on the record; and an action could be linked to a
  // record that does not exist.
  //
  // It also answers the question the staff screens cannot: what a serving
  // councillor reads on their own phone. The meeting pack went silent about
  // minutes that were not published yet, never said whether published minutes
  // had been CONFIRMED (the difference between a draft and the record), and
  // carried none of the attendance, the declarations of interest or the actions
  // arising — all three already in the database and already on the staff side.
  // Both tiers are asserted here, including that a declaration against a CLOSED
  // item and an action arising from a CONFIDENTIAL resolution stay out of the
  // public-tier pack, because either one would name the item.
  { name: 'Governance routes + the councillor meeting pack', file: 'govroutestest.js' },
  // Process mapping sits next to governance because the two share a shape: a
  // document with a state, an approval, and a publish that other people then
  // read. Its sharpest assertions are the two that decide whether the module is
  // honest rather than decorative. First, the publish gate distinguishes a map
  // that would leave a reader STUCK (refused) from a map that reveals something
  // wrong with the PROCESS (published, and reported) — collapse those two and
  // councils learn to draw the tidy version instead of the true one. Second, a
  // step's record resolves to a real class in a loaded disposal authority and
  // carries that authority's own retention, which is the whole reason this
  // exists and the join most likely to be broken by a later change to either
  // side of it.
  { name: 'Process mapping (register, publish gate, records, delegations, runs, AI drafting)', file: 'processtest.js' },
  // Straight after it, because it answers the same kind of question about a
  // different thing a council owns: not "what do we do" but "what do we SAY".
  // Three of its assertions are regressions in the strict sense — lodging a
  // request now acknowledges it, lodging a waste booking sends one email rather
  // than two, and confirming an appointment sends one rather than two — and in
  // each of the duplicate cases the extra email was the one that never asked
  // whether the resident wanted it. The fourth claim is the one that matters
  // most over time: every event a staff member can write wording for is an event
  // the code actually passes, checked against the COMPILED server, so the
  // catalogue can never grow an entry that quietly reaches nobody.
  { name: 'Message templates (catalogue coverage, preview = send, consent, fallback)', file: 'messagingtest.js' },
  { name: 'Production hardening (scale, concurrency, background work)', file: 'hardeningtest.js' },
  // Immediately after hardening, and for the same reason: it proves a property of
  // the whole system rather than a feature of one module. A resident must only
  // ever reach their own information, and this suite is the one that attacks the
  // portal from a second resident's account to show that they cannot.
  { name: 'Resident security & privacy (isolation, tickets, uploads, limits)', file: 'securitytest.js' },
  // The offensive suite. securitytest attacks the RESIDENT boundary from a second
  // resident's account; this one attacks the system as an outsider and as a
  // lower-privileged member of staff — SQL injection in the dynamic-SQL layers,
  // council crossover, ticket forgery, stored XSS, and administrative routes
  // reachable at the wrong permission tier. It was written, passed, and then sat
  // outside the gate, which is the same as not having it.
  { name: 'Penetration tests (injection, crossover, forgery, privilege)', file: 'pentest.js' },
  // The third offensive suite, and the one aimed at the newest surface.
  // securitytest attacks the resident boundary; pentest attacks the system as an
  // outsider and as a lower-privileged officer. This one attacks what landed
  // last: the cutover loaders — where `migration.run` turned out to be a skeleton
  // key to System Administrator, because one of the seventeen loaders writes
  // sign-in ACCOUNTS rather than a register — the council brand and tenant key,
  // the public-holiday sync (an unguarded SSRF whose reply was imported into the
  // register a pay run reads), and the governance module's confidential split.
  { name: 'Offensive tests (cutover privilege, SSRF, brand, confidentiality)', file: 'offsectest.js' },
  { name: 'Notifications (consent, audience, delivery)', file: 'notificationtest.js' },
  // Immediately after notifications, because it is the same machinery seen from
  // the other side: it stands up a production environment and a test environment
  // side by side, drives the real notification path in both, and proves that the
  // test one reached nobody — the failure being "somebody exercises a reminder
  // run in test and four thousand residents get it".
  { name: 'Environments (production vs test, outbound block, refresh safety)', file: 'environmenttest.js' },
  // Last before the release check, deliberately: it is the one suite that follows
  // work all the way round — resident → staff → resident — across all six
  // modules, so a failure here means the system is broken as a SERVICE even when
  // every module passes on its own.
  { name: 'End-to-end journeys (resident → staff → resident, all six modules)', file: 'journeytest.js' },
  // Immediately before the release check, because it covers the same surface from
  // the other side. The release check proves the package is COMPLETE and that
  // every .ps1 in it parses; this one runs the LOGIC inside those scripts. A
  // parse only says the file is PowerShell, and the sixteen scripts are how every
  // council installs, starts, backs up, restores and rolls back the product, none
  // of which had ever been run. It settles the test-dump-over-production guard,
  // the backup rotation, the apostrophe in the install path, and the settings
  // files the scripts write and then load back again. On a machine with no
  // PowerShell it skips loudly rather than silently, because a check that skips
  // quietly reads as a tick.
  { name: 'Windows install scripts (backup guard, rotation, paths, settings files)', file: 'pslogictest.js' },
  // The 9 November delivery: email under two council codes, TechnologyOne under
  // Integrations, the staff testing notes, and styling packages S1 and S2.
  { name: '9 November (email, integrations, testing notes, styling S1/S2)', file: 'ninenovtest.js' },
  { name: '11 November (Changes for Claude v1: templates, exports, Reporting, menus, test sign-in, resident app)', file: 'elevennovtest.js' },
  { name: '12 November (Ask iConcierge staff assistant, Rate Notice Template, deploy to test)', file: 'twelvenovtest.js' },
  { name: '13 November (Changes v3 menu and header; Lockhart demo: interest holds, splits, linked assessments, interfund, eWAY, road assets)', file: 'thirteennovtest.js' },
  { name: 'Market Leadership 13b (outside connections, programs in the resident app, AASB 1058, payables by fund, IPART, coverage record)', file: 'mlr13btest.js' },
  { name: 'Market Leadership 13c (integrated planning and reporting, field inspections offline, Genesys and Teams, Power BI)', file: 'mlr13ctest.js' },
  { name: 'Market Leadership 13d (state packs: rating, levy, valuation, fines, animals, records and statements, each awaiting a practitioner check)', file: 'mlr13dtest.js' },
  { name: 'Market Leadership 13e (AI governance, one hour recovery point, load test harness, any council logo, form field alignment)', file: 'mlr13etest.js' },
  { name: '14a (council services for Lockhart and Norfolk Island, possible duplicate customers, menu folders, venue and staff fixes from the 13 November testing)', file: 'mlr14atest.js' },
  { name: '15a (Utilities, Registry & Enterprises: only what no other module does, named by what each service is, nothing on the menu named for a council)', file: 'mlr15atest.js' },
  { name: '16a (the staff menu opens one heading at a time; residents apply from Animals, My pool, My premises and Fire safety, approved in each module)', file: 'mlr16atest.js' },
  { name: '17a (the land titles register: titles, proprietors and shares, dealings registered in the order lodged, caveats, searches, and My land titles in the resident app)', file: 'mlr17atest.js' },
  { name: '18a (the vehicle registry: vehicles, plates, inspections, registrations, transfers, cancellations, and My vehicles in the resident app)', file: 'mlr18atest.js' },
  { name: '18b (driver licences and photo identity cards: tests, classes, renewals, demerit points, suspensions, cards, and My licence in the resident app)', file: 'mlr18btest.js' },
  { name: '19a (business names and liquor licences: one live name per key, holders, decisions, renewals, nominees, conditions, inspections and breaches, and My business in the resident app)', file: 'mlr19atest.js' },
  { name: '19b (workers compensation: industry rates, policy years, deposit premiums, wage declarations and adjustments, claims and payments, and Workers compensation in the resident app)', file: 'mlr19btest.js' },
  { name: '20a (council enterprise sales: the bonded liquor store and the timber plant selling from Stores and Inventory, trade accounts, statements, orders, and Timber and trade accounts in the resident app)', file: 'mlr20atest.js' },
  { name: '20b (council enterprise services: lighterage by the freight tonne, airport landings and parking, radio advertising with script approval, and Cargo, landings and radio in the resident app)', file: 'mlr20btest.js' },
  { name: '21a (activities on public land and roads as switched-off approval types, reviews of determination, bond refund claims, and both in the resident app)', file: 'mlr21atest.js' },
  { name: '21b (certificates and map extracts ordered, paid and downloaded in the resident app, information access applications with working-day due dates, street numbering requests)', file: 'mlr21btest.js' },
  { name: '21c (speaking at meetings, claims against the council, volunteering, plaque nominations, impounded goods and vehicle surrenders, each in its own module and in the resident app)', file: 'mlr21ctest.js' },
  { name: '21d (animal changes of owner, address and microchip and annual permit renewal in the app, assisted bin services, mobility parking bays, the preschool waitlist on programs)', file: 'mlr21dtest.js' },
  { name: '22 (multilingual staff and resident apps: languages, the catalogue boundary, live translation, corrections, each person\'s choice)', file: 'mlr22test.js' },
  { name: '23 (works scheduling: crews, visits, the board and its clash warning, the day map, My Jobs moved through the day by the officer or their crew)', file: 'mlr23test.js' },
  { name: '24 (the rest of a council\'s forms: personal information requests, more time for a fire safety statement, final inspections and certificates of compliance, rating category, voluntary rebates, bins for a property, nature strip mowing help, six approval types)', file: 'mlr24test.js' },
  { name: '25 (utility services explained when none are ready, one Forms heading, Ask iConcierge lodging a permit of the named type for the named customer, a Field Work heading)', file: 'mlr25test.js' },
  { name: '26 (staff testing 16 November: maps, venues, 360 view, property save bar, waste bookings and the noticeboard, service requests, Home dashboards)', file: 'mlr26test.js' },
  { name: '27 (a report read from a photo: type, description, urgency and address; the appointments calendar)', file: 'mlr27test.js' },
  { name: '28 (why the AI did not read a photo, Test the AI, a model for photos, the findings under the button)', file: 'mlr28test.js' },
  { name: '29 (utilities, registry and enterprises rechecked against the council forms, one-off applications, how to apply)', file: 'mlr29test.js' },
  { name: '30 (Pay my rates on a paid-up property shows that property)', file: 'mlr30test.js' },
  { name: '31 (street, level and unit types the council defines; address matching reads them)', file: 'mlr31test.js' },
  { name: '32 (CRM compliance pack parts 1 and 2: workflow branching, enforced moves, reopening, parallel stages, versions, dependencies, assignment, rejection, routing)', file: 'mlr32test.js' },
  { name: '33 (CRM compliance pack parts 3 to 5: linked and parent requests, article approval, mentions, automated messages, breach reasons, social channels, Word export, configuration promotion, map picker)', file: 'mlr33test.js' },
  { name: '34 (CRM compliance pack parts 6 and 7: field service connector, SFTP push, SIEM forwarding, unsaved changes prompt, malware scanning, classification band and marking, export approval)', file: 'mlr34test.js' },
  { name: '35 (Changes v5: title types incl. Norfolk Island, export street type, org levels, every level with counts, drag and drop, restructures with history, team from a structure unit)', file: 'mlr35test.js' },
  { name: '36 (Changes v6: collection zones, the property kerbside panel, clean-up dates, bulk update of property data, one parking area list)', file: 'mlr36test.js' },
  { name: '37 (Changes v7: zoning, attributes and ownership per parcel, Norfolk titles, strata on strata, fuller setup templates, photo reading)', file: 'mlr37test.js' },
  { name: '38 (Changes v8: land parcels and owners, property from parcels, Owners Name, exports with every field, one create and form position, Search names, predefined filters, Guided forms)', file: 'mlr38test.js' },
  { name: '39 (Changes v9: Claude models, integrations numbered, Bing Mail, EftSure, Credit Sense, language flags, fuller setup templates, backups, appointment agenda and invite, request structure and formatted guidance, venue hours and booking form, availability, calendar month and agenda, Google Maps)', file: 'mlr39test.js' },
  { name: '39 through the API (Claude models, request structure, backups, Bing Mail, EftSure and Credit Sense against stand-ins)', file: 'mlr39apitest.js' },
  { name: '40 (Changes v10: Google Maps and OpenStreetMap referrer and policy, Clickatell SMS, backups on a server configured by TENANT_REGISTRY)', file: 'mlr40test.js' },
  { name: '41 (IT Service Management: incidents, requests, problems, changes, releases, CMDB, catalogue, SCCM and Intune installation; Export Requests from My Workspace)', file: 'mlr41test.js' },
  { name: '42 (Community grants: programs, rounds, applications in the app, assessment panels, conflicts, moderation, decisions, agreements, AP payments, acquittals and AR refunds)', file: 'mlr42test.js' },
  { name: '43 (Bookings: pool vehicle drivers and keys, sportsground seasonal allocation, internal rooms with Outlook and panels, library member pricing and loans)', file: 'mlr43test.js' },
  { name: '44 (Surveys: builder, distribution, triggers and reporting with sentiment; sub-brands with scoped administrators and branded newsletters)', file: 'mlr44test.js' },
  { name: '45 (Signatures on letters and forms, form analytics and stages, mail-out approval, newsletters and deliverability, more than one identity provider)', file: 'mlr45test.js' },
  { name: '46 (Service requests and approvals on a structure, fortnightly timesheets with payroll verification, paper and scanned timesheets, purchase order documents and email, invoice capture queue, number formats, workbooks and capital job costs)', file: 'mlr46test.js' },
  { name: '47 (Customer app testing 26 November: address from the register, delete a draft, missed bin through the concierge, Select all, consistent venue fees, typed dates, waste items, paying one invoice, linked duplicate reports told together)', file: 'mlr47test.js' },
  { name: '48 (The Org Structure everywhere: Service Request types, requests, dashboards, filters, breakdowns, visibility, teams and escalation from People and Payroll; requisitions and purchase orders approved up the Org Structure)', file: 'mlr48test.js' },
  { name: '49 (A faster release check: test databases built once and copied, suites side by side where they share nothing, the same pass rule)', file: 'mlr49test.js' },
  { name: '50 (Changes v13: the Responsible Officer box, the Organisational Unit, delegations that cover the requisition, Set Up Your Council grouped with export, import, accept or rewind and every column, the four-part account number, and budgets by the Org Structure)', file: 'mlr50test.js' },
  { name: '51 (Changes v14: budgets by the ledger\'s periods and the parts of the account number, quarterly reviews up the Org Structure, the Quarterly Budget Review Statement, the left menu, the implementation guide, the default map, grids, System Health and backups)', file: 'mlr51test.js' },
  { name: '52 (Changes v15: Budgeting, GL Setup and Financial Statements folders, budgets consistent with Budget Preparation, the 1 July to 30 June financial year, payroll costing by the four-part account number, aligned buttons, searchable drop-downs, council names for the account number parts, and tracking categories)', file: 'mlr52test.js' },
  { name: '53 (Changes v16: the photo\'s location and where I am now, View Edit and Delete on the registers, any structure for a workflow, the staff mobile view, spacing on Set up your council, the chosen map on every map, and Translate everything now)', file: 'mlr53test.js' },
  { name: '54 (Changes v17: the wording list, award packs and manuals in every release and the API container, waste in the staff mobile view, and the order of its tiles, the council\'s and each officer\'s)', file: 'mlr54test.js' },
  { name: '55 (styling fixes: requisition lines, the Venues & Fields dashboard, the one checkbox, the one form row and the people picker, one read-only style, one height and font, the full-height content area)', file: 'mlr55test.js' },
  { name: '56 (the Development and Remediation Plan: TLS that fails closed, a CORS allow-list, the session in an HttpOnly cookie, small anonymous bodies, isolation between councils, every write gated, deactivation, a secret scan, supplier credits by fund, duplicate bills, one rounding rule, payment runs once, a clean council for Lockhart)', file: 'mlr56test.js' },
  { name: '58 (Changes for Claude version 18: the backups folder from the deploy, Administration Restore, French, Japanese, German and Portuguese with shipped translations, receipt types and counter receipts with several lines and tenders, the close-off report, banking reconciliation and receipt enquiry, one Org Structure screen with level names for each structure)', file: 'mlr58test.js' },
  { name: '59 (Changes for Claude version 19: Receipting Codes in the base data and changed in bulk, the payer always a customer record, credit cards live through the gateway, EFTPOS through the PIN pad, debtor receipts against the chosen invoices with the reference and description, each cashier\'s reconciliation and every payment taken, labels left aligned, requisition documents attached and linked and shown at approval, requisitions and orders edited, rejected requisitions back with the requisitioner, the menu 350px with folders closed and Cost Allocation, Service Request Statistics, Streets and Suburbs moved)', file: 'mlr59test.js' },
  { name: '60 (Changes for Claude version 20: System Health, Backups and Restore in one System Health and Maintenance folder, the backup folder found from the server\'s own mounts so the Backups and Restore warnings clear, Council Details merged into Council Identity without a second State, Council Identity in Guided steps or List)', file: 'mlr60test.js' },
  { name: '61 (Changes for Claude version 21 and the design brief: the whole migration package as one zip, the test copy release script that can never release to live, cards, buttons, chips, grid hover and selection, High density, phone targets, fixed status colours, and the Overview on Home)', file: 'mlr61test.js' },
  { name: '62 (the test deploy fix: no deploy script variable may reuse a parameter\'s name in another case, which had made the bundle come from the server\'s folder name instead of this PC\'s repository)', file: 'mlr62test.js' },
  { name: '63 (a test copy with no backup script of its own: release.sh backs it up through the copy\'s own containers, checks the migration script first, and live keeps its own script)', file: 'mlr63test.js' },
  { name: '64 (the test copy\'s readiness check asks the API the way it listens, over http and https, says why when it is not ready, and the test copy keeps its own backups folder)', file: 'mlr64test.js' },
  { name: '65 (a test copy whose ready address the server cannot reach is checked inside its own container; live keeps its address check)', file: 'mlr65test.js' },
  { name: '66 (Refresh Test from Live: Test reads Live\'s backups read-only, refuses production, re-stamps and masks the copy as Refresh-Test.bat does, and leaves Live unchanged)', file: 'mlr66test.js' },
  { name: 'Council theme (one versioned theme for both apps, held changes, rollback, styling guard)', file: 'themetest.js' },
  { name: 'Both built apps start in a browser (no blank screen), sign in, and open the theme editor', file: 'appsmoketest.js' },
  { name: 'Every outside system is set up under Administration, Integrations', file: 'integrationsplacetest.js' },
  { name: 'A property street and suburb (search as written, add a new street from the form)', file: 'propertyaddresstest.js' },
  { name: 'Release check (fresh install + boot)', file: 'releasecheck.js' },
];

/* ===========================================================================
 * HOW THE SUITES ARE RUN (build 49: faster, to the same standard)
 *
 * 1. TEMPLATES. The migrations and seeds are applied once, for real, into two
 *    template databases. A suite's own `node run.js migrate` and `seed` then copy
 *    them (see templateShortcut in run.js) instead of rebuilding the same
 *    database for the 250th time. The templates are rebuilt every ten minutes so
 *    the sample data's dates stay current. LGERP_TEST_TEMPLATES=0 turns this off.
 *
 * 2. SIDE BY SIDE. Up to LGERP_TEST_JOBS suites (default: one more than the
 *    number of CPUs, between 2 and 4) run at once. Two suites never overlap if they share anything
 *    they could trip over: a port, a database name, or the repository itself
 *    (a suite that builds, generates or writes files runs alone, as does the
 *    fresh-install release check). LGERP_TEST_JOBS=1 is the old one-at-a-time.
 *
 * Each suite's output is held and printed whole, in the order of the list,
 * so the log reads exactly as it did. The pass rule is unchanged: every suite
 * must exit 0.
 * ======================================================================== */
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const JOBS = Math.max(1, Number(process.env.LGERP_TEST_JOBS || Math.min(4, Math.max(2, os.cpus().length + 1))));
const TEMPLATES = process.env.LGERP_TEST_TEMPLATES !== '0';
const ALONE = new Set(['releasecheck.js', 'appsmoketest.js', 'upgradetest.js', 'loadtest150k.js']);
const NO_TEMPLATE = new Set(['releasecheck.js', 'upgradetest.js']);

/** What a suite could collide with if another ran beside it. */
function footprint(file) {
  let src = '';
  try { src = fs.readFileSync(path.join(__dirname, file), 'utf8'); } catch { return { alone: true, res: [], seedSafe: false }; }
  const res = new Set();
  for (const line of src.split('\n')) {
    if (!/port|listen|127\.0\.0\.1|localhost/i.test(line)) continue;
    for (const m of line.matchAll(/\b(\d{4,5})\b/g)) { const n = Number(m[1]); if (n >= 1024 && n <= 65535 && n !== 5432) res.add(`port:${n}`); }
  }
  for (const m of src.matchAll(/['"`](lgerp_[a-z0-9_]+)['"`]/g)) res.add(`db:${m[1]}`);
  for (const m of src.matchAll(/['"`](\/tmp\/[A-Za-z0-9_.-]+)/g)) res.add(`file:${m[1]}`);
  const alone = ALONE.has(file)
    || /(spawnSync|execSync|spawn)\(\s*['"`](npm|npx)/.test(src)
    || /gen-i18n|gen-reflow|gen-theme-tokens\.js['"`]?\s*\)|expo export|vite build|nest build/.test(src)
    || /writeFileSync\(\s*path\.join\(\s*ROOT/.test(src)
    || res.size === 0 && /run\.js/.test(src);
  /* The seed can be copied too only when nothing happens between the suite's
     migrate and its seed: the two calls are adjacent, with only comments between. */
  let seedSafe = /run\.js migrate/.test(src);
  const re = /execSync\(\s*['"`]node run\.js migrate['"`][^;]*;/g;
  let m;
  while ((m = re.exec(src))) {
    const after = src.slice(m.index + m[0].length);
    const between = after.split(/execSync\(\s*['"`]node run\.js seed/)[0];
    if (between === after || between.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').trim() !== '') { seedSafe = false; break; }
  }
  return { alone, res: [...res], seedSafe };
}

/* ---- the templates ------------------------------------------------------ */
let tplState = null, tplDir = null; const tplNames = []; let tplGen = 0; let tplBusy = false;
const baseUrl = (() => { try { return new URL(process.env.DATABASE_URL || ''); } catch { return null; } })();
const isLocal = baseUrl && ['localhost', '127.0.0.1', '::1', ''].includes(baseUrl.hostname);
function psql(sql) {
  const u = new URL(baseUrl.toString()); u.pathname = '/postgres';
  return spawnSync('node', ['-e', `const {Client}=require('pg');(async()=>{const c=new Client({connectionString:${JSON.stringify(u.toString())}});await c.connect();try{await c.query(${JSON.stringify(sql)});}finally{await c.end();}})().catch(e=>{console.error(e.message);process.exit(1)})`], { cwd: __dirname, encoding: 'utf8' });
}
function runJs(db, cmd) {
  const u = new URL(baseUrl.toString()); u.pathname = '/' + db;
  const env = { ...process.env, DATABASE_URL: u.toString() }; delete env.LGERP_TEMPLATE_STATE;
  return spawnSync('node', ['run.js', cmd], { cwd: __dirname, env, encoding: 'utf8' });
}
function buildTemplates() {
  if (!TEMPLATES || !isLocal) return false;
  if (!tplDir) {
    tplDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-tpl-'));
    const stale = spawnSync('node', ['-e', `const {Client}=require('pg');(async()=>{const u=new URL(${JSON.stringify(baseUrl.toString())});u.pathname='/postgres';const c=new Client({connectionString:u.toString()});await c.connect();const r=await c.query("SELECT datname FROM pg_database WHERE datname LIKE 'lgerp\\\\_tpl\\\\_%'");for(const x of r.rows){await c.query('DROP DATABASE IF EXISTS "'+x.datname+'" WITH (FORCE)').catch(()=>{});}await c.end();})()`], { cwd: __dirname, encoding: 'utf8' });
    void stale;
  }
  tplGen += 1;
  const m = `lgerp_tpl_m_${process.pid}_${tplGen}`, sd = `lgerp_tpl_s_${process.pid}_${tplGen}`;
  if (psql(`CREATE DATABASE "${m}"`).status !== 0) return false;
  tplNames.push(m);
  const mg = runJs(m, 'migrate');
  if (mg.status !== 0) { console.log(`\n(The template database could not be migrated, so every suite builds its own. ${String(mg.stderr || mg.stdout).slice(-400)})`); return false; }
  if (psql(`CREATE DATABASE "${sd}" TEMPLATE "${m}"`).status !== 0) return false;
  tplNames.push(sd);
  const sg = runJs(sd, 'seed');
  if (sg.status !== 0) { console.log(`\n(The template database could not be seeded, so every suite builds its own. ${String(sg.stderr || sg.stdout).slice(-400)})`); return false; }
  const key = `${String(process.env.LGERP_ENVIRONMENT || '').trim().toLowerCase()}|${process.env.LGERP_SEED_PROFILE || ''}`;
  tplState = { key, migrated: m, seeded: sd, at: new Date().toISOString() };
  const file = path.join(tplDir, 'state.json');
  fs.writeFileSync(file + '.tmp', JSON.stringify(tplState)); fs.renameSync(file + '.tmp', file);
  return true;
}
function dropTemplates() {
  for (const n of tplNames) psql(`DROP DATABASE IF EXISTS "${n}" WITH (FORCE)`);
  if (tplDir) { try { fs.rmSync(tplDir, { recursive: true, force: true }); } catch {} }
}

/* ---- the run ------------------------------------------------------------ */
/* LGERP_TEST_ONLY=a.js,b.js runs just those, through the same runner. */
const ONLY = (process.env.LGERP_TEST_ONLY || '').split(',').map((x) => x.trim()).filter(Boolean);
const started = Date.now();
const haveTemplates = buildTemplates();
console.log(`\nRunning ${ONLY.length ? ONLY.length : SUITES.length} suites, up to ${JOBS} at a time${haveTemplates ? ', copying prepared test databases' : ''}.`);
let refreshAt = Date.now() + 10 * 60_000;

const plan = SUITES.filter((s) => !ONLY.length || ONLY.includes(s.file)).map((s, i) => ({ ...s, i, ...footprint(s.file), out: '', done: false, ok: false, ms: 0 }));
const held = new Set(); let running = 0; let aloneRunning = false; let next = 0; let printed = 0;
let anyFail = false;
const summary = [];

function printReady() {
  while (printed < plan.length && plan[printed].done) {
    const s = plan[printed];
    process.stdout.write(`\n================  ${s.name} module  ================\n`);
    process.stdout.write(s.out);
    printed += 1;
  }
}
function canStart(s) {
  if (s.alone) return running === 0;
  if (aloneRunning) return false;
  return s.res.every((r) => !held.has(r));
}
function start(s) {
  running += 1; if (s.alone) aloneRunning = true; s.res.forEach((r) => held.add(r));
  s.startedAt = Date.now(); s.started = true;
  const env = { ...process.env };
  if (haveTemplates && tplState && !NO_TEMPLATE.has(s.file)) {
    env.LGERP_TEMPLATE_STATE = path.join(tplDir, 'state.json');
    env.LGERP_TEMPLATE_SEED = s.seedSafe ? '1' : '0';
  }
  const child = spawn('node', [path.join(__dirname, s.file)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { s.out += d; });
  child.stderr.on('data', (d) => { s.out += d; });
  child.on('close', (code) => {
    s.ms = Date.now() - s.startedAt; s.ok = code === 0; s.done = true;
    running -= 1; if (s.alone) aloneRunning = false; s.res.forEach((r) => held.delete(r));
    if (!s.ok) anyFail = true;
    printReady(); pump();
  });
}
function pump() {
  if (haveTemplates && Date.now() > refreshAt && !tplBusy) {
    // Fresh sample data every ten minutes; the old templates stay until the end,
    // because a suite may be copying one of them right now.
    tplBusy = true; buildTemplates(); refreshAt = Date.now() + 10 * 60_000; tplBusy = false;
  }
  /* Start suites in list order, skipping past one that has to wait for a
     resource, so a single port clash does not hold up the whole queue. */
  for (let k = next; k < plan.length && running < JOBS; k++) {
    const s = plan[k];
    if (s.started) continue;
    if (s.alone && running > 0) break;          // wait for the floor to clear
    if (canStart(s)) start(s);
    if (aloneRunning) break;
  }
  while (next < plan.length && plan[next].started) next += 1;
  if (printed === plan.length && running === 0) finish();
}
function finish() {
  dropTemplates();
  console.log('\n============================================================');
  for (const s of plan) console.log(`  ${s.ok ? '✅' : '❌'}  ${s.name}`);
  const mins = ((Date.now() - started) / 60000).toFixed(1);
  console.log(anyFail ? '  ❗  Some suites did not pass — see above.' : '  ✅  All suites passed.');
  console.log(`  ${plan.length} suites in ${mins} minutes (up to ${JOBS} at a time${haveTemplates ? ', prepared databases copied' : ''}).`);
  const slow = [...plan].sort((a, b) => b.ms - a.ms).slice(0, 10);
  console.log('  Slowest: ' + slow.map((s) => `${s.file} ${(s.ms / 1000).toFixed(0)}s`).join(', '));
  console.log('============================================================');
  process.exit(anyFail ? 1 : 0);
}
process.on('SIGINT', () => { dropTemplates(); process.exit(130); });
pump();
