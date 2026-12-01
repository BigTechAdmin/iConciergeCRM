# EFTPOS at the counter through Linkly (BR-23)

Migration 0436. Test: `db/eftpostest.js`. Screens: **Receivables → Cashier** (the PIN pad on a payment, and the EFTPOS settings for an officer with finance administration).

Off by default. When it is on, the cashier chooses EFTPOS, picks the PIN pad on their counter, and the total goes to the PIN pad. The customer taps or inserts their card. The receipts are written only when the bank approves, as EFTPOS, with the bank's references on each receipt (the transaction reference, the authorisation code and the RRN). A decline, a cancel or a payment that never reached the PIN pad writes nothing.

## Pairing a PIN pad

An officer with finance administration enters a name for the PIN pad, the council's Linkly Cloud username and password, and the pairing code the PIN pad shows. Linkly returns a pairing secret, which is sealed in the database like every other credential. **The password is used for that one call and is not kept anywhere.** A PIN pad that is re-paired, or whose Linkly password changes, is paired again the same way.

## What is kept, and what is not

- LGERP never sees a full card number. Linkly returns a masked one, and the database refuses to hold anything that looks like more than six digits in a row of a card number.
- Each transaction keeps the amount, the PIN pad, the cashier, the bank's response, the card type, the masked number and the bank's references, and which counter transaction it paid.
- An approval pays exactly its own amount, once. A second receipt against the same approval, or a receipt for a different amount, is refused.

## A lost connection

Each payment has a session id stored before anything is sent. If the connection to Linkly drops mid-payment, LGERP asks Linkly for that session every two seconds for up to three minutes, as Linkly's guide sets out. If Linkly has the answer, it is recorded. If Linkly says the session never arrived, nothing was charged and the cashier can send it again. If there is still no answer after three minutes, the transaction is recorded as **outcome unknown** and the cashier checks the PIN pad's own last transaction before charging again. LGERP never guesses.

Linkly's postback mode would need a public internet address on the council's server, so it is not used: nothing is exposed.

## Refunds

A refund goes back to the PIN pad against the original approved payment, using the reference Linkly gave it, and cannot be more than the payment.

## Before go-live

Linkly requires the POS name and version to match its accreditation. LGERP identifies itself as POS name "LGERP" with a fixed vendor id, and BTC completes Linkly's accreditation for it. Testing is done against Linkly's sandbox first, then production is chosen in the settings.
