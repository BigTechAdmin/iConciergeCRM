# Rates refunds through accounts payable

Requirements list v0.1, Release 2, M06 WP01.12. Delivered in build `m06-2026-11-01b`.

A refund of a credit on a rate assessment is now paid through accounts payable, with the bank details verified and the refund approved electronically. It moves through these steps, each recorded with who did it and when:

1. **Requested.** A rates officer raises it from **Rates > Refunds & Credits**, for no more than the credit left after any other request still open on the assessment, to the ratepayer, with the BSB, account number and account name the ratepayer gave.
2. **Verified.** Somebody other than the person who raised it confirms the bank details are the ratepayer's and says how: a call back on a number already held, a bank document sighted, or in person.
3. **Approved.** Somebody who neither raised nor verified it, and who holds the Financials edit permission as well as rates refunds, approves it. In one transaction this finds or creates the ratepayer as an AP creditor, raises an approved AP bill with no GST, and posts the refund to the rates ledger with the bill number as its reference.
4. **Paid.** The bill is paid in the ordinary AP payment run. The request shows as paid once the bill has no balance left.

A request can be declined, with a reason, at any step before approval.

## Bank details

The account number is masked in the list of requests and shown in full only to someone working the refund. A ratepayer who is already a supplier keeps the bank account on their supplier record: a refund to a different account is refused, so a refund cannot be used to change where the council pays a supplier. That change goes through the supplier record, where the supplier bank hold applies. On erasure the bank details and any verification note are cleared from the request; the request, its amounts and its approvals stay with the rate record.

## The general ledger

The AP bill debits the account the council's **refund** posting rule debits (the rates debtors control, 1200, as shipped) and credits Creditors Control. The payment run then debits Creditors Control and credits the bank. That is the same overall entry the rates GL run would have made, so the rates GL run now leaves refunds paid through AP out of its own refund line and the refund is not posted twice. Refunds posted directly (the older route, still available in the API to holders of the refunds permission for credit returned some other way) are posted by the rates GL run as before.

## Where it lives

| | |
| --- | --- |
| Migration | `0364_rate_refund_requests.sql` |
| API | `api/rates/refund-requests` (`rates/refund-requests.service.ts`, `.controller.ts`) |
| Screens | Rates, Refunds & Credits: the refund drawer and Refund requests |
| Tests | `db/refundreqtest.js` |
