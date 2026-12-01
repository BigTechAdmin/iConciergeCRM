# LGERP, general ledger, periods and journals

Requirements list v0.1, Release 1, module M05 (WP03). Delivered in build `m05-2026-11-01a`.

## One journal process (WP03.03, WP03.04, WP03.07, WP03.11)

Every manual journal is keyed on the one **Journal Entry** screen. The **category** is a field on it: general, accrual or prepayment, correction, plant, cost allocation, or control account journal. Only the control category can reach a control account (rates, debtors, creditors, GST); the rest are refused there, as ordinary journals always were. A council can add categories of its own.

- **A reason on every journal.** A journal cannot be posted without one. There is no default, so the ledger never fills with entries called "Manual journal".
- **A printable confirmation.** Each journal prints as a confirmation: its number, date, period, category, reason, every account and line with cost centre and job, the totals, who prepared it and when, and who approved it and how, or that it needed no approval. A journal not yet posted says so in its heading.
- **The journal register** lists the number, date, category, reason, amount, status, preparer and approver.

## Closing a period, module by module (WP03.05, WP03.06, WP03.14)

**Finance, Fiscal Periods** closes a period from one checklist, and each module then does what the council has set:

| Module | Default | Reconciled first | Finance may post after close |
| --- | --- | --- | --- |
| General ledger journals | Closes with the period | | Yes |
| Accounts payable | Closes with the period | Yes | |
| Purchasing and stores receipts | Closes with the period | | |
| GST and BAS | Closes with the period | | |
| Payroll | Closes with the period | Yes | |
| Rates | Closes with the period | Yes | |
| Debtors, receipting and fees | Open until rollover | Yes | |
| Trust | Open until rollover | Yes | |
| Assets | Open until rollover | Yes | Yes |
| Plant | Open until rollover | | Yes |
| Infringements | Closes by itself | | |
| Inventory | Closes by itself | | |

- **The checklist** reports draft journals and journals waiting for approval dated in the period, standing journals due and not run, the trial balance, and the reconciliation of each module marked to be reconciled first.
- **A difference warns, it does not block.** The council can close the month with an explained difference; it cannot close it without being told. The warning is recorded on the close.
- **Closed means closed.** A module closed for a period refuses any posting dated in it, from any screen or module. Where a module allows Finance to post after close, an officer holding **Post into a module after its period has closed** can.
- **Rollover** closes whatever stayed open for backdated entries. A module, or the whole period, can be reopened, and every close, rollover, reopening and automatic close is in the period's log.
- **Closes by itself.** Infringements and inventory close for each period once it has ended, on the regular maintenance run.

Each module's behaviour can be changed under **How each module closes**.

## Reconciliations (WP03.02, WP03.08)

**Finance, Reconciliations** shows each module against its control account as it stands now: rates, sundry debtors, creditors, receipts and the bank, payroll, trust, assets and reserves. Each has a frequency (daily for rates, debtors, creditors and receipts; fortnightly for payroll; monthly for trust, assets and reserves to start), the date it was last signed off, and whether it is overdue.

- **Payroll** compares Net Wages Payable (2520) with the net of approved, unpaid pay runs, and the wages and superannuation posted with what the pay runs calculated.
- **Trust** compares Bonds and Deposits Held (2500) with the money the trust register says is held.
- **Prepared and signed off by two people.** An officer records a reconciliation with the figures as they stand; a difference must be explained first. A second officer holding **Sign off a reconciliation** signs it off. The database refuses one person doing both.

## A trial balance for every module (WP03.09)

The same screen shows each module's own trial balance, beside the ledger account it should equal: payroll by employee for the year, trust by whose money it is, infringements by offence, debtors, creditors, rates by category and assets by class. Infringements have no control account, and the trial balance says so rather than inventing one. Each downloads as CSV.

## Job costing for capital works only (WP03.01)

A job type can be marked **Capital works**. With **Keep job costing for capital works only** on (Job Costing settings), a new job must be of a capital type, and no ledger line from any module can carry an operating job, so operating activity is coded straight to the ledger and its cost centre. Separate project codes distinct from operating task codes remain the job types and their code lists.

## Codes a requisitioning officer is offered (WP03.10)

A role's **account ranges** now apply to requisitions and purchase orders as well as journals, and a role can be limited to **cost centres** by code prefix (Users and Roles). A requisitioning officer is offered only those accounts and cost centres, and a requisition or order coded outside them is refused.

## GST exceptions (WP03.12)

**Finance, GST Exceptions** lists every bill, invoice and fee line in a date range where the GST is not what its treatment says (10% of the amount on a taxable line, one eleventh of the total on a taxable fee, nothing on a GST-free line), and every manual journal that posted to a GST account. It downloads as CSV.

## Fringe benefits tax (WP03.13)

**Finance, Fringe Benefits Tax** holds the benefits provided to employees in each FBT year (1 April to 31 March): cars under the statutory formula or the operating cost method (a council vehicle can be chosen from Plant), expense payments, property, entertainment, loans, housing and others, each with any employee contribution and whether the council claims a GST credit on it.

LGERP works out each taxable value, the type 1 or type 2 gross-up, the FBT payable at the FBT rate, the type 1 and type 2 aggregates for the return, and each employee's reportable fringe benefits amount (above the reporting threshold, at the type 2 rate, leaving out entertainment). The rates are held per year (seeded with the ATO's 47%, 2.0802 and 1.8868 for the years ending 31 March 2026 and 2027) and should be confirmed against the ATO before lodging. The return figures download as CSV.

## A correction to payroll posting

Pay runs credited PAYG withheld to Bonds and Deposits Held (2500), while the remittance to the ATO cleared PAYG Withholding Payable (2210). Pay runs now credit 2210. Pay runs approved before this build left PAYG in 2500; the trust reconciliation shows that amount as a difference, and a control account journal moving it to 2210 clears it.

## Where it lives

| | |
| --- | --- |
| Migrations | `0346_journal_categories_and_module_periods.sql`, `0347_reconciliation_register.sql`, `0348_job_costing_capital_only.sql`, `0349_coding_scope_for_purchasing.sql`, `0350_fringe_benefits_tax.sql` |
| API | `closing/` (period control, reconciliations, tax), `finance/finance.service.ts`, `procurement/procurement.service.ts`, `jobcosting/jobcosting.service.ts` |
| Screens | Finance: Journal Entry, Journals, Fiscal Periods, Reconciliations, GST Exceptions, Fringe Benefits Tax; Job Costing settings; Users and Roles |
| Tests | `db/closingtest.js` |
