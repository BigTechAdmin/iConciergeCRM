# Closing a pay period (M12, first part)

Migration 0388. Test: `db/payclosetest.js`. Screen: Payroll, Pay period close tab.

## The pay calendar

Each pay group has a calendar of pay periods, each with its start, end and pay date. **Add periods** generates them from a first start date on the group's frequency: weekly, fortnightly or monthly, a year's worth unless another number is given. The pay date defaults to four days after the period ends. Setting up the calendar needs `payroll.approve`.

## Timesheets and leave for the period

For a pay group and period, one view shows each employee's timesheets:

- approved;
- submitted and waiting for approval;
- draft;
- returned for correction;
- missing, with the week endings that have no timesheet.

Missing weeks are only counted for staff paid from timesheets. Leave waiting for approval and approved leave in the period are shown beside them. A second table shows what is waiting with each approver, so payroll knows whom to chase.

## Exceptions

Before the period is sent, the exceptions are listed:

- high overtime in a week, over 10 hours unless another limit is given;
- negative leave balances;
- timesheets not submitted, or not approved;
- leave not approved;
- entries with no start or finish, that finish before they start, whose break is as long as the shift, or over 12 hours;
- entries that overlap;
- timesheet corrections not yet decided.

## Totals against the last period

Hours and value by pay code and cost centre, beside the period of the same length immediately before, with the change. The value is an estimate at each employee's base rate and the award multiplier, for comparison only; the payroll system calculates the pay.

## Locking

Sending a period to the external payroll locks it. A period can also be locked by hand. Once locked:

- its timesheets cannot be edited, started or submitted;
- an approved timesheet is changed only through a correction.

Opening a locked period again needs `payroll.approve` and a reason, which is kept.

## Corrections to an approved timesheet

A correction gives the timesheet's corrected entries and the reason. The entries are checked: each finishes after it starts, no break is as long as the shift, none overlap, and every date is in the timesheet's week. Only one correction per timesheet can wait at a time.

Deciding needs `payroll.approve`, and the officer who asked for the correction cannot approve it. Declining needs a reason. On approval:

- the original entries are kept with the correction;
- the timesheet holds the corrected entries;
- if the period was already locked, the correction is flagged for the next export.

The next period's export then carries the difference the correction makes, bucket by bucket, as adjustment lines dated to the corrected week, and the correction records which export sent it.

## Parallel runs

To check LGERP's interpretation against the payroll system, load the payroll system's results for the period: a CSV of employee number, pay code and hours. Each employee and pay code is compared:

- **match**, within the tolerance in hours (0.1 unless set);
- **differs**, with the difference;
- **only in LGERP** or **only in the payroll**.

Each run is kept for sign-off. Recording one needs `payroll.approve`.

## The integration outcome report

For a span of dates: every export with its lines accepted, rejected and awaiting a result, the totals, the rejection reasons with how many lines each, and the parallel runs.

## Timesheets by pay period, and quick entry

Test: `db/flexitest.js`. Screen: My Workspace, Quick entry.

Timesheets are kept by week. In My Workspace they are also shown by the pay period of the employee's pay group, from the pay calendar: each week in the period with its hours and status, the total, and the pay date. With no calendar period for the date, the period is the week.

- **Start the period** opens a draft timesheet for each week that has none.
- **Submit the period** submits each draft week and says, week by week, what happened. A week that cannot be submitted (a disputed crew line, a locked period) is reported with the reason.

**Quick entry** is the screen for a phone or tablet in the field: one column, large controls and short pick lists. Pick the day, start, finish and break, and save; the day's timesheet is opened if needed. The pay period is shown beneath, with its total and a single button to submit it. Each save is one small request, so it works on a slow connection.
