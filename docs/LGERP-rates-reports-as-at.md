# Rates reports as at any date, in Excel and PDF

Requirements list v0.1, Release 2, M06 WP01.14, WP01.21 and WP01.26. Delivered in build `m06-2026-11-01b`.

**Rates > Reporting** now has a library of rates reports. Each is run as at today or any earlier day, shown on screen, and downloaded from the same figures as a native Excel workbook, a PDF or a CSV.

| Report | What it shows |
| --- | --- |
| Assessment balances | Every active assessment and what it owed, or held in credit, on the day. |
| Aged rates debt | What was owed on the day by age: this year, one year, two years, three or more. Credits are applied to the oldest debt first. |
| Credit balances | Assessments in credit on the day. |
| Rates ledger transactions | Every transaction from the start of the financial year to the day, with totals by type. |
| Levy by category and charge | What was levied in the year up to the day, with rebates and the net. |
| Rates revenue (WP01.26) | By rating type: rate in the dollar, count, rate revenue, interim revenue, service charges, received, budget, the difference from budget, and last year's actual. |
| Arrears instalment arrangements reconciliation (WP01.21) | Each payment arrangement: instalments due to the day, paid per the rates ledger, how far behind, paid per the arrangement record, the difference, and the assessment's ledger balance. |

## How "as at" is worked out

An assessment's balance on a day is the sum the system holds, as it stood then: the charges of the financial year the day falls in that had been raised by that day, the arrears carried forward from years that had ended, opening balances brought in at migration once due, and every ledger transaction effective on or before the day. Run for today, this is the stored balance exactly, and the balances report says so, or says how many assessments differ if any ever do.

The arrangement record keeps only today's paid figure, so the comparison between the record and the ledger appears when the reconciliation is run for today. On an earlier day the report shows what was due and what the ledger shows paid.

## The revenue budget

Someone with rates configuration sets the budgeted rate revenue for each rating category in each year, under the report library. Rate revenue is the annual levy of general, differential, municipal, special and environmental rates, net of rebates; interim revenue is those same charges raised as interim or supplementary rates; every other charge is a service charge. Received is payments on assessments in the category in the year to the day.

## Where it lives

| | |
| --- | --- |
| Migration | `0366_rates_reports.sql` (the revenue budget) |
| API | `api/rates/report-library` (`rates/rates-reports.service.ts`, `.controller.ts`); `?asAt=` and `?format=xlsx`, `pdf` or `csv` |
| Screens | Rates, Reporting: Rates reports |
| Tests | `db/ratesreportstest.js` |
