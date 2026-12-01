# LGERP Accessibility Conformance Report

**WCAG 2.2 Level AA · Accessibility Conformance Report (ACR/VPAT-shaped)**

**Independent audit.** Big Technology Consulting confirmed on 2 November 2026 that an independent accessibility audit is arranged before each council's first go-live. This report is LGERP's own evaluation and is the starting point for that audit, not a substitute for it.

| | |
|---|---|
| **Product** | LGERP, a local government ERP for NSW councils |
| **Components covered** | Staff web application (`apps/web`), Resident app / PWA (`apps/mobile`) |
| **Build tested** | `a11y-reaudit-2026-09-16a`. **The current build is not this one.** See [§1.5](#15-what-has-changed-since-this-evaluation-and-is-therefore-not-covered) for exactly which screens have arrived or changed since, and are therefore outside everything this report says. |
| **Date of evaluation** | 17 September 2026 |
| **Standard** | [WCAG 2.2](https://www.w3.org/TR/WCAG22/), Level A and Level AA |
| **Evaluation method** | Both applications built from the current source tree, served, and driven in a real browser: axe-core restricted to the WCAG A and AA tag sets, keyboard walks, dialog focus management, contrast measured on the composited render, zoom and reflow on every screen, direct inspection of the browser's accessibility tree over the Chrome DevTools Protocol, and a comparison of that tree against the DOM it was built from |
| **Result** | Staff app: 289 menu-reachable screens and **642 further states** behind a dialog, a drawer, a tab strip, an in-form action or a filled-in form were opened and measured. **0 axe violating nodes** and **0 focusable nodes with no accessible name** anywhere this round reached. **No defect is open.** The last one, three workflow step numbers in every service-request record drawer at **1.227:1**, is fixed: the same fifteen numbers now measure **4.716:1** on the composited render, with the before and after taken today on both builds (§3.3). Resident app: 32 screen states, **0 violating nodes and no failure found by any measure in this report**. **The whole of what this report claims is this: no failure was found by this method, at these widths, with this settle time, in these states, on this build.** That is **not** a statement that the product conforms in use, and it is not a statement that a person using assistive technology can complete a task in it. **No screen reader and no assistive technology user was involved.** This method has been widened seven times and **every one of those widenings found defects the round before it had reported as clean** (§7.1), the most recent being the defect closed today, so the honest inference from a report with nothing in §5 is that the method has limits rather than that the product is finished. |
| **Report prepared by** | LGERP engineering |

> **Read the [Limitations](#7-limitations-what-this-report-does-not-cover) before relying on this report.** It says what was tested by machine, what by hand, and what was **not** tested at all. **No screen reader and no assistive technology user was involved in this evaluation.** It also records, in §7.3, the statements earlier versions of this report made that the shipped software contradicted, including four corrected in this round, because a document that corrects itself in public is worth more than one that improves quietly. **Nothing is listed in §5 of this version, and §5 itself explains why an empty §5 is a statement about this method rather than a conformance claim.**

---

## 1. What was tested, and how

### 1.1 Scope

Both applications were **built from the current source tree, served, and driven as running software**. Nothing in this report is a conclusion drawn from reading source code. Where a source file is named, it is only to say where a defect lives.

| Component | What was covered |
|---|---|
| **Staff web application** | The complete `Nav` union in `apps/web/src/App.tsx`, reached through the left-hand menu: **288 clickable menu rows** after expanding all 36 sections (324 sidebar buttons in total), plus the signed-out sign-in screen, giving **289 screens**. Beyond those, **642 states with no menu row of their own**: a create-dialog sweep of **262 states** (every create control on every destination, giving 112 dialogs over 105 destinations, then every tab inside each of them including the strips that are plain buttons rather than `role="tab"`, giving 51 more, then every in-form action that is not Save, Cancel or Close, giving 99 more); a record-drawer sweep of **186 states** on the same pattern; the same **107 create dialogs measured again with the form filled in**; **12 hand-driven states** (the venue editor and its seven tabs, the new-booking dialog and its venue list, a purchase order's goods receipt, Requests Ratings, Encryption & Storage); the **Screen / Field Builder overlay on 4 destinations**; the knowledge-base **Favourites panel on 3**; the **Change Password dialog closed two different ways**; and **66 register row-action menus**. |
| **Resident app (PWA)** | The **16 drawer entries** a signed-in resident sees, plus both signed-out screens, plus **13 screens one hop beyond** a drawer destination (create forms, detail screens, the waste-booking calendar, the appointment calendar, change password, direct debit, hardship). **32 screen states** in total. Served over `http://localhost` so the service worker registered. |
| **Dialogs, menus and sheets** | Every staff state above was audited **while open**, which is the only state in which a dialog's problems exist, along with the resident navigation drawer and the resident action sheet. |

### 1.2 Tools

| Tool | Version | Used for |
|---|---|---|
| axe-core | 4.13.0 | Automated rule checking, restricted to the tag sets `wcag2a wcag2aa wcag21a wcag21aa wcag22a wcag22aa`. **Best-practice rules were excluded**: they are advice, not conformance failures, and including them overstates the position. |
| Playwright | 1.56.0 | Driving both applications: navigation, sign-in, opening dialogs, keyboard input, viewport and zoom changes |
| **Chrome DevTools Protocol**, `Accessibility.getFullAXTree`, `DOM.getBoxModel` and `document.elementFromPoint` | Chromium 141 | Reading the accessibility tree itself, and comparing it against the DOM it was built from. See §1.4. |
| Chromium (headless) | 141.0.7390.37, from `/opt/pw-browsers`, sRGB colour profile, device scale factor 1 | The rendering engine under test |
| Node.js | 22.22.2 | Test harness runtime |
| PostgreSQL | 16.13 | A throwaway database, `lgerp_a11yship`, created for this round (252 migrations, 109 seed files) and dropped afterwards |

**The audit tooling was installed outside the product repository** and is not a dependency of either application. **No `package.json` and no lock file was modified.** A SHA-256 manifest of every file in the repository outside `node_modules` was taken before the work started and again after it finished: **2,523 files, byte-identical apart from this document**. Applications were built into scratch directories outside the repository, and the resident app was served from a copy outside it because `apps/mobile/serve.cjs` writes a `.runtime-port` file beside itself. That file appeared in the copy, as expected, and **no `.runtime-port` file exists anywhere in the repository**. `release-check.sh` and `package.sh` were not run.

The API under test reported `build: a11y-reaudit-2026-09-16a` at `/health` throughout.

**About the staff build.** The staff application was rebuilt from the current source into a scratch directory, and its JavaScript bundle is **byte-identical to the bundle the previous round measured**, both hashing to SHA-256 `019a0ab703971eb960eb6c799a6cf1ebf7e7667f7553ca012f1942da26d815c1`. The two runs therefore measured the same artefact, and the figures below can be compared with the previous round's directly.

**About the resident build.** The resident PWA was exported again from the current source into a scratch directory. Its JavaScript bundle is **1,718,056 bytes against the shipped `apps/mobile/dist` bundle's 1,717,853, identical for the first 288,721 characters and for the last 1,429,057**, and the one region that differs is a single embedded manifest string carrying four values that come from the build environment rather than from the application: the API address, `brandColour`, `councilName`, and the absolute filesystem paths of the generated icon and splash images. The application code is therefore the same code, and the resident figures below are a fresh measurement rather than a carried claim. That the shipped `dist` does not reproduce exactly is a packaging observation, recorded at §6.12, not an accessibility finding.

### 1.3 Test procedure

1. **Automated sweep.** axe-core was injected into each state in turn and run against the live DOM, signed out and signed in, and with a dialog, drawer, menu or tab open where one exists. Full result types were requested, so the passing, violating and incomplete node counts in §2 are real counts rather than estimates. The sweep was run again at **320 CSS pixels** on all 288 destinations.
2. **Settle time, treated as a measurement decision.** Every sweep in this round waited **2,800 milliseconds** after a navigation before measuring. To test whether that is enough, the whole 288-destination sweep was then **run again at 4,500 milliseconds**; the result was identical on every measure (§2.1). The reflow measurements were taken at 2,800 milliseconds as well, because a screen that has not finished rendering cannot be measured for overflow either.
3. **Keyboard.** Tab order was walked and recorded on the staff sign-in screen, the signed-in staff shell, the resident shell, inside the resident drawer, and inside every dialog and drawer opened (25 to 30 presses each), checking that focus order is logical, that every control is reachable, that Enter and Space operate it, and that nothing traps focus.
4. **Mouse-only detection.** Every visible element carrying `cursor: pointer` was compared against the set of keyboard-focusable elements to find controls a mouse can use and a keyboard cannot. Scrolling regions were checked separately for a keyboard route, which is how the defect closed at §3.1 was found last round.
5. **Focus management.** Every dialog and drawer opened was checked for: focus moving into it, a name in the accessibility tree, a heading inside it, Tab not escaping, Escape closing it, focus returning to the trigger, and everything outside it being made `inert`. Each was opened by **focusing its trigger and pressing Enter**, which is how a keyboard user opens one.
6. **Focus visibility.** The computed outline and box-shadow of every element that received focus during a tab walk was recorded, and each focused element was hit-tested at five points to see whether anything is painted over it.
7. **Contrast.** Measured on **rendered colour**, not read from source, on **all 288 destinations, all 262 create-dialog-sweep states and all 186 record-drawer-sweep states**, which is every state this round's sweeps opened rather than only the states earlier rounds reached. The measurement composites every painted background from the element itself up to `<body>`, including the element's own translucent fill, multiplies each layer by that element's `opacity`, and ends on white; the foreground is the computed `color` composited over that surface with the product of every ancestor `opacity` applied. Large-text thresholds follow WCAG (24px, or 18.66px at weight 700 or more). Ratios are reported to three decimal places, because a version of this report published on 16 September turned a failure into a pass by rounding to two (§7.3).
8. **Zoom and reflow.** Every one of the 288 staff menu destinations was rendered at **320 CSS pixels** and again at **200% zoom** (a 640 CSS pixel layout viewport), and every text-bearing element whose right edge passed the viewport was recorded, separating content reachable by scrolling a box or the page from content with no route to it at all. The same 288 screens were then compared at 1440 CSS pixels, element by element, against the build this report described yesterday, served alongside this one. A desktop regression would be a worse defect than the one last round's reflow work set out to fix. The resident app was measured at 390, 320 and 195 CSS pixels (200% zoom of a 390px phone).
9. **Forms.** Every form control in the running DOM was checked for a programmatic name, in every state reached. Error states were triggered and the page captured **before and after**, checking for association (`aria-describedby`, `aria-invalid`) and for announcement (a live region present *before* its message rather than created with it).
10. **WCAG 2.2 additions** were tested specifically: 2.4.11 Focus Not Obscured, 2.5.7 Dragging Movements, 2.5.8 Target Size (with the spacing exception computed geometrically over 100,719 staff targets and 154 resident ones), 3.2.6 Consistent Help, 3.3.7 Redundant Entry and 3.3.8 Accessible Authentication.

**Which figures are a fresh measurement, and which are carried.** Every figure in §2 to §6 was measured in this round, on this build, by the scripts described here. Nothing is carried from an earlier document. Where a "was" figure appears in §3 it was taken today as well, on the previous build, rebuilt and served alongside this one on a second port, and driven by the same script in the same session.

### 1.4 The accessibility tree, and the tree compared with the DOM

Steps 1 to 10 test the **DOM**, against rules. This step tests the **accessibility tree**: the structure Chromium builds from that DOM and hands to assistive technology. It is not the same thing, and the difference is where several of this report's findings have lived.

An axe rule can ask *is there a name?* It cannot ask *is the name any use?*, and a great many real barriers are a name, a role or a heading that exists and says the wrong thing. Those pass every automated rule there is, and they survive code review too, because the source looks correct.

For each capture the tree was walked from the root by `childIds` (rather than read off the flat node array, which is not a reliable traversal order), and the audit recorded:

- the **computed accessible name** of every element, meaning the string Chromium hands to assistive technology, not whether an attribute is present;
- the **role** and the **state**: expanded, checked, selected, disabled, required, invalid, modal, live;
- the **order the tree is walked**, compared against each element's rendered rectangle obtained from `DOM.getBoxModel`;
- every element that is **focusable but role-less**, and every focusable node with an **empty name**, whatever its role;
- every computed name made only of a **glyph** or containing a **private-use-area codepoint**;
- the **live regions** present, captured before and after triggering the message each one exists for;
- the **heading outline and the landmarks**, with levels, as assistive technology would list them.

**The list of roles is not used.** Earlier rounds counted "interactive" nodes from a fixed list of ARIA roles. Chromium does not use ARIA role names for every native control: an `<input type="time">` is exposed with the role `InputTime`, which is on no such list, so unnamed time inputs were invisible to the tree sweep while being perfectly visible to axe. The sweep reports **every node the tree marks focusable whose computed name is empty, whatever its role**. Across the 288 destinations that is 102,201 focusable nodes; across the create-dialog sweep, 12,385; across the record-drawer sweep, 6,308; across the 107 filled create dialogs, 5,340.

**The tree was compared against the DOM.** Counting what the tree contains cannot find content that has been taken *out* of it: a correct-looking piece of markup inside an ancestor carrying `inert` or `aria-hidden="true"` is simply absent, so a rule checker sees nothing wrong and a tree reader has nothing to count. Every destination was therefore scanned for blocks inside `<main>` that hold visible, interactive content and are marked `inert` or `aria-hidden="true"`, and each such block was **hit-tested** with `document.elementFromPoint` to establish whether anything is actually painted over it. Sixteen destinations have such a block. On every one of them the block is a register underneath a full-screen action overlay, and the hit test found the overlay painted over **every** control sampled. **No content was found removed from the accessibility tree while still on view** (§6.11).

This round the tree was read on **every staff menu destination and then on the states that have no menu row**: **288 destination captures** (409,945 nodes read, 367,432 exposed) and **555 further captures** across the create-dialog sweep (61,993 read, 36,159 exposed), the record-drawer sweep (70,639 read, 35,353 exposed) and the filled dialogs, plus the hand-driven states, the Screen / Field Builder overlay and the Favourites panel. On the resident application the tree was read on **13 captures** totalling **2,459 exposed nodes**.

---

### 1.5 What has changed since this evaluation, and is therefore **not** covered

**This report tested `a11y-reaudit-2026-09-16a`. The product has been delivered several times since.** A conformance
report that does not say so is the most common way one of these documents becomes untrue: nothing in it is withdrawn
by a later delivery, but its *scope* stops matching the software the moment a screen is added, and a council reading it
during procurement has no way to tell.

So this section is maintained on every delivery, and it is deliberately a list of **what was not measured** rather than
a reassurance. Everything named here is outside §1.1, outside §3, and outside the claim in §5.

| Arrived or changed since 17 September 2026 | In | Measured by this report |
|---|---|---|
| **Administration → Modules** — the module switch screen, both apps' switches, the warning panel before a switch is saved, and now the per-module "show it on the home screen / in the menu" tick boxes | Staff | **No** |
| **Administration → Resident App** — rebuilt; the module switches moved off it to the screen above | Staff | **No**, the version measured no longer exists |
| **Service Requests dashboard** — rebuilt: five tiles, the filter band under them, the status ring, the category and team breakdowns, the top-five-overdue table, the shortcut row | Staff | **No**, the version measured no longer exists |
| **Back to the … dashboard** — a new control at the top of every non-dashboard screen in the Service Requests workspace | Staff | **No** |
| **Permits** — the take-a-card panel, the refund panel and the permit history section | Staff | **No** |
| **Recruitment** — the candidate rating, which was five stars at 2.2:1 and is now stars plus the number in words | Staff | **No**, and see below |
| **Pay for a permit**, **edit a permit**, **withdraw a permit** | Resident | **No** |
| **Pay for a venue booking** | Resident | **No** |
| **Development Applications** — the list, the lodgement card linking out to the NSW Planning Portal, the "track an application" form | Resident | **No** |
| **One development application** — the statutory clock, the progress trail, the referral list, the conditions of consent | Resident | **No** |
| **Pay an application fee** | Resident | **No** |
| **Building and Planning** — the card and refund panel on an application's Fees tab | Staff | **No** |

**Two things that ARE measured, continuously, and are stronger than a point-in-time audit.**

The contrast of every colour this product paints text in is now computed by the release gate on every run, not by a
person on a day. `db/staffnavtest.js` measures every hex typed into a style in the staff app against white and, for the
greys, against the **darkest brand-tinted fill any colour a council could choose would produce** — and
`db/residentmoduletest.js` does the same for the one shared muted-text token. That closed a real gap this report could
not have caught: the staff app's muted grey measured **4.38:1** on that worst-case fill, against the 4.5:1 small text
needs, and it passed on the supplier's own teal, which is the only brand an audit would ever have been run against.
Ninety sites that typed a grey straight into a style went with it.

The same gate measures tap-target sizes, accessible names on every control, dialog structure and form-error association
in the resident app on every run. None of that replaces a screen reader or a person (§7.2); it does mean the classes of
defect a machine *can* catch no longer wait for an audit round.

### 1.6 The seven resident screen states measured on 4 October 2026, which this report had never reached

Five resident screens had been named in this document for several deliveries as **never measured**, because the sweep
that produced §2 reached them through a navigation that did not open them. They were driven and measured on
`where-a-module-shows-and-whose-application-2026-10-04b`, and two councillor screens were added to the same run because
they are reached the same way.

**The method, which is narrower than §1.3 and is described so the result is not read as more than it is.** Each screen
was driven **against the shipped resident bundle** (`apps/mobile/dist`, served by `serve.cjs`) rather than a development
server, because that is what a council runs and because this project has had the source and the bundle disagree before.
axe-core **4.13.0** was run restricted to the **WCAG A and AA tag sets** (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`,
`wcag22a`, `wcag22aa`); best-practice rules were excluded deliberately, because they are advice rather than conformance
failures and including them would overstate the position. Every focusable node was then read for an accessible name,
and every target measured against **24 by 24 CSS pixels** (2.5.8). The viewport was 414 by 896 at a device pixel ratio
of 2. **Each screen was opened in its own fresh browser context**: React Navigation keeps earlier screens mounted and
persists its state across a reload, so a second screen measured in the same context audits whatever the first one left
on the stack, which is how a driver like this quietly measures nothing.

| Screen state | axe violating nodes | Focusable with no name | Targets under 24×24 | axe rules passed |
|---|---|---|---|---|
| Sign in | 0 | 0 | 0 | 22 |
| Notification Settings | 0 | 0 | 0 | 23 |
| New service request | 0 | 0 | 0 | 23 |
| My Rates | 0 | 0 | 0 | 19 |
| Pay my rates | 0 | 0 | 0 | 19 |
| Councillor voting history | 0 | 0 | 0 | 19 |
| Interests register | 0 | 0 | 0 | 19 |

**One defect was found and is fixed.** Notification Settings carries thirteen switches in a column, and
react-native-web draws a `<Switch>` at **40 by 20 CSS pixels** — 20 against the 24 that 2.5.8 asks of a target. It is
the screen somebody opens precisely because they are struggling with how much the council is sending them, and every
control on it was short. The shared `switchTargetStyle` in `apps/mobile/src/components/inputs.tsx` now scales the
control, and `db/residentmoduletest.js` asserts both that the style is still exported **and that every `<Switch>` in
the app wears it**, because a style nobody applies is not a fix. The table above was re-measured after the fix.

**What this adds to §5, which is nothing.** Seven screen states by one machine on one build is not a conformance
finding and is not offered as one. The honest reading is the same as §1.1's: no failure was found by this method, at
this width, with this settle time, in these states. No screen reader and no assistive technology user was involved.

### 1.7 The workforce screens, measured on 1 November 2026 (requirement WF-H5)

The requirements list asks for the timesheet, leave and approval screens to be evaluated specifically, on a phone as
well as a desk, and this report had never named them. They were driven and measured on `m05-2026-11-01c`.

**The method.** The staff app was built from source and served as built, against the API and a freshly migrated and
seeded database, and driven in Chromium through Playwright at **1280 CSS pixels** and again at **320**. Gloria's account
was linked to an employee record and a leave approval was raised, so the screens had rows to show. In each state
axe-core **4.13.0** ran restricted to the WCAG A and AA tag sets (best-practice rules excluded, as in §1.3); every
visible focusable node was read for an accessible name; every target was measured against 24 by 24 CSS pixels; the page
was checked for horizontal scrolling and for exactly one level-1 heading; and the keyboard was walked 25 Tab stops,
recording any stop where focus showed no ring and, inside a modal dialog, any stop where focus escaped it.

**The states.** My Workspace: Overview, My Roster, the Add shift form, My Timesheets (with a day added at 320), My
Payslips, My Forms and Leave, the New request dialog empty and with a leave type chosen, and My Reviews. Approvals Inbox:
To decide, Raised by me, Delegations (whose form is on the page), Approval paths, and a pending leave approval selected.
People: Leave, Time and Attendance (and a timesheet week started), Rostering and Approvals. That is **20 states at 1280
and 19 at 320, 39 in all, and 4,459 focusable nodes**.

**What it found, and what was fixed.**

| Defect | Where | Fix |
|---|---|---|
| The week picker on My Timesheets had no accessible name (axe `select-name`) | My Workspace, My Timesheets, once a week exists | `aria-label="Timesheet week"` |
| **Every date and time field lost its focus ring at its last Tab stop.** The last stop inside a Chromium date or time box is its own calendar or clock button, and while that has focus the box matches neither `:focus` nor `:focus-visible`, so the global ring in `index.html` disappeared | Every timesheet clock-in and clock-out, the shift form, leave dates, delegation dates | A rule on `:focus-within` for date, time, month and week boxes holds the ring the whole time focus is inside |
| The fields of a leave or HR form, built from the form's own definition, had a visible label that was not tied to the control, so a screen reader announced "edit text" | New request dialog once a type is chosen; HR Forms | Each field takes its label as its accessible name, and required fields carry `aria-required` |
| Twenty-four further form controls had a visible label beside them that was not tied to them, or only a placeholder | Self-service roster, timesheet and acting forms; Rostering; HR Forms and its form designer | The label is the control's accessible name |
| The time, break and note boxes in each timesheet row had no name at all; a screen reader user could not tell Monday's clock-in from Friday's | Time and Attendance; My Timesheets | Each is named with its day and date, for example "Clock in, Monday 26/10/2026" |
| **A goal's progress slider could not be saved from the keyboard.** It saved on mouse release and touch end only | My Reviews | Also saved when an arrow, Home, End or Page key is released; named "Progress, " and the goal |

The sweep found the first two. The rest were found by reading every control on these screens after the sweep, because
most of them sit in forms and rows a sweep only reaches with data entered, which is the limit §7.1 describes. `db/staffnavtest.js` now fails the build if any control on these screens loses its name again, if the date and time ring rule is removed, or if the slider stops saving from the keyboard.

**After the fixes**, all 39 states measured **0 axe violating nodes, 0 focusable nodes with no name, 0 targets under
24 by 24, no horizontal scrolling at 320, one level-1 heading each, no Tab stop without a visible ring, and no escape
from the New request dialog**. axe left 2,061 results undecided, almost all of them colour contrast over layered
backgrounds, which §2.3 measures by other means for the staff app as a whole; they were not separately measured here.

**What this does not show.** It is one machine on one build, in Chromium only, at two widths. The approval drawer, the
Rostering new shift form and the 1280 timesheet with a day added were not reached by the driver and are covered only by
the control-by-control reading above. No screen reader was used, and no person who relies on assistive technology
tried to submit a timesheet, request leave or decide an approval. That test is the one that would show whether these
screens work in use, and it is recommended before this report is offered as evidence that they do.

## 2. Results

### 2.1 Automated rule checking, current build

axe-core 4.13.0, WCAG 2.0/2.1/2.2 A and AA tags only. Every figure is a **node** count: one element in one state.

#### Staff web application, the 289 menu-reachable screens

| | 2,800 ms settle | 4,500 ms settle (control run) |
|---|---|---|
| Screens swept | **289** | 288 destinations |
| DOM nodes across those screens | 223,227 | 223,978 |
| **Nodes tested by rule** | **467,467** | 468,931 |
| Passing nodes | 465,569 | 467,003 |
| **Violating nodes** | **0** | **0** |
| Incomplete nodes | 1,898 | 1,928 |
| Screens with zero violations | **289 of 289** | 288 of 288 |

**The 4,500 millisecond control run is reported because settle time has hidden a defect in this audit before** (§7.3). Waiting 60% longer on every one of the 288 destinations changed nothing: the same zero violations, the same zero unnamed controls, the same zero glyph-only names, the same zero information-carrying text below threshold, the same 288 distinct titles. That is evidence that 2,800 milliseconds is enough for the menu destinations. It is not evidence that it is enough everywhere, and §7.2 says so.

**All 1,898 incomplete results are `color-contrast`**; they were resolved by hand with the compositing measurement in §1.3 step 7 and are reported in §2.3. The 17 `aria-prohibited-attr` results the previous build produced on Requests Ratings are gone (§3.1). Rules producing a result per screen ranged from 23 to 31, with 33 to 40 inapplicable.

#### Staff web application, the states with no menu row

| State class | States | Nodes tested | Passing | **Violating** | Incomplete |
|---|---|---|---|---|---|
| Create-dialog sweep: every create control on every destination, then every tab inside each dialog, then every in-form action | **262** (112 dialogs over 105 destinations, 51 tab states, 99 action states) | 62,670 | 62,414 | **0** | 256 |
| Record-drawer sweep, on the same pattern | **186** | 44,974 | **44,711** | **0** | **263** |
| The same 107 create dialogs, **with the form filled in** | **107** | 21,918 | 21,798 | **0** | 120 |
| Hand-driven states: the venue editor and its seven tabs, the new-booking dialog and its venue list, a goods receipt, Requests Ratings, Encryption & Storage | **12** | measured | measured | **0** | 34 |
| The Screen / Field Builder overlay, on 4 of the 48 destinations that offer it | **4** | 1,491 | 1,460 | **0** | 31 |
| The knowledge-base Favourites panel, on 3 of the 4 destinations that offer it | **3** | not recorded | 4,546 | **0** | not recorded |
| The Change Password dialog, closed by Escape and by Cancel | 2 | measured | measured | **0** | 0 |
| Register row-action menus | **66** | measured | measured | **0** | 0 |

Every incomplete result in that table is `color-contrast`.

**The record-drawer row is the only one in that table that moved with the correction at §3.3.** Re-running that sweep in full on the fixed build reproduced the same **186** states, the same **189,908** DOM nodes and the same **44,974** nodes tested, with the same rule coverage (21 to 29 rules producing a result per state, 34 to 42 inapplicable) and the same **0** violating nodes. What changed is that the fifteen `color-contrast` results axe could not decide on the workflow step discs are now decided, and they pass: **278 incomplete became 263, and 44,696 passing became 44,711**.

**At 320 CSS pixels**, all 288 destinations were swept again: **7 violating nodes on 1 screen**, every one of them `color-contrast` on Deterioration Modelling, and every one of them disproved by measuring the composited render (§6.5).

#### Resident app (PWA)

| | |
|---|---|
| Screen states captured | **32** (19 in the drawer sweep, 13 detail screens) |
| DOM nodes across the drawer sweep | 11,439 |
| Nodes tested by rule (drawer sweep) | 3,266 (3,172 passing, **0 violating**, 94 incomplete) |
| Passing nodes (detail screens) | 3,661, **0 violating** |
| **Violating nodes, all states** | **0** |
| Screens with zero violations | **32 of 32** |

**Automated testing detects roughly a third of WCAG issues.** A clean axe run is a floor, not a conformance claim. Sections 2.2 to 2.5 are the measurements automation cannot make, and §5 is what is still wrong.

### 2.2 The accessibility tree

| Measurement | Staff (288 destinations) | Staff (create-dialog and record-drawer sweeps) | Resident (13 captures) |
|---|---|---|---|
| Tree nodes exposed | 367,432 (409,945 read) | 71,512 (132,632 read) | 2,459 |
| Captures with no heading | **0** | 37 of 112 create dialogs and 15 of 45 drawers (§6.14) | **0** |
| Captures with no `main` landmark | **0** | not applicable | **0** |
| Captures with more than one level-1 heading | **0** | not applicable | **0** |
| Captures with a skipped heading level | **0** | not applicable | **0** |
| **Focusable nodes whose computed name is empty, any role** | **0** (102,201 focusable nodes examined; the only unnamed ones are the 288 `main` landmarks, which do not need a name) | **0** (18,693 focusable nodes examined) | **0** |
| Focusable nodes with no role | **0** | **0** | **0** |
| Computed names carrying a private-use-area codepoint | **0** | **0** | **0** |
| Computed names made only of a glyph, on a focusable node | **0** | **0** | **0** |
| Captures with a live region present **before** any message | 288 of 288 | not applicable | present on the sign-in screen and on every screen that validates |
| Label in Name: controls with a visible text label and an overriding name, and mismatches | **1,165 examined, 0 mismatches** (§2.5) | included above | 0 mismatches |
| Visible content removed from the tree by `inert` or `aria-hidden` with nothing painted over it | **0** of 16 candidate blocks (§6.11) | not applicable | not applicable |
| Heading tree order compared with rendered position | matched on every screen compared by box model | not applicable | matched |

The resident app keeps previous screens mounted in the DOM: after fifteen navigations the DOM holds **1,320 nodes, 15 `<h1>` elements and 15 `main` landmarks**. The accessibility tree at that moment holds **one heading, one `banner` and one `main`**. The tree drops what the DOM keeps, which is the behaviour a screen-reader user depends on, and it was verified rather than assumed.

### 2.3 Contrast, measured on the composited render

**Staff application, all 288 destinations, all 262 create-dialog-sweep states and all 186 record-drawer-sweep states.** **320,754 text-bearing elements were examined and 2,696 fall below their threshold.** Each one was classified from the running DOM:

| Class | Nodes | What it is |
|---|---|---|
| Decoration | **2,208** | `aria-hidden="true"` on the element or an ancestor, so it carries no information and falls inside the "incidental / pure decoration" exception. The breadcrumb separator, at 2.556:1, is most of this. |
| Inside a disabled control | **488** | The "inactive user interface component" exception. Disabled pager and form buttons, down to 1.33:1. |
| **Neither** | **0** | **No text that carries information was found below its threshold anywhere this measurement reached.** The fifteen that were here when this report was last published, the workflow step numbers at 1.227:1, are corrected and now measure **4.716:1** on the same disc (§3.3). A zero in this row means not found by this measurement, in these states, at these widths. |

The narrowest ratio measured on any information-carrying text in the staff application is **4.507:1**, on a dashboard figure on Permits Dashboard; the narrowest inside a record drawer is **4.679:1**, on a workflow step's name; the signed-in user's name and role in the header measures **4.587:1**. Spot measurements, re-confirmed: the menu search placeholder **4.84:1**, the account disc **8.08:1**. Two of those clear 4.5:1 by less than a tenth, and the narrowest of them by seven thousandths, which is the margin the rounding error recorded at §7.3 lived inside, and is why every ratio here is given to three decimal places.

**Resident application**, 15 screens, measured at 390, 320 and 195 CSS pixels. **529 text elements examined at 390 and 320 pixels, 525 at 195; no text that conveys information failed at any width.** Eleven sub-threshold nodes, every one an `aria-hidden="true"` Ionicons glyph: six on Notification Settings at **4.377:1** and five unfilled rating stars on About at **1.131:1**. Both are decoration. The rating state those stars show is also carried in each button's accessible name, so it is not conveyed by colour alone.

### 2.4 Reflow and zoom

Measured on **all 288 staff menu destinations** at each width, not a sample, and with the same 2,800 millisecond settle as the rest of this round.

| | 320 CSS px | 200% zoom (640 CSS px) |
|---|---|---|
| Screens measured | **288** | **288** |
| Widest document produced | **320 px** | **640 px** |
| Make the **page itself** scroll sideways | **0** | **0** |
| Lose content past the right edge with **no route to it** | **0** | **0** |
| Screens with a panel or table scrolling sideways inside its own box | 195 | 114 |
| Of those boxes, ones with no keyboard route into them | **0** | **0** |

Two-dimensional scrolling is confined to the boxes above, which is what 1.4.10 permits, and every one of those boxes is reachable from the keyboard, either because it holds a focusable control or because it carries a tab stop and a name of its own.

**The desktop layout is unchanged**, measured element by element at 1440 CSS pixels against the build this report described yesterday, with both builds served at once:

| | |
|---|---|
| Screens compared | **288 of 288** |
| Identical layout signature (tag, class and rounded rectangle of every visible element inside `#lg-main`) | **288 of 288** |
| Identical screenshot | 273 of 288 |
| Page scrolls sideways at 1440 px | **0 in either build** |
| Change in the number of tab stops inside `main` | **0 on every screen** |
| Screens where the current build has gained a marked scroll box | **0** |

The 15 screens whose pixels differ have identical layout signatures. They are the screens carrying a clock, a pulsing status dot or a live dashboard figure.

**Resident application**, 15 destinations: at 390 and at 320 CSS pixels, **0 screens scroll sideways and 0 lose content**. At 195 CSS pixels (200% zoom of a 390px phone), **0 screens scroll sideways**; one node passes the right edge on About and it is a decorative `aria-hidden` star glyph, not content.

### 2.5 Keyboard, focus and forms

| Measurement | Result |
|---|---|
| **Dialogs and drawers opened with the keyboard** | **152**: 107 create dialogs and 45 record drawers, each opened by focusing the trigger and pressing Enter. **152 of 152** are named in the accessibility tree, **152 of 152** are `aria-modal="true"`, **152 of 152** move focus inside, **152 of 152** close on Escape, and **152 of 152** make every focusable element outside them `inert` (54,459 outside elements, 54,459 inert). |
| **Tab containment** | **0 escapes in 25 presses** in every one of the 152 states. 3,800 Tab presses in total, none of which left a dialog. |
| **Focus return from those 152** | **149 return focus to the control that opened them. 0 land on `<body>`.** The three that do not (Event Types, Facility Types, Venue Types) land on the `main` landmark, because the register behind them reloads as the dialog closes and the trigger is momentarily unfocusable; that is the designed last-resort fallback and it is discussed at §6.9. |
| Staff Change Password dialog | **Correct, including focus return.** Named "Change your password", `aria-modal="true"`, focus moves in, a heading inside, **350 of 350 outside elements `inert`**, **0 Tab escapes in 30**, 0 axe violations, and focus returns to the account menu button **both when it is closed with Escape and when it is closed with its own Cancel button**. |
| Staff Screen / Field Builder overlay | **Correct, measured on 4 destinations.** Its trigger is offered on 48 (§7.2) and is `position: fixed`, which is why no sweep had opened it and it was driven by hand. Named "Design this screen", `aria-modal="true"`, focus moves in, one level-1 heading of its own, its own document title, **all 353 to 358 focusable elements outside made `inert`**, **0 Tab escapes in 30**, 0 axe violations, 0 unnamed controls, Escape closes and focus returns to the trigger. |
| Knowledge-base Favourites panel | Opens on Enter, **moves focus into its own filter box**, the keyboard reaches the panel, 0 axe violations, 0 unnamed controls. Its trigger carries no `aria-expanded`, which is recorded at §6.16. |
| Register row-action menus | **66 found, 66 correct.** Every one opens on Enter as a `role="menu"`, is named, moves focus to the first item, responds to ArrowDown, sets `aria-expanded="true"` on its trigger, closes on Escape and returns focus to the trigger. **0 menu items with no name.** |
| Staff controls with `cursor: pointer` and no keyboard route | **0 on the Home dashboard** (25 focusable, named tiles). Every clickable row on the registers that have them carries a focusable, named "Open …" control in the row itself. **Every scrolling box this round opened has a keyboard route**, including the typeahead suggestion lists that had none in the previous build (§3.1). |
| Resident drawer | `role="dialog"`, `aria-modal="true"`, named "Main menu", containing a `role="menu"` named "Council services" with **all 16 `menuitem` elements inside it**, one heading, **0 Tab escapes in 30**, Escape closes and returns focus to "Open the menu". |
| Resident action sheet | Named for the request it belongs to, one level-2 heading, items are `menuitem`, the unavailable one carries `aria-disabled="true"` and says why, **one dialog in the tree**, **0 Tab escapes in 20**, Escape closes. |
| Live region before its message | **Present and empty before, populated after.** On the staff sign-in screen the tree holds a `role="alert"` / `aria-live="assertive"` region and two polite `role="status"` regions **before any error exists**; after a refused sign-in the assertive one carries "Incorrect username or password" and no new region was created. Every one of the 288 staff destinations carries at least one live region in the tree before any message exists. |
| `aria-invalid` and `aria-describedby` | Staff sign-in: `aria-describedby="lg-signin-error"` is present on both fields **before** submission, and `aria-invalid` goes from absent to `"true"` on both after a refused sign-in. Resident sign-in: `aria-describedby` set to the error region and `aria-invalid="true"` on both fields after failure. |
| Form controls with no programmatic name | **0 on all 289 menu-reachable screens, 0 in all 262 create-dialog-sweep states, 0 in all 186 record-drawer-sweep states, 0 in the 107 filled create dialogs, and 0 in the hand-driven states.** |
| Document titles, staff | **288 distinct across 288 destinations**, plus a distinct title on the sign-in screen and a distinct title on the Screen / Field Builder overlay. No duplicates, at either settle time. |
| Document titles, resident | Distinct on every screen audited, and **correct on the way back**: Home to Notifications to Back restores the Home title with an `<h1>` of "Home". |
| Skip link, staff | The first tab stop, "Skip to main content", 172 by 37 pixels; activating it moves focus to `<main id="lg-main">`, verified by reading `document.activeElement`. |
| Label in Name (2.5.3) | Staff: **1,165 operable controls that carry a visible text label and a name that overrides it** were compared across all 288 destinations, where the visible label is a button's, link's or tab's own text, or a form control's `<label>` with the control's own options excluded from it. **0 mismatches.** A deliberately wider rule, which also treats the text sitting beside a control as its label, examines 1,260 controls and reports 66 mismatches; **every one of the 66 was read, and not one is a control whose visible label is missing from its name.** They are a `<select>`'s option list, a Kanban card's body text, a hint paragraph, a status chip or the word "or" being taken for a label. See §7.3 for why this number is 1,165 and not the 98,925 an earlier version of this report quoted. |
| Target size (2.5.8) | Staff: **100,719 targets measured across 288 destinations; 354 are under 24 by 24 CSS pixels; 3 were flagged by the geometric spacing test and all 3 are exempt**, being a native file input whose size the browser controls and two checkboxes inside a register that a full-screen overlay is painted over (§6.13). Resident: **154 targets, 13 under 24 pixels** (twelve switches on Notification Settings at 40 by 20, and one "Remove" control at 51 by 15 on the noticeboard screen); **0 fail the spacing exception**. One further staff result, in a transient state, is taken apart at §6.17. |
| Focus Not Obscured (2.4.11) | Staff: **438 elements focused across 14 screens; 1 flagged and disproved.** The flagged control is a "Row actions" button on Search Customers; reached directly and hit-tested at five points, the button itself is returned at every point, and the flag is an artefact of this report's own sampling rule (§6.6). Resident: 0 obscured (§6.6). |
| Dragging Movements (2.5.7) | Staff: the dashboard tab strip is the only draggable thing (15 draggable tabs), and it reorders with **Ctrl+Shift+Left / Ctrl+Shift+Right**, verified by pressing Ctrl+Shift+Right and reading the order back as changed, and with explicit "Move Accounts Payable left" and "Move Accounts Payable right" buttons. The Kanban board's **40 draggable cards each carry a named `<select>`**, for example "Move request 1037 to another stage". Resident: 0 draggable elements, 0 range inputs, 0 non-default `touch-action`. |
| Accessible Authentication (3.3.8) | Paste is blocked on no field in either application, verified by dispatching a paste event at every input and reading `defaultPrevented`. Staff sign-in declares `username` and `current-password`; the resident app declares `email`, `current-password` and `new-password`. **0 per-character code boxes.** |
| Text Spacing (1.4.12) | Staff: 14 screens under the test stylesheet (line height 1.5, letter spacing 0.12em, word spacing 0.16em, paragraph spacing 2em), **0 screens gained horizontal page scroll and 0 blocks were newly clipped**. Resident: the app's internal scroller grows and nothing is clipped, with no new horizontal scroll. |
| Focus visibility (2.4.7) | Staff: a 3px `:focus-visible` ring; **0 of 438 elements focused across 14 screens had no indicator**. Resident: 0 of 30 had no indicator, but the indicator is Chromium's, not the application's (§6.2). |

---

## 3. What was fixed, with the measurement

### 3.1 The three defects this report listed as open yesterday

All three are closed. **"Was" is a measurement, not a quotation.** The build this report described yesterday was served alongside the current one on a second port, and driven by the same scripts in the same session, so every "was" figure below was taken today on that build rather than copied from the earlier document.

| Sweep | Yesterday's build, measured today | This build, measured today |
|---|---|---|
| **Focusable nodes with no accessible name**, create-dialog sweep (262 states) | **81** | **0** |
| **Focusable nodes with no accessible name**, record-drawer sweep | **4** | **0** |
| **Focusable nodes with no accessible name**, the hand-driven states | **17** | **0** |
| **Focusable nodes with no accessible name**, 288 destinations and 107 filled create dialogs | 0 | **0** |
| **axe violating nodes**, create-dialog sweep | **83** (`select-name` 39, `label` 42, `scrollable-region-focusable` 2) | **0** |
| **axe violating nodes**, record-drawer sweep | **4** (`select-name` 2, `label` 2) | **0** |
| **axe violating nodes**, the hand-driven states | **18** (`label` 16, `select-name` 1, `scrollable-region-focusable` 1) | **0** |
| **axe violating nodes**, 107 filled create dialogs | **10** (`scrollable-region-focusable` 8, `target-size` 2) | **0** |
| **axe incomplete `aria-prohibited-attr`**, 288 destinations | **17**, all on Requests Ratings | **0** |

The hand-driven states overlap the drawer sweep in one place, a purchase order's goods receipt, so the two unnamed controls there are counted in both rows.

The individual fixes, each measured on both builds today:

| What it is | Was | Is now |
|---|---|---|
| The permission matrix in the **Add role** dialog on Users & Roles: one `<select>` for each of the twenty modules the product has, with the module name in a `<div>` beside it and associated with nothing | **20 controls with no accessible name**, 20 `select-name` violations | **named**, each one "&lt;module&gt; access level", the module's own visible words first |
| The **opening and closing time of each of the seven days** in the venue hours editors, on Browse Venues & Fields and Master Venues & Fields, in the create dialog and again in the venue editor reached from a row's Edit control | **42 unnamed `<input type="time">` in the create dialogs and 14 more plus a "Copy hours from" chooser in the editor** | **named**, and 0 unnamed anywhere in those states |
| The **status chooser that appears once an application is lodged**, on the seven planning registers | **7 controls with no accessible name** | **named** |
| The **instalment frequency chooser** on each line added in the Hardship & Remission dialog | **unnamed on every line added** | **named** |
| The **location chooser on the Intake Fields tab** of Manage Request Types and Manage Councillor Request Types, in the create dialog and again in the record drawer | **4 controls with no accessible name** | **named** |
| The **received-quantity box on each purchase order line** in a goods receipt | **2 controls with no accessible name** | **named**, each one "Quantity received, &lt;line description&gt;" |
| The **venue list in the New venue booking dialog**: a box 260 pixels tall that scrolls, with nothing focusable in it and no tab stop of its own | **no `role="listbox"` in the page at all**; axe reported `scrollable-region-focusable`; an arrow-key walk produced nothing | **a `listbox` of 6 `option` rows**, scroll height 282 against a visible height of 258; arrowing to the last venue **scrolls the box** (scroll top 0 to 24), keeps the highlighted row inside the box, sets `aria-activedescendant`, and Enter selects it |
| The **conversion batch size on Encryption & Storage**, whose `aria-label` overrode a visible label reading "Files per pass" | **1 Label in Name mismatch of 12 controls examined on that screen** | **0 of 12**; the name now begins "Files per pass" and explains itself after that |
| The **star strings that label the rows of the rating distribution** on Requests Ratings | **17 plain `<span>` elements carrying an `aria-label` ARIA does not allow there**; the tree exposed **17 generic nodes carrying a computed name**; axe reported `aria-prohibited-attr` 17 times | **17 `<span role="img">`**; the tree exposes them as **named `image` nodes**, **0 generic nodes carry a name**, and **axe reports no `aria-prohibited-attr` at all** |

**The typeahead lists.** Eight of the ten axe violations in yesterday's filled-dialog sweep were `scrollable-region-focusable` on suggestion lists that a keyboard could not reach: the customer typeahead, the property typeahead, the planning and permit pickers and the venue picker. They now share one implementation, `useSuggestionKeys`, exported from `apps/web/src/a11y.ts` and used at **seven call sites in six files**, which render a suggestion list at **seventeen places in the product**. It gives each list Down, Up, Enter and Escape, marks the text box as a `combobox` that owns the list, marks the list as a `listbox` of `option` rows, and scrolls the highlighted option into view. axe stops reporting those lists not because the rule was dodged but because its own matcher excludes a combobox popup by design (`scrollable-region-focusable-matches` returns false for one), which is the correct pattern: the list is not a tab stop because the combobox owns it, and the keyboard route is the arrow keys on the text box. That the route exists was measured by pressing the keys, not inferred from the markup.

### 3.2 Earlier fixes, re-confirmed in this build

| Was | Is now, measured |
|---|---|
| The Screen / Field Builder overlay had 21 violating nodes, no heading of its own and the register's document title. | **0 violating nodes** on the 4 destinations it was measured on, its own `<h1>` and title, every outside element `inert`, 0 Tab escapes in 30, Escape closes it and focus returns to the trigger. |
| One hundred and eight computed names on menu destinations were a bare glyph. | **0 across all 288 destinations**, 367,432 exposed nodes read, and 0 again in the 4,500 millisecond control run. |
| Fifty-three empty `<option>` elements were named only by a dash. | **0 anywhere this round reached.** |
| The Change Password dialog dropped focus to `<body>`. | **Focus returns to the account menu button**, whether the dialog is closed with Escape or with its own Cancel button. |
| Reflow: 82 of 288 screens made the page scroll sideways at 320px and 24 lost content. | **288 of 288 reflow cleanly at 320 CSS pixels and at 200% zoom**, with the desktop unchanged (§2.4). |
| Three duplicated document titles across 292 screens, and a duplicate menu row. | **288 distinct titles across 288 destinations**, no duplicates. |
| Records Mapping nested a checkbox inside the row-open button: 75 violating nodes. | **0 violating nodes** on that destination. |
| Three controls on the Home dashboard tab strip were fully obscured when focused. | **0 of 438 elements focused across 14 screens are obscured**, once the one flagged result is hit-tested (§6.6). |
| Resident calendar: 26 of 30 day cells were focusable radios with no disabled state. | **0 unnamed controls and 0 violations** on the waste-booking calendar, with the unavailable cells carrying their reason in the name. |
| 100 dashboard tiles on Home were mouse-only. | **0 controls with `cursor: pointer` and no keyboard route on Home.** |
| Five bespoke row-action menus had no keyboard contract. | **66 of 66** are a `role="menu"` with a full keyboard contract and focus return. |
| The menu search placeholder measured 1.30:1; the account disc 4.15:1. | **4.84:1** and **8.08:1**. |
| Resident: 263 computed names were polluted by private-use-area glyphs. | **0 private-use-area codepoints in any resident capture.** |
| Resident: 17 `menuitem` elements had no `menu` parent; action sheets were unnamed. | The drawer is a named `role="dialog"` holding a `role="menu"` named "Council services" with **16 of 16 menuitems inside it**; the action sheet is named, has a heading, and is one dialog in the tree. |
| The status chips "In progress" and "outstanding" measured 4.496:1 and 4.495:1, and `chipColors()` decided the question in unrounded floating-point channels while shipping rounded bytes. | **No information-carrying text on any of the 288 destinations or any create-dialog state is below its threshold**, and the narrowest information-carrying ratio measured on a destination is 4.507:1. |

### 3.3 The workflow step numbers in the service-request record drawer

**This is the defect this report carried as open at §5.1 until today, and it is closed.** It is written up here, at the same length it had as a defect, rather than deleted, because what it demonstrates about the method matters more than the defect did: it was found only when a round of this audit finally measured composited contrast in a state two interactions inside a record drawer, and it had survived every round before that. §7.1 and §7.3 keep that argument, and neither entry is removed by this fix.

Open any service request from a register and choose its **Workflow** tab. The request's workflow is drawn as a list of steps, each with a numbered disc beside the step's name. The disc for the step the request is currently on is the brand colour with white text. Every other disc is `#e6e8ec`, and its number was white as well.

| | Was, measured today | Is now, measured today |
|---|---|---|
| The number on a step the request is **not** currently on | **1.227:1** | **4.716:1** |
| Its declared colour | `rgb(255,255,255)` | `rgb(95,102,114)`, the product's muted-text token `MUT` |
| The surface it composites onto | `rgb(230,232,236)` | `rgb(230,232,236)`, **unchanged** |
| The number on the **current** step | 7.637:1, white on the brand colour | **7.637:1**, unchanged |
| Required ratio (12px at weight 700) | 4.5:1 | 4.5:1 |
| **Step numbers below their threshold**, across the five registers | **15** | **0** |
| Step discs measured, current and not current | 20 | 20 |
| Registers measured | Search, Possible Claims, Possible Hazards, Requests Created By All Staff, Requests Created By Customers | the same five |

**How both figures were taken.** The current source was built into a scratch directory outside the repository and served. The previous colour was then restored in a **copy** of that source, also outside the repository, built into a second scratch directory and served beside the first on another port. One script drove both, opening each drawer by focusing its row's Open control and pressing Enter, choosing the Workflow tab, waiting 2,800 milliseconds and measuring the composited render. Both were served against one API on a second throwaway database (`lgerp_a11ystep`, the same 252 migrations and 109 seed files, dropped afterwards), which reported `build: a11y-reaudit-2026-09-16a` at `/health` throughout. That the second build really is the artefact this report measured before is not asserted but checked: its JavaScript bundle hashes to SHA-256 `019a0ab703971eb960eb6c799a6cf1ebf7e7667f7553ca012f1942da26d815c1`, which is the bundle the previous round measured, byte for byte.

**Measuring only the failures would not have shown this closed.** A number that has stopped failing and a number that has stopped being drawn look identical in output that lists only sub-threshold elements, which is what the script that found the defect produced. All twenty discs across the five drawers were therefore measured and are reported above, current and not current, so that the current step is shown to be still legible rather than assumed to be.

**Nothing else moved.** The record-drawer sweep was re-run in full on the fixed build: the same **186** states, the same **189,908** DOM nodes, the same **95,639** text elements examined, **0** axe violating nodes, and **877** elements below threshold against the previous **892**, the difference being exactly these fifteen, with the decoration count (**818**) and the disabled count (**59**) unchanged. The narrowest information-carrying ratio inside a record drawer is now **4.679:1**, on a workflow step's name. The other two sweeps were re-run in full as well, to check that nothing had moved somewhere the change had no business reaching: the 288-destination sweep returned **0** violating nodes, **0** information-carrying text below threshold and the same narrowest information-carrying ratio of **4.507:1**, and the 262-state create-dialog sweep returned **0** violating nodes, **0** unnamed focusable nodes and the same **998** sub-threshold elements as before, decoration **813** and disabled **185**, with no information-carrying text among them. Across all **736** states re-measured on the fixed build, axe restricted to the WCAG 2.0/2.1/2.2 A and AA tag sets **reports no violating node of any rule and no rule that was not already reported**, and **no information-carrying text anywhere is below its threshold**. The desktop layout is unchanged: the tag and the rounded rectangle of **every one of the 217 elements** laid out inside the five open drawers at 1440 CSS pixels is identical between the two builds. Only a colour changed.

**Source.** `apps/web/src/ServiceRequestsWorkspace.tsx`, the `tab === 'workflow'` block. `Wizard.tsx` carried the identical pattern and was corrected the same way in an earlier round, by darkening the **number** rather than the disc, so the strip still reads as done, current and to come, and the current step is still white on the brand colour.

**What is still not known.** 4.716:1 clears 4.5:1 by about two tenths, on a 12px numeral inside a 24 pixel disc. It is a pass by measurement, taken in a headless browser at device scale factor 1. Whether a low-vision officer finds it legible on a council monitor is a question this method cannot answer, and it stays on the list at §7.4.

---

## 4. WCAG 2.2 Level AA, criterion by criterion

**Conformance levels**, following the standard ACR vocabulary:

- **Supports**: the functionality has been tested by the methods in §1 and no failure was found.
- **Partially Supports**: some functionality does not meet the criterion.
- **Does Not Support**: the majority of functionality does not meet the criterion.
- **Not Applicable**: the criterion does not apply to this product.
- **Cannot Evaluate**: this method could not decide, and says so rather than guessing.

Where a criterion is marked **Supports**, read it as: *no failure was found by the methods in §1, which did not include a screen reader.* See [Limitations](#7-limitations-what-this-report-does-not-cover).

Positions are given for each application separately where they differ, because a council buying only the resident app should not inherit a staff-app defect.

### 4.1 Perceivable

| # | Criterion | Level | Staff | Resident | Basis |
|---|---|---|---|---|---|
| 1.1.1 | Non-text Content | A | **Supports** | **Supports** | **0 glyph-only names and 0 private-use-area codepoints** in any of the 843 staff captures or the 13 resident tree captures. Decorative icons carry `aria-hidden`. The star strings on Requests Ratings, which last round sat on a generic element, are now `role="img"` and are exposed as named image nodes (§3.1). |
| 1.2.1 to 1.2.5 | Audio and video | A/AA | **Not Applicable** | **Not Applicable** | Neither application contains audio, video or any time-based media. |
| 1.3.1 | Info and Relationships | A | **Supports** | **Supports** | Every one of 288 destinations, the named overlays and 32 resident states exposes exactly one level-1 heading and a `main` landmark, with no skipped levels; registers are real `<table>` markup with `<thead>`, `<th>` and `aria-sort`, and the tree was confirmed to contain the table, its rows, its cells and its column headers. The grids whose row and column labels were associated with nothing, including the role permission matrix and the venue opening-hours grid, are named in this build (§3.1). |
| 1.3.2 | Meaningful Sequence | A | **Supports** | **Supports** | Tree order compared against rendered rectangles obtained from `DOM.getBoxModel`. Heading order matched rendered order on every screen compared. The register pager is discussed at §6.1. |
| 1.3.3 | Sensory Characteristics | A | **Supports** | **Supports** | No instruction found that relies on shape, size or position alone. |
| 1.3.4 | Orientation | AA | **Supports** | **Supports** | Neither application locks orientation. The resident manifest declares `portrait` and the browser does not enforce it on the served PWA. |
| 1.3.5 | Identify Input Purpose | AA | **Supports** | **Supports** | Staff sign-in declares `username` and `current-password`, read off the running DOM; change-password declares `current-password` and `new-password`. Resident: `email`, `current-password`, `new-password`, and the five `cc-*` card purposes. |
| 1.4.1 | Use of Colour | A | **Supports** | **Supports** | Status is carried by a text label inside every chip. Errors carry words as well as red. Calendar availability is stated in the cell's accessible name and in its disabled state. The resident rating stars carry their value in the button name. The workflow step discs corrected at §3.3 were a contrast failure, not a use-of-colour one: the step's name and its "Current" chip sit beside the disc, and they still do. |
| 1.4.2 | Audio Control | A | **Not Applicable** | **Not Applicable** | No audio. |
| 1.4.3 | Contrast (Minimum) | AA | **Supports** | **Supports** | Measured on the composited render across 288 destinations, 262 create-dialog-sweep states and 186 record-drawer-sweep states: **320,754 text elements examined, 2,696 below threshold, and every one of them either `aria-hidden` decoration or inside a disabled control**. **No text that carries information was found below its threshold.** The fifteen workflow step numbers this report recorded at **1.227:1** now measure **4.716:1** (§3.3). The narrowest information-carrying ratio measured anywhere in the staff application is 4.507:1, which clears the threshold by seven thousandths; §7.3 records what happened the last time a margin of that size was reported to two decimal places. Resident: 0 failures across 15 screens at three widths. Read this "Supports" the way §4 defines it: no failure was found by the methods in §1, which did not include a screen reader or a low-vision user. |
| 1.4.4 | Resize Text | AA | **Supports** | **Supports** | Staff: at a 640 CSS pixel layout viewport, **288 of 288 screens** keep all content reachable with no sideways page scroll. Resident: nothing lost at 195 CSS pixels. |
| 1.4.5 | Images of Text | A | **Supports** | **Supports** | None found. Logos are inline SVG with text alternatives. |
| 1.4.10 | Reflow | AA | **Supports** | **Supports** | Staff: at 320 CSS pixels, **288 of 288 screens** fit the viewport, with two-dimensional scrolling confined to the 195 screens that hold a wide table, inside that table's own box, every one of which is reachable from the keyboard. Resident: 0 and 0. |
| 1.4.11 | Non-text Contrast | AA | **Supports** | **Supports** | Focus indicators and control borders meet 3:1 on both the white content area and the teal chrome. The resident app's unfilled rating stars render at 1.131:1 against their card; they are a state indicator whose state is also in the control's name, and they are recorded in §2.3 rather than claimed as a pass by silence. |
| 1.4.12 | Text Spacing | AA | **Supports** | **Supports** | Measured under the standard injected stylesheet on 14 staff screens: no new horizontal scroll and no newly clipped block. Resident: nothing clipped, no new horizontal scroll. |
| 1.4.13 | Content on Hover or Focus | AA | **Supports** | **Supports** | Hover reveals only styling changes and native `title` tooltips. The row-action menu is dismissible with Escape and does not disappear on pointer movement. |

### 4.2 Operable

| # | Criterion | Level | Staff | Resident | Basis |
|---|---|---|---|---|---|
| 2.1.1 | Keyboard | A | **Supports** | **Supports** | Every control on the screens walked was reached and operated, all 152 dialogs and drawers were opened and closed from the keyboard alone, all 66 row-action menus were driven from the keyboard, and at 320 CSS pixels every one of the 195 sideways-scrolling boxes has a keyboard route. The suggestion lists that had no keyboard route in the previous build now take Down, Up, Enter and Escape, verified by pressing them (§3.1). |
| 2.1.2 | No Keyboard Trap | A | **Supports** | **Supports** | 3,800 Tab presses inside 152 dialogs and drawers produced **0 escapes and 0 traps**; every one closes on Escape. No trap found in the staff shell, the Favourites panel, the resident drawer or the resident action sheet. |
| 2.1.4 | Character Key Shortcuts | A | **Not Applicable** | **Not Applicable** | Neither application implements single-character shortcuts. |
| 2.2.1 | Timing Adjustable | A | **Supports** | **Supports** | No content time limit found. |
| 2.2.2 | Pause, Stop, Hide | A | **Supports** | **Supports** | Nothing auto-updates, blinks or scrolls. |
| 2.3.1 | Three Flashes | A | **Supports** | **Supports** | Nothing flashes. |
| 2.4.1 | Bypass Blocks | A | **Supports** | **Supports** | Staff: the skip link is the first tab stop and moves focus into `<main id="lg-main">`, verified by activating it and reading `document.activeElement`. Resident: `banner` and `main` on every audited screen. |
| 2.4.2 | Page Titled | A | **Supports** | **Supports** | Staff: 288 distinct titles across 288 destinations, at both settle times, plus distinct titles for the sign-in screen and the Screen / Field Builder overlay. Resident: distinct on every screen, and correct on the way back. |
| 2.4.3 | Focus Order | A | **Supports** | **Supports** | Staff: **152 of 152** dialogs and drawers contain focus completely and move focus inside; **149 of 152** return focus to the control that opened them and **0 of 152** leave focus on `<body>`. The three exceptions land on the `main` landmark, which is announced and is in the content, not above the whole menu; they are recorded as an observation at §6.9 rather than as a failure. Resident: focus enters and returns from the drawer and the action sheet with zero escapes. |
| 2.4.4 | Link Purpose (In Context) | A | **Supports** | **Supports** | No bare "click here". No icon-only control anywhere this round reached is without a name. |
| 2.4.5 | Multiple Ways | AA | **Supports** | **Supports** | Staff: every screen is reachable from the left menu and its search box; most registers also from a Home dashboard shortcut and from record cross-links. Resident: the drawer, the Home tiles and cross-links. |
| 2.4.6 | Headings and Labels | AA | **Supports** | **Supports** | Staff: headings and labels describe their content. 37 create dialogs and 15 record drawers carry no heading at all, which is not a failure of this criterion and is recorded at §6.14. Resident: every visible input on 32 states carries an `aria-label`; 0 unnamed. |
| 2.4.7 | Focus Visible | AA | **Supports** | **Supports** | Staff: a 3px `:focus-visible` ring; 0 of 438 elements focused across 14 screens had no indicator. Resident: 0 of 30 had no indicator, but the indicator is Chromium's, not the application's (§6.2). |
| 2.4.11 | Focus Not Obscured (Minimum) | AA **(2.2)** | **Supports** | **Supports** | Staff: 438 focused elements, 1 flagged and disproved by hit-testing (§6.6). Resident: 0 obscured. |
| 2.5.1 | Pointer Gestures | A | **Supports** | **Supports** | No multipoint or path-based gesture. |
| 2.5.2 | Pointer Cancellation | A | **Supports** | **Supports** | Actions fire on the up event. |
| 2.5.3 | Label in Name | A | **Supports** | **Supports** | Staff: 1,165 operable controls carrying a visible text label and an overriding accessible name were compared across all 288 destinations. **0 mismatches.** The wider rule's 66 results were all read and none is a failure (§2.5). Resident: no mismatch found. |
| 2.5.4 | Motion Actuation | A | **Not Applicable** | **Not Applicable** | No device-motion input. |
| 2.5.7 | Dragging Movements | AA **(2.2)** | **Supports** | **Supports** | Staff: the dashboard tab strip reorders with Ctrl+Shift+Arrow, verified by pressing it and reading the order back, and with explicit move-left and move-right buttons; all 40 Kanban cards carry a named `<select>` that moves them between stages. Resident: no draggable element, no range input, no custom `touch-action`. |
| 2.5.8 | Target Size (Minimum) | AA **(2.2)** | **Supports** | **Supports** | Staff: 100,719 targets measured across 288 destinations, 354 under 24 by 24 CSS pixels, 3 flagged by the geometric spacing test and all 3 exempt (§6.13). One further result, produced only while a typeahead popup is open, is taken apart at §6.17 and is an artefact of the rule rather than a change in what a person can hit. Resident: 154 targets, 13 under 24 pixels, 0 failing. |

### 4.3 Understandable

| # | Criterion | Level | Staff | Resident | Basis |
|---|---|---|---|---|---|
| 3.1.1 | Language of Page | A | **Supports** | **Supports** | `<html lang="en-AU">` in both, read off the running DOM. The resident manifest declares `lang: en-AU` and `dir: ltr`. |
| 3.1.2 | Language of Parts | AA | **Not Applicable** | **Not Applicable** | English throughout. |
| 3.2.1 | On Focus | A | **Supports** | **Supports** | Focus alone never changes context. |
| 3.2.2 | On Input | A | **Supports** | **Supports** | Changing a filter re-filters a list in place. Forms submit on an explicit control. |
| 3.2.3 | Consistent Navigation | AA | **Supports** | **Supports** | The staff left menu and its ordering are identical on every screen; the resident drawer is identical on every screen. |
| 3.2.4 | Consistent Identification | AA | **Supports** | **Supports** | The same action carries the same label and icon throughout. The resident app's two kinds of switch, native and custom, both take Enter and Space. |
| 3.2.6 | Consistent Help | A **(2.2)** | **Supports** | **Supports** | Only one help mechanism was found in the staff app, the Knowledge Base, measured in the same position on every screen sampled. The resident app repeats no help mechanism. The criterion is therefore satisfied, though vacuously rather than well; see §6.4. |
| 3.3.1 | Error Identification | A | **Supports** | **Supports** | Errors are described in words, never by colour alone, tied to their fields with `aria-describedby`, and the offending field is marked `aria-invalid`. Verified before and after on the staff sign-in screen and on the resident sign-in screen. |
| 3.3.2 | Labels or Instructions | A | **Supports** | **Supports** | Staff: **every form control in every state this round opened has a programmatic name**, across 289 menu-reachable screens, 262 create-dialog-sweep states, 186 record-drawer-sweep states, 107 filled create dialogs and the hand-driven states. Resident: 0 unnamed inputs across 32 states. |
| 3.3.3 | Error Suggestion | AA | **Supports** | **Supports** | Messages say what to do, for example "Enter an account code. It is what journal lines post to." |
| 3.3.4 | Error Prevention (Legal, Financial, Data) | AA | **Supports** | **Supports** | Financially significant actions are confirmed before they commit and are reversible or reportable afterwards. |
| 3.3.7 | Redundant Entry | A **(2.2)** | **Supports** | **Supports** | Wizards carry earlier answers forward and repopulate every field when a draft is reopened; the draft-preservation rule is separately covered by the automated suite. The resident app pre-fills the signed-in person's own details. Card re-entry is the security exception the criterion allows. |
| 3.3.8 | Accessible Authentication (Minimum) | AA **(2.2)** | **Supports** | **Supports** | Paste is blocked on no field in either application, verified by dispatching a paste event at every input. Correct `autocomplete` on every password field. No per-character code boxes. Single sign-on is offered as an alternative route that avoids the memory test entirely. |

### 4.4 Robust

| # | Criterion | Level | Staff | Resident | Basis |
|---|---|---|---|---|---|
| 4.1.2 | Name, Role, Value | A | **Supports** | **Supports** | Staff: **0 unnamed focusable nodes and 0 glyph-only names in every state this round opened**, 126,234 focusable tree nodes examined with no role filter across the destinations, both sweeps and the filled dialogs, with every dialog, menu, switch, sort control and `aria-expanded` verified present **and updating**, except the Favourites trigger recorded at §6.16. Resident: 0 unnamed, 0 role-less, 0 glyph names, and the drawer, sheet, switches, disclosure, radio groups and calendars verified. |
| 4.1.3 | Status Messages | AA | **Supports** | **Supports** | Every one of 288 staff destinations carries a live region in the accessibility tree **before** its message exists, with the right politeness, and the staff sign-in screen was captured before and after a refused sign-in to show the message populating the region that was already there rather than creating one. The resident sign-in screen behaves the same way. One observation, not a claimed failure, at §6.4. |

*(4.1.1 Parsing was removed from WCAG in 2.2 and is not reported.)*

---

## 5. What is still wrong

**Nothing was found.** That is the whole of this section, and it is deliberately not the sentence a reader may want it to be.

### 5.1 No open defect

The defect this section carried when this report was last published, three workflow step numbers in every service-request record drawer rendering at **1.227:1**, has been fixed. The same fifteen numbers measure **4.716:1** on the same disc, the current step is still white on the brand colour at **7.637:1**, and the before and after were both measured today, on both builds, on the composited render, by one script driving the two builds side by side (§3.3).

**No failure of any criterion in §4 was found by any measure in this report.**

### 5.2 What that sentence means, and what it does not

**It is a statement about this method, not about this product.** It means: no failure of the kinds this method can detect, at these widths, with this settle time, in these states, on this build. It is **not** a statement that LGERP conforms in use. It is **not** a statement that a person using assistive technology can complete a task in it. **No screen reader was used and no assistive technology user was involved at any point** (§7.1).

**An empty §5 is the least informative this report has ever been, not the most reassuring.** Every earlier version of this document also had a §5 that was empty of whatever the next widening went on to find, and each of those versions said "Supports" in rows that the next round had to reopen. The method has now been widened seven times, and **each of those seven widenings found defects that the round before it had reported as clean** (§7.1). The most recent of the seven is the very defect this section carried until today, which sat in the product through every earlier round of this audit, each of which reported nothing wrong with it.

**The right inference is therefore that an eighth widening will probably find something as well.** §7.2 says, in as much detail as we can give it, where it is most likely to be: the states three interactions deep, contrast in the states these three sweeps did not open, controls a driver using `offsetParent` cannot see, the GIS maps that did not render at all, and everything that only a listener can judge.

**What would turn this into a conformance claim.** A screen-reader review, and a session with assistive technology users on the journeys listed at §7.4. Until then the honest reading of a report with nothing in §5 is "this method found nothing", which is a different sentence from "there is nothing to find", and a council should read it as the first one.

---

## 6. Observations that are not failures

Each of these was measured and is recorded so that a screen-reader review has it on the list rather than discovering it.

### 6.1 The register pager
The register's Previous and Next pager follows the table in the DOM and renders beside it, so a small number of adjacent pairs have the next control rendering above and to the left of the previous one. No inversion was found inside a form, inside a dialog, or within reading content. Heading order matched rendered order on every screen compared by box model.

### 6.2 The resident app ships no focus style of its own
The focus indicator measured throughout the resident app is Chromium's own `outline: auto 1px`. It was drawn on all 30 recorded tab stops, including on the teal header, so 2.4.7 is met on the browser the product is delivered with. The staff application has an explicit 3px `:focus-visible` rule; the resident application relies on whatever the resident's browser draws.

### 6.3 Nothing behind a resident dialog is made `inert`
The resident drawer and action sheet rely on `aria-modal="true"` alone. With the action sheet open, the accessibility tree still holds buttons from the list behind it. `aria-modal` is the specified mechanism and NVDA, JAWS and VoiceOver honour it, but it is a weaker guarantee than the `inert` the staff dialogs apply and it depends on the reader.

### 6.4 The staff menu search announces no result count
Typing "holiday" into the menu search filters the sidebar from 324 rows to 6. Every remaining row is a real, named, focusable button, so nothing is lost to a keyboard or a screen reader. Nothing announces that the list changed or how many matched. Whether a filtered list is a "status message" under 4.1.3 is a judgement; it is recorded here as an improvement rather than claimed as a failure. The same goes for 3.2.6: the staff app repeats one help mechanism, the Knowledge Base, in the same place on every screen, and the resident app repeats none, so the criterion passes vacuously.

### 6.5 Seven contrast results reported by axe at 320 pixels are false positives
Sweeping all 288 destinations at 320 CSS pixels produced 7 violating nodes, all of them `color-contrast` on Deterioration Modelling, where axe reports 1.06:1 and names the background as a dark green. Measured on the composited render at 320 pixels, that screen has **426 text-bearing elements and only two below threshold, both of them the decorative breadcrumb chevron at 2.556:1**. The legend rows axe names are grey on white at **5.742:1**. The colour axe has taken for the background is an 11 by 11 pixel condition swatch that sits **beside** the text inside the same flex row; each text node's own rectangle, obtained from a DOM range, was compared with the swatch's rectangle and **does not intersect it on any of the five rows**. The same screen reports nothing at 1440 pixels. This is recorded because a reader of §2.1 is entitled to know why the narrow-width figure is not zero, and because "the tool said so" is not a measurement.

### 6.6 One control a 2.4.11 sweep called obscured is not
Of 438 elements focused across 14 screens, one was flagged: a "Row actions" button on Search Customers. Reached directly and hit-tested at its centre and four corners, **the button itself is the element painted at every point**. The flag comes from this report's own sampling rule, which skips any sample point outside the viewport and therefore scores an element with no in-viewport sample points as covered. It is recorded because a sweep that tests only sample points will call a partly scrolled control obscured, and because the rule that produced the flag is ours, not axe's.

### 6.7 Several staff dialogs disable their primary button until the form is valid
On Asset Register, Debtors, Events Calendar, Public Holidays and Meetings & Agendas the Save or Create button is `disabled` until the form is complete, so submitting an incomplete form produces no error, because no error can be produced. Required fields are marked. This is a design choice, not a failure, but it means a screen-reader user reaches an unavailable Save with no message explaining what is missing. The Chart of Accounts and New Property dialogs take the other approach, allowing submission and then announcing what is wrong in a live region and marking the field `aria-invalid`. That is the better pattern and it is already in the product.

### 6.8 Data entered by the council remains the council's responsibility
Alternative text for photos attached to service requests and noticeboard items, the wording of knowledge-base articles and consultation content, and the labels on custom fields built with the form designer are authored inside the product by council staff. The product guarantees the frame: a configured status-chip colour is darkened at render time until it clears 4.5:1 against its own tint, whatever an administrator sets, and that guarantee is now measured on the bytes the browser receives rather than on the arithmetic behind them. A council's own content still needs a council's own editorial standard.

### 6.9 Three dialogs return focus to the main landmark rather than to their trigger
On Event Types, Facility Types and Venue Types the register behind the create dialog reloads as the dialog closes. The trigger button is still in the document, but at the instant focus is restored it is momentarily unfocusable, so the hook takes its last resort and focuses `<main id="lg-main">`. That is a landmark a screen reader announces, it is inside the content rather than above the whole menu, and it is a great deal better than `<body>`. It is recorded here rather than in §5 because focus lands somewhere sensible and announced; whether "you are in the main content" is good enough where "you are back on New venue type" was intended is a listening judgement. Measured repeatedly, one of the three sometimes lands on the trigger and sometimes on the landmark, which confirms it is a timing race rather than a fixed behaviour.

### 6.10 The star strings on Requests Ratings now carry a role ARIA allows
The rating distribution labels its rows with strings of stars. In the previous build each string was a plain `<span>` carrying an `aria-label`, which ARIA prohibits on a generic element; axe reported `aria-prohibited-attr` seventeen times as an **incomplete** result, and the tree exposed seventeen generic nodes carrying a name that many readers would ignore in favour of the star characters themselves. In this build all seventeen carry `role="img"`, the tree exposes them as named `image` nodes, no generic node carries a name, and axe reports nothing. **Whether a reader announces "4 out of 5" rather than four star characters was still not listened to**, because this method cannot listen; it belongs on the list for the screen-reader review in §7.4, one step less doubtful than it was.

### 6.11 Sixteen destinations take a register out of the accessibility tree, and every one of them is right to
Comparing the tree against the DOM (§1.4) found sixteen destinations where visible, interactive content inside `<main>` is marked `inert` and `aria-hidden="true"`: on Configure Fields (eight of them), Import / Export (four), and one each on Import Titles, Merge Customers, Duplicate Detection and Create Customer, between 1 and 32 controls, a whole register table with its column headers and its row-selection checkboxes among them.

Each block was hit-tested with `document.elementFromPoint`. On **every** block, on **every** control sampled, something else is painted on top: these are registers underneath a full-screen action overlay, and taking them out of the tree is the correct behaviour, without which a screen-reader user would be offered two pages at once. **No content was found removed from the tree while still on view.** The check is recorded because its result is a real negative rather than an absence of looking, and because a positive result here would have been invisible to every other measurement in this report.

### 6.12 The shipped resident `dist` does not reproduce byte for byte from the current source
Exporting the resident PWA again from the current tree produces a bundle of 1,718,056 bytes against the shipped bundle's 1,717,853. The two are **identical for the first 288,721 characters and for the last 1,429,057**, and the single region between them is one embedded manifest string holding four build-environment values: the API address, `brandColour`, `councilName`, and the absolute filesystem paths of the generated icon and splash images. The application code is identical. Two consequences are worth writing down: the shipped `dist` was exported from an earlier state of the council-manifest code, and a fresh export from a developer's machine bakes that machine's absolute paths into the JavaScript bundle. Neither is an accessibility defect; both belong to whoever owns packaging.

A third consequence is a warning to whoever next reproduces this: exporting from a tree whose `node_modules` is a symlink produces a bundle whose asset URLs carry the absolute path of the link target, and minified identifiers that differ from a clean build's. The comparison above was made with a real `node_modules`, after a first attempt with a symlink produced differences that were an artefact of the setup.

### 6.13 Three small targets flagged by the geometric spacing test are exempt
The 2.5.8 sweep measured 100,719 targets and found 354 under 24 by 24 CSS pixels. Three of those failed the spacing test, all on Import Titles. One is a native `<input type="file">`, 306 by 22 pixels, whose height the browser controls and which the criterion's user-agent exception covers. The other two are row-selection checkboxes 6.7 pixels apart, and both are inside the register that the Import Titles overlay is painted over (§6.11), so neither is on view. **Nothing visible fails 2.5.8.** It is recorded because a geometric sweep that does not ask what is painted on top will report all three as failures.

### 6.14 Fifty-two dialogs and drawers contain no heading
Of the 112 create dialogs the create-dialog sweep opened, 75 contain a heading and 37 do not; of the 45 record drawers the focus pass opened, 30 do and 15 do not. Every one of the 152 dialogs and drawers the focus pass opened is named in the accessibility tree, so a screen reader announces what the dialog is when focus enters it, and no criterion requires a heading inside a dialog. It is recorded because a user who navigates by headings inside a long form has nothing to navigate by in a third of them, and because it is cheap to fix.

### 6.15 A naming rule in `apps/web/src/a11y.ts` is not robust to a control changing its HTML tag
The label pass that gives grid fields their names writes a `for` attribute pointing at the element it finds when it first runs, and does not reconsider if that element is later replaced by a different one: a label that already has a `for` is skipped on every later pass. Where a control changes tag between renders, for example a disabled date input that is swapped for a `<select>` while a calendar loads, the association can be left pointing at an element that is no longer there and the control ends up with no name.

At the one place this was observed it was worked around with an explicit label, and **no control is unnamed because of it in this build**: the destination sweep, the 4,500 millisecond control run, the drawer sweep, the create-dialog sweep and the filled-dialog sweep all report zero unnamed controls in the states they cover. The underlying rule is unchanged. This is recorded as an observation because that is what it is: a known fragility with no current symptom, which a future change to the same screens could turn back into a defect.

### 6.16 The knowledge-base Favourites trigger does not say that it is expanded
On Articles, Categories and My Favourites a fixed-position "Favourites" button opens a panel. Pressing Enter opens it and **moves focus into the panel's own filter box**, which is what announces the change, and the panel itself has 0 axe violations and 0 unnamed controls. The trigger carries **no `aria-expanded`, before or after**, so nothing states the panel's open or closed state to a reader that is not following focus. It is recorded as an observation rather than a failure because focus movement does the announcing, and because 4.1.2 asks for state to be exposed where a state exists in the design, which is a judgement about what this control is meant to be.

### 6.17 One target-size result on the Assessments create dialog is an artefact of the rule, and this is how that was established
With the ratepayer typeahead's popup open on the Assessments create dialog, axe reports **`target-size` on two controls beneath the popup**, in this build and not in the previous one. It would be easy to write that off. It was taken apart instead, because "this is an artefact" is exactly the kind of claim this report has been wrong about before.

**The geometry is the same in both builds, measured on both today:**

| | Previous build | This build |
|---|---|---|
| The dropdown container | 520 by 140 at (880, 360), bottom edge 500 | 520 by 139 at (880, 360), bottom edge 499 |
| The "Create new customer" row inside it | a `<div>`, 518 by 42 at (881, 457) | a `<button>`, 518 by 41 at (881, 457) |
| The rateable-value box below it | 254 by 37, **89% covered** | 254 by 37, **86% covered** |
| The date box below it | 254 by 39, **85% covered** | 254 by 39, **82% covered** |
| Painted at each box's centre | the `<div>` | the `<button>` |

The same row of the same popup covers the same two controls by the same amount. **The only thing that changed is that the create-customer row became a real `<button>`, having been a `<div onMouseDown>` that no keyboard could reach.**

**That is what the rule turns on.** axe-core 4.13's `target-size-evaluate` passes a control outright when nothing covering it is a *focusable widget*: `filterFocusableWidgets` keeps only neighbours whose ARIA role type is `widget` **and** which are focusable, and where none survives the rule returns true without measuring anything. A `<div>` is neither. A `<button>` is both.

**The `role="option"` rows are not the reason, and that was tested rather than assumed.** Typing into the *property* typeahead on the same dialog opens a `listbox` of six `option` rows that covers the two controls beneath it **100%**, and `target-size` reports **nothing at all**, in either build. Option rows carry no `tabindex` and are not natively focusable, so axe discards them exactly as it discards plain divs. An explanation that blamed the option rows would have predicted a violation there, and there is none.

**So the verdict is: the rule's answer changed, what a person can hit did not, and the change was the price of fixing a different defect.** It is worth adding that the rule's answer is sensitive in both directions: the previous build produced two `target-size` violations of its own, on the filled-in Hardship & Remission dialog, that this build does not. A rule whose result depends on whether a transient overlay happens to leave a 6-pixel sliver or cover the control completely is not measuring what 2.5.8 is about, which is why §4 records 2.5.8 as Supports on the evidence of the 100,719-target geometric sweep rather than on this.

---

## 7. Limitations, what this report does **not** cover

### 7.1 The sentences that matter most

**This evaluation used no screen reader.** No NVDA, no JAWS, no VoiceOver, no TalkBack, no Narrator. None was available in the environment the audit ran in. **Nothing in this report is an observation of a screen reader announcing anything.**

**No testing was done with assistive technology users.** No blind, low-vision, motor-impaired, cognitively-impaired or deaf user was involved at any point. No voice-control tool (Dragon, Voice Control) and no switch-access device was used. A conformance report is not a usability finding, and a product can satisfy every criterion in §4 and still be exhausting to use.

**Reading the accessibility tree is a real advance on automated rule checking, and it is still not a blind person completing a task.** This audit read the computed name, role and state of 441,403 exposed accessibility tree nodes across both applications, compared tree order with rendered position, and compared the tree against the DOM it was built from. That tells you what will be *said*. It does not tell you whether what is said is usable, whether it arrives at the right moment, or whether a person can get their work done. It is not a substitute for listening.

**"No failure was found" is not "there is no failure."** Where this report says a measure came back at zero, the true statement is that **no failure of that kind was found by this method, at these widths, with this settle time, in these states, on this build**. It is not a statement that the product is conformant in use. In particular, the resident application returned zero on every measure in this report, and that means the method found nothing, not that a resident using a screen reader will get through the service-request form.

**The strongest evidence that the method has limits is the method's own history.** Seven times now the method has been widened, and **every single widening has found defects that the previous pass had reported as clean**:

| The method was widened from | to | and it found |
|---|---|---|
| 35 screens | all 288 menu destinations | **103 controls whose entire name was a glyph** |
| the 288 destinations | 150 states behind a dialog or a drawer | **22 form controls with no name** |
| the **first** create control on a destination | **every** create control | **20 unnamed `<select>` elements in the Add role permission matrix**, which decides what every officer in the council may read and change |
| the default tab in a dialog | **every** tab, including the strips that are plain buttons rather than `role="tab"` | **43 unnamed time inputs** in the venue hours editors |
| a tree walk filtered by a list of ARIA roles | a tree walk with **no role filter** | **42 controls that were invisible to every previous tree sweep**, because Chromium names a native time input `InputTime` and no ARIA role list contains that |
| measuring a create dialog **as it opens** | measuring it **with the form filled in** | **eight more scrolling lists with no keyboard route** |
| contrast measured in the states earlier rounds reached | contrast measured in **every state this round opened** | **fifteen unreadable workflow step numbers at 1.227:1**, in the service-request record drawer, in a component that had been corrected everywhere the previous rounds looked (now fixed, §3.3) |

Seven rounds, seven widenings, seven sets of defects that the previous round had reported as absent. **The honest reading of that is not that the method is now complete. It is that the next widening will probably find something too**, and a council should treat every zero in §2 accordingly. The right inference from a clean report is that this method has limits, not that the product is finished.

**Closing the defect in the seventh row does not delete the row, and this version of the report is the one where that matters most.** With nothing left in §5, the only thing standing between this document and an overclaim is the table above. Each of those seven findings sat inside a version of this report that said, in the same confident register, that nothing was wrong in the place it was later found. The one closed today had survived every one of the rounds before the widening that caught it. A reader who takes an empty §5 as evidence that the product is finished is making exactly the inference that this table exists to refuse.

### 7.2 What could not be tested, and why

| Not tested | Why |
|---|---|
| **The states two or more interactions deep** | This round opened one create dialog for every create control, one record drawer per destination, every tab in the tab strips it found, **one** action inside each of those states, and the same dialogs again with the form filled in. It did not go a second level in, and it did not open a dialog from inside a dialog. 640 states is a large widening and it is still a sample. |
| **Contrast in the states behind a further interaction still** | Composited contrast was measured in every state this round's three sweeps opened, which is where the workflow step numbers now fixed at §3.3 were found. It was not measured in the filled-in dialogs, in the row-action menus or inside the Screen / Field Builder. Those states are built from the same components, which is a reason to expect the same answer and not a measurement of it. **That is the same sentence that cost fifteen unreadable step numbers the last time it was written** (§7.3), and it is written here again because it is still true and still untested. This is the most likely place for the next finding. |
| **Controls that `offsetParent` cannot see** | This audit's own driver finds the controls it will press with `offsetParent !== null`, which is null for a `position: fixed` element however visible it is. Measured across the 288 destinations, **52 such controls exist on 52 destinations**: 48 "Design this screen" triggers and 4 "Favourites" triggers. All 52 are named, and both overlays were driven by hand for this report (§2.5), but nothing else the driver opens was found this way and a fixed-position control added tomorrow would be missed again. |
| **Seven resident councillor screens** (CouncillorRequests, NewCouncillorRequest, CouncillorMeetings, CouncillorMeetingPack, CouncillorVotingHistory, CouncillorInterests, CouncillorRequestOutcomes) | The API answers 403 to a resident who is not a serving councillor, and the drawer hides the entries. Auditing them needs a councillor fixture. The councillor request-detail route reuses `ServiceRequestDetailScreen`. |
| **Four resident screens one hop further on** (the service-request detail screen behind the action sheet, the consultation detail screen, the venue selection form and the noticeboard listing form) | Reachable in principle; the driver's click path did not land on them within the session. Each is one hop beyond a screen that was audited. |
| **StaffSignIn, FieldDesigner, Placeholder** (resident) | Not resident screens. `Placeholder` renders only for a drawer entry configured as a placeholder, which the demonstration council does not use. |
| **The staff `customtarget` destination** | A council-authored low-code menu entry. None exists in the demonstration seed. |
| **The GIS map itself** | Every map in the staff application loads Leaflet and its tiles from `unpkg.com` and `tile.openstreetmap.org`. The audit environment blocks outbound connections, so on the screens that embed a map the map did not render and **the accessibility of the rendered map was not evaluated at all**, in this round or in any earlier one. The screens around it were. |
| **Whether a longer settle would find more still** | Every sweep in this round waited 2,800 milliseconds, and the whole 288-destination sweep was repeated at 4,500 milliseconds with an identical result on every measure. That establishes that 2,800 is enough for the menu destinations at this data volume. It does not establish it for the dialog states, which were not repeated at the longer wait, or for a council's production data volumes. |
| **Native iOS and Android builds** | The resident app was audited as the **web PWA**, which is how the product ships and runs today. Every `accessibility*` prop in the source is unverified on a native build. VoiceOver and TalkBack on a native build remain untested. |
| **Whether announcements are usable rather than merely present** | A 288-screen ERP with dense registers can be technically correct and still read as an unbroken wall of speech. Verbosity, and whether the important thing is said first, are judgements only a person listening can make. Several resident list cards carry accessible names of 150 characters or more; that is correct markup and possibly poor listening, and only a listener can say which. |
| **Whether live regions actually interrupt** | It is confirmed that the region exists in the tree, empty, with the right politeness, before its message, and that the message lands in that region rather than creating a new one. That is the precondition. Whether each one is *heard* depends on the screen reader and on timing, and is untested. |
| **Whether table navigation works in practice** | Column headers are confirmed present as `columnheader` carrying `aria-sort`, and the tree was confirmed to contain the table, its rows and its cells. Whether a reader's table mode reports the right row and column context while moving through an editable grid is untested. The grids whose fields are named by a heading strip rather than by a `<th>` (§3.1) are named correctly and are still not tables. |
| **Whether `role="img"` on a run of star characters reads well** | §6.10 changed the markup so that the name sits where ARIA allows it. Whether a reader says "4 out of 5" or reads the characters is untested and differs between readers. |
| **Whether `inert` is honoured for the virtual cursor everywhere** | It is the right mechanism and it is confirmed applied on all 152 staff dialogs and drawers. Older reader and browser combinations still in use in councils may not honour it, and none was tested. |
| **Whether a combobox popup reads well** | The suggestion lists are now a `combobox` owning a `listbox` of `option` rows, with `aria-activedescendant` moving as the arrow keys move. That is the specified pattern and the keys were verified to work. Whether a reader announces the count and the current option at the right moment is a listening judgement. |
| **Whether a marked scroll box reads well** | At 320 CSS pixels, screens gain a focusable `role="group"` named, for example, "Renewal Forecast, scrolls sideways". Whether that is a helpful thing to meet in a tab order, or an odd one, is a listening judgement. |
| **Magnification beyond 200%, and magnifier focus tracking** | Reflow was measured at 320 CSS pixels and at 200% zoom. Nothing beyond that. |
| **Windows High Contrast Mode and forced-colours mode** | Not evaluated. |
| **Printed output and generated PDFs** (rate notices, certificates, statements) | Not evaluated. |
| **Cognitive load** | Whether the product is *understandable* to somebody with a cognitive disability. This method cannot answer it. |
| **Third-party embedded content** | Where a council configures a GIS or payment-gateway integration. |
| **The service worker's offline behaviour** | The worker was confirmed active at scope `/`. Nothing more. |

### 7.3 What earlier versions of this report got wrong

A document that corrects itself is more trustworthy than one that quietly improves, so every statement an earlier version of this report made that the shipped software contradicted is set out here.

**Corrections made in this round**, each one measured on this build:

| An earlier version said | What the build actually does |
|---|---|
| §2.2 and §4, 2.5.3 Label in Name: "**98,925 interactive controls examined** across all 288 destinations", and then, after that was corrected, "1,168 examined, 1 mismatch". | 98,925 is roughly the number of interactive controls on those screens, most of which are named by their own visible text and therefore **cannot fail this criterion**, so counting them inflates the denominator and hides the answer. The right denominator is the controls that have **both** a visible text label **and** a name overriding it, with a `<select>`'s own options excluded from the label text, because options are not a label. On this build that is **1,165 controls and 0 mismatches**; the one mismatch the previous version reported, on Encryption & Storage, is fixed (§3.1). A deliberately wider rule finds 1,260 controls and 66 apparent mismatches, **every one of which was read and none of which is a failure**; quoting that 66 as a defect count would be the same mistake in the other direction. |
| §1.4 and §2.2, that the tree sweep counted "interactive nodes with an empty computed name", reported as a complete count for each state. | The sweep counted nodes whose **role was on a fixed list of ARIA roles**. Chromium exposes a native `<input type="time">` with the role `InputTime`, which is on no such list, so **42 unnamed time inputs in the venue hours editors were invisible to it** while being reported by axe. The sweep now reports every focusable node with an empty name whatever its role, and this correction is to this audit's own method. |
| §2.1, that the destination sweep waited **900 milliseconds** after a navigation, reported as though a rendered page had been measured. | Settle time is a measurement decision and nobody had treated it as one. A `<select>` on Time & Attendance renders once its rows arrive, which is later than 900 milliseconds, and it was reported as named when it was not yet there. Every sweep in this round waits 2,800 milliseconds and the destination sweep was repeated at 4,500 to show the choice makes no difference at this data volume. |
| §2.3, the status chip "In progress" at "**4.50:1** … Meets the 4.5:1 requirement". | Measured to three decimal places it is **4.496:1**, and it did not meet the requirement. The measurement was reported to two places and the third place was where the answer lived. The code that produced the colour had the same bug: `chipColors()` tested unrounded floating-point channels and shipped rounded bytes, so a pair that measured 4.502 in the arithmetic could land at 4.496 on the screen. Every ratio in this report is given to three decimal places. |
| §7.2, that contrast in the states behind a further interaction was not measured, with the note that "those states are built from the same components, which is a reason to expect the same answer and not a measurement of it". | Measuring them found **fifteen workflow step numbers at 1.227:1**, in a component that had been fixed everywhere the previous rounds looked and not in the record drawer. Those numbers were reported as §5.1 and have since been fixed and measured at **4.716:1** (§3.3), and **this entry stays in the table**, because the thing being corrected here is not the colour. It is that a caveat had been written as though it were a prediction: the sentence was correct as a caveat and wrong as a prediction, which is the whole argument of §7.1. Fixing the colour does not make the reasoning any better, and §7.2 still carries the caveat. |
| §6.10 and §2.1, "17 of the 1,918 incomplete results are `aria-prohibited-attr`, on Requests Ratings, and they are new in this build". | True when written. In this build there are **0**: the star strings carry `role="img"` and all 1,898 incomplete results are `color-contrast` (§3.1). |
| §5.1, "**80** form controls have no accessible name", and §2.1's decomposition of the dialog states as **133** create dialogs over 105 destinations. | The count of unnamed controls was right in substance and is now **0** (§3.1). The state count was not reproducible: driving every create control on every destination with this round's harness opens **112 dialogs over the same 105 destinations**, and the difference is which control texts each harness treats as a create control, not a change in the product. A state count that moves with the harness should be reported with the harness, which is what §1.1 now does. |

**Corrections to the versions published on 16 September**, carried forward because a procurement reader is entitled to the whole sequence:

| That version said | What the build actually did |
|---|---|
| §2.5 and §4, that the audit had opened **150** states with no menu row: "one create dialog and one record drawer per destination, chosen as the first such control on the screen". | Taking the **first** create control on each destination is itself a sampling decision that nobody had treated as one. Opening **every** create control reached the **Add role dialog on Users & Roles, which held twenty controls with no accessible name at all** and had never appeared in any version of this report. Opening the tab strips inside those states, which are plain buttons rather than `role="tab"` and so were invisible to a sweep looking for tabs, found 43 more. |
| §2.5, 2.5.8 Target Size: "148 targets under 24 by 24 pixels across 288 screens; 0 fail the spacing exception." | Measured with a selector that includes every focusable element and every ARIA widget role, the count is **354**, and three fail the geometric spacing test before exemptions are applied. All three turn out to be exempt (§6.13), so the position is unchanged, but the figure that supported it was not the figure it claimed to be. |
| §2.1, "No rule fired on any of the 289 screens", and 0 violating nodes. | One rule fired, `select-name`, impact critical, on Time & Attendance, at the settle time that version used. |
| §5.1, "108 computed names consist only of a glyph", presented as the whole-product count because the tree had been read on every menu destination. | The count over every menu destination was right. The count over the **product** was not, because a menu destination is not the only thing a user puts on the screen. |
| §2.3, contrast measured "on all 288 destinations … plus the five dialog states where axe reported a contrast result". | Measuring the other states found real failures in them. |
| A root cause given for the Change Password dialog: that focus was lost "because the menu item it was opened from is removed from the DOM". | True of the menu item and not why focus was lost. `ChangePassword` puts `autoFocus` on its first field, and a child's effect runs before its parent's, so the dialog remembered one of its **own inputs** as its opener. Had the fix addressed only the stated cause it would have appeared to work while leaving every other auto-focusing dialog in the same trap. |

**Corrections to the version dated 5 September:**

| That version said | The shipped build did |
|---|---|
| §2.3, "Error banners really are live regions. The resident sign-in error was captured **before** and after being triggered." | The resident live region did **not exist before its message**. It was created at the moment the error appeared. |
| §3.3.1 and §4.4, "Sign-in errors are now tied to the fields with `aria-describedby` and marked `aria-invalid`." | **No resident field carried either attribute**, before or after an error, on any screen. |
| §3.2, 2.1.1 Keyboard, Supports, "Every control on every audited screen was reached and operated from the keyboard." | **100 Home dashboard tiles were mouse-only**, and five row-action menus had no keyboard contract at all. |
| §3.1, 1.4.3 Contrast, Supports, "All measured text now meets 4.5:1 on the surfaces it actually renders on." | The **menu search placeholder measured 1.30:1** and the **account disc 4.15:1**. |
| §3.2, 2.4.2 Page Titled, Supports, "Both now name the screen actually on show." | **292 screens shared 46 document titles**, and the `<h1>` named the module rather than the screen on **273 of 292**. |
| §3.1, 1.4.10 Reflow, Supports, "verified at 320px and at 200% zoom on three dense registers." | Measuring **all 288** screens rather than three showed **82 making the page scroll sideways at 320px** and **24 losing content entirely**. |

**The pattern behind all of these is always the same one.** Every error above is a **generalisation from whatever the method happened to reach**: a fix verified on three screens written up as though it held on 292; a defect found on one calendar written up as though it were on three; a state captured after an event described as though it had been captured before; a tree read on 35 screens reported as a product-wide count; a tree read on all 288 menu destinations reported as a product-wide count when hundreds of further states existed behind them; a screen measured at 900 milliseconds reported as though it had finished rendering; a ratio rounded to two places reported as though the third place did not exist; a count of "interactive nodes" reported as though a tool's list of roles were the same thing as the set of controls; a denominator of 98,925 reported as though a bigger number were better evidence; and a component fixed everywhere the audit looked described as though it had been fixed everywhere.

The honest conclusion is not that the method is now complete. It is that **each widening has found something, so the next one probably will too**, and a reader should treat every zero in §2 as "not found by this method, at this width, with this settle time, in these states", which is what it is.

### 7.4 What a council should do with this

The results here are reproducible, were run against the shipped build, and include the structure assistive technology actually consumes rather than only the markup it is built from. That is a sound floor. It is a floor.

Before relying on this report for a procurement decision involving staff or residents who use assistive technology, **commission a screen-reader review**. One day with NVDA on the staff registers and VoiceOver on the resident app would confirm or correct most of §7.2. The specific journeys to put in front of a real user, in order:

1. **Lodge a service request end to end on an iPhone with VoiceOver.** The most-used resident journey, on the platform most residents use, and the one place where the native half of every `accessibility*` pair would be exercised at once.
2. **Create a role and set its permissions with NVDA.** Twenty choosers that decide what everyone in the council may see and change. They are named now, each with its module's own words first; whether twenty near-identical announcements in a row are usable is a listening judgement.
3. **Set a venue's opening hours, then make a booking, with NVDA.** Fourteen time boxes that were unnamed until this build, and then a venue list that a keyboard could not scroll until this build, in the same short task. Both are the parts of the product most recently changed and least listened to.
4. **Read a service request's workflow tab at normal and enlarged text.** This was the last open defect (§3.3). The step numbers now measure 4.716:1, which clears the threshold by about two tenths on a 12px numeral, measured in a headless browser. A low-vision user is the person who will say whether that is readable on a council monitor, and whether a pass this narrow is worth anything to them.
5. **Read the request ratings distribution with NVDA and with VoiceOver.** §6.10 turns on whether `role="img"` on a run of star characters is announced as its label, and the two readers may differ.
6. **Use a typeahead with NVDA: type, arrow through the matches, choose one.** Seven call sites, seventeen places in the product, one implementation, newly written, never listened to.
7. **Book a waste collection with VoiceOver.** The calendar states unavailability three ways: in the name, in the disabled state, and in a spoken refusal when the day is pressed. Whether that reads as clear or as repetitive is a listening judgement this method cannot make.
8. **Sort and filter a register, then open a row's action screen, with NVDA.** The whole of a staff officer's day, and the journey with the most machinery behind it.
9. **Read a register at 320 CSS pixels, and read a status chip in daylight.** The first is what §2.4 says is fixed on all 288 screens and a low-vision user should confirm in practice.

We would rather be told what is wrong than have a council discover it after go-live.

---

## 8. How to reproduce this

Every measurement in this report came from a Playwright script driving the built applications. Nothing was estimated.

1. Build both applications from the tree into scratch output directories (do not overwrite the shipped `dist` folders), start PostgreSQL, create a throwaway database, migrate and seed it, and start the API against it. Confirm at `/health` that the build under test is the build you meant.
2. Serve the staff `dist` and the resident `dist` **from a copy outside the repository**, because `serve.cjs` writes a `.runtime-port` file beside itself. Export the resident app from a tree with a **real** `node_modules`, not a symlink, or the bundle you compare will differ for reasons that are yours (§6.12).
3. Install `axe-core` and `playwright` **outside the repository**. Do not add them to any `package.json`.
4. Run axe with `runOnly: { type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22a','wcag22aa'] }` and full result types, at 1440 CSS pixels and again at 320.
5. **Wait long enough, and prove it.** Allow at least 2,800 milliseconds after a navigation before measuring, apply the same wait to the reflow pass and not just the rule pass, and then run the whole sweep again at a longer wait and compare. A settle time that has never been varied is an assumption, not a measurement.
6. **Go past the first control.** Open **every** create control on a destination, not the first; open every tab in a dialog's tab strip, including the ones that are plain buttons rather than `role="tab"`; press every in-form action that is not Save, Cancel or Close; and then open the same dialogs again with every chooser set, every box typed into and every tick box ticked.
7. **Do not find your triggers with `offsetParent`.** It is null for a `position: fixed` element, however visible. Fifty-two controls on fifty-two destinations are invisible to a driver that uses it (§7.2).
8. Read the accessibility tree with `Accessibility.getFullAXTree`, walking from the root by `childIds`, and get rendered geometry from `DOM.getBoxModel`.
9. **Do not filter the tree by a list of ARIA roles.** Report every focusable node with an empty computed name whatever its role. Chromium uses its own role names for native controls and a role list will silently skip them.
10. **Compare the tree with the DOM, and hit-test the difference.** Content inside an `inert` or `aria-hidden` ancestor is absent from the tree, so neither a rule checker nor a tree reader will report it. For each such block ask `document.elementFromPoint` what is painted over its controls: if the answer is the block itself, the content is on view and has been taken away from assistive technology.
11. Open every dialog by **focusing its trigger and pressing Enter**, never by clicking it from script without focus, or every dialog will appear to lose focus to `<body>` when it closes.
12. Report contrast ratios to **three decimal places**, and **measure contrast in every state you open**, not only in the states an earlier round happened to reach. The defect at §3.3, which sat two interactions inside a record drawer through every earlier round of this audit without one of them reporting it, is the whole argument for this line. When you re-measure to confirm a fix, **measure every element of the kind you are checking and not only the ones that fail**: an element that has stopped failing and an element that has stopped being drawn look the same in output that lists only failures.
13. For Label in Name, compare against the **visible label**: the control's own text for a button or a link, and the `<label>` for a form control **with the control's own options removed from it**. A `<select>`'s options and a `<textarea>`'s value are not labels, and counting controls that have no visible label at all inflates the denominator without testing anything. Read every result the wider rule gives you before quoting it as a defect count.
14. For target size, ask what is painted over a small target before calling it a failure, apply the user-agent exception to native controls whose size the browser sets, and, before writing off a result as an artefact, **test the explanation**: open a different popup of the same kind and check that it behaves the way your explanation predicts (§6.17).
15. For a change that touches layout, build the previous source into a second scratch directory, serve both at once, and compare every screen at desktop width element by element. A reflow fix that regresses the desktop is worse than the defect it fixes.
16. **Measure the previous build rather than quoting the previous report.** Every "was" figure in §3 was taken today, on that build, with the script that produced the "is now" figure beside it.
17. Take a SHA-256 manifest of the repository before and after, and confirm that nothing but this document changed.

The full harness for this audit, and the raw JSON for every measurement quoted, is retained outside the repository and is available on request.

---

## Contact

Accessibility feedback about LGERP should be raised with your council's LGERP administrator, who can pass it to Big Technology Consulting through the usual support channel. Reports of specific barriers are welcome and are treated as defects, not as feature requests.
