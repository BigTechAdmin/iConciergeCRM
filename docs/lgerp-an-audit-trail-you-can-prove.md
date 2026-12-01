# LGERP, an audit trail you can prove

Build `audit-trail-2026-10-31c`. Requirements list v0.1, Release 1, module M01, first block.

## What this delivers

| Item | What it asked | Now |
| --- | --- | --- |
| BR-15 | One append-only, hash-chained audit log with exports logged | Built |
| WP04.13 | A system-wide audit enquiry with export | Built |
| WP04.14 | A formatted accounts payable audit report | Built |
| WP04.15 | A formatted purchasing approvals audit report | Built |
| WP04.16 | A formatted payroll audit report | Built |
| WF-G2 | An audit trail report and export, with exports logged | Built |
| WF-G4 | A read-only Auditor role | Built |

Administration, Audit Trail is the new screen. It has four tabs: Enquiry, Reports, Integrity and Who exported.

## What was wrong before

LGERP has recorded every change to 226 tables since its first months: who, when, and the row before and after. As a record it was good. As evidence it was weak, because anybody who could write to the database could change a row of it, delete one, or insert one dated last year, and nothing would show.

Two parts of the product change the log on purpose, and both are legal duties:

- **Retention.** Old audit rows are deleted after the council's retention period (seven years by default), because the log holds a copy of every version of every resident's record.
- **Privacy erasure.** An erasure overwrites a person's details inside the old copies of their records. Otherwise their name survives in the history after it has gone from the record.

Making the log "append-only" by stopping both would swap one legal duty for another. So both stay, and both can now be proved.

## How it works

1. **A fingerprint of each change, taken when it is written.** It is never recomputed.
2. **A seal.** About once a minute, each new change gets the next number in an unbroken sequence and a fingerprint built on the one before it. Alter who made a change, when, or what it was, and every seal after it stops matching. Seal now does the same on demand.
3. **Nothing inside the system can change or remove a row**, except three named acts:
   - sealing, which can only fill in the seal, once;
   - privacy redaction, which can only change the personal values. Each such row is stamped as redacted, and its original fingerprint is kept;
   - retention, which can only remove a sealed row. It leaves that row's number and fingerprint behind, with no personal details, so the chain can still be checked across the gap.

   Anything else is refused by the database, including a delete or a TRUNCATE typed by hand.
4. **The integrity check** walks the whole trail and recomputes every fingerprint. It reports:
   - any break in the chain;
   - any gap in the sequence;
   - any content changed with no erasure behind it;
   - redactions under an erasure, counted separately because they are lawful;
   - how many recent changes are still waiting to be sealed.
5. **Who looked.** Every export and every integrity check is recorded with the officer's name, what they filtered on and how many rows they took.

**One honest limit.** This protects the trail from everybody short of a database administrator. Somebody with full control of the database server could switch the guard off and re-seal everything after their change. The Integrity tab shows the latest fingerprint. Writing it down from time to time, and keeping it outside the system (in a minute, an email to the auditor, a records file), is what turns that into a check against them too.

## The screen

**Enquiry.** Filter by table, person (or "the system"), created, changed or deleted, a date range, a record reference, or any text inside the record. Each change is described as a person would say it, for example "first_name: Ada → Audited". Exporting gives a CSV of up to 50,000 rows.

**Reports.** Three formatted reports, each a fixed set of records so it means the same thing at every council:

- **Accounts payable:** suppliers (including bank details), categories, invoices and lines, payments, allocations, transactions.
- **Purchasing approvals:** requisitions, purchase orders with first and second approvals, goods receipts, approval requests, tenders, procurement contracts and the purchasing thresholds.
- **Payroll:** employees (including pay rates and bank details), positions, pay runs and their approval, award rules, PAYG coefficients, timesheets.

Bank account, BSB and tax file numbers are shown as their last three digits in every report and export, whoever is reading.

**Integrity.** Run the check. Officers with `audit.admin` also see Seal now.

**Who exported.** Every export and check, newest first.

## Permissions

- `audit.view` is the whole screen except Seal now. Administrators have it already. Nobody else is given it by this release.
- `audit.admin` is Seal now.
- **The Auditor role** is seeded and ready to assign on the Users screen. It holds view on every module, the audit trail, and the council's saved read-only queries. It can change nothing, and it does not open confidential governance papers.

## Found and fixed on the way

**Saving a customer without the consent box withdrew their consent.** Customer saves wrote "consent given" as false whenever the field was left out of the save. That could happen through an integration, or any screen that does not show the box. The audit trail found it: a change that only renamed somebody read "consent_given: true → false". A save now leaves consent alone unless it is actually sent.

## Upgrading

The migration fingerprints every audit row already there and seals them at upgrade, so the chain starts the day you install this build. Changes made before the upgrade are fingerprinted as they stood at upgrade time. The trail cannot prove anything about them before that day, and the Integrity tab does not claim to.

## Where it lives

| | |
| --- | --- |
| Migration | `0326_audit_trail_sealed.sql` |
| API | `apps/api/src/audit-trail/`; retention through `audit.purge`, erasure through the redaction setting in `privacy.service.ts` |
| Screen | `apps/web/src/AuditTrail.tsx`, under Administration |
| Tests | `db/audittrailtest.js` (54 checks) |

## Still to come in M01

Approval routing with delegations and acting arrangements, raise-and-approve separation, finer finance permissions with temporary grants, workflow reminders and escalation, and approvals for payroll and supplier bank detail changes.
