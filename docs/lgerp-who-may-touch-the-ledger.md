# LGERP, who may touch the ledger

Build `m03-2026-10-31b`. Requirements list v0.1, Release 1, module M01, third block.

## What this delivers

| Item | What it asked | Now |
| --- | --- | --- |
| WP04.01 | Role-based control over who creates or amends GL accounts and the hierarchy, with an optional review step | Built: **Chart of accounts** is its own permission. A council that wants a second look turns on journal approval (below); account changes are in the audit trail and the new journals report |
| WP04.02 | Access set at the task or account level, reassignable by the council | Built: separate permissions per task, and **account ranges** on a role |
| WP04.03 | High-risk functions (year-end close, periods) in a separate area for senior finance | Built: **Finance administration** permission and the Finance Controls screen |
| WP04.04 | Exportable audit trail with preparer and approver kept apart, for journals and purchasing | Built: journal approval, and the **Journals and general ledger** audit report beside the purchasing one |
| WP04.05 | Receivables read versus processing, and temporary access for acting staff | Built: **Accounts Receivable** has its own access level, and **Temporary Access** lends a role for a date range |
| WP04.18 | Journals routed through the approvals engine by value | Built: kind **Journal**, routed by the positions' financial delegations |

## The chart of accounts

Creating, changing or deleting a GL account or a cost centre, and changing the account code format, now needs **Maintain the chart of accounts** (`finance.coa`). Before, it rode on add & edit, which every accounts officer holds.

On upgrade, every role that had add & edit on Finance is given it, so nothing changes until the council decides who should keep it. Take it off the roles that should not have it under Administration, Users and roles.

## Finance administration

Opening and closing a period, the year-end close, and the journal approval settings now need **Finance administration** (`finance.admin`). It is **not** given to anybody by the upgrade, apart from administrators, because limiting these to senior finance officers is the point. Give it to the roles that should have it before the next month end.

Finance Controls is a new screen under General Ledger. It shows the journal approval rule, and the account ranges of whoever is looking at it.

## Account ranges

A role can be limited to journals on some accounts only, by the start of the account code. **4, 51** means accounts whose code starts with 4 or 51. Empty means every account, which is every role on upgrade.

It applies to the journals people prepare: manual journals, batch imports and standing journal templates. It does not apply to the postings the modules make for them (rates, payroll, payments). The refusal names the account, so the officer knows which line to take out.

If somebody holds two roles at once (their own and one lent to them), they are limited only if both are.

## Accounts receivable on its own

Debtors, invoices, receipts and the collections screens have their own access level on the role editor: **Accounts Receivable (debtors)**. Its first choice is **Same as Finance**, which is what every role had before and what every role keeps on upgrade. Choose a level to set it apart, for example:

- a revenue officer who processes debtors and only reads the ledger;
- a ledger officer with **No access** to debtors.

The special collections ticks (running the recovery ladder, deciding arrangements, the collections settings) are unchanged.

## Temporary access

Somebody acting in another role (covering a team leader on leave, say) can be lent that role for the days they act in it, with a reason. Open the person under Users and choose **Lend a role**. It starts on the first day and ends by itself after the last; it can also be ended early, with a reason.

- Nobody can lend a role to themselves; another administrator has to.
- It cannot start in the past, and it is at most a year. Longer than that is a role change.
- The users list shows what anybody has been lent and until when, and **Temporary Access** lists everything lent today or coming up, for review.
- Lending, ending and every change to a role are in the new **Access and permissions** audit report.

## Journals approved by somebody else

Finance Controls has three settings for manual journals: **not required** (the default, and how journals worked before), **every manual journal**, or **journals at or over an amount**.

When a journal needs approval:

1. It is written as a draft. It reaches no balance and no report while it waits.
2. A request is raised in People, Approvals, of kind **Journal**, at the journal's total. It goes to the first position up the preparer's line whose financial delegation covers the total, so a large journal goes higher.
3. The person who prepared it can never approve it. This one holds even where the council lets one officer raise and approve other things with a reason.
4. Approved, it posts exactly as prepared, and shows who prepared it and who approved it, by what right. Declined, it never posts.

An accrual with an automatic reversal is approved with its reversal, as one. A batch import is approved as one request for the whole file. A journal cannot be returned for correction, because what was prepared is the record: decline it with the reason and prepare it again. The preparer can withdraw one that is still waiting, with a reason.

If the period it is dated in is closed while it waits, it cannot be approved into it. The approver is told, and can reopen the period or decline it.

The preparer must have a staff profile, because that is where the routing starts. An officer without one is told so and nothing is written.

## Audit reports

Two new formatted reports under Audit Trail, Reports, each exportable:

- **Journals and general ledger**: journals with their preparer and approver, their lines, the chart of accounts, cost centres, periods opened and closed, standing journals, budgets and posting rules.
- **Access and permissions**: roles and their permissions, users and their roles, temporary access, and account ranges.

## Before go-live

1. Decide who keeps **Maintain the chart of accounts**; the upgrade gave it to everybody with Finance add & edit.
2. Give **Finance administration** to the senior finance roles.
3. Decide whether journals need approval, and from what amount. Check that every accounts officer who keys journals is linked to their staff profile first.
4. Set a receivables level on any role that should differ from its Finance access.

## Where it lives

| | |
| --- | --- |
| Migration | `0328_finance_access.sql` |
| API | `apps/api/src/finance/finance.service.ts` (controls, ranges, journal approval), `apps/api/src/auth/access-grants.service.ts`, `auth.decorators.ts` (receivables) |
| Screens | General Ledger, Finance Controls; Administration, Users and roles (role editor, a person's entry, Temporary Access) |
| Tests | `db/financeaccesstest.js` |

## Still to come in M01

Approval workflows for payroll master data, position changes, asset capitalisation, write-offs and supplier bank details (WP04.08, 09, 11, 20, 21), payroll approval in the delegation framework (WP04.23), periodic access reviews and the leftover-access check on a role change (WP04.19, 22), and reminders to staff who have not submitted a timesheet (WF-E2).
