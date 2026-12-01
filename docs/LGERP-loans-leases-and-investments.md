# Loans, AASB 16 leases and investment alerts

Requirements list v0.1, Release 2, M07 WP02.11, WP02.12, WP02.21, WP02.22 and WP02.23. Delivered in build `m06-2026-11-01b`.

## Loan repayments through accounts payable (WP02.21)

A loan can name its lender as an accounts payable creditor. **Raise AP bills for repayments due** raises a bill to the lender for every repayment due by the date that is not yet paid or billed: the principal to the loan liability account and the interest to borrowing costs, with no GST. The bill is paid in the ordinary payment run, and when it is paid the repayment is recorded as paid by itself, whichever way the bill was paid. A billed repayment cannot also be paid by hand. Finance staff are reminded of repayments coming due by the daily reminders (`loan_repayment.due`).

## The period report (WP02.11, WP02.12)

For any period, each loan and each lease shows its opening balance, what was drawn down or recognised in the period, principal paid, interest paid and the closing balance, with totals. Paid means recorded as paid, directly or through AP, on its paid date.

## AASB 16 lease liabilities (WP02.12)

A lease is recognised with its lessor, commencement date, term, payment and frequency, and discount rate (the incremental borrowing rate). The liability is the present value of the payments, amortised with the same schedule as a loan, so each period's payment is the lease payment split into principal and interest. Recognition debits Right-of-Use Assets (1700) and credits Lease Liabilities (2650). A payment is recorded directly (principal to the liability, interest to Lease Interest 5750, the bank credited) or raised as an AP bill to the lessor with the loan repayments.

## Proposed loans and interest by business unit (WP02.23)

A loan can be entered as proposed: it has its schedule but posts nothing until it is drawn down. The debt service model shows principal and interest by financial year for existing and proposed loans apart, for the budget and the long-term financial plan. A loan's interest can be shared across business units by percentage (the shares must add to 100), and the allocation report shows the interest for a period by business unit.

## Investment maturity alerts (WP02.22)

Investments due for redemption in the next 30 days are shown at the top of the loans screen and listed by `GET /api/investments/maturing`, and finance staff are reminded of them by the daily reminders (`investment.maturing`, 14 days ahead by default).

## Where it lives

| | |
| --- | --- |
| Migration | `0372_loans_leases_investments.sql`; accounts 1700, 2650 and 5750 in `seed/0048_investments_borrowings.sql` |
| API | `api/borrowings` (period-report, interest-allocation, debt-service-model, raise-bills, leases, drawdown, allocations); `api/investments/maturing`; reminders `investment.maturing` and `loan_repayment.due` |
| Screens | Financials, Loans and Borrowings |
| Tests | `db/loanleasetest.js` |
