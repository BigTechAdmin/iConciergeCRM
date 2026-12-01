# LGERP, the finance cluster

Build `the-finance-cluster-2026-10-05b`, content identity `d215bce64686`, 1,818 files.

The fourth and last of the big A1 clusters. Twenty-five routes that nothing in the test tree so much as named, eleven of them writes, now covered by `db/financeroutestest.js` at 89 checks. The route ratchet moved from **198 to 173**, and on the number that matters, from **96 to 85**.

Six live defects. The first one is the one I would have been most unhappy to find after go-live.

---

## 1. A term deposit never reached the general ledger

The investment register recorded the deposit. Account 1150 "Cash — Investments" did not move, and neither did cash at bank. Maturing one did nothing either, so a matured deposit stayed on the balance sheet for ever.

Measured on the demonstration data:

| | |
|---|---|
| The investment register said | **$8,250,000** invested |
| The balance sheet said | **$5,000,000** |

and placing a $2,000,000 deposit and then maturing it moved neither figure.

It is right on the day a council goes live, because the opening journal sets 1150 at cutover, and wrong from the first new deposit. That is the worst shape a reporting fault can have: the number is correct when somebody first looks at it, and nobody looks again.

Three things said it was meant to post. The column `gl_account_code`, defaulting to 1150, has been on the table since the register was written and was never read by anything. The close method's own doc comment said "returns principal to cash if posted". And the **borrowings** register sitting beside it — the same thing in the other direction, money coming in rather than going out — has posted its drawdown since the day it was written, with its own self-test asserting it.

Both halves now post, mirroring borrowings down to the shape so a reader can diff the two. `postPlacement: false` is there for a migration loading a deposit the council already held, whose principal is inside the opening balance.

### And the demonstration data disagreed with itself by $3.25m

The opening journal put a round $5,000,000 into 1150 while the register held $8,250,000. That is the first thing a finance director checks in an evaluation, and while it sat there it also **masked the defect above**: nobody could tell the gap the seed had built in from the gap the missing journal was creating. The opening journal now takes its investment figure from the register.

---

## 2. A bank reconciliation that could balance on a figure that was not there

The automatic matcher only ever considers a candidate on the right account, on a posted journal, not already reconciled. The hand match applied none of those and checked nothing else either. All of this was accepted with a 201 and `{ok: true}`:

**The same ledger entry matched to two statement lines.** The reconciliation totals the movement behind each matched line, so one $2,500,000 entry counted as $5,000,000 of cleared balance. That is the fault a bank reconciliation exists to catch, performed by the reconciliation.

**A completed reconciliation re-matched, or un-matched.** A completed reconciliation has been signed off and reported to the council. It is a control, and a control that can be edited afterwards is not one.

**An entry on a different GL account**, which clears nothing and leaves a line reading "matched". **An entry on a draft journal**, which is not in the ledger yet. **An entry id that did not exist at all**, which arrived as a 500.

Each is now refused by name, because an officer who has mis-clicked needs to know which of those five things they did. Amounts that do not agree are deliberately still allowed — a part payment, a bank fee netted off, a rounding on a foreign receipt are all real — but the answer now says whether they agree instead of leaving the difference to be discovered.

---

## 3. A standing charge three months behind was billed once

A monthly hall licence that nobody had run since July got **one** invoice in October. The screen said "1 raised". The next-run date was left in the past, and the two skipped months were never billed and never recorded as skipped. The same fault, with the same shape, on the standing **journals** that post a council's monthly accruals and overhead recovery — so the ledger was two months light and the screen reported success.

Both now catch up: one invoice, or one journal, per period actually missed, and the answer says how many each standing charge produced. There is a limit of thirty-six periods, because a next-run date typed as 1998 would otherwise raise three hundred invoices; past it the run stops and says the item is still behind rather than quietly doing part of the job.

---

## 4. Three smaller ones, each the same class

**Setting a commitment's status answered 200 for a commitment that was not there.** A commitment is an encumbrance against a budget, so "I released that purchase order" could be a sentence about nothing while the budget still showed the money committed.

**A retired fee structure still priced new charges.** Retiring one is how a council takes last year's schedule out of use once the new one is adopted, and the pricing call did not look.

**Emailing an invoice threw the server's reason away.** "Email is not set up yet" and "withheld because this database is not stamped as production" are completely different situations needing different actions from different people, and the screen was turning both into one guess.

---

## 5. What was checked

Gate green: **89 suites, 0 failures.**

- **Finance routes: 89 checks**, covering all twenty-five previously unnamed routes.
- Re-run green alongside: Finance 128, Accounts Receivable 58, Accounts Payable 50, Fees 63, GPFS 42, Payments 24, Procurement 47, Upgrade path 40, Migration 44, Cutover 141, end-to-end journeys 133.
- The GPFS cash-flow check that had the opening equity figure typed into it now reads it from the opening journal, so the next time the demonstration data is made more honest it does not break a check about classification.

When you unzip it, `http://localhost:3000/health` should say `the-finance-cluster-2026-10-05b`. If it says anything else the old server window is still running: close it fully before restarting.

**Where A1 stands.** 173 routes and 85 writes, down from 263 and 141 when the ratchet was first set. Four clusters closed, each one finding real defects. By consequence I would take **governance** next: a resolution nobody can audit is the same shape as the property nobody could be asked about.
