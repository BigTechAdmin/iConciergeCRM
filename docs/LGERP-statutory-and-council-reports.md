# Statutory and Council reports, and finance dashboards (M20)

Migration 0400, seed 0175. Test: `db/reporttest.js`. Screens: Financials, General Ledger, then Statutory & Council Reports and My Finance Dashboards.

Every figure is read from the general ledger, or from the payment records the ledger was posted from, so each report agrees with the trial balance. Each figure drills down to the transactions behind it. The layouts follow the WA Local Government (Financial Management) Regulations 1996 and are proposals for the council to confirm.

## Classifications

Each income and expense account has a **nature or type**: the line of the WA model statements it belongs to.

| Kind | Natures |
| --- | --- |
| Revenue | rates; operating grants; fees and charges; interest; other revenue |
| Expenditure | employee costs; materials and contracts; utilities; depreciation; finance costs; insurance; other expenditure |
| Below the operating result | capital grants; profit on disposal; loss on disposal |

Each cost centre has a **WA program**: governance; general purpose funding; law, order and public safety; health; education and welfare; housing; community amenities; recreation and culture; transport; economic services; other property and services.

Sensible defaults are seeded. Finance confirms them on the Reporting classifications panel, where it also sets the material variance threshold (a percentage and an amount, as regulation 34(5) requires each year). The reports screen warns when any account is unclassified, because an unclassified account is left out of the statutory statements.

## The reports

**List of payments (regulation 13).** Every payment for a period, for presentation to Council:

- payments to suppliers, with the invoices each paid;
- purchasing card transactions, with the cardholder;
- payroll net pay;
- loan repayments.

Each section has a total, and there is an overall total. It prints for the Council papers and exports to CSV.

**Creditors payment listing.** Payments for a date range, grouped by creditor, with each payment.

**BAS.** G3 (GST-free sales) is now reported, and G1 is worked out journal by journal from the GST each journal actually carried: income with GST is ten times the GST credited, and the rest of the income is GST-free. Rates and interest therefore land in G3. Capital grants, contributed assets and disposal gains are not sales.

**Program income and expenditure.** Income and expenditure for any period for one cost centre and those under it (Children's Services, say) or for a WA program, by account, against the budget for the period.

**Interest received by account.** For a period, by interest account, with each receipt.

**Statement of Financial Activity (monthly).** By nature or type, to the end of any month, with:

- the adopted annual budget, the budget to date and the actual to date;
- the variance in dollars and percent, with material variances flagged;
- the non-cash amounts excluded;
- investing activities: capital grants, disposal proceeds, capital expenditure;
- financing activities: borrowings, repayments, reserve transfers;
- the surplus or deficit to date.

It prints in the regulation 34 layout.

**Income and expenditure by nature or type.** The statement of comprehensive income layout: revenue and expenses by nature, the operating result, then capital grants and disposal results to the net result. Actual, budget and the same period last year.

**By function and activity.** For each WA program: operating income, operating expenditure, capital income, capital expenditure and assets.

**Assets by function.** Carrying amount and depreciation for the period, by program and asset class.

**Reserves movements.** For each reserve: the opening balance, transfers to, transfers from and the closing balance, as actual, budget (including budgeted interest) and prior year.

## Drill-down

Every line of the statements, and every program, account and dashboard tile, opens the general ledger lines behind it: date, journal, narration, account, cost centre, debit and credit.

## My Finance Dashboards

An officer builds their own dashboards from a catalogue of measures:

- income, expenditure and the operating result this year;
- rates income, employee costs, capital grants and interest received this year;
- cash at bank, rates owing and creditors owing.

Each tile shows the figure, or the figure month by month, and selecting it shows the transactions behind it. A dashboard can be shared with other finance officers, who can see it but not change it.
