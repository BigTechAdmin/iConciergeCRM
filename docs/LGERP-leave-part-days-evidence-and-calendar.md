# Leave: council types, part days, evidence, amendments and the calendar (M12)

Migration 0389. Test: `db/leavemoretest.js`. Screens: People, Leave, with the tabs Team calendar, Evidence and amendments, and Leave types; timesheets.

## Council leave types

A council adds its own leave types, such as wellbeing days, alongside the award's. Adding or changing one needs `payroll.approve`. Each has:

- a code and a name;
- hours a year, which accrue through the monthly accrual like any other type;
- whether it is paid;
- the number of days after which a certificate is needed, if any;
- who may take it: the employment types it is for, and a minimum length of service in months.

A request for a type the employee is not eligible for is refused, saying why. The award's own types are not changed here.

## Part days

Leave for part of a day carries its start and finish times. It is on a single date, and its hours must fit between the times. The times show on the request and on the team calendar.

## Evidence and the certificate rule

A medical certificate or other evidence is attached to a leave request. The file goes on the employee's personnel file, so its access and retention are the personnel file's, and is linked to the request.

A leave type with a certificate rule (personal leave after two days, for example) cannot be approved for more working days than that without evidence attached.

## Amending approved leave

Approved leave can be amended: new dates, new hours and the reason. The hours already taken go back on the balance, the request goes for approval again, and what it was, what it became, the reason and who changed it are kept. Cancelling leave, taken or future, still puts the hours back as before.

## The team calendar

Four weeks at a time, for everyone or for one part of the organisation and the parts under it: each person's leave, approved or waiting for approval, day by day, with how many people are away each day.

## Leave on the timesheet

A timesheet shows the approved leave in its week. Leave is not counted twice:

- a day of approved full-day leave cannot also be entered as work;
- hours that overlap part-day leave are refused, and the rest of that day can be worked.

If the day was in fact worked, the leave is amended.
