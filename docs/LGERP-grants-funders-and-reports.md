# Grants: funders, the lifecycle and the funder reports

Requirements list v0.1, Release 2, M07 WP02.01, WP02.02, WP02.03, WP02.08, WP02.13, WP02.19 and WP02.20. Delivered in build `m06-2026-11-01b`.

## Funders, invoiced or received directly (WP02.03)

Each funding body is a funder record that says how its money arrives:

- **Received directly**: the money is recorded against the grant when it lands (debit the bank, credit the grant's income account), as before.
- **Invoiced**: the council raises a claim, which is an AR invoice to the funder's debtor record crediting the grant's income account. The grant records the money as received when that invoice is paid, by itself; a cancelled invoice cancels the claim. Money cannot be recorded straight in for an invoiced funder, and a claim cannot take the grant past its award.

The funder also names the report format its acquittals take. Funders already named on grants were set up as funders receiving directly.

## Received and provided, and the lifecycle (WP02.19)

A grant is received by the council or provided by it. It moves application, submitted, approved (or declined), active, completed and acquitted (or cancelled), one step at a time, with the date of each. It carries a responsible officer, a project code, an asset, the council's own contribution and its budget year. A grant the council provides is paid only to the recipient's creditor record, as an AP bill debiting the grant's expense account, and never more than was granted.

## Acquittals by project (WP02.08)

The acquittal of a grant shows the money received, the expenditure on each linked job (its project code, job and asset) from the general ledger for the period, the expenditure recorded against the grant, and what is unspent.

## Funder and statutory reports (WP02.01, WP02.02, WP02.13)

For the financial year including a chosen day, each on screen and in Excel:

- **Program reports** for Roads to Recovery, LRCI, DLGSCI, environment and Main Roads WA grants: each grant's projects, with the job, the road or other asset, the allocation, received this year and to date, and spent this year and to date.
- **Road expenditure**: every job on a road or footpath asset, its funding (the grant's funder, or own source) and what was spent, with totals by funding source, for Main Roads WA and other road funding returns.
- **The Grants Commission return**: operating revenue and expenditure by function from the ledger's cost centres, with grants received by type.

The column layouts are proposals for each funder or the Commission to confirm against their current return templates.

## The register and budget commitments (WP02.20)

The register can be totalled by funder, program, financial year, project, responsible officer or funding type. Budget commitments show, for a budget year, grant income still to come on approved and active grants, the council's contributions, money received and still to spend, and applications not yet decided, shown apart.

## Where it lives

| | |
| --- | --- |
| Migration | `0373_grants_lifecycle_and_reports.sql` |
| API | `api/grants` (funders, claims, pay, acquittal, reports); `ArService.createInvoiceTx` |
| Screens | Financials, Grants |
| Tests | `db/grantstest.js` |
