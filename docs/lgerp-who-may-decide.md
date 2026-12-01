# LGERP, who may decide

Build `approvals-2026-10-31a`. Requirements list v0.1, Release 1, module M01, second block.

## What this delivers

| Item | What it asked | Now |
| --- | --- | --- |
| WP04.06 | Purchasing limits and delegated authority by position, routed by value | Built |
| WP04.07 | Approval limits for acting staff during leave | Built |
| WP04.10 | The same person cannot raise and approve the same transaction | Built for approvals, requisitions, purchase orders and leave |
| WP04.12 | The council configures its own approval routing | Built: Approval paths |
| WP04.17 | Second-person sign-off, configurable by council staff | Built: a second approver over an amount, per kind |
| WF-E1 | Different paths per kind, second level by rule | Built |
| WF-E2 | Reminders to approvers before the due date | Built for approvers. Reminders to staff who have not submitted a timesheet are still to come |
| WF-E3 | Escalate overdue approvals | Built |
| WF-E4 | Return for correction with a reason, resubmit, history kept | Built |
| WF-E5 | Planned delegations for a date range | Built |
| WF-E6 | Bulk approval with exceptions held back | Built |
| WF-E7 | Notifications | Email built. Staff push notifications are still to come, because staff do not have the mobile app |

People, Approvals now has four tabs: To decide, Raised by me, Delegations and Approval paths.

## What was wrong before

An approval named a position, and the inbox showed who held it and who was acting. Nothing checked either. Anybody who could open the Approvals screen could approve anything in it, including a request they had raised a minute earlier. Purchase orders checked the dual approval threshold and nothing about the approver's own limit, so a $5,000 officer could approve a $90,000 order.

## Who may decide

A request is routed to a position. The server decides who may act in that position today, from the organisation chart:

1. **The holder of the position.**
2. **The acting delegate position**, while nobody active holds the seat (the holder is on leave or has left).
3. **The acting staff member** the holder named on their profile, for the dates they gave.
4. **A planned delegation** from the holder, for a date range, optionally only some kinds and up to an amount.

Nobody else can decide it. An officer with the new permission **Decide an approval outside its routing** can, but only with a reason, and it is recorded as an override.

Every decision records which of these it was, and the position title as it read on the day. "By what right was this approved?" is answered from the record.

## Raising and approving are two people

The officer who raised a request cannot approve it. The same holds for purchase requisitions and purchase orders (including the second approval on a high-value order), and nobody can approve their own leave.

Declining or returning your own request is allowed, because that is withdrawing it.

A council with one officer for a function can switch this to **One officer may do both, with a recorded reason** in Approval paths, Settings. It is off by default.

## Purchase delegation limits

Approving a requisition or a purchase order now needs a delegation that covers its value: the purchase limit on the approver's position, a position they are acting in today, or a planned delegation to them (capped at the delegation's own ceiling). The refusal says what the value is, what the officer's limit is, and which position can approve it.

A council can set this to **warn** instead of refuse. The approval then goes through with the warning recorded.

What the approver used is stamped on the requisition or order: the route and the position title.

## The council's paths

Approval paths lists every kind of approval. Each has:

- **First approver**: the requester's manager, a named position, or the first position up the line whose purchase limit covers the amount.
- **Second approval over an amount**: by the next level up, or a named position. The second approver must be a different person.
- **Days to decide**, and a **reminder** a number of hours before.
- **Escalation**: a number of days after the due date, to the next level up or a named position.
- **Bulk limit**: at or over this amount, bulk approval holds it back.

The kinds used to be fixed in the database. A council can now add its own, for example a plant requisition or a journal, without a release.

## Return for correction

An approver can return a request with what needs correcting. The requester sees it under Raised by me with the reason, fixes it and resubmits. It goes back to its first approver and keeps its reference and history.

A returned timesheet goes back to draft with the reason on it. Submitting it again reopens the same request.

An HR form and a contract variation cannot be returned, because what was submitted is the record. They are declined with the reason and raised again.

## Bulk approval

Tick the requests and press Approve selected. Anything that needs a look on its own is held back and listed with why:

- at or over the kind's bulk limit;
- a timesheet with weekend hours, or more than 38 hours;
- anything returned for correction before;
- anything the officer cannot decide (routed elsewhere, or raised by them).

## Reminders, escalation and email

Every few minutes LGERP reminds the approvers of anything coming due, and escalates anything past its escalation date to the next approver. Run reminders and escalation now does it on demand.

Email goes to everybody who can decide in the seat today (the holder, the acting staff member, the acting delegate position while the seat is empty, and any delegate) when a request arrives, reaches its second step, is resubmitted, is escalated or is coming due. The requester is emailed when it is approved, declined or returned. Every email is recorded in the request's history. Emails go through the council's email settings and are held back in a test environment, as all LGERP email is.

## Permissions

- **Set up approval paths, settings and other people's delegations** (`approvals.configure`).
- **Decide an approval outside its routing, with a recorded reason** (`approvals.override`).

Both are under People and Payroll on the Users screen. Administrators have them. Anybody can delegate their own approvals.

## Upgrading

Requests already waiting keep their route, and are not reminded or escalated, so the first sweep after the upgrade does not email every approver about the whole backlog at once. They still show as overdue in the inbox. Anything raised, resubmitted or moved to a second step from then on is chased normally. Every existing kind becomes a row with the default path (the manager, three days, no second approver), with escalation switched on for leave, timesheets, purchases, variations, recruitment and higher duties. Review the paths before go-live.

Officers who were approving in LGERP without a staff profile, or approving outside their position, will now be refused. Link each officer's sign-in to their employee record (People, Staff), and give the override permission only to those who need it.

## Where it lives

| | |
| --- | --- |
| Migration | `0327_approvals_engine.sql` |
| API | `apps/api/src/org/approval-authority.service.ts`, `approvals.service.ts`; purchasing in `procurement.service.ts` |
| Screen | `apps/web/src/ApprovalsWorkspace.tsx`, under People, Approvals |
| Tests | `db/approvalstest.js` |

## Still to come in M01

Finer finance permissions with temporary grants (WP04.01 to 03, 05), approval workflows for payroll master data, position changes, asset capitalisation, journals, write-offs and supplier bank details (WP04.08, 09, 11, 18, 20, 21), and access reviews (WP04.19, 22).
