# LGERP, the establishment and the leave

Build `the-establishment-and-the-leave-2026-10-06d`. Build 2 of the sequence: three of the four People and Payroll items you asked for.

---

## 1. Establishment Count

It was partial and quietly wrong in four ways.

**It counted chairs, not FTE.** Positions have carried an `fte` column since the module was written and nothing anywhere summed it, so a 0.5 FTE seat and a full-time one were both "1". A council's reported establishment was its number of desks.

**There was no funded flag at all.** Every active position counted, whether the money for it existed or not. A council with eleven vacancies, four of them held open against a saving, read "11 vacancies" and had no way to see the four. That matters because the two lead to opposite actions: a funded vacancy is a seat to recruit to and a cost that will land; an unfunded one is a decision already taken.

**The roll-up stopped after one level.** The org chart recursed exactly one level below a directorate, although units go five deep. So a position in a section under a branch was in the grand total and in nobody's directorate. The header said one number and the rows beneath it added to another, on the same screen, with nothing explaining the gap.

**And the quiet one: saving a position wrote no FTE at all.** Not on insert, not on update. So an FTE loaded correctly from a council's own CSV was overwritten back to 1.0 the first time anybody edited that position to fix a title. A council whose establishment is 412 FTE across 460 seats would have watched it drift to 460 as people tidied spelling, with nothing ever looking wrong.

### What it does now

`Administration → People → Establishment` answers in **both heads and FTE, side by side, always** — because a manager rosters heads, a budget is built from FTE, and a report that shows one is wrong for whoever wanted the other.

Three facts, deliberately separate, because a boolean cannot say any of them on its own:

- **funded** — is the money there,
- **funded FTE** — how much of it, because a full-time seat the budget only carries 0.8 of is ordinary,
- **funded from and to** — a position out of a one-year grant is establishment this year and not next, so the report takes a date and next year's budget is built by asking it about a future one.

Funded vacancies and unfunded vacancies are two columns. "Funded establishment that nobody is in" is its own figure, which is the one a finance director is actually after.

Every row is "this unit and everything under it", to any depth, through one database function that the leave report also uses — so the two cannot disagree about who is in which part of the organisation. A position attached to no unit at all is **named with its own number**, because that is a real thing a council's data does and a reader who adds the column up and gets a different answer deserves to know why.

---

## 2. Leave, and the Leave Analysis Report

There was **no leave data model of any kind**. Leave was a form submission with a from date, a to date and no quantity. Nothing could be totalled, no balance existed, and the employee-benefits provision that sits in every council's financial statements could not be produced at all. The STP schema even carried a year-to-date paid-leave figure fed from payslip lines nothing ever produced, so it reported zero and reconciled perfectly.

**Everything is in hours.** A council pays leave against a 38-hour week with part-timers on every pattern there is, so "four days" is not a quantity until you know whose days.

**A balance is stored and explained.** The figure lives in one table and every movement behind it in another, because derived-only would mean a council's opening balances at cutover need a movement for every hour ever earned, and stored-only would mean a payroll officer who disputes a balance is told a number and cannot be shown where it came from. That is the most common argument in a payroll office.

The behaviour that matters:

- **Submitting moves nothing. Approving moves the balance.** A request nobody has decided has not reduced anything.
- **Cancelling approved leave puts the hours back as its own movement**, not by deleting the one that took them, so a balance that went down and came back up can be explained.
- **Long service leave cannot go into advance** — a negative balance is money the council never gets back if the person leaves. Annual leave can, because councils genuinely grant it.
- **The accrual runs pro-rata on each position's FTE**, which is the single thing a hand-built leave spreadsheet always gets wrong, and it **refuses to run the same period twice**. Leave nobody earned looks exactly like leave somebody did.
- An adjustment with no reason is refused, and an opening balance cannot be set twice — a correction is a movement, not a quiet replacement of what the council came across with.
- Moving a balance by hand is `payroll.approve`, the same bar as approving a pay run, because it has the same consequence in money.

### The report

`Leave Analysis` rolls up the organisation structure and gives three things per part of it:

- **what is owed** — the balances of the types paid out on termination, in hours and in dollars. This is the audited provision.
- **what is building up** — who is over the excessive-leave threshold (304 hours, eight weeks on a 38-hour week; pass your own if it differs). Excessive annual leave is both a cost that grows with every pay rise and a WHS matter.
- **what was taken** in the period, which is what tells a manager whether their team is actually having its leave.

**The total is over the roots, not over every row.** Every row is already a roll-up, so adding them all counts a branch once for itself, once for its directorate and once for the executive. That is how a hierarchy report triples a council's leave liability and gets quietly believed. On the demonstration data: 4,905 hours over the roots against 11,653 if you added every row.

Dollars are at **today's** rate, which is what the council would pay the balance out at, so the figure moves when an award increase lands. On-costs are **not** included, and the report says so: superannuation, leave loading and payroll tax are a council-level percentage applied in the notes, not a per-employee figure, and inventing one would be a number somebody reconciles against and cannot.

---

## 3. Multiple organisation structures

There was exactly one tree: one parent per unit, one position per employee. A council runs several at once over the same people — operational (who reports to whom), cost centre (how the money is cut, which rarely matches), WHS zones (which follow buildings), annual reporting (which follows neither), and a program structure for the life of a program.

The existing tree **becomes the operational structure and nothing that read it reads anything different**. Every unit that existed was backfilled into it. Others sit beside it.

**A secondary structure places the person, not the position.** A position belongs to the operational structure and is what approvals route through; placing a position in two structures would make "who is this person's manager" a question with two answers, and the day those disagree is the day a purchase order is approved by somebody with no delegation. Placing somebody into the operational structure is refused by name, pointing at the Positions screen.

It also means a person can be **split** — 0.6 in one cost centre, 0.4 in another — which is exactly what a cost-centre structure exists to express and which a single parent could never say. A placement that takes somebody past one whole person **warns rather than refusing**, because a council mid-restructure genuinely looks like that for a fortnight and refusing the row would make them record nothing instead of something slightly wrong.

One defect found on the way: a unit created in the app belonged to **no structure at all**, so it appeared in the org chart and in no structure's tree. New units now join the operational structure, and a sub-unit inherits its parent's.

---

## 4. What is NOT in this build

**Running payroll properly** is the fourth item and it is the next build. To be clear about what is already there and what is missing, because the gap is not where it looks: the calculation is genuinely good — real award interpretation with clause numbers, real ATO coefficients, STP Phase 2. What is missing is everything after it:

- **salaried staff cannot be paid at all** — the run is driven entirely off timesheets, so an employee with no timesheet produces no payslip, and there is no annual salary field anywhere;
- no GL posting, so a pay run never reaches the ledger;
- no bank file, and no employee bank account fields to build one from;
- no deductions beyond PAYG — no salary sacrifice, union fees, child support or additional tax;
- nothing ever sets a run to paid;
- no termination or ETP pay, no back pay, no pay-run reversal.

That is the next build, and now that leave exists, paid leave can finally appear on a payslip rather than reporting as zero.

---

## 5. What was checked

Gate green: **91 suites, 0 failures.**

- **New suite, `db/establishmenttest.js`, 60 checks.** It proves the FTE survives a title edit (the quiet defect), that a three-level structure reconciles, that submitting leave moves nothing and approving moves exactly the hours, that cancelling puts them back as a movement, that the accrual refuses a second run of the same period, and that the analysis totals over the roots rather than every row.
- Re-run green: Organisation 90, My Workspace 61, Payroll 73, STP 77, Cutover 163, register coverage 124, API shape, route coverage.
- The route ratchet caught a route I had added and never exercised, so it is now covered rather than listed.

Demonstration data has leave balances with a real spread, somebody deliberately over the excessive threshold, an unfunded vacancy, a part-time position, a position funded below its own FTE, and a cost-centre structure with one person split across two of them — because a screen where every figure is a whole number proves nothing about which number it is counting.

When you unzip it, `http://localhost:3000/health` should say `the-establishment-and-the-leave-2026-10-06d`.
