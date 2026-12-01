# LGERP, access that keeps up

Requirements list v0.1, Release 1, module M01, fifth block. Delivered in build `m03-2026-10-31b` with the fourth block. With these two, every M01 item is built.

## What this delivers

| Item | What it asked | Now |
| --- | --- | --- |
| WP04.23 | Payroll approval in the same delegated authority framework as everything else | Built: pay runs can be approved by the **Pay run** approval path |
| WP04.19 | System-triggered, continuous access reviews | Built: each person's manager confirms their access every so many days |
| WP04.22 | Access that no longer matches a person's role flagged, especially when the role changes, plus an access review report | Built: a change of role or position raises a review straight away, and the **Access Reviews** tab carries the report |
| WF-E2 | Reminders to staff who have not submitted a timesheet | Built: emailed a set number of hours before the week ends |

## Pay runs by delegation

Until now, anybody with **Approve pay runs** could approve any pay run. Switch on **Pay runs are approved by the Pay run approval path** (Approval paths, Settings) and the officer must also hold, act in, or have a delegation from the position the path names, exactly as every other approval is decided. The **Pay run** path under Approval paths can:

- name a position (for example the Manager Finance);
- follow the manager of the officer who prepared the run;
- go to the first position whose financial delegation covers the run's gross.

The officer who prepared a run can never approve it. An officer with the override permission can approve outside the path, with a reason. The pay run records by what right it was approved, and the reason for an override.

The pay run permission is still needed as well. The path adds to it and does not replace it.

## Access reviews

**On a change.** The moment somebody's role changes, or the employee behind a sign-in moves position, the database notes it, whichever screen or import made the change. Within minutes a review is raised to the manager of the job they do **now**. If a review of theirs was already waiting with their old manager, it is withdrawn, saying why, and replaced.

**Periodically.** Set **Each person's manager confirms their access every N days** (7 to 730). Every active person without a review waiting gets one.

**The review** arrives in the manager's Approvals inbox like anything else, and is reminded and escalated the same way. It says, in words, what the person's role lets them do and any temporary access they have.

- **Approve** means the access is right for what they do now.
- **Decline**, saying what should change, means it is not.

The person cannot confirm their own access. **Nothing is removed automatically.**

**For user administrators,** Administration, Users and roles, **Access Reviews**:

- **For you to act on:** reviews where a manager said the access needs to change, and people with no staff profile (so no manager to ask). Make the change, then record what was done.
- **Raise a review round now.**
- **The access review report:** every active sign-in, with what is worth asking about it:
  - can do everything;
  - no staff profile;
  - never signed in, or not signed in for 90 days;
  - has temporary access;
  - role or position changed since the last review;
  - the last review said change is needed;
  - never reviewed.

Every review and its outcome is in the **Access and permissions** audit report.

## Timesheet reminders

Switch on **Email staff who have not submitted their timesheet**, and choose the day the week ends and how many hours before then to remind. From that point, everybody paid from a timesheet who has not submitted one for the week gets one email, once per week. Salaried staff and staff without an email address are not reminded.

Reminders to approvers with items waiting were delivered in the approvals block.

## Switching them on

All four ship switched off. They are on People and Payroll, Approvals, Approval paths, Settings, under **Pay runs, access reviews and timesheet reminders**. Before switching on pay run delegation, set the **Pay run** path and check the approving officer is linked to their staff profile.

## Where it lives

| | |
| --- | --- |
| Migration | `0330_access_reviews_and_reminders.sql` |
| API | `apps/api/src/org/access-review.service.ts`; pay runs in `apps/api/src/payroll/payroll.service.ts`; timesheet reminders in the approvals sweep |
| Screens | Approval paths settings; Users and roles, Access Reviews |
| Tests | `db/accessreviewtest.js` |

## M01 is complete

Every item in module M01 (approvals, access control and audit) is now built. Next is M02.
