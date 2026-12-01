# Water billing

Build `water-billing-2026-10-16a`

You asked me to build all six of the absent modules. This is the first of them,
and it is the largest: water billing was 0 met, 0 partial, **25 absent** in the
register I sent you. What was there was `rate_charge.charge_kind = 'water'`,
which raises a flat or ad valorem amount and posts it to the water fund. That is
an access charge with no consumption behind it, and a water business cannot be
run from it. There was no meter, no reading and no consumption column anywhere in
the product.

## Why this module is different from the rest of the product

Everything else in LGERP that handles money is **resolved**. A council sets a
rate in the dollar, the levy multiplies it by a valuation, and the same inputs
give the same answer for ever. A water bill is **measured**: it is the difference
between two numbers somebody read off a dial in a front garden, and almost
everything that goes wrong with it goes wrong quietly.

That one difference decided the shape of the whole module, so it is worth
setting out before the features.

**A dial rolls over.** A six-digit meter goes from 999,940 to 60. A product that
subtracts bills a credit of 999,880 kL. A product that takes the absolute value
bills a household for a million kilolitres. Neither is noticed until somebody
rings. So consumption is computed in **one place** (`consumptionBetween`), it
knows how many digits the dial has, and a drop too small to be a rollover is not
quietly turned into a number at all.

**A reading is wrong by a digit, and a wrong digit and a burst main look exactly
the same from here.** Only one of them should produce an invoice. So validation
produces a **status** rather than an error: the reading is kept, as an exception,
with the reason written on the row, and the billing run is what refuses to
proceed while one is open.

**A tariff is not the one Council resolved.** A run against last year's figures
bills a whole scheme wrongly and nothing about the output looks wrong. So a
tariff is **confirmed** before it can be billed, and editing a figure withdraws
the confirmation rather than carrying somebody's approval forward onto numbers
they never saw.

## What is in it

**Schemes.** A council does not have one water supply, it has several, priced
differently. A scheme is a billing cycle and a GL fund, and **a bulk scheme is
marked as one**, which changes the arithmetic rather than the price: bulk supply
is billed on every kilolitre with no allocation at all. That is a property of the
scheme, so it cannot be got wrong per account.

**Tariffs, per scheme per financial year.** An access charge per cycle, the
year's standard allocation in kilolitres, and either a flat excess rate or tiers.
Where there are tiers **the bill shows one line per tier**, because a tiered bill
a household cannot check is a complaint waiting to happen.

The confirmation step is requirement F504 and it refuses with **everything still
missing named at once**, rather than one thing per attempt:

| It refuses when | Because |
|---|---|
| there is no charge at all | it would bill every account nothing |
| there is no revenue account | the run would have nowhere to post the income |
| there is no allocation and no tiers, on a scheme that is not bulk | every kilolitre would be charged at the excess rate, which may be intended and must be deliberate |
| there is no excess rate and no tiers | consumption over the allocation would be free |

**Accounts.** One per supply, and the link to the rates record is **required**: a
water account with no assessment behind it has no rateable property, no ratepayer
and nobody to bill. The one case that looks like an exception, a standpipe or a
construction supply, is a property in the register too.

**The payer follows the ratepayer, by trigger.** Requirement N124 asks for "100%
synchronisation accuracy between the Rates module and Water Billing regarding
payer names and addresses". That is expressed here as a constraint rather than as
a procedure: the account holds the customer ID and nothing else about the person,
no name and no address, so "the payer name on the water bill" and "the payer name
on the rate notice" are the same row and cannot disagree. When the rates module
repoints the ratepayer, every water account on that assessment follows in the
same statement.

**Meters.** Dial digits, a multiplier, the smart meter platform's own reference,
and a **replacement that is not a rename**: the meter coming off the wall takes a
final reading and keeps its whole history, and the new one starts from its own
dial. The consumption either side of a swap is then a fact rather than an
inference, and the first bill after a replacement is the one a household queries.

**Readings**, by hand or imported. The import matches on the platform's own
identifier first and the meter number second, and **an unmatched row is reported
rather than dropped**: the whole value of a two-way integration is that the two
systems can be reconciled, and a silent discard is how a council bills from a
reading set it believes is complete.

**The billing run** is a run, in the shape the levy settled on: it has a state,
it records what it did, and it can be looked at afterwards. It refuses rather
than estimates, and the **preview** does the whole arithmetic and writes nothing,
so both refusals are met before a quarter is raised rather than after.

**The money.** Payments, write-offs, adjustments, refunds and interest on the
account ledger, allocated oldest first, with the balance recomputed from the
ledger rather than incremented. A **bill that has had money taken against it
cannot be cancelled**, because that would erase a receipt: the answer there is an
adjustment, which leaves both the bill and the payment on the record.

**One summarised journal per run**, to the scheme's own fund, on the posting-rule
mechanism the rates module already uses. A journal line per bill would be two
thousand lines nobody reads and a general ledger nobody can close.

**Consumption alerts**, which are requirement F499 and the first alerts in this
product raised from a measurement rather than from a date: over the allocation,
well above what this property itself usually uses, or water flowing continuously
in a way that looks like a leak. Compared with the account's **own** history
rather than a council average, because a large household in a dry month is not an
exception and should not be told it is.

**They arrive switched off**, which is the rule the due-date reminders and the
community reminders already follow: installing a release must never start sending
mail to residents. A council switches them on once the high-use factor and the
leak threshold are its own figures, because the first alert a household ever
receives should not be an argument about the threshold.

**Arrears and recovery.** Aged balances in buckets, with the two halves printed
together and **whether they agree stated rather than left for somebody to
notice**: the sum of what the accounts say they owe, and the sum of what the
bills say is outstanding. A payment in advance sits on an account and on no bill,
so a difference is a figure to reconcile rather than automatically a defect.

Two requirements that are really one rule, and both are enforced where it
matters:

- **F501: an account on a payment arrangement does not go to recovery.** The
  verification is in the **list** rather than in the action, so an officer
  working down a screen never sees an account they are not allowed to escalate.
  A held account is still shown, with the arrangement named, because the council
  still needs to see that the money is outstanding and that something is in place
  about it. Trying to escalate one is **recorded as held** rather than refused: a
  refusal tells nobody anything, and the record should say what was considered.
- **F502: nothing reaches legal action without the General Manager's approval.**
  Enforced by a CHECK constraint in the database and not only by the service,
  because "who authorised this" is the first question in court. The legal step
  **carries the approver's name and the time on its own row** rather than merely
  having an approval somewhere nearby, and **whoever asked cannot also approve**:
  an approval chain one person can complete alone is a record of nothing.

**The state's return.** The NSW Water Supply and Sewerage Performance Monitoring
return (SWIM, requirement F503) as a CSV extract built from the registers rather
than typed into a spreadsheet. It is an **extract and not a submission**: LGERP
lodges nothing, and what a council does with it is check it and then lodge it.
The fields are configurable by nothing at all, deliberately, because the moment
they are a council preference the extract is the council's opinion of the return
rather than the return. What is configurable is the identity on it, which is
genuinely the council's.

## Three defects this work found in parts of the product that were already here

**The posting rules were created with no accounts against them.** Written inside
the migration, as `(SELECT id FROM gl_account WHERE code = '1200')`, they
resolved to null: the chart of accounts is loaded by a seed, and seeds run after
migrations. The product then looked configured and refused the first billing run
of a council's life with "the water_billing posting rule has no accounts against
it". A rule with no accounts is worse than no rule, because it looks like a
decision somebody made. The rules now live in a seed, after the chart exists, and
the statements repair an install that already carries the empty rows.

**A legal recovery step could not be recorded at all.** The service found the
approval, checked it existed, and then inserted the legal step without copying it
onto the row, which is exactly what the CHECK constraint refuses. An officer who
did everything right got a database error. The approval now travels onto the step.

**Saving the water settings answered with the settings as they were before the
save.** The read-back went through the connection pool rather than the open
transaction, so it read a different connection and saw the row before the update
committed. A screen that trusted the response showed the setting it had just
changed as unchanged. This is worth recording because it answered 200 and the
database was right the whole time: only the reply was wrong, and only to the one
person who had just acted.

## How it is reachable, and what a council can switch off

`Water Billing` is a module switch of its own, needing customers, properties,
rates and finance. It needs **rates** because a water account hangs off an
assessment and follows the ratepayer, and **finance** because a run posts a
journal to the water fund. A council with no water business switches it off and
loses the menu, the routes and the alerts in one act. And **off means off**: the
routes answer 403 naming the module, rather than the menu entry merely
disappearing.

Nine screens under Water Billing: a dashboard, accounts, readings, billing runs,
bills, consumption alerts, arrears and recovery, schemes and tariffs, settings.
The dashboard **leads with the two things that will stop a billing run**, an
unconfirmed tariff and an open reading exception, because a council otherwise
meets both at the worst possible moment, with a quarter's revenue waiting on the
button.

Three duties are separated, and the ladder of read, add and delete cannot express
why:

| Permission | What it is |
|---|---|
| `water.bill` | the billing run, its reversal, and posting a run to the ledger |
| `water.receipt` | taking money on a water account |
| `water.recovery` | escalating an unpaid account, and deciding an escalation |

Somebody who can raise a quarter's charges **and** take the money **and** write
off a debt can write off what they have taken. A meter reader holds read and view
and add and edit, and can do the whole day's work without any of the three.

The go-live checklist gained the two questions that stop a run: whether there is
a water scheme at all, and whether the current year's tariff is confirmed.

## Privacy

A water account is a rate record with a meter on it, and it is treated the way
the assessment is: the account, its bills and the money taken against it survive
an erasure, and the words an officer typed do not.

One decision is worth arguing out loud. **The payer link is deliberately not
cleared.** It is kept in step with the assessment's ratepayer by a trigger, and
that column is kept because the assessment is the rate record. Clearing the water
copy would make the two disagree, and the next ratepayer change would put it
back. An erasure that un-does itself is worse than one that explains why it left
something pointing at a tombstone.

**The consumption history is kept and is not swept**, because a reading is a
measurement of a meter on a parcel of land: it is the basis of a bill that can be
disputed years later and it is what the council reports to the state. It carries
no name of its own.

**The alerts are destroyed.** That is the one place this module parts company
with its bills, and the distinction is the point: a bill is a charge the council
must account for, while an alert is a courtesy notice saying a household used
more water than usual, which is a statement about how a person lived in their
house, occupancy, absence, a leak nobody fixed. Nothing cites it and no retention
covers it, so it goes.

## What is proved

| Suite | |
|---|---|
| `db/watertest.js` | **new, 141 checks.** The rollover that is not a credit and the drop that is not a rollover; the first reading that is not an exception; the four refusals; the preview that writes nothing; one line per tier; the same period not billed twice; one balanced journal in the water fund; money oldest first; the bill with money against it that cannot be cancelled; alerts off on arrival and sent once; the arrangement that holds recovery; legal action without an approval; the requester who cannot approve; the payer that follows the ratepayer; the names on every change; and the module switched off |
| `db/routecoveragetest.js` | all 25 water routes are named by something in `db/`; both budgets unchanged |
| `db/attributiontest.js` | the audited set is **116 tables**, up from 103, with the unattributed count unchanged at 24 |
| `db/environmenttest.js` | the SWIM return contact is declared, with the reason, in the test-environment scramble |
| `db/moduleswitchtest.js`, `db/staffnavtest.js` | the new module's switch, menu, screens and permissions |

The whole gate is **98 suites**, green.

## What is deliberately not in this delivery

**The resident app has no water screen yet, and that is a decision rather than an
omission.** All 25 of the water requirements in your spreadsheet are about the
council's own work: schemes, tariffs, meters, readings, billing, recovery and the
state return. A household looking up its own consumption and paying its own water
bill in the app is a genuinely good thing and it is not one of them, so putting it
in would have meant guessing at a resident journey nobody has asked for while five
modules you did ask for are still absent.

Everything it would need is already here when you want it: the account is scoped
to one `customer_id`, the bill prints and comes out as a PDF, and the alerts
already reach the resident's own inbox through the one notification fan-out, which
is where every privacy rule in the product is enforced. Say the word after the six
modules are in and it is a screen rather than a module.

## What is still absent

Plant management, job costing, inventory, contract management beyond the
register, and the cemetery, leases and legal registers. Those are the next
deliveries, in the order you set.
