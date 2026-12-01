# Workforce and works costing: instruments, rates, checks, rules and routine work

## More than one award or agreement for an employee (WP08.04)

Migration 0413. Test: `db/awardenginetest.js` section 9. Screens: People, Award Engine (Instruments covering an employee); Time, the timesheet.

### What it does

A council employee can be covered by more than one industrial instrument at the same time: two enterprise agreements for two part-time roles, or an enterprise agreement and a WA award for a second job.

- **Rule sets by instrument.** Each award or agreement has its own dated rule sets, made and approved the same way as before (a draft, submitted with the testing done, approved by a second officer). When starting a new set, give the instrument's name; leave it empty for the award in force.
- **An employee's instruments.** Each employee can have one or more instruments recorded, each with the dates it covers them, an optional role, and an optional hourly rate (otherwise the position's rate applies). One is primary. Making one primary takes primary off the others. Adding or changing one needs payroll.approve.
- **The timesheet.** Where an employee has more than one instrument, the timesheet shows which instrument each day's hours were worked under. Hours not marked otherwise are under the primary instrument.
- **The pay run.** Hours under the primary instrument are paid under its rule set, as before. Hours under a second instrument are worked out as their own week under that instrument's rules and rate, and appear on the payslip as their own lines naming it, for example "Overtime (Outdoor Staff EA 2026)".

### The rule set used when nothing is named

For an employee with no instrument recorded, or a primary instrument with no rule set of its own, the rules are the set in force for the general award, the instrument the first rule set was loaded under, which is every rule as before for a council with one award. A set started under another name belongs to that instrument and applies only to hours worked under it.

### For confirmation

- The WA award and each enterprise agreement need to be loaded as their own rule sets by the council's payroll team.
- Call-outs, shift penalties and time banked on a second instrument's hours currently follow the primary instrument.

## Pay rates by date, and rules in force kept as they are (WF-B1, WF-B3)

Migration 0414. Test: `db/awardenginetest.js` section 10 and `db/payrolltest.js` section 8.

- **New rates ahead of time.** Under Award Engine, Pay rates by date, payroll loads a new schedule of grade and step rates with the date it applies from, either as a percentage increase on the rates in force or as the figures. Each grade and step shows the new rate beside today's. Somebody other than the officer who loaded it approves it.
- **Each period at its own rates.** A pay run pays each period at the rates in force at its end. A period before the date is paid at the old rates even if it is run afterwards, because the rates before the first schedule are kept as a schedule of their own.
- **Today's rates.** When a schedule's date arrives, the nightly pass makes it the rates in force, so every screen that shows today's rate (positions, budgets, plant costing) is right from that day.
- **Rules in force are not changed in place.** The award rules screen now changes only a draft set. A set in force, or waiting for approval, shows a note saying to start a new set under Award Engine, where it is tested and approved by a second officer before it applies from its own date.
- **The 2026 award.** Its dates, increases and Part B tables are on the award register (below), loaded from the award as gazetted.

## Keeping the award current (WF-B1)

**Payroll → Award Engine → Is our award current?** answers the question in plain sentences, problems first.

**The award register.** Each award the council pays under is recorded with its serial, Gazette reference, the date it was made, the date it operates from, its nominal expiry and which award replaced it. The register as loaded:

| Award | Made | Operative from | Nominal expiry | Increases |
|---|---|---|---|---|
| Local Government (State) Award 2023 (C9651) | | 1 July 2023 | 30 June 2026 | replaced by the 2026 award |
| Local Government (State) Award 2026 (C10167; reprint AR C10180, Industrial Gazette Vol. 399 Part 7, 24 July 2026, page 1711) | 16 June 2026 | first pay period on or after 1 July 2026 | 30 June 2029 | 4.0% from the first full pay period on or after 1 July 2026, 2027 and 2028 |

From the award as gazetted: it rescinds and replaces the 2023 award (cl. 47(iv)); the increases apply to the rates in the council's salary system (cl. 47(ix)); sick leave is 2 weeks a year for most employees from the first anniversary after the award was made (cl. 23A); MyLeave is 1 week a year for any purpose, does not accumulate, and can be converted to sick leave in writing at least a month before the anniversary (cl. 23L); paid parental leave is 14 weeks, or 28 weeks at half pay (cl. 23G); casual loading is 25% (cl. 27(vii)).

**Part B is loaded in full**, for each of the three years: Table 1, the entry level rate for every band and level (for example Operational Band 1 Level 1 T5 at $985.60 a week from July 2026, $1,025.00 from 2027 and $1,066.00 from 2028), and Table 2, every allowance with its clause (first aid $18.80 a week from July 2026; where the award itself says an amount for 2027 or 2028 is pending, such as the meal and vehicle allowances, the screen says pending rather than guessing). Loading the pack also set three figures the award engine held as placeholders marked to be checked, in the rules from 1 July 2026: the first aid allowance (from $28.40 to $18.80 a week), the meal allowance (from $18.30 to $19.93) and the casual loading (25%, unchanged). Pay runs since 1 July 2026 that paid either allowance should be checked. A pack never overwrites a figure already marked verified; it reports the difference instead.

**The award pack.** BTC writes the register as an award pack (a JSON file) and signs it with its private key whenever the IRC makes or varies the award. LGERP holds BTC's public key and refuses a pack that does not check against it, so a pack cannot be altered on its way to a council (an increase cut, a rate mistyped) without that showing. Every release carries the latest pack, and a pack can be loaded on its own between releases. `node db/award-pack.js verify <file>` checks one by hand. The private key never ships.

**Loading changes nobody's pay.** It records the award, and drafts the schedule of pay rates for the next increase that has none, dated the start of the first full pay period on or after the award's date (from the pay calendar, or stepped on from the last pay run). A second officer approves it under Pay Rates, as for any schedule. Increases are drafted one at a time, because a percentage schedule is built on the approved rates before it. An increase whose date has already passed is never drafted automatically, because it may already be in the council's rates and drafting it again would pay it twice: payroll either drafts it (back pay follows from the dated schedule) or records where it already is.

**What the screen warns about:**
- an increase that has fallen due with no approved rates (back pay is owed);
- an increase due within 60 days that is not yet approved;
- the award within 120 days of its nominal expiry with no successor loaded, or past it;
- a newer pack shipped with this release than the one loaded;
- figures the pack says are still to come, and award rules marked to be checked against Table 2.

Two staff reminders, **An award pay increase is coming due** (60 days ahead) and **The award is reaching its nominal expiry** (120 days ahead), email payroll; like every reminder they are switched on under Reminders with the address to send to.

## The employee file picked up on a schedule (WF-A6)

Migration 0415. Test: `db/externalpayrolltest.js` section 6.

Where pay is calculated in an external payroll, its employee file (pay group, ordinary weekly hours and base rate) can still be loaded by hand, and can now also be picked up automatically:

- The administrator sets `PAYROLL_PICKUP_DIR` in the server's environment file to the folder the payroll system writes the file to, and restarts the API. The folder is not typed on a screen, on purpose. On a server hosting more than one council, a subfolder named by the council code is used where there is one.
- Every 15 minutes, any CSV file waiting there is read, applied with the same checks and exceptions list as a file loaded by hand, and moved to a `processed` folder beside it with the time it was read.
- A file is read once, by the hash of its bytes, so the same file left again is moved without being applied twice.
- People, External payroll shows whether a folder is set, how many files are waiting, the last file picked up, and a Pick up now button.

## Rules the council writes itself (WF-B2)

Migration 0416. Test: `db/awardenginetest.js` section 11. Screen: People, Award Engine, Rules the council writes.

For a payment the standard rules do not cover, payroll writes a rule without any change to the product:

- **When it applies**: any of the days of the week, public holidays only or not, the kind of line (work, call-out or standby), lines starting before or ending after a time, a work type, a location containing some words, a minimum number of hours on the line, and (optionally) one instrument. Every condition given must be met. At least one is needed.
- **What it pays**: an amount per hour, an amount per line, or a loading as a percentage of the base rate.
- **Control**: a rule is a draft until somebody other than the officer who wrote it approves it, and it applies between its dates. An approved rule is not changed in place; it is retired and a new one written from the date of the change.
- **On the payslip**: one line per rule for the period, under the rule's name, with its clause.

## Timesheet checks the council sets (WF-B13)

Migration 0417. Test: `db/timetest.js` section 5d. Screens: People, Award Engine, Timesheet checks; Time, the timesheet.

Before a timesheet is submitted it is checked for:

- a line longer than a set number of hours with less than a 30 minute break;
- more than a set number of hours in a day;
- less than a set number of hours' rest between one day's finish and the next day's start;
- lines on the same day that overlap;
- a work line with no job or cost centre (off unless switched on);
- higher duties claimed on a day with no approved higher duties period.

Each check can be switched on or off, has its figure where it has one, and either **stops** the timesheet being submitted until it is fixed, or **warns** and lets it go. Every check starts as a warning, so nothing that could be submitted before is stopped until the council decides. The timesheet shows what the checks find while it is a draft, and submitting returns the warnings that remain.

## The scenario library (WF-B14)

Migration 0418. Test: `db/awardenginetest.js` section 12. Screen: People, Award Engine, Scenario library.

Payroll keeps its own test scenarios for the award engine. Each one is a week of timesheet lines, the employee's settings (ordinary days, paid overtime, shift worker), the date whose rules apply, optionally an instrument, a base rate, and what it expects: hours, payslip lines by name and amount, and a total.

- **Run on demand.** One scenario, or all of them, is run through the same engine a pay run uses, without touching any timesheet. Each check shows the expected and actual figure and whether it passed, and each scenario remembers its last result.
- **Sign-off.** The results print as a page with every scenario, its checks and a place for the officer who checked and the officer who approved to sign, which is the evidence to keep with a new rule set's approval.
- Keeping a scenario needs payroll.approve; anyone in People can run them.

## Dockets and photos on a timesheet line (WF-C9)

Migration 0419. Test: `db/timetest.js` section 5e. Screen: Time, the timesheet.

A docket, a call-out note or a photo is attached to the line it supports (the call-out at 2am on Thursday), not just to the week. Choose the line, say what the file is, and attach it. The file is kept with the timesheet's other documents (the same storage, records capture and download), the line shows it has a file, and the timesheet's list of files says which line each one is for. A line from another timesheet is refused.

## Labour and plant costs, and the audit closure evidence pack (WF-G5, WF-G6)

Tests: `db/planttest.js` section 6 and `db/externalpayrolltest.js` section 8.

- **Labour and Plant Costs** (Job Costing). The labour and plant cost posted to jobs in a period, with the labour hours and machine units behind them, grouped by job, work order, project (the top job above), cost centre or grant, with totals and a CSV file for finance. The amounts are the posted ledger figures, so the report agrees with each job's own costs.
- **Audit closure evidence pack** (Payroll, Reports). One printable page for internal audit for a period, every figure counted from the records: paper eliminated (timesheets submitted and approved online, files attached, leave decided online); re-keying removed (crew entry, roster fill, employee files loaded and picked up from payroll, lines and hours sent to payroll); validation (the timesheet checks in force, timesheets returned for correction, pay runs and award rule sets approved by a second officer, award scenarios passing); and reconciliation (exports to the external payroll, lines rejected and resent, pay runs and gross paid). It ends with places for the preparer and internal audit to sign.

## Request numbers, stores and fuel on the timesheet line (WP12.07, WP12.14)

Migration 0420. Tests: `db/timetest.js` section 5f and `db/planttest.js` section 6. Screen: Time, the timesheet.

- **Request number.** Each line can carry the customer action request it was for, by number. A number that matches a service request is linked to it; a number from another system is kept as typed. Editing the line without saying leaves the number on it.
- **Stores and fuel from the line.** "Issue stores or fuel" starts a stores issue from the line: it takes the line's date, its job (the line's own, or the job its hours are costed to), the employee and the machine the hours were costed with. The items are added and posted in Stores as usual, and the line lists the issues raised from it.

## Recurring and routine work (WP12.11, WP12.12)

Migration 0421. Test: `db/jobcostingtest.js` section 11b. Screen: Job Costing, Recurring Work.

Routine work such as fortnightly mowing, an annual pump station service or a quarterly playground inspection is set up once as a schedule: its name and what is done, how often (weekly, fortnightly, monthly, quarterly, half yearly, annually, or every so many days), the next due date, how many days ahead to raise it, how many days it takes, the crew or officer, the job type and coding, and optionally a standing job to raise it under and a date it ends.

- Each occurrence is raised as its own job, named with its due date, starting on it and with the days to complete as its target, through the same job creation as any other job, so the job type's coding and the capital-only rule apply. Under a standing job, each occurrence is a work order beneath it.
- Occurrences are raised on the nightly pass, or straight away with "Raise what is due now". A schedule that has fallen behind catches up, and an occurrence is never raised twice.
- A schedule can be edited, paused and resumed, and lists the jobs it has raised.

## The right coding from the request (WP12.10)

Migration 0422. Test: `db/jobstocktest.js` section 4b. Screen: Job Costing, Coding Rules.

A council writes coding rules: when a request is of a given type, is about an asset of a given class, or is in a given locality (any combination), a job raised for it is coded to a job type, activity, cost centre and account, and optionally raised as a work order under a standing job. When a job is raised from a service request, or by the CAR system, without coding of its own, the most specific rule that matches is used (the more conditions it names, the more specific; then the lower priority number), and the job says which rule coded it. Rules can also be tried against a request before raising anything.

## A machine's figures, down to the transactions (WP10.20)

Test: `db/planttest.js` section 6. Screen: Plant and Fleet, a machine.

Under a machine's lifetime cost, recovery and net, the buttons Cost transactions, Recovery transactions and Fuel issues list what made each figure: the ledger lines on the machine's maintenance job and the jobs under it, with the journal, source, account and job; the posted usage lines charged out to other jobs, with units, rate, operator and journal; and the fuel issued, in litres. Each list totals to the figure above it.

## A machine started from its purchase order (WP10.18)

Migration 0423. Test: `db/planttest.js` section 6. Screens: Procurement, a purchase order; Plant and Fleet.

On an approved purchase order, a line for one item has "start a machine". It creates the plant record as commissioning, named and described from the line (with the order number and supplier), with the line's cost as its acquisition cost, the order date as its acquisition date and the line's cost centre, and its own maintenance job as every machine has. The line then points at the machine, so the supplier's bill is costed to it. A line starts one machine only. The registration, make and model are added in Plant and Fleet, and the capital value is still recorded in the asset register.

## The condition an asset is left in, from the work order (WP10.25)

Migration 0424. Test: `db/assettest.js`. Screen: Assets, a work order.

When a work order on an asset is completed, the officer can record the condition the asset was left in (1 excellent to 5 very poor) and, if assessed, its remaining life. That becomes a condition assessment on the asset, dated the day the work was finished, by the work order method, and rolls onto the asset as its current condition like any other assessment. Correcting the figure on the work order corrects the same assessment rather than adding another. The two-way interface with Asset Vision waits on its API being made available.

## Several spaces in one venue booking (BR-21)

Migration 0425. Test: `db/venuehiretest.js` section 6b. Screen: Venues & Fields, Several Spaces in One Booking.

Staff book the hall and the foyer for one event, or several fields over a weekend, as one booking. Each space has its own date and times and is checked for clashes on its own; if any space cannot be booked, none are, and the ones already taken are released. Together the spaces are one reference (VC number). Approving the booking approves every space and raises one invoice to the hirer, a line per fee per space, with each space's share recorded, so there is one payment. Cancelling one space credits its share off the invoice and leaves it for the rest; cancelling the last space leaves nothing owing. Bonds are held per space as before. The same selection in the resident app is still to be built.

## Rostering: patterns, availability and break rules (WP09.01)

Migration 0426. Test: `db/rostertest.js` section 8. Screen: Rostering, Roster & Scheduling.

- **Recurring patterns.** A pattern is a cycle of one to eight weeks of shifts (day, times, break, role, and the person or an open shift), such as a pool's two week rotation. It is laid down onto the roster as draft shifts for as many weeks as wanted, starting at any week of the cycle; a shift already on the roster for the same person, day and start is not laid down again.
- **Availability.** A person's regular day they cannot work (or prefer to), or a run of dates, optionally for part of the day.
- **Rules.** The break a shift longer than a set number of hours must carry, the longest shift, and the rest between one shift and the next, each with the council's own figure.
- **Checks.** Every shift in a week is checked against the rules, the person's availability, their approved leave and their other shifts, and the roster lists what it finds before the week is published. Public holiday rates are applied by the award engine as before.

## Planned leave by team (WF-D7)

Test: `db/establishmenttest.js` section 4. Screen: People, Leave Analysis.

The leave analysis already shows what is owed by team, in hours and dollars, rolled up the organisation structure. It now also shows each team's planned leave (approved or requested leave that has not started yet), and a table of planned leave by team for each of the next twelve months by the month it starts, with how many of those requests are not yet approved. The planned hours are also in the CSV export.

## From a payroll report to the payslip lines (WP08.38)

On Payroll reports, a row of the employee trial balance, the deductions, allowances and novated lease reports, or a line of the wages declaration, opens to the payslip lines behind it: the pay run, the period, the employee, the line, the hours and the amount, with the total and the number of payslips. An employee's row opens to all their lines for the period; a deduction or allowance row opens to just that line; a line of the wages declaration opens to every employee's lines in it.

## Time in the field (WP12.08, WF-C6, WF-C7)

Migration 0431. Screen: My Workspace, In the Field. Test: `db/selfservicetest.js` section 12.

A phone sized screen for recording the day without going back to base. Everything on it is the signed-in person's own.

- **Clock on and off.** The time recorded is the phone's local time. If the person allows it, the location is read when they clock on or off, and only then. A clock off is paired with the clock on before it and becomes a line on that week's draft timesheet, from start to finish, less the break they enter; the clock events are kept as the evidence behind the line. Clocking on twice, clocking off without clocking on, a clock off before the clock on, or one more than a day after it, are refused with the reason.
- **A docket line.** The date, start, finish and break, with the job number, the customer request number and the plant number and hours, go onto the week's draft timesheet in one step. The week's timesheet is started if there is not one. A job or plant number that does not exist is refused, naming it. Plant use is charged to the job. A request number that matches a request in LGERP is linked to it; another system's number is kept as typed.
- **Without coverage.** What is recorded is kept on the phone and sent when it reconnects, carrying the key it was made with, so the server records it once however many times it is sent. If it arrives after the week's timesheet was submitted, it is refused with the reason and set aside on the phone for the person to see. The screen shows how many are waiting and asks the person not to sign out until they have gone.
- **What the phone holds.** Signing out clears what the phone has read. Signing in as somebody else removes the previous person's waiting entries rather than sending them under the wrong name, and never shows them to the next person.

## Offer and contract letters, and the new starter's own details (WP09.02)

Migration 0432. Screens: Recruitment, a candidate's Letters, and the onboarding checklist. Test: `db/recruitmenttest.js` section 7e.

- **Letter templates.** The council keeps its offer and contract letters as templates with fields in double braces: the candidate's name and email, the position, team, grade, employment type, salary, start date, the council's name, the officer's name, today's date and the application reference. A template naming a field a letter cannot fill is refused, naming it. The two templates loaded with LGERP are proposals for the council to replace with its own wording; they are not legal advice.
- **A letter for a candidate.** From the candidate's card (at interview, offer or hired), choose the template and give the salary and start date offered. A salary above the top of the requisition's range is refused. The letter is kept exactly as made, numbered, and can be printed or emailed to the candidate with the letter attached. Making an offer letter moves the application to the offer stage. The candidate's answer, accepted or declined, is recorded once.
- **The new starter's details.** From the onboarding checklist, the new starter is sent a link that works once and for 14 days. It opens a plain form, with no sign-in, for their tax file number declaration (the number is checked against the ATO's check digit), whether they are a resident for tax, whether they claim the tax-free threshold, any study loan, their super fund or the council's default fund, their bank account and an emergency contact. Nothing they give reaches their employee record until a payroll officer applies it; payroll sees the tax file number and account number only in part. Applying sets the tax file number, the tax scale from the declaration, the bank account and the super fund on the employee record, and needs payroll.bank_details. Once a person has been paid, their details are changed on their employee record instead, where a change to bank or super is approved before it is made.
- **What is kept.** The new starter's details are not written to the row-change audit, which would keep the full tax file number and account number for good; who sent the link, when it was used and who applied it are kept on the record itself. A refreshed test copy clears them.

## Several spaces in one booking, from the resident app (BR-21)

In the resident app, My Venue Bookings, **Book Several Spaces** books more than one space for the same event, such as a hall and its foyer, each at its own times. Every space is checked as an ordinary booking is (open days, notice, clashes), and the hire terms for each venue are accepted before booking. They are booked together or not at all, under one reference. Where none of the venues needs the council to approve, the booking is confirmed straight away onto one invoice and can be paid at once; otherwise it waits as a request and nothing is owed until an officer approves it. A resident sees only their own multi-space bookings.
