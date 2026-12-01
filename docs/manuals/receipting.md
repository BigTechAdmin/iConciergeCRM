# Receipting at the counter: user manual

Receipting takes money over the counter. A payment can be for something that is already a bill (a debtor's invoice, a rates assessment) or for something that is not: a new bin, a certificate, a hire fee, a bond. The things that are not already a bill are **receipting codes**, which each council keeps for itself; a standard list comes with the system and the council changes it to suit. One receipt can hold several receipting codes and be paid several ways at once, for example part cash and part EFTPOS. Every receipt is in the name of a customer record. A credit card is taken live through the council's payment gateway, and EFTPOS through the counter's PIN pad. Receipts print on a slip printer or on A4 and can be emailed, either or both. At the end of the day each cashier closes off, and the close-off report, the banking reconciliation and the payments taken report show what was taken against what was counted, for each cashier and for everyone.

## Getting there

Open **Financials** in the left-hand menu, then **Accounts Receivable**. The entries for receipting are:

- **Receipting**: take a payment. **Over the counter (receipting codes)** is for ad hoc payments; **Against a debtor's invoices** is for a debtor paying what they owe.
- **Receipting Codes** (in the **Setup and Maintenance** folder): the council's receipting codes, where their money goes, GST codes and receipt settings.
- **Receipt Enquiry**: find any receipt, however it was taken.
- **Cashier**: your session, close-off, the end of day report and the counters.
- **Banking Reconciliation**: the day's banking, for each cashier or all of them, and every payment taken.

## Everyday tasks

### Take a receipt over the counter

1. Open **Receipting**. **Over the counter (receipting codes)** is chosen.
2. Under **Received from**, type the payer's name, customer number, email or phone in **Name** and choose them from the list. If they are not there, press **+ Add a new customer**, enter their details, tick that they agree to the council keeping them, and press **Add the customer**. A receipt cannot be taken without a customer.
3. The customer's email fills **Email for the receipt**; change it if they want the receipt sent somewhere else.
4. Under **What is being paid for**, choose the **Receipting code**. Type a code or a word in **Find a receipting code** (for example bin, or 10.7) to shorten the list. A code with a default amount fills it in; change the **Quantity** and the amount follows.
5. In **Details**, enter the reference the code asks for (for example an application number). A rates code asks for the **Assessment number** and a debtor code for the **Debtor number**.
6. Press **+ Add another receipting code** for each other thing being paid for.
7. Under **How it is paid**, choose how the customer pays and the amount. For a cheque, enter the cheque number (and the drawer and BSB if you have them). Press **Exact amount** to fill in what is left to pay. Press **+ Add another payment** when the customer pays part one way and part another.
8. For **Credit card**, enter the card details in the box that appears under the payments (or, where the council uses the bank's own page, it opens when you take the receipt). The card is charged when you take the receipt, and the receipt is written only once the bank approves it.
9. For **EFTPOS**, choose the **PIN pad**. When you take the receipt the amount is sent to the PIN pad and the customer taps or inserts their card. Where the counter has no PIN pad connected, take the payment on the separate terminal and enter the last four digits; the receipt records it as taken on a separate terminal.
10. The summary shows the total, what has been paid, and the change, or what is still to pay.
11. Tick **Print the receipt** and choose **Slip printer (80 mm)** or **A4**, tick **Email the receipt**, or both.
12. Press **Take**. The receipt number shows at the top, with **Print slip**, **Print A4** and **Email** to give another copy. A card payment shows the bank's approval on the receipt.

### Take a payment against a debtor's invoices

1. Open **Receipting** and choose **Against a debtor's invoices**.
2. Choose the **Debtor**. Their open invoices are listed with the **Reference** (for example a booking number such as VH0143) and the **Description** (for example what the booking was for).
3. Tick the invoices the payment is for. The amount fills in with what they total, and **Paying** shows how much goes to each; change it to part pay an invoice.
4. Enter the **Amount** received and the **Method**, and press **Take receipt**.
5. If the amount and the invoices chosen do not agree, the screen shows the difference and asks you to confirm. A payment that is short pays the invoices in the order shown and part pays the last; a payment that is more holds the extra on the debtor's account.
6. Leave every invoice unticked to pay the oldest first, as before.

### Find a receipt

1. Open **Receipt Enquiry**.
2. Search by receipt number, who paid or a reference, and narrow it by dates, **Where** (counter receipts, rates, receivables or the payments register), **Paid by**, **Receipting code** or **Amount**. Press **Find**.
3. A rates or debtor receipt that was taken on a counter receipt shows the counter receipt in **Part of**.
4. Click a counter receipt to see it, print it again, email it, or reverse it.

### Reverse a receipt taken in error

1. Find the receipt in **Receipt Enquiry** and click it.
2. Press **Reverse…**, say why, and press **Reverse the receipt**. The money comes back out of the ledger, and a rates receipt it made is reversed too. Give the money back to the customer separately.

### Close off at the end of the day

1. Open **Cashier**. **My session** shows what your receipts say for each tender.
2. Count the cash, cheques and money orders, enter what you counted for each, and press **Close off**. If the count is over or short, say why.
3. Press **Print the close-off report**: every receipt in the session, the count against what the receipts say for each tender, and the cheques to bank, with a place to sign.

### Reconcile the day's banking

1. Open **Banking Reconciliation** and choose the **Day**, a **Counter** (or every counter) and a **Cashier** (or every cashier).
2. Each tender shows what the receipts say, what was counted and whether it agrees. **To bank** is the cash, cheques and money orders counted.
3. **Sessions** lists each cashier, with **Close-off report** to print theirs. **Cheques for the deposit slip** lists every cheque, and **Receipting codes by account** what each code took and the GST.
4. Press **Print the reconciliation** to print it all with a place to sign.
5. Press **Print every payment taken** for every payment taken that day at every counter and by every channel, totalled by cashier and by tender, then listed one by one. With a cashier chosen, it is theirs only.

## Rules the system enforces

- A receipt is in the name of a customer record, and needs at least one receipting code, paid in full before it is taken.
- Change is only given from cash. Cheque, EFTPOS, card and money order payments together cannot be more than the receipt.
- A credit card is charged through the payment gateway before the receipt is written. A declined card is said plainly and nothing is receipted. One card per receipt; only the last four digits are kept.
- An EFTPOS payment approved on the PIN pad is checked for its amount and can be used on one receipt only.
- A cheque needs its number, so it can be found at banking.
- Only a code that is in use is offered. A code described as not to be used is loaded as not in use.
- A code already used on a receipt cannot be deleted, so the receipt still says what was paid for. Deleting it marks it not in use instead.
- A rates line needs an assessment that exists, and a debtor line a debtor that exists. Every line is checked before anything is written, so a receipt never stops half way.
- Amounts are entered including GST; the code's GST code splits the GST out to the GST account.
- A code whose ledger account is not in the chart of accounts is posted to the suspense account, and the receipt line and the reconciliation say so, so nothing is lost or posted to the wrong place.
- A rates or debtor line becomes a receipt in that ledger, tied to the counter receipt, and the cashier's session counts its money once.
- A debtor payment never pays more of an invoice than is outstanding on it.
- A receipt that paid a debtor is reversed in Receivables first (take the allocation back on **Apply Receipts**).
- The test and training environments do not email anybody; the receipt says it was not emailed and why.

## For administrators

- **Receipting Codes**: every code with its destination, ledger account, default amount, GST code and whether it is in use. Press **View or edit** on a code to see or change it, or **Delete** to delete it.
- **+ Add a receipting code**: enter the **Code**, **Description**, **Where the money goes**, **Ledger account** (an account code, or the four-part account number), **Default amount** (leave empty when it varies), **GST code** and whether it is **In use**.
- **Many at once**: tick the codes (the tick in the heading chooses every code shown), then press **Change the chosen** to set the destination, ledger account, GST code or default amount on all of them (only what you fill in is changed), **Mark in use**, **Mark not in use** or **Delete the chosen**.
- **Add or update many from a CSV file**: save the council's spreadsheet as CSV with the columns ReceiptCode (or ReceiptType), Description, DestinationModule, GL Number, DefaultAmount and GSTCode. A code already on the list is updated; nothing is removed. Destinations and GST codes the file names that the council does not have yet are added for you to name properly.
- **Destinations**: where a code's money goes. **General ledger** posts to the code's account; **Rates receipt** asks for the assessment; **Debtor receipt** asks for the debtor. **Reference asked for** is the prompt the counter sees.
- **GST codes**: each code's name and rate. Check each code and rate with the council's finance team before taking receipts.
- **Receipt settings**: the printer the counter uses by default, whether receipts print or email unless the cashier unticks it, the bank, GST and suspense accounts, and a line printed at the foot of every receipt.
- **Counters** (on **Cashier**): the council's counters and which officer works at which. The PIN pads are paired in **EFTPOS** settings, and the payment gateway in **Payment Gateways**.
- The words of the emailed receipt can be written in **Message Templates** (the event **Counter receipt emailed**); the receipt itself is always added below them.
- Setting up receipting codes needs the finance configuration permission; reversing a receipt needs finance edit.

## Frequently asked questions

**Q:** A customer is paying for a new bin and a certificate. Do I take two receipts?
A: No. Add both receipting codes to one receipt with **+ Add another receipting code**.

**Q:** The person paying is not a customer yet. What do I do?
A: Press **+ Add a new customer** under **Name**, enter their details and tick that they agree to the council keeping them. They are chosen on the receipt straight away.

**Q:** The customer wants to pay part in cash and the rest by card. How?
A: Add a cash payment and press **+ Add another payment** for the card, entering each amount. **Exact amount** fills in what is left.

**Q:** The card was declined. Was anything receipted?
A: No. The screen says the bank declined it and nothing is written. Ask for another card or another way to pay.

**Q:** Our counter has no PIN pad connected. Can I still take EFTPOS?
A: Yes. Take it on the separate terminal, enter the last four digits, and the receipt records that it was taken on a separate terminal.

**Q:** A debtor is paying a newer invoice, not the oldest. How?
A: On **Against a debtor's invoices**, tick that invoice only. The payment goes to the invoices you tick.

**Q:** Can I print and email the same receipt?
A: Yes. Tick both. You can also print or email it again afterwards from the receipt or from **Receipt Enquiry**.

**Q:** Why does a receipt line say suspense?
A: Its code's ledger account is not in the chart of accounts. Correct the account on the receipting code, and ask finance to journal the amount from suspense to the right account.

**Q:** How do I see what every cashier took today?
A: Open **Banking Reconciliation**, leave **Cashier** on every cashier and press **Print every payment taken**. Choose a cashier to see theirs only.

**Q:** How do I change the GST code on many receipting codes at once?
A: Tick the codes on **Receipting Codes**, press **Change the chosen**, choose the GST code and press **Change**.

**Q:** Why was a receipting code not deleted?
A: It is already on a receipt, so it is kept and marked not in use. The counter no longer offers it.

**Q:** Why was the receipt not emailed?
A: Email is switched off for the council, or this is the test or training environment, which never emails anybody. The receipt says why.

## Related

- [Financials](finance.md)
- [Rates](rates.md)
- [Procurement](procurement.md)
- [Administration](administration.md)
