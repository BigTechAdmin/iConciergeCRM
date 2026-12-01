# Receivables, cashiering and banking (M08)

Migrations 0376 to 0380. Tests: `db/cashiertest.js`, `db/bankfiletest.js`, `db/hirerdebttest.js`, with `db/settlementstest.js` for the payment files.

## The cashier (WP07.06, WP07.07, WP07.08)

There is no start of day. An officer's first counter receipt, in rates, receivables or the payments register, opens their session at the counter they are assigned to (the main counter if none). Every counter receipt they take after that is tagged to the session by the database, so nothing on a screen has to remember to do it. Counter receipts are cash, cheque, EFTPOS and money order; BPAY, Australia Post, online and direct debit payments are not counter takings and are left out.

Close-off is one step. The officer enters what they counted for each tender. The session records what the receipts say for each tender, what was counted, the difference and who closed it. A count that is over or short cannot be closed without a reason. The next counter receipt opens a new session.

The end of day report shows a day's receipts by location, by receipting type (rates, receivables, fees and other) and by tender, with receipts from other channels on a line of their own. It can be run for one counter.

One customer paying rates on an assessment and an invoice in the same tender gets a receipt in each module, tied together by a counter transaction reference. Every line is checked before anything is receipted, so a split never stops half way. Change is worked out from the amount tendered.

Screens: Accounts Receivable, Cashier.

## Receivables (WP07.01, WP07.02, WP07.03, WP07.09, WP07.10, WP07.11)

**Invoice or receipt.** A council can set the smallest amount and the smallest quantity worth invoicing (Receivables Settings). Below those, a charge is receipted at the counter. An officer can still invoice a smaller charge by giving the reason, which is kept on the invoice.

**Lines.** An invoice line can be picked from the fees and charges schedule, which takes this year's adopted price, GST treatment and account. A line can carry a job, and the ledger entry carries the same job, so private works recover their cost against the job.

**Groups and templates.** A group has its own wording printed above and below the lines of its invoices and its own payment terms. A template is a ready-made invoice in a group. Fee lines on a template are priced when the invoice is raised, not when the template was written.

**Unallocated receipts.** A receipt can be taken and left unallocated, then applied to the debtor's invoices later. An allocation can be taken back with a reason, and the money goes back to unallocated on the receipt to be applied elsewhere (Apply Receipts).

**Reports.** The debtors trial balance gives each debtor's opening balance, invoiced, received, credited, written off and closing balance for any period, against the debtors control account. Balances by type age what each kind of debtor owes, with infringements as their own type. The write-offs report lists debtor write-offs and infringements withdrawn for a period. Infringement notices have no write-off status in the infringements module; withdrawal is the equivalent decision and is reported as such.

## Payment files from agencies (WP07.04)

BPAY, Australia Post, BPOINT and Centrelink settlement files load for rates and for receivables. A reference that is no assessment is matched to a debtor's invoice number, then to a debtor number, and receipted to that debtor with its ledger journal. Each line is posted on its own, so one rejected line is marked failed and the rest of the file still posts.

The Centrelink and BPOINT layouts are proposals, to be confirmed against a live file from each before the first production load.

## Bank statement files and bank rules (WP07.05, WP07.12)

Inside a bank reconciliation, the bank's own statement file can be chosen directly: OFX (and QFX), QIF, ISO 20022 CAMT.053, BAI2, or the bank's CSV export with either a signed amount or separate debit and credit columns. The preview shows the format, the account in the file, every transaction, what is already loaded and anything that could not be read. Loading keeps the file's fingerprint, so the same file is never loaded twice, and keeps each line's bank transaction id, so a line already loaded from an overlapping file is skipped.

A bank rule names a recurring item the ledger does not know about yet: the text the bank puts in the description, whether it is money in or out, an optional amount range and bank account, and the ledger account it belongs to, with GST split out where the amount includes it. Applying the rules raises one journal for each unmatched line a rule fits and matches the line to it. The rules can run straight after a file is loaded, followed by automatic matching.

## Debtor direct debit plans (WP07.14)

A plan is worked out by the system from what the debtor owes and either a number of instalments or a date to be paid off by, weekly, fortnightly or monthly. Instalments are rounded up to the cent and the last one takes up the difference. A plan is an arrangement to pay, so it is decided under Arrangements with the same limits. When it is paid by direct debit, the debtor's account and the reference of their signed direct debit request are held on it and shown masked.

A run takes every approved plan with an instalment due, debits no more than the debtor owes, receipts each one (which moves the plan on) and writes the bank's ABA file with debit records. A dishonoured debit is handled by reversing its receipt; an automatic dishonour file import is not built.

## Debtor rules on future bookings (BR-05)

Once switched on, a daily check looks at every hirer with a future booking. A hirer whose oldest unpaid invoice is more than the set number of days past due, for at least the smallest amount, is acted on in the way the council chooses:

- **Flag for review.** Listed on the Debtor Rules on Bookings screen.
- **Hold new bookings.** A new booking for the hirer is refused until they are clear.
- **Cancel future bookings after a warning.** The hirer is sent a warning with the date their bookings will be cancelled. When the warning period has run and they are still overdue, their future bookings are cancelled with the reason, and they are held from booking again.

A hirer who pays is cleared on the next check. An officer can override a hirer with a reason and an expiry; the override is in the audit trail and the hirer is skipped until it expires. Every run is kept with the hirers and bookings it acted on.

The warning wording is the product default until the council writes its own.

## Not built

EFTPOS terminal integration (BR-23, Linkly cloud) is a roadmap item and is not committed.
