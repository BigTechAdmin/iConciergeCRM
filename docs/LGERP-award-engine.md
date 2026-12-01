# The award engine (M12, second part)

Migration 0390 and seed 0173. Test: `db/awardenginetest.js`. Screens: Payroll, Award engine tab; timesheets.

All the new rates and thresholds below are proposals to confirm against the Local Government (State) Award and the council's agreement. They are award rules, so a council changes them without code.

## Approved rule sets

The award rules are kept as dated sets. The rules in force at installation are recorded as approved.

1. **A new set** (the 2026 award, for example) is started from a date. It is a draft, copied from the set in force on that date, with any changes given.
2. **Changes** are made to the draft. An approved set is not changed in place; it is replaced by a new dated set.
3. **Submitting** needs a description of the testing done.
4. **Approving** needs `payroll.approve`, by an officer other than the one who submitted it. A submitted set can also be returned to draft.

Only an approved set applies. Earlier sets stay, so back pay and audit use the rules that applied at the time. The existing award rules screen still corrects a value in the set in force, and that change is audited.

## Overtime by the day

Where the council sets a daily limit (the rule is off, at 0, until it does), hours past it are overtime even in a week under 38 hours. The larger of the daily and weekly overtime is paid, never both.

## Shifts

These apply to employees marked as rostered shift workers. A day worker who stays late is paid overtime, not a shift penalty.

- **Afternoon penalty**, 12.5 per cent, on weekday hours of a shift finishing after 6.30pm.
- **Night penalty**, 15 per cent, on weekday hours of a shift starting before 6am.
- **Broken shift allowance**, once for a weekday with two shifts at least an hour apart.

## Call-out, standby and the rest break

A timesheet line is work, a call-out or standby.

- **A call-out** is paid at least the minimum (3 hours) at the call-out rate (double time).
- **Standby** is paid the standby allowance for each day on standby.
- **The rest break.** A call-out followed by work less than 10 hours later is listed as an exception before the period is sent.

## Time in lieu

A timesheet can take the week's overtime as time in lieu, chosen while it is a draft. The overtime is then not paid; its hours at their overtime rate go to the TOIL bank when the pay run is approved.

## RDO

An employee on a 19 day month (or 9 day fortnight) accrues 0.4 hours of RDO for each weekday worked, banked when the pay run is approved.

## Excess time

For staff not paid overtime, hours past the week are excess time, not overtime. The employee's record says what happens to them: banked as time in lieu, paid at the ordinary rate, or recorded only.

## The banks

- **Caps.** Time in lieu (76 hours) and RDO (38 hours) are banked up to the cap. Anything over is paid instead, at the ordinary rate.
- **Banked once.** A timesheet banks only once, however many runs read it.
- **Expiry.** Time in lieu older than its expiry (6 months) is forfeited, as a movement on the balance.
- **Payout.** Time in lieu or RDO can be paid out. The hours come off the bank and are paid in the next pay run at the ordinary rate.

## Higher duties

Higher duties are requested for a period, at a higher grade and step or at an hourly rate (the rate for a machine, for example), with the reason. They are approved by an officer other than the one who asked.

Approved higher duties for a week pay the difference between the higher rate and the employee's own rate on the week's hours, weighted for overtime and penalties. Unapproved higher duties are not paid, and are listed as an exception before export.

## Allowances

A catalogue of allowances, each with its unit and rate, and whether evidence is needed. To start with:

| Allowance | Unit |
| --- | --- |
| Tool | per week |
| Wet weather | per day |
| Height | per day |
| Dirty work | per hour |
| Private vehicle | per km, evidence needed |
| Licence | per week, evidence needed |

A council adds its own. An allowance is either:

- **claimed** on a timesheet line while the timesheet is a draft (a claim that needs evidence cannot be made without it); or
- **held standing** by an employee from a date, and paid for each day, hour or week worked.

## The timesheet line

Each line also records the work type, location, job, cost centre and whether it was higher duties.

## The export

The period file to an external payroll carries the new buckets, each with its pay code in the map:

- AFT and NIGHT, penalty hours;
- CALLOUT hours;
- STANDBY days;
- BROKEN shifts;
- HD hours;
- TOIL_BANK, RDO_BANK and EXCESS hours;
- AL_ and the allowance code, the quantity.

## Flexi-time

Migration 0392. Test: `db/flexitest.js`. Screens: Payroll, Flexi-time tab; My Workspace, My Timesheets.

**A scheme** sets:

- the bandwidth, the hours of the day that count (7am to 7pm to start with);
- the core hours staff are expected to be at work (10am to 3pm);
- the standard day (7.6 hours);
- the settlement period in weeks, from a first Monday;
- how much credit carries over and how much debit is allowed (10 hours each);
- how many flexi days may be taken in a period (one).

Setting up a scheme, putting staff on it and settling need `payroll.approve`.

**The balance** is the opening carried from the last settlement, plus hours worked inside the bandwidth, less the hours expected: the standard day for each weekday that is not a public holiday, less any leave other than a flexi day. Hours outside the bandwidth do not count and are shown. A day worked without covering the core hours is listed. Staff see their own balance in My Workspace.

**Flexi days** are a leave type. A flexi day is taken from the balance, so the day is expected and not worked. Only staff on a scheme can take one, and only up to the scheme's allowance in the period.

**Settlement.** At the end of a period, each person's closing balance is settled. Credit above the carry-over limit is forfeited; debit beyond the limit is carried at the limit and the rest is reported for the manager. A period is settled once, and the next period opens with what was carried.
