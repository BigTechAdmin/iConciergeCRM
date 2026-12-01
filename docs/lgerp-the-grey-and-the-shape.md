# LGERP, the grey and the shape

Build `the-grey-and-the-shape-2026-10-03a`.

Three items off the register, closed as classes rather than as instances, and the one that matters most was a defect no audit would ever have found.

---

## 1. The staff app's muted grey

Every caption, sub-line, file size and helper sentence in the staff app was painted `#5f6672`. On the darkest fill an admissible brand can produce, that measures **4.38:1**, and small text needs 4.5:1.

The arithmetic is worth following, because it explains why this survived so long. A council's panel fills are derived from its own colour: the strongest of them is the brand at 12% over white, so the darkest one that can ever reach a screen is black at 12%, near `#e0e0e0`. On the supplier's teal that fill is `#e2eceb` and the grey measures 4.80, comfortably clear. **The only instance anybody ever looked at was the one that was never at risk.** A council choosing a navy, which is the commoner choice, was relying on the brand screen's refusal rather than on a grey that follows its brand.

The resident app had this fixed on 30 September: one token in `brand.ts`, chosen against the worst brand rather than against ours, with the readability gate measuring the value the product actually renders. The staff app was left on its own literal. It now points at the same token: `#5c626e`, which measures 4.64 on that worst fill, 6.13 on white and 5.65 on the app background.

**And ninety other sites went with it**, which is what turns this from an instance into a class. A token nobody can reach is no use while the screens type a hex straight into a style, and they did:

- `#666`, 46 uses, 4.35 on that fill
- `#5e6a7f`, 13 uses, 4.14
- `#646a71` and `#6b7075`
- `#7a828f`, four uses on the event attendee screen, at **3.88:1 on plain white**. That one fails whatever brand a council picks, and it was body text at 11.5 and 12 pixels.

Two things that are not text went too. The candidate rating in Recruitment was five stars, the scored ones gold at **2.22:1** and the rest pale grey at **1.39:1**, with the actual number hidden in a `title` that never reaches a touch screen, a keyboard, or anybody not hovering. The score was carried entirely by the boundary between two colours a sighted reader can barely separate and a screen reader cannot see at all. It is now a readable rating with **the number written out beside it**, announced once as "4 out of 5" rather than as ten identical star characters. And a placeholder icon at 1.70:1 was darkened.

**Held by arithmetic, not by memory.** The release gate now measures every colour typed into a style anywhere in the staff app: against white, and for the greys against the worst fill any brand a council could choose would produce. The edge alpha is read out of `brand.ts` rather than assumed, so raising it there recomputes this check instead of leaving it quietly stale. The budget that counted the old literal is at zero and stays there.

---

## 2. The API's shape

The register carried this as an open question rather than a defect: `/api/rates/assessments` returns `assessment_number` while most of the API returns camelCase, and nobody knew how widespread it was. "Worth a sweep to find out before deciding whether to fix it."

The sweep is now a suite. It calls all **534 parameterless GET routes** the API registers, reads the keys of what comes back, and classifies them.

**The register's own example turned out to be deliberate**, which is the part worth knowing before anybody renames anything. There are two shapes in this product and they meet in the middle. A hand-written endpoint returns a DTO, and a DTO is camelCase. A **metadata-driven register** returns rows keyed by field code, and a field code is snake_case because it is the schema: a council adds a custom column and it arrives in the response under its own code beside the built-in ones, and the grid draws whichever columns that council configured. The rates assessments register and the property register are both of those. Renaming their keys would mean renaming the metadata the council is configuring. A third group is objects used as maps whose keys are codes rather than field names, like `reasons.no_authority`. All of that is on a named exemption list with the reason beside each entry, and the suite checks that every exempted route still exists so the list cannot rot.

**One real defect, and it paid for the sweep.** `SELECT v.*` beside thirty-one aliases put every venue field on the wire **twice in every row**, once under each spelling. Worse than noise: the camelCase one is overlaid afterwards with the live fee-module price, so the snake_case twin sitting beside it was the raw column and quietly wrong, with nothing to tell a client which to believe. Closed by a narrow rule, drop a snake key only when its camelCase twin is on the same object, which by construction cannot remove a column nothing aliased.

**And the gate corrected where that rule belonged.** The first version applied it inside the service, and the resident portal suite failed: the resident venue view reads `v.application_fee` off the same row, and that particular column has no overlay, so reading the raw name there was correct and merely inconsistent. The duplication is a defect in the response, which is where a client has to choose between two names, so that is where it is removed now. Service code reading its own rows is left alone.

**What is left is counted rather than worried about.** Nineteen endpoints handed a client a raw column name. Twelve went in four lines, because they were the same financial-year row appearing inside ten annual-statement payloads, one in the quarterly budget review, and one loan column. Seven remain and the suite names every one:

- the EDRMS drop status, which is a database view returned raw and read by one screen, so it closes as an alias plus a type plus a screen, in one go or not at all;
- the six process-mapping registers, which are snake_case from the column to the screen, consistently, across thirteen queries and twenty-six reading sites. That is a module written to a different convention rather than an endpoint that forgot something. It is counted anyway, deliberately, because "we meant it" is exactly the sentence that keeps an inconsistency alive for years.

---

## 3. The accessibility report

It said it tested `a11y-reaudit-2026-09-16a`, and a council procurement will ask for that document.

Re-running the whole audit is the real answer and needs tooling this environment no longer has. What it has instead is honesty, which the register itself named as the acceptable version. The header table now says plainly that the current build is not the one tested, and a new section names **every screen that has arrived or changed since 17 September** and is therefore outside everything the report claims: the Modules screen, the rebuilt Resident App screen, the rebuilt Service Requests dashboard, the new back control on every Service Requests screen, the permit card and refund panels, the candidate rating, and the four resident permit and venue payment screens. That section is maintained on every delivery from now on, and it is written as a list of what was **not** measured rather than as a reassurance.

It also records the two things that are now measured continuously, which is a stronger claim than a point-in-time audit: the contrast of every colour the product paints text in, and the tap targets, accessible names, dialog structure and form-error association in the resident app. The grey in section 1 is the example of why that matters. It is a defect the September audit could not have caught, however carefully it was run, because it only appears on a brand nobody would have run the audit against.

---

## 4. What was checked

Gate green: **84 suites, 0 failures.**

- A new suite, `db/apishapetest.js`, 5 checks over 450 answering endpoints: the exemption list cannot rot, no endpoint hands out both spellings of one field, and the raw column names left are held at 7 and named.
- Two new checks in `db/staffnavtest.js`: the staff app takes its grey from the one token, and every colour typed into a style in the app is measured.
- The literal budget for the old token driven from 25 to **0**.
- The finance, GPFS, venue and route-coverage suites re-run against the renamed fields, all green.
- Both screens that changed most were opened in a browser and looked at, with no page error raised.

One comment in the gate was corrected rather than left: it described the duplicated grey as "purely cosmetic, every one of the 402 painted exactly the colour the token paints". That was true when it was written and stopped being true the moment the token moved, which is the whole argument for the ratchet and is now what the comment says.

---

## 5. What is still on the register

**A1, the untested writes.** 235 routes named by nothing, 119 of them writes. The clusters, by what I would take first: properties, then planning, then finance. A day each, and each one lowers the ratchet.

**A4, the five resident screens never measured.** The councillor voting history and interests register, the new service request flow, the rates payment screens, notification settings, sign-in.

**A7, the document migration loader against a realistic export.**

And the rest is unchanged, because it is not mine to close: the Windows items need a Windows machine, the handset items need a handset, Content Manager and the EDRMS drop folder need a third party, and the independent review, the penetration test, the screen reader and the usability testing need somebody who is not me. That last group is the one I would spend money on first.
