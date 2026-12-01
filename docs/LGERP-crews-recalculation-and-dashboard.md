# Crew entry, recalculation and the workforce dashboard (M12)

Migration 0391. Test: `db/workforcetest.js`. Screens: Payroll, Crews, recalculation and dashboard tab; My Workspace, My Timesheets.

## Crew entry

A supervisor or leading hand enters one set of hours for a crew: the date, start, finish, break, the work and the location.

- The line goes on each worker's own draft timesheet for that week, marked as a crew entry with who entered it.
- A worker on approved full-day leave that day is skipped, and the screen says why.
- A worker whose timesheet is already submitted or approved is skipped.
- A locked pay period is refused.

**The worker's answer.** In My Workspace, each worker sees the hours entered for them and confirms them or disputes them. A dispute needs a note saying what is wrong. A worker can only answer for their own lines.

**A dispute holds the timesheet.** A timesheet with a disputed crew line cannot be submitted until the supervisor and the worker settle it.

The crew entries list shows each worker's answer and note.

## Recalculating paid periods

After a rule or rate changes (for example, a new award rule set approved from a date already paid), the approved pay runs whose periods end in a span are worked out again:

- under the approved rules for their dates;
- from the timesheets as they now stand.

Each employee's earnings now are shown beside what was paid, run by run. Back pay already paid is left out of the comparison.

**Holding what is owed** needs `payroll.approve`. Each employee owed money gets an adjustment, paid in their next pay run. Overpayments are listed for the council to recover under its own policy; nothing is deducted automatically.

## The workforce dashboard

For a span of dates, by part of the organisation:

- overtime hours and overtime paid, including call-outs;
- allowances paid;
- leave hours taken;
- timesheets, and the share submitted on time (by the day after the week ends);
- the average time a timesheet approval took, in hours.
