# LGERP, the permit paid

Build `the-permit-paid-2026-10-01e`.

A resident can now pay a permit fee in the app, by card, the same way they pay their rates or their venue hire. That was the first of the two gaps I flagged against your end to end list and left alone, because it was build work rather than a bug. It is built, driven in a browser on both sides, and locked by assertions that have each been watched failing.

An officer can take a card for a permit fee too, at the counter or over the telephone, which was missing from the staff side as well.

---

## 1. What the resident sees

Before this, a resident could apply for a permit, see the fee on it, and then read a line saying that permit fees are paid to the council and to contact them if they were not sure whether this one had been paid. Honest, and the only one of the three money paths in the app that stopped short.

Now:

* **The list says what is owing.** A permit card used to read "Fee $75.00" whether it had been paid or not. It reads "$75.00 to pay" while the fee is outstanding, and "Fee $75.00 · paid" once it is not. The words carry it as well as the colour, so it is not a change only a sighted resident can see.
* **The permit itself offers a Pay button carrying the exact amount**, and says the fee can also be paid at the council if they would rather. Once it is paid the button is gone and the screen says the fee has been paid.
* **The Pay screen is the rates screen they already know**: what you owe, each fee listed, the card surcharge broken out before the card form rather than after, the total that will leave the card, then the card details, then a button carrying that exact figure. 63 words of visible text at phone width.
* **A receipt afterwards**, with the receipt number, the permit, the fee, the surcharge, the total charged and the card as its type and last four digits.

**The one thing that is deliberately different from rates.** A permit fee is paid in full. Rates take any amount up to the balance, because part of a rates bill is still worth paying. Half a permit fee buys the resident nothing, since the permit is not issued either way, so there is no part payment box on this screen and the server refuses a part payment if one is sent. The screen says so in one line rather than offering a choice it would then reject.

---

## 2. What the officer sees

The two routes the resident's screen goes through were reachable by nothing in the staff app, which is a working feature nobody can use, and this product has shipped one of those before.

The permit's Fees panel now has **Take a card for $75.00 ($75.53 with surcharge)**. It opens the same card form venue hire uses, states what is outstanding and what will be charged, says when the gateway is the simulator so nobody types a real card into a test gateway, and shows the receipt on the permit afterwards. "Receipt" beside each fee is unchanged and is still the other half of the counter: a fee recorded as paid without a card.

The card form itself **moved out of the venue workspace into a file of its own** rather than being copied. Two card forms end up disagreeing about what a valid expiry is, and that disagreement is the sort that is only found by the person whose card is refused. What the venue screen renders is unchanged.

Both sides post the same journal and write the same receipt, which is why the amount on the resident's phone and the amount in the office cannot drift apart. The money lands as Dr 1100 Cash at Bank, Cr the fee's own revenue account, and the trial balance is asserted still balanced afterwards. The surcharge is carried on the receipt and kept out of the journal, because it is money the council collects and hands to the bank, exactly as it is for a rates card payment.

---

## 3. The privacy half, which is the part that matters

What somebody owes the council is a fact about them, and a payment route is a way to move money. Both of the new routes go through **one** method, `ownPermit`, which is the single place a permit is decided to be this resident's. It is checked on the read and again on the write, and never inferred from the id having come out of a list the app drew.

Three things now hold it, each of them written after watching the product break:

**The assertions.** A resident pays their own permit and is refused on another's, read and write both, with the second resident pointed at a permit whose fee is still outstanding. That last detail is the whole point: on a permit that is already settled the refusal arrives as "there is nothing to pay on this permit", which would still arrive with the ownership check removed altogether, and the assertion would be passing for the wrong reason.

**The security sweep.** The resident security suite keeps a table of every resident reachable route and checks it against the routes the server actually registered, in both directions, so a route added and left out of the table fails the build. It did: both new routes were named in the failure by name. They are in the table now as identifier bearing, so they are driven against another resident's permit twice, once by a neighbour with history and once by a stranger with none, and the response is walked for anything identifying the owner. The snapshot that proves nothing of the first resident's changed during the sweep now includes **whether their permit fees are still unpaid**, which the permit's own status would not have shown.

**The gate pass.** A new mutation, `p9-permit-ownership`, strips the owner condition out of `ownPermit` in the compiled product. It is the only mutation in the catalogue that moves money. Run against it, resident B's payment **succeeded** and four assertions went red. It was written in the order the catalogue demands: the mutation first, watched coming back NOT CAUGHT, then the assertions, then the same mutation CAUGHT.

```
node db/gatepass.cjs p9-permit-ownership
```

The resident's own fee response is also **projected down field by field** rather than returned whole. The method behind it carries the applicant's customer id and the staff payment register, and a resident has no business with either, so mapping the fields out by name means a column added to that method tomorrow cannot widen what a resident is handed by accident. That is asserted too.

---

## 4. The two journeys, driven

Both were driven in a real browser against the packaged build, not the development tree, and re-run after packaging.

**The resident, at 420 pixels, 22 checks, all passing.** Sign in, open the permit, the Pay button carries $75.00, the Pay screen quotes the 0.7% surcharge as $0.53 and the total as $75.53 before the card form, every card box is named for a screen reader, carries the autofill token the specification names for its purpose, and measures 44 pixels. A short card number is refused on the screen before the card is touched. An expiry already in the past is refused and the message names the fields. The payment goes through, the receipt shows the card as `Visa ····1111` and never the number, and back on the permit the fee reads paid and no Pay button is offered.

**The officer, 11 checks, all passing.** Sign in, open the permit the resident has not paid, the card control carries the exact amount and names the surcharge, the panel says the gateway is the simulator, a past expiry is refused, the card is approved, and the receipt appears on the permit with the fee reading Receipted.

---

## 5. Suites and packaging

**82 suites, 0 failures, 9,913 individual checks.** New since the last build: 19 in the resident portal suite, 12 in the permits suite including two that assert the staff app can actually reach both routes, and one more field in the security sweep's snapshot. The route coverage ratchet held at 236 and 119: both new staff routes arrived uncovered, were named by the ratchet, and were covered rather than listed.

Packaged and verified from a clean extract by re-hashing every shipped file against the manifest that travels inside the zip. Every one matches. The content identity it was packaged under is in `build-id.json` inside the zip and at `/api/health`, which is where it belongs: it is written by packaging, so a document that quoted it would be out of date the moment the document itself changed. I confirmed in the extract that the resident Pay screen is in the compiled resident bundle, the staff card control is in the compiled staff bundle, both service methods are in the compiled API, and the new gate pass mutation is in the shipped catalogue.

When you unzip it, `http://localhost:3000/health` should say `the-permit-paid-2026-10-01e`. If it says anything else the old server window is still running: close it fully before restarting.

---

## 6. What is still open on permits

**A resident still cannot edit a permit application after lodging it.** There is no route and no screen. They can edit a draft service request and edit a venue booking; a permit is lodged and then corrected only by ringing the council. That was the second of the two gaps and I have not built it, because it is a records question rather than a convenience one: a lodged permit is the record of what was applied for, an officer may already have assessed it, and what a resident may change after lodgement, and what the file should show afterwards, is your decision rather than mine. If you want it, the honest shape is the one the service request uses: a comment on a live application, and full editing only on a draft.

Nothing else on the register moved. The largest item on it is unchanged and is not a code item: every suite in this gate was written by me, against code written by me, and this feature was designed and checked by me as well.
