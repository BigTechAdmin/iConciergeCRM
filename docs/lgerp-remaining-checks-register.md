# LGERP, the register of what is still to be checked

Build `calmer-board-2026-09-30d` and the one after it. Written 30 September 2026.

This is a verification register, not a backlog. It lists what has **not been checked**, in an order you can work down and tick off. It deliberately does not list what has not been **built**: that is `MODULE-COVERAGE.md` in the zip, which is current and honest, and it names infringements and PINs, companion animals beyond the dangerous-dog register, the s124 orders and notices register, food and health inspections, pool barriers and fire safety statements, sundry-debtor dunning, the contributions works schedule, and tenders.

Each item says what it is, why it matters, what closing it actually takes, and whether it can be closed from here or needs something this environment does not have.

**Closed items are recorded at the bottom rather than in the list**, so the list stays a list of open work.

---

## A. Closeable from here, offline, with no new equipment

These need nothing but time. They are ordered by consequence.

- [ ] **A1. The untested writes.** The route ratchet says **157** routes are named by no test, **79** of them writes. Named is weaker than tested, so both numbers are a floor. Five clusters are closed: rates on 30 September, which found a live defect, planning on 3 October, properties on 5 October, which found seven defects, finance on 5 October, which took twenty-five routes and eleven writes off the list and found six — one of them a term deposit that never reached the general ledger at all — and **governance on 5 October**, which took sixteen routes and five writes and found four, plus five things a serving councillor is entitled to read and could not. Next clusters by remaining writes: the **Driving Range (14 writes of 17 routes)**, community (7), process (6), procurement, documents, contributions and assets (4 each). By consequence I would take **the Driving Range** next, purely on that first number: it is now the largest single block of unwatched writes left in the product, and it takes money at a counter. Closing one cluster is a day's work each and each one lowers the ratchet.

- [x] **A6. The gate's own blind spots.** Done 1 October 2026, and it now exists as a tool rather than as an afternoon: `db/gatepass.cjs` breaks sixteen guarantees one at a time and reports which suites notice. Twelve were caught, four were not and are now closed with assertions written from the failing mutations: a resident editing a live request rather than only their own draft, an expired staff session, a deactivated officer's session, and a staff API path in the shipped resident page rather than its bundle. See `claude/lgerp-the-gate-pass.md`. **The follow-on, which is open:** sixteen mutations is a sample chosen by one person. The catalogue is there so it can grow, and the honest move when anybody is uneasy about a guarantee is to add it and watch what happens.


---

## B. Needs a Windows machine

Everything in this product is tested on Linux in a cloud container. The PowerShell is parsed and evaluated, which catches a great deal, and none of it has been executed on Windows.

- [ ] **B1. Restore a backup, for real.** `Restore.bat` has never been run anywhere, and no backup has ever been restored after a real failure. This is the single most important item on this register: a backup that has never been restored is a belief, not a control, and it is the first thing an ISO 27001 auditor asks to see evidence of. Half a day on one Windows machine.

- [ ] **B2. Upgrade and roll back, for real.** `Upgrade.bat` and `Rollback.bat` have likewise never been run. A council will do both, and the first time either is exercised should not be during an incident.

- [ ] **B3. The install, end to end, on a council-like machine.** `Setup.bat`, then `Start.bat`, then `Start-Resident-App.bat`, on a machine with no toolchain and no internet, ideally with the group policies and antivirus a council actually runs. The gate proves a fresh install works in a container; it cannot prove it works behind a corporate proxy with SmartScreen on.

- [ ] **B4. The document-root deny list, which cannot fire on Windows.** The guard that refuses `C:\` or the PostgreSQL data directory as a document root uses path comparisons that never match on Windows, so an administrator who types one of them gets no objection. The real protection (the root cannot come from a browser) is intact, so this is a missing guard rather than an exposure. It needs a Windows machine to test the fix.

- [ ] **B5. The browser matrix.** Chromium on Linux is all that has ever rendered this product. Edge is what a council will actually use, and Windows font rendering is not Linux font rendering, which is exactly where a measured contrast or a measured target size can move.

---

## C. Needs a real handset

- [ ] **C1. The resident app on an actual phone.** No real device has ever run it. Touch targets under a thumb, the on-screen keyboard shoving a half-filled form around, photo capture and orientation from a real camera, a form abandoned mid-way when the signal drops in a lift. All of this has been reasoned about carefully and none of it has been observed.

- [ ] **C2. Web push on a real iPhone.** It works only after the resident taps Share and then Add to Home Screen, there is no way to detect or prompt for that, and iOS silently unsubscribes an app that has not been opened for a while. A share of iPhone residents will never receive a push and nobody can tell which ones. This is a limitation to state in the pilot agreement rather than a defect to fix, but somebody should confirm it behaves as described before a council is told so.

- [ ] **C3. Native push, against the real Apple and Google.** APNs and FCM are tested against mock servers that speak enough of each protocol to verify our own signatures, which proves what we send and cannot prove what Apple and Google accept. `expo-notifications` is in the tree and the per-council store builds are prepared, so the remaining unknowns are on their side: whether Apple accepts our exact `aps` dictionary and interruption level, whether the collapse identifier collapses as intended on a real lock screen, how TLS with ALPN to Apple behaves under load, how often real tokens rotate, and every error code that is currently mapped from documentation rather than from observation. Needs an Apple Developer account, a Google Play organisation account and a build.

---

## D. Needs a third party

- [ ] **D1. The Content Manager adapter.** The queue, the classification and container mapping, the retry and the visible pending and failed states are built, and the wire call deliberately is not: `adapterAvailable: false` is reported with a reason. Nothing has ever run against a live instance. This is the one a council will assume works, because BTC resells the licences, so it is worth being explicit about in every conversation until it is closed.

- [ ] **D2. The EDRMS drop folder against a real ingestion folder.** Built and tested against a local folder. The claim-file check that stops a test environment dropping into production's folder is the highest-value test in the plan and cannot be run here.

- [ ] **D3. The Single Touch Payroll channel.** The product now says plainly that it prepares and does not lodge, and records a named officer's lodgement through their own channel. Nobody has walked a real pay event through a registered agent or ATO Online and back into the register. One pay run with a council's own agent closes it.

- [ ] **D4. AusPost and the Planning Portal.** Both are seams. Same question as D1: what does the real endpoint do that the fixture does not.

---

## E. Needs a person who is not me

This is the category I would take most seriously, and it is the one I cannot reduce by working harder.

- [ ] **E1. An independent code and security review.** Every suite that is green was written by me, against code written by me, and checked by me. Ten thousand checks is a measure of effort, not of correctness, and a test cannot find a class of fault its author did not think of. The six-credential sweep is the best-evidenced claim in the product precisely because it was falsified against a real staff ticket, and that is one claim out of hundreds.

- [ ] **E2. A penetration test by a human.** The offensive suites are mine. A tester who has never read the code and is trying to get in is a different instrument entirely.

- [ ] **E3. A screen reader, and an assistive technology user.** No screen reader has ever been run against either app, and no person who depends on one has ever used them. The audit driver reads Chrome's accessibility tree, which is much better than nothing and is not the same thing.

- [ ] **E4. A member of the public on the resident app.** No usability testing at all. No one who did not already know what a screen was for has ever used one.

- [ ] **E5. A rates officer, a records officer and a payroll officer on their own modules.** The domain logic is careful and it has never been checked by somebody who does the job. A day each, with the demo data, would find more than another week of my testing would.

---

## F. Needs time to pass

- [ ] **F1. Anything that only happens at a boundary.** Nothing has run for longer than a session. No month rollover, no financial year rollover in real time, no certificate expiry, no interest run on a real calendar, no retention rule reaching its date. These are all tested by moving dates in a throwaway database, which is the right way to test them and is not the same as living through one.

- [ ] **F2. Council-scale data over a sustained period.** Load has been tested with generated data in bursts. A pilot council's own register, growing, with several officers working at once, over a month, is a different measurement.

---

## Closed on 5 October 2026 — governance, and what a councillor reads

- [x] **A1, the governance cluster.** Sixteen routes that nothing in `db/` so much as named, five of them writes, now have a suite of their own: `db/govroutestest.js`, 64 checks. The ratchet moved from **173 to 157**, and on the number that matters, from **85 to 79**. Four live defects on the staff side and five omissions on the councillor's own screen. See `claude/lgerp-the-councillor-and-the-governance-cluster.md`.

  **Withdrawing an agenda item destroyed its summary.** The withdrawal reason was written over the item's own description — the one printed on the business paper that had already gone out — so the agenda's history then read "Withdrawn at the General Manager's request" where it used to say what the item was about. It lands hardest on the item most likely to be withdrawn: a planning matter pulled after the papers went out, which somebody asks about months later. Migration 0287 gives the two facts their own columns, and withdrawal now refuses an item that is already withdrawn and any item at all once the minutes are published.

  **Any officer holding `governance.view` could resolve a review comment on any report**, including a confidential one they cannot read a word of. A review comment is a reviewer's objection on the record. `addComment` tests access carefully; `resolveComment` tested nothing. It now runs the same access check the rest of the module runs and refuses three ways by name.

  **An action could be linked to a record that does not exist**, on either end, because `property.gov_link` points at six registers and so carries no foreign key. A resolution linked to a development application number that was never issued reads as traceability and is the opposite of it.

  **Removing a contributor who was not on the report answered `{ ok: true }`.**

  **And five things a serving councillor is entitled to read, which the app did not carry.** All five were already in the database and already on the staff screens, and the pack is the only place a councillor looks. The pack said nothing at all about minutes that had not been published yet, so "being drafted" and "there are none" looked identical. It never said whether published minutes had been **confirmed**, which is the whole difference between a draft and the record, and it is what a councillor quoting them in public needs to know. And it carried none of the **attendance**, the **declarations of interest** or the **actions arising**. The public tier now gets the same five, with a declaration against a closed item and an action from a confidential resolution withheld — either would name the item — while the attendance is not withheld from anybody, because the council publishes it on the first page of every set of minutes.

---

## Closed on 5 October 2026 — finance

- [x] **A1, the finance cluster.** Twenty-five routes that nothing in `db/` so much as named, eleven of them writes, now have a suite of their own: `db/financeroutestest.js`, 89 checks. The ratchet moved from **198 to 173**, and on the number that matters, from **96 to 85**. Six live defects, and the first one is the serious one:

  **Placing a term deposit never reached the general ledger.** The investment register recorded it; account 1150 "Cash — Investments" did not move, and neither did cash at bank. Maturing one did nothing either, so a matured deposit stayed on the balance sheet for ever. Measured on the demonstration data: the register said **$8,250,000** invested and the balance sheet said **$5,000,000**, and a $2,000,000 placement followed by its maturity moved neither figure. It is right on the day a council goes live and wrong from the first new deposit, which is the worst shape a reporting fault can have, because nobody checks it again. The column that said where it was meant to go, `gl_account_code` defaulting to 1150, had been on the table unread since migration 0094 was written, and the method's own doc comment said "returns principal to cash if posted". The borrowings register beside it — the same thing in the other direction — has posted its drawdown since the day it was written and its suite asserts it. Both halves now post (migration 0286), and `postPlacement: false` is there for a migration loading a deposit the council already held.

  **The demonstration data disagreed with itself by $3.25m**, which is the first thing a finance director checks in an evaluation and which hid the defect above while it sat there. The opening journal now takes its investment figure from the register.

  **The same ledger entry could be matched to two bank statement lines**, and the reconciliation counted the movement twice: one $2,500,000 entry read as $5,000,000 of cleared balance. That is the fault a bank reconciliation exists to catch, committed by the reconciliation.

  **A completed reconciliation could still be re-matched and un-matched.** A completed reconciliation has been signed off and reported to the council; it is a control, and a control that can be edited afterwards is not one.

  **A statement line could also be matched to an entry on a different GL account** (clearing nothing while reading as matched), **to an entry on a draft journal** (not in the ledger yet), or **to an entry id that did not exist**, which arrived as a 500. Each is now refused by name, because an officer who has mis-clicked needs to know which of those five things they did. Amounts that do not agree are still allowed — a part payment and a netted bank fee are real — but the answer now says so instead of leaving it to be found.

  **Setting a commitment's status answered 200 for a commitment that was not there.** A commitment is an encumbrance against a budget, so "I released that purchase order" could be a sentence about nothing while the budget still showed the money committed.

  **A standing invoice or journal that was three months behind was raised once**, the screen reported one, the next-run date was left in the past, and the two skipped periods were never billed and never recorded as skipped. Both runs now catch up, one per period actually missed, with a limit so a next-run date typed as 1998 stops and says the item is still behind rather than raising three hundred invoices.

  **A retired fee structure still priced new charges**, which is exactly what retiring it was meant to stop once the new year's schedule was adopted.

  And one smaller thing worth having: **emailing an invoice threw the server's reason away.** "Email is not set up yet" and "withheld because this database is not stamped as production" are completely different situations needing different actions, and the screen was turning both into the same guess.

## Closed on 5 October 2026 — properties, the document export and the character set

- [x] **A1, the properties cluster.** Twenty-seven routes that nothing in `db/` so much as named, fourteen of them writes, now have a suite of their own: `db/propertytest.js`, 87 checks. The ratchet moved from **225 to 198**, and on the number that matters, from **112 to 96**. It found seven live defects, every one of which a council would have met:

  **Cancelling a property was the one act on the register with nobody's name against it.** Retire and restore went through the transaction helper that tells the audit trigger who is acting; cancel did not, so the heaviest of the three status changes was recorded with `changed_by` NULL and the property's own audit screen showed it as a change by nobody.

  **Four Delete endpoints reported success for a row that was not there.** An officer clearing a duplicate off a screen somebody else had already tidied was told it worked.

  **Deleting the current valuation left the property with valuations and none of them current.** A rate is struck on the current valuation.

  **A transfer of ownership left the primary-owner flag on the seller and gave it to nobody**, so the DataWorks extract's PRIMARY_OWNER column came out blank for every property that had ever changed hands. A settlement is the commonest transaction a property register handles.

  **Every property created after go-live had a rate notice addressed to a blank.** The assessment is created by a database trigger the moment a property is inserted, with no ratepayer because at that instant nobody owns it, and nothing ever went back to fill it in. The seeded demonstration data hides this, because the seed sets ratepayers by hand. The ratepayer now follows the owner — and only where the council has not deliberately named somebody else, because a Crown lessee, a managing agent and a life tenant are all legitimately not the owner.

  **Renaming a suburb refreshed the streets and stopped there.** Every address in it kept the old name, on the rate notice, in the certificate snapshot, in every flat-file extract and in the service-request search index. Correcting the suburb somebody misspelled before the migration is the first thing a new council does, and it visibly did nothing. Renaming a street had the same hole. Both now recompose the addresses and say how many moved (measured at 4.3 seconds for 20,000).

  **A latitude of 400 was stored without a word**, and the property then drew nowhere, which looks like a map fault rather than a data fault.

- [x] **A7. The document migration loader against a realistic export.** `db/docmigexporttest.js`, 40 checks, against an index with every awkward shape a council's export actually carries at once: Windows backslashes and a UNC path in the same column, file names with commas, smart apostrophes, ampersands, hashes and accents, six folders deep with spaces, CRLF, a UTF-8 byte-order mark, a blank line Excel left in the middle, no terminator on the last line, the old system's column names in its own casing, four date formats, padding round every value, files deleted in 2011, a scan past the size cap, a zero-byte page, an executable, a duplicate index row, and the same subdivision plan filed against two properties.

  The loader came through it well: eleven lines were refused and every refusal named the line and said what to do. One thing was wrong — **a doubled separator was refused**. `Property/2021//scan.pdf` is the same path as `Property/2021/scan.pdf` under every definition there is, and it is what a twenty-year-old export produces when it concatenates a folder column that already ends in a slash. Empty and `.` segments are now collapsed (`..` is still refused, and an absolute or UNC path is still refused before this is reached), and the normalised path is what a document is keyed on, so the same file written two ways is one document rather than two.

- [x] **The character set a council's export is written in**, which was not on this register and should have been. Every import screen read its file with `file.text()` or `FileReader.readAsText()`, and both decode as UTF-8 unconditionally and substitute a replacement character rather than failing. Almost no council export is UTF-8: Authority, Civica, TechnologyOne, Pathway, twenty years of Access databases and Excel on an Australian Windows desktop all write **Windows-1252**. So `Smith's Farm, Café` came across as `Smith?s Farm, Caf?` — permanently, with nothing on any screen saying so, in a load that is run once. It is found months later by the ratepayer whose name is wrong on their notice.

  `apps/web/src/csv-encoding.mjs` decides the character set from the file instead: a UTF-8 or UTF-16 byte-order mark is read off the bytes, otherwise UTF-8 is tried strictly, and a file that is not valid UTF-8 is read as Windows-1252 and SAYS SO on the screen. All eight screens that open a file go through it, and `db/encodingtest.js` loads that exact module and tests the decision table against real byte sequences.

- [x] **A new ratchet: a change with nobody's name on it.** Cancelling a property was found by writing a test, not by reading the code, and it had been wrong since the module shipped. Sixty-five tables carry an audit trigger and the acting user comes from one place, so the question "which writes reach the audit log unattributed" is answerable: `db/attributiontest.js` answers it, lists the twenty-four that remain with the reason beside each, and holds a budget that may fall and not rise. Five administrator-configuration writes were fixed on the spot — property defaults, the resident-app switches, the GIS address service and the Google Maps key — because a configuration change nobody can be asked about is the first thing an ISO 27001 auditor finds.

## Closed on 4 October 2026

- [x] **A4. The other five resident screens that have never been measured.** Measured, and two councillor screens went with them because they are reached the same way: sign-in, Notification Settings, the new service request flow, My Rates, Pay my rates, the councillor voting history and the interests register. Seven screen states, **0 axe violating nodes, 0 focusable controls with no accessible name, 0 targets under 24 by 24**. The method is written out in `ACCESSIBILITY.md` §1.6 and is deliberately narrower than the report's own: axe-core 4.13.0 restricted to the WCAG A and AA tag sets, against the **shipped bundle** rather than a development server, with a **fresh browser context per screen** because React Navigation persists its state across a reload and a second screen measured in the same context audits whatever the first one left on the stack.

  **One real defect, on the screen it would matter most on.** Notification Settings carries thirteen switches in a column and react-native-web draws a `<Switch>` at **40 by 20 CSS pixels**, against the 24 that 2.5.8 asks. That is the screen somebody opens precisely because they are struggling with how much the council is sending them, and every control on it was short. Fixed in one shared style, and `db/residentmoduletest.js` now asserts both that the style is exported and that **every** `<Switch>` in the app wears it, because a style nobody applies is not a fix.

  What is **not** closed by this: seven screen states by one machine on one build is not a conformance finding, and no screen reader and no assistive technology user was involved. That remains E3 on this register.

## Closed on 3 October 2026

- [x] **A2. The staff app's muted grey, on a dark brand.** Closed, and the class with it. The staff app's `MUT` was its own literal, `#5f6672`, which measures **4.38:1** on the darkest fill an admissible brand can produce (black at the 12% edge alpha, near `#e0e0e0`) against the 4.5:1 small text needs. It passed on the shipped teal at 4.80, which is why it survived: the instance anybody ever looked at was never the one at risk. `MUT` is now brand.ts's shared `MUTED_TEXT` (`#5c626e`, 4.64 there, 6.13 on white), the one token the resident app and the readability gate already use.

  **And ninety other sites went with it**, which is what makes this a class rather than an instance: a token nobody can reach is no use while the screens type a hex straight into a style. `#666` at 4.35, `#5e6a7f` at 4.14, `#646a71`, `#6b7075`, and `#7a828f` at **3.88:1 on plain white**, which fails whatever brand a council picks. Two non-text graphics went too: the candidate star rating was gold at 2.22:1 over pale grey at 1.39:1 with the score hidden in a `title`, and it is now a readable rating with the number written out beside it; and a placeholder icon at 1.70:1.

  **Held by arithmetic rather than by memory.** `db/staffnavtest.js` now measures every colour typed into a style anywhere in the staff app, against white and, for the greys, against the worst fill any admissible brand would produce, with the edge alpha read from brand.ts so raising it there recomputes this instead of leaving it stale. The literal budget that tracked the old token is at 0 and stays there.

- [x] **A3. Snake case and camel case in the same module.** Swept, and the sweep is a suite rather than a number somebody wrote down once. `db/apishapetest.js` calls all 534 parameterless GET routes the API registers, reads the keys of what comes back, and classifies them.

  **The register's own example turned out to be deliberate.** `/api/rates/assessments` and `/api/properties` are **metadata-driven registers**: their rows are keyed by field code, which is snake_case because it is the schema, so a council's own custom columns arrive beside the built-in ones and the grid draws whichever the council configured. Renaming those keys would mean renaming the metadata the council is configuring. A third group is objects used as maps whose keys are codes rather than field names. All of that is on a named exemption list with the reason beside each entry.

  **One real defect, and it was worth the sweep on its own.** `SELECT v.*` beside thirty-one aliases put every venue field on the wire **twice per row**, and the camelCase one is overlaid afterwards with the fee-module price, so the snake_case twin was the stale half of a pair a client had no way to choose between. Closed by a narrow rule, drop a snake key only when its camelCase twin is on the same object, which cannot remove a column nothing aliased.

  **What is left is counted and shrinking.** Nineteen endpoints handed a client a raw column name. Twelve went in four lines, because they were one shared financial-year row appearing inside ten statement payloads, one in the quarterly budget review and one loan column. Seven remain, named in the suite: the EDRMS drop status, a view returned raw and read by one screen, and the six process-mapping registers, which are snake_case from the column to the screen consistently. That last one is a module written to a different convention rather than an endpoint that forgot something, and it is counted anyway, because "we meant it" is the sentence that keeps an inconsistency alive for years.

- [x] **A5. Whether the accessibility report is true of the current build.** Answered honestly rather than by re-running the audit, which is what the register itself called the morning's-work version. `ACCESSIBILITY.md` now says in its header table that the current build is not the one tested, and carries a new section naming every screen that has arrived or changed since 17 September and is therefore outside everything the report claims: the Modules screen, the rebuilt Resident App screen, the rebuilt Service Requests dashboard, the new back control, the permit card and refund panels, the candidate rating, and the resident permit and venue payment screens. That section is maintained on every delivery from now on.

  It also records the two things that ARE measured continuously and are stronger than a point-in-time audit: the contrast of every colour the product paints text in, and the tap targets, accessible names, dialog structure and form-error association in the resident app. The grey closed under A2 is the example, because it is a defect the September audit could not have caught: it only appears on a brand nobody would have run the audit against.

## Closed on 2 October 2026

- [x] **A resident could not withdraw or cancel their own permit application.** Built. The window runs to the moment the council ISSUES the permit, and a paid fee deliberately does not block it: the amount already paid is named before they confirm, and the permit's history records the withdrawal with the refund waiting on it. Held by assertions in both directions and by the gate pass mutation `p12-withdraw-an-issued-permit`.

- [x] **A permit payment could be taken and never refunded.** An officer can now refund one, in full or in part, through the same service every other module refunds through. A full refund reopens the fee so the permit owes again; a part refund does not. One defect found by its own assertion before it shipped: refunding part and then the rest had returned every cent while the permit still showed as paid. Held by `p13-refund-leaves-the-fee-paid`.

- [x] **Lodging a permit with a fee dropped the resident back on the list.** They now land on the payment screen, and on the permit itself when there is nothing to pay. What is owing is read from the server rather than guessed from the type's catalogue fee.

- [x] **The Service Requests dashboard was rebuilt to Gloria's design.** Five tiles with a period comparison, the volume trend over the period actually selected, open requests by age, the five most overdue opening the request itself, the status ring, the category and team breakdowns, the shortcut row, and six filters that scope the whole board. Every figure comes from the register and every element opens what it names. Four regressions in that rebuild were caught by the staff navigation and resident parity suites rather than by a person, and two assertions were restated rather than the product changed. See `claude/lgerp-the-board-and-the-withdrawal.md`.

## Closed on 1 October 2026

- [x] **A resident could not edit a permit application after lodging it.** Built. The window is open while the council has not decided it and the fee is unpaid, and closes on either, with the reason shown to the resident rather than the button silently disappearing. The permit type cannot be changed. Permits now keep an activity trail (they were the one register with none), so an officer can see what an applicant changed after they first read it. Held by assertions in both directions and by two gate pass mutations, `p10-permit-edit-after-paying` and `p11-permit-edit-after-decision`.

- [x] **The per-venue "requires approval" flag was ignored by the resident booking path.** A defect, not a gap: the column has existed since migration 0113 and `createVenueBooking` approved every non-tentative resident booking regardless, so a council that ticked the box got pay-now anyway and had no way to find out. The two processes are now a council-wide setting (shipped as pay-now) with a nullable per-venue override, decided in one method that every caller asks. A resident who cannot pay yet is told why in a sentence from the server. Held by a full approve-first section in the portal suite and by two gate pass mutations, `v1-resident-booking-ignores-approval` and `v2-venue-override-ignored`. One existing assertion had to be corrected rather than the product: it asserted the defective behaviour in so many words. See `claude/lgerp-the-resident-finishes-it.md`.

- [x] **A resident could not pay a permit fee in the app.** Built, driven on both sides in a browser against the packaged build, and held by assertions written from failing mutations. The resident pays by card the same way they pay rates or venue hire; an officer can take a card for a permit fee at the counter or over the telephone, which was missing from the staff side too. Both new resident routes were caught by the security suite's own coverage census as unclassified and are now in the table as identifier bearing, so they are swept against another resident's permit by a neighbour and by a stranger. A new gate pass mutation, `p9-permit-ownership`, breaks the one place a permit is decided to be this resident's and is caught by four assertions. See `claude/lgerp-the-permit-paid.md`.

## Closed on 30 September 2026

- [x] **The Single Touch Payroll labelling.** Already fixed in an earlier round, verified today: the route is `record-lodgement`, the service header states plainly that nothing in the product transmits to the ATO, the screen leads with "LGERP prepares your Single Touch Payroll pay events. It does not lodge them with the ATO", the invented submission identifier is gone, and `db/stptest.js` asserts the payload carries no submission id and that its declaration says LGERP does not transmit. My earlier report that this was outstanding was based on a stale note.

- [x] **A real audit of the councillor meeting pack.** The shipped resident bundle was driven in a browser as the Mayor (full pack, ex officio) and as a former committee member (withheld pack), and measured. Two defects found and fixed: the muted-text token failed 1.4.3 on brand-tinted surfaces at 4.451:1, and the readability gate had been validating a different colour from the one the app renders; and the "Show the report" control was 29 pixels high where the rows beneath it are 44. Both are now locked by assertions, and the contrast one is validated against the darkest brand a council could choose rather than against our own.

- [x] **The rates cluster of the route ratchet.** 22 routes taken on, 19 of them writes, with 37 new assertions. The ratchet moved from 258 to 236 and, on the number that matters, from 138 to 119. Covering them found the Valuer General loader silently dropping rows whose land value did not parse, which is fixed on the server and on the screen so that applied plus unmatched plus skipped always equals the file.
