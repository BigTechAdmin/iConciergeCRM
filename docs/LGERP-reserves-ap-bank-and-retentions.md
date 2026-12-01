# Reserves, the paying bank account and retentions

Requirements list v0.1, Release 2, M07 WP02.14, WP02.17 and WP02.18. Delivered in build `m06-2026-11-01b`.

## Reserve transfers posted to the ledger (WP02.17, WP02.18)

A transfer to or from a reserve now posts its appropriation: a transfer to the reserve debits Accumulated Surplus (3100) and credits the reserve's account (3200 external, 3300 internal); a transfer from it does the reverse. A cash-backed reserve with its own bank or investment account also moves the cash between the municipal bank (1100) and that account. A reserve cannot be drawn below nothing.

**Transfer between reserves** moves money straight from one reserve to another, with the council resolution as its reason: one journal, debiting the source reserve's account and crediting the destination's, and moving the cash between their accounts where they are held separately. Both movements carry the journal.

## Interest, budget and links (WP02.18)

Interest earned on a reserve's cash is allocated to it (debit Accumulated Surplus, credit the reserve). Each reserve has budgeted transfers to and from and interest for each year, and links to its budget account, the long-term financial plan reference, a project (job), an asset and a grant.

## The WA cash-backed reserves statement (WP02.18)

For the year: each reserve's opening balance, transfers to, transfers from and interest each as budget and actual, the closing balance as budget and actual, and the prior year's actual closing, with totals and links, on screen and in Excel.

## The bank account a payment comes from (WP02.14)

An AP payment, or a payment run, can name the bank account it is paid from, such as the trust or bond account for a bond refund. It must be an active asset account; it is the municipal bank, 1100, unless another is chosen, and the payment records which.

## Retentions paid back through AP (WP02.14)

When a cash retention, security deposit or cash bond on a contract is released, in full or in part, it can be paid back to the contractor as an AP bill, debiting the account the money was held in (2500 unless another was recorded when it was taken). A bank guarantee or insurance bond is not money: it is returned, not paid. The contractor must be linked to the contract as a creditor.

## Where it lives

| | |
| --- | --- |
| Migrations | `0374_reserves_register.sql`, `0375_ap_paying_account_and_retentions.sql` |
| API | `api/reserves` (transfer, transfer-between, interest, budget, statement); `api/ap/payments` and `payment-run` (`bankAccountCode`); `api/contracts/securities/:id/release` (`payThroughAp`) |
| Screens | Financials, Reserves; Accounts Payable, Payments; Contracts, Securities held |
| Tests | `db/treasurytest.js` |
