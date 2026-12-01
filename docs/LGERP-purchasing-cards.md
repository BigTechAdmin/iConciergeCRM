# Purchasing cards (M10)

Migration 0383. Test: `db/pcardtest.js`. Screens: Accounts Payable, My Purchasing Card, Card Approvals, Card Statements and Cards, Card Reports.

## Cards

A card is issued to one officer. LGERP stores the card's last four digits only, never the full card number. Each card has:

- a single-transaction limit and a monthly limit;
- the account its spending defaults to;
- a status: active, suspended or cancelled, with the reason.

Setting up cards and importing statements needs `pcard.manage`.

## Who can do what

- **A cardholder** needs only `pcard.view` and `pcard.edit`. They see their own card and transactions and no one else's.
- **Finance officers** have pcard access through their finance permissions, unless their role is given pcard permissions of its own.
- **Finance approval** needs `pcard.approve` (or `finance.edit`).

## The statement

The bank's card statement is imported as CSV. It needs card, date, merchant and amount columns, and can also carry GST and the bank's reference.

- **Each line loads once.** The same file twice is refused, and a line already loaded from an earlier statement is skipped.
- **Unknown cards are reported.** A line for a card that is not set up is listed rather than dropped.
- **The total is checked.** It is compared with the statement total entered at import.
- **Over-limit purchases are marked.** A purchase over the card's single limit is flagged.

## Coding and receipts

The cardholder codes each transaction with the account, GST (no more than one eleventh of the amount), a job if there is one, and what it was for.

They attach the receipt to the transaction. Only the cardholder or Finance can attach or remove a receipt, and anyone with card access can read one, which is how a supervisor checks it. A transaction with no receipt needs the reason.

## Approval

There are two approvals, and neither step can be skipped.

**First, the supervisor.** The supervisor is whoever can decide in the position the cardholder's position reports to on the organisation chart, today:

- the holder of that position;
- the officer acting in it;
- an officer the holder has delegated card approvals to (kind `pcard`), up to the delegation's amount.

The route used is recorded. A cardholder cannot approve their own transactions.

**Then Finance.** Finance approves, and that posts the transaction:

- the expense (net) and GST are debited, and 2160 Purchasing Card Liability is credited;
- a refund posts the other way.

Finance approval cannot be given by the cardholder or by the supervisor who approved the transaction.

**Returning a transaction.** Either approver can return it to the cardholder with a reason.

Every step is kept with who did it and when.

## Settling

When every transaction on a statement is posted, settling the statement pays the card liability from the bank. A statement with anything still waiting cannot be settled.

## Reports

- **Reconciliation, by statement.** The statement total against what was imported, posted and not yet posted. It is broken down by status and by cardholder, with counts of over-limit purchases and missing receipts, and shows the card liability balance.
- **The monthly listing.** Date, supplier, description, amount and cardholder.
- **Unreconciled and unposted.** Each transaction not yet posted and what it is waiting for: the cardholder to code it, the supervisor, or Finance.
