# History from the old system (M21)

Migration 0401. Test: `db/historytest.js`. Screens: Set Up Your Council (four new steps); General Ledger, Ledger History (old system); People, Pay History (old system); Administration, Legacy Archive.

A council cannot delete its records, so what it ran before comes with it, not only the balances it closed on. Four new steps in Set Up Your Council carry that history. Each keeps the old system's reference, so two trial loads into Test and the final load run from the same mapping, and each updates what the last one loaded. Each can be reverted, and each ends with a reconciliation to compare with the old system.

## The prior-year ledger

Every journal line from the years before go-live, for as many years as the council agrees to bring.

- **Kept beside the live ledger, never posted to it.** The opening trial balance already carries those years. Posting them again would double every balance.
- **Every journal must balance.** A file with a journal whose debits and credits differ is refused whole, and the journals are named.
- **Mapped to the new chart.** An account is matched by its code, or by the New Account Code column where the old code is different. A line whose account cannot be matched still loads under its old code, and is listed for somebody to map.
- **The financial year and period** are worked out from the date.

The reconciliation gives, for each year, the number of journals and lines and the total debits and credits.

On General Ledger, Ledger History (old system), Finance sees the history by year, then by account, then the journal lines. The prior-year comparatives in the statutory statements include it.

## Budget amendments

Every change the council made to an adopted budget, for this year and the prior years agreed with the council: quarterly reviews, revotes and amendments by resolution.

- Each amendment is its own record beside the adopted figure, with its reason and the council resolution.
- The quarter can be given, or is worked out from the date.
- The revised budget is the adopted budget plus the amendments, as when an amendment is made in Finance. The adopted figure is kept.
- Reverting the load removes the amendments and puts the revised budget back.

The adopted budgets themselves, for any year, are loaded by the existing Adopted Budget step.

## Pay history

One row per payslip from the old payroll system: the gross, tax, super, other deductions, net pay, hours, and the lines of the payslip as they were.

- **Kept beside the live pay runs.** A payslip from years ago is never counted in this year's year-to-date figures, in Single Touch Payroll or in the payroll reports.
- **Net pay is checked** against the gross less tax and deductions.
- **A former employee** who is not in the employee register keeps their history under their number, and is listed in the reconciliation.

On People, Pay History (old system), a payroll officer (payroll.approve) sees an employee's payslips and their lines. Nobody else can.

## Program registrations

The registrations in programs from the incumbent venue and programs system (BR-18), alongside the venue bookings step.

- The child or adult is found on the parent's account by name and date of birth, or added to it as a participant.
- Registered, waitlisted and cancelled registrations come across, with the amount paid. No invoice is raised, because what was owed comes across in the opening balances.
- The reconciliation gives, for each program, how many are registered and waiting and what was paid, and names any program with more registered than places.

## The legacy archive

Anything else the old system knew that the council must keep: a rates notice history, an old licence register, a correspondence register, the history of a module LGERP does not run.

- **Every column of the file is kept** with the record, under its own heading, so nothing is lost in mapping.
- **Linked** to the property or customer it is about, by number. A number that matches nothing is reported, and the record is still found by searching for it.
- **Read only.** It is loaded and reverted through Set Up Your Council, and kept under the council's disposal authority.

On Administration, Legacy Archive, an officer searches on any column, by module and by date. **Each record is shown only to staff who may see the module it came from**: a rates notice history to rates staff, an old dog register to animal management. Records from a module LGERP has no permission for are shown to configuration administrators only.

## WA valuations

The Land Valuations step now takes the Landgate **gross rental value** (GRV), which most improved land in WA is rated on, and the **unimproved value** (UV) in the land value column. A property rated on GRV may carry no land value at all, so one of the two is required. A valuation with a GRV is recorded as from Landgate unless the file says otherwise.

## Plant

Plant and fleet, plant groups, charge-out rates and meter readings were already loaded by the existing Plant steps.
