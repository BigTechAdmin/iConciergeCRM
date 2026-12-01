# The trust module

Requirements list v0.1, Release 2, M07 WP02.04 to WP02.07, WP02.09, WP02.10, WP02.15, WP02.16 and WP02.24. Delivered in build `m06-2026-11-01b`. It builds on the trust register (Release 1).

**Accounts Receivable > Trust** holds the money the council keeps for somebody else, in line with the Local Government (Financial Management) Regulations 1996: trust money, and restricted municipal money held outside trust.

## Categories and types

Each holding belongs to a category and a type. Five categories ship: bonds, deposits, retentions and securities, unclaimed money, and restricted municipal money held outside trust. Each category names the liability account it is held in (2500 Bonds and Deposits Held as shipped) and the account its interest is charged to. A council adds its own types. A category or type no longer used is archived: it takes no new holdings, and every old holding still reports under it.

## Receipting

A new holding must have its category and type, whose money it is, and the date received. It is either linked to the receipt that brought the money in (its reference), or receipted here, which debits the bank and credits the category's liability account. Bonds taken through Fees and lease bonds still come onto the register by themselves, categorised from their kind.

## Historical trust money

Trust money held from before LGERP is brought in from a CSV (kind, amount, description, holder, type, received date and original reference), each line with its original date and no journal, because the ledger already holds it. A line that cannot come in is named.

## Refunds to a creditor

A refund is paid only to a creditor in accounts payable; a payee cannot be typed in. The refund fills itself from the holding: whose money it is, their address, what is left to refund, and the creditor already linked to that person. The creditor must have a bank account on record.

1. An officer raises the refund, for all or part of what is left.
2. Somebody confirms the creditor's bank details (call back, document sighted, or in person).
3. Somebody other than the person who raised it, with the Financials edit permission, approves it. Approval raises an AP bill that debits the category's liability account and credits Creditors Control, paid in the ordinary payment run.

A partial refund leaves the holding held for the rest; refunding what is left releases it. A holding with a refund waiting cannot be closed by hand until the refund is approved or declined.

## Interest

Interest posted against a holding adds to what is owed to its owner: it debits the category's interest account and credits its liability account, and the next refund includes it.

## The listing and the trust trial balance

The listing shows every trust item with its category, type, amount, interest, refunds and balance, with what is held in trust and what is restricted money held outside trust, on screen or as Excel. The trust trial balance compares each liability account's ledger balance with the register's held balances for the categories in it. The month-end trust reconciliation now uses the same held balances.

## Where it lives

| | |
| --- | --- |
| Migration | `0371_trust_module.sql` |
| API | `api/trust` (`hub/trust.service.ts`, `hub/hub.controller.ts`): categories, types, historical, listing, reconciliation, refunds, interest |
| Screens | Accounts Receivable, Trust |
| Tests | `db/trustmoduletest.js`; `db/hubtest.js` |
