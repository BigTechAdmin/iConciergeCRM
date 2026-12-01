# LGERP, approved before it is made

Requirements list v0.1, Release 1, module M01, fourth block. Delivered in build `m03-2026-10-31b` with the fifth block.

## What this delivers

| Item | What it asked | Now |
| --- | --- | --- |
| WP04.08 | A formal approval workflow for changes to payroll master data | Built: an employee's bank details, salary, pay basis and super fund can be held for approval |
| WP04.09 | A controlled workflow for position changes | Built: any change to an existing position can be held for approval |
| WP04.11 | Capitalisation as a reviewed, staff-approved month-end step | Built: capitalisation is proposed at the cost to date and posts when approved |
| WP04.20 | An authorised workflow for bad debt write-offs | Built: write-offs at or over an amount are held for approval |
| WP04.21 | Two-step authorisation for supplier bank detail changes | Built: a supplier's bank details can be held for a second person |

## How it works

All five work the same way. When the council has switched a control on:

1. The officer saves as usual. The change is **not written**. It is kept with what the record says now beside what it would say, and a request is raised in Approvals, routed like any other.
2. The rest of the save is written as normal: a new name or email for an employee, or a supplier's address, does not wait.
3. The approver sees the change as a small table, **Now** and **Would be**. Bank account numbers and BSBs show only their last three digits, to everybody.
4. Approved, the change is made at that moment by the same code a direct save runs. Declined or withdrawn, it is never made.

Some rules hold for every kind:

- The person who raised it cannot approve it.
- Only one change of a kind can wait on a record at a time. A second save is refused and names the request already waiting, because two changes approved in the wrong order would leave the older one in force.
- A held change cannot be returned for correction, because what was submitted is what would be applied. Decline it with the reason and make it again.
- The person who raised it can **withdraw** it from Raised by me, with a reason.
- The officer must be linked to a staff profile, because that is where the routing starts. An officer without one is told so and nothing is written.

## Each control

**Payroll details.** Bank details, salary, pay basis and super fund. The officer is told their change is waiting and that the person is paid as before until it is approved. Deductions are unchanged: they already need the pay run approval permission.

**Position changes.** Any change to an existing position: title, FTE, funding, grade and step, cost centre, reporting line, financial delegation, and what it approves. Only the fields that actually change are shown. Creating a new position is not held. A save that changes nothing is simply saved.

**Supplier bank details.** A new BSB, account number or account name. Payments keep going to the account on file until a second person approves it. This is the control against an email "from the supplier" asking for payments to go somewhere else. The raiser can withdraw it if the supplier says the request was not from them.

**Debt write-offs at or over an amount.** Set the amount (0 means every write-off). Under it, a write-off posts as before. At or over it, the write-off is raised at the amount it would write off, routed by value, and posts when approved. The invoice and the debtor are unchanged until then.

**Capitalisation.** Capitalising work in progress becomes a proposal at the project's cost to date. If more cost is added before it is approved, the approval is refused, because what is being approved is no longer what was reviewed. Decline it and propose it again at the new cost.

## Switching them on

People and Payroll, Approvals, Approval paths, Settings, **Changes approved before they are made**. Every control ships switched off, because each one changes how somebody works every day. Each one has its own kind of approval, with its own path, days and escalation, under Approval paths:

- Payroll details change
- Position change
- Supplier bank details
- Debt write-off (routed by the positions' financial delegations)
- Asset capitalisation

## The trail

Every held change is in the audit trail, and appears in the Accounts payable and Payroll audit reports beside the records it changed. A write-off's summary names the debtor, so a resident's erasure sweeps it, and the amount survives.

## Where it lives

| | |
| --- | --- |
| Migration | `0329_held_changes.sql` |
| API | `apps/api/src/org/approvals.service.ts` (holding, applying, withdrawing), with the change itself applied by `org.service.ts`, `ap.service.ts`, `ar.service.ts` and `assets.service.ts` |
| Screens | Approvals (the change table, Withdraw, the settings), and the employee, position, supplier and capitalisation screens, which say when a save is waiting |
| Tests | `db/heldchangestest.js` |
