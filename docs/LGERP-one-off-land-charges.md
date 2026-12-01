# One-off land charges

Requirements list v0.1, Release 2, M06 WP01.13. Delivered in build `m06-2026-11-01b`.

A council can raise a one-off charge against the land onto a rate assessment, such as the cost of a hazard reduction burn or of firebreak works it carried out on the property.

## The catalogue

Each type of charge has:

- **a fee**, which the officer can change when raising it, or leave blank so the amount is set each time;
- **an income account** in the rates chart of accounts, which the charge is posted to;
- **an interest treatment**: the year's penalty interest rate, a rate of its own (up to 30 per cent), or exempt.

A hazard reduction burn and firebreak works ship as examples, inactive and with no fee. A type cannot be made active until its income account is set. The catalogue is under **Rates > Supplementary**, and changing it needs the rates configuration permission.

## Raising and reversing

Raising a charge (rates edit permission) adds it to the assessment's ledger as a land charge naming its type, so it is in the balance, the statement and the ledger like any other amount owed. In the balance breakdown it is its own line, **One-off land charges**, paid in the council's payment allocation order, which can now include it.

A charge raised in error is reversed (write-off permission), with a reason, by an equal and opposite land charge linked to it. It is never deleted, and it can be reversed only once.

## Interest and the general ledger

The interest run charges overdue land charges at each type's own treatment: what is outstanding of them is shared across their types by the amount raised, each at the year's rate, its own rate, or none.

The rates general ledger run posts land charges in the General fund: debit what the levy debits (the rates debtors) and credit each type's own income account. A reversal posts the other way.

## Where it lives

| | |
| --- | --- |
| Migration | `0365_one_off_land_charges.sql` |
| API | `api/rates/land-charges` (`rates/land-charges.service.ts`, `.controller.ts`); the breakdown, interest and GL run in `rates/rates.service.ts` |
| Screens | Rates, Supplementary: One-off land charges; Rates setup, payment allocation order |
| Tests | `db/landchargetest.js` |
