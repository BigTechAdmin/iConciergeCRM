# Timesheets that fill themselves in, and planning leave (WF-C3, WF-C10, WF-D6)

Migration 0407. Tests: `db/timetest.js` section 5c, `db/establishmenttest.js` section 4c, `db/payrolladjtest.js`. Screens: People, Time & Attendance; My Workspace, My leave.

## Filling in a timesheet

On a draft timesheet, **Fill in from** offers:

- **the published roster**: each published shift for the week becomes a day, with its hours, break and location, noted as rostered. Draft shifts are not used.
- **the previous timesheet**: each worked day of the person's last timesheet, moved on to this week, with its work type, location, job and cost centre. Days away are not copied.
- **my standard week**: the person's saved usual week, by day of the week.

**Save this week as my standard week** keeps a timesheet's worked days as the standard week.

Days already entered are left alone, and a day of approved leave is skipped by the same check a day typed by hand goes through. The screen says how many days were filled in and why any were left alone. Staff then change only what was different.

## Planning leave

When a person chooses a leave type and a start date in My leave, they see the balance they will have on that date: the balance now plus the monthly accruals still to run before it, and what it would be if the requests still waiting were approved. Approved leave has already come off the balance, so it is not taken off twice.

Staff can see the same projection for anybody under People, Leave.
