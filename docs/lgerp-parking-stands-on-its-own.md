# Parking stands on its own

Build `parking-2026-10-22b`

You found eight things wrong with the parking module. This delivery fixes four
of them and is honest about the other four, which are the next delivery.

## 1. It is its own module now, on both sides

Parking was seven screens inside Permits & Approvals, sharing that module's
switch and its permissions. That was my mistake, and the argument I made for it
at the time (one switch cannot disagree with another) was the wrong trade.

A council runs a parking scheme as its own thing. The officers who run it are
not the officers who assess a food premises approval, and an officer looking for
parking was looking under a heading about works zones and signage. So:

- **The staff app** has a Parking Permits section of its own, with its own seven
  rows, and the controller is gated `@PermModule('parking')`. The permissions
  are `parking.view`, `parking.edit` and `parking.delete`, with
  `parking.enforce` still the ranger's one tick.
- **The resident app** has its own Parking Permits door: its own tile on the home
  screen and its own menu entry. A resident looking for a parking permit looks
  for "parking", and buried one level down behind a general permit list the
  commonest thing a council issues was the hardest thing in the app to find.
- **The module switch** is its own. A council can run permits without parking,
  which is the common case, and can switch parking off without losing the permit
  register.

The catalogue still records that parking **needs** permits, because that part was
true: a parking permit is a permit and uses the permit number, the lifecycle, the
fee ledger and the event history rather than carrying copies of them.

**Nobody loses access on upgrade.** Migration 0313 grants the new permissions to
every role that holds the old ones, as an append that checks first, because a
council has edited those roles since install. A council that had explicitly
switched permits off gets parking explicitly off to match, so nothing switches
itself back on behind them.

### One thing this turned up

The suite that exists to catch a module arriving with no switch did not catch
this one. Its parser matched `{` followed by `key:`, so any catalogue entry that
opened with a comment explaining itself was invisible to it, and the entry most
likely to carry a long comment is exactly the one most likely to be new. Fixed
in the suite, not worked around in the product.

## 2. Staff can raise, amend and cancel one

**Raising one at the counter.** A scheme that only works for people with a
smartphone is not a scheme a council can run, and the people most likely to need
a resident parking permit are the least likely to be holding the app. There is a
"New parking permit" button on the register now: pick the resident from the
customer register, pick one of **their own** properties, and the same assessment
the resident's form runs tells the officer whether it can be issued, what it
costs and how the address will be proved.

It is deliberately the same assessment. A scheme with a strict online form and a
counter that can wave things through is two schemes, and the second one is where
the audit finding comes from. The property list is the customer's own, so an
officer cannot raise a permit against a house the applicant has nothing to do
with.

**Amending one.** The four facts the assessment relied on: the area, the
off-street spaces, the lease end date and the concession. The amendment re-runs
the assessment, so an officer cannot edit an application into a state the app
would have refused. Changing the **area** re-prices the permit, so it is refused
once anything has been paid, with a sentence saying what to do instead.

The **vehicle is deliberately not amendable here**. It has its own action, which
ends the old link and dates the new one. Folding it into an edit that overwrote a
field would destroy the history that answers a contested infringement, which is
the whole reason the vehicle link is its own table.

**Cancelling one.** A reason is required, because the holder is shown that
sentence. Cancelling does three things a status change alone would miss: it
**ends the vehicle links**, so the plate stops checking as covered and the vehicle
is free for another permit; it **releases the household's entitlement**, so they
can apply again; and it says back **what has already been paid**, because
cancelling does not refund it and that is the one consequence neither screen can
work out for itself.

It does not touch the visitor days already activated or the plate checks already
made. Both are history, and a cancellation that rewrote either would destroy the
evidence for the infringement that is probably why somebody is reading the
record.

**A resident can withdraw their own application** up to the moment it is issued.
After that they are told to contact the council, because a holder who has paid
may be owed money back and that is not a button's decision.

## 3. The period

Your screenshot showed `Period — to —`, and that was two bugs in one line.

The small one: a permit that has not been issued has no dates, deliberately,
because the clock starts on issue. A council that takes ten working days to
assess an application should not spend ten days of the resident's permit doing
it. But two dashes read as missing data, so the screen now says what is actually
true: *"Not started. Runs for a year from the day it is issued, so assessing it
costs the holder none of it."* The resident's app says the same sentence.

The real one, which the screenshot led me to: the expiry was being computed from
the **permit catalogue's** term rather than from the parking type's own
`months_valid`. A council running a six-month scheme would have had twelve-month
permits issued, silently. The expiry now comes from the parking type, and the
month arithmetic clamps to the end of a shorter month, so 31 January plus one
month is 28 February rather than 3 March.

An issued permit also now shows how many days are left when it is inside sixty.

## 4. A filter on every column

The register had nine columns and four filters. A column an officer can read and
cannot search on is worse than no column: they read it, form the question, and
find the question is the one thing they cannot ask.

Every column now filters, on the server:

- **Held by** and **address**, on any fragment of the name or the address.
- **Vehicle**, on **part** of a registration, with punctuation ignored, because
  the officer typing it is reading a plate off an infringement notice in the rain
  and may have four characters of six. It searches **ended** links too, because
  somebody asking about a plate is usually asking about last Tuesday.
- **Expires**, as a date range, because the two real questions are "what runs out
  before the end of the month" and "what is still current in March". An
  application that has not been issued is excluded rather than sorting as though
  it expired in 1970.
- **Fee**, as a range.

The typed filters are debounced, so a register is not queried once per keystroke
and then rendered out of order. There is a "Clear N filters" button, and the
empty state says which of the two reasons it is empty for.

## What is NOT in this delivery, and why

Four of your eight are not here. They are one coherent piece of work and I did
not want to half-build it to get it into this zip:

- **Identity verification.** I have done the research and the answer is better
  than I expected: see below.
- **The resident verifying themselves and paying in the app**, which depends on
  it.
- **The expiry notice a month out.**

### What the identity verification research found

Two things worth knowing before I build it.

**The Australian Government's Document Verification Service is the right
integration, and a council cannot connect to it directly.** Becoming a gateway
service provider costs **$25,000 to apply and another $25,000 on production
access**, plus $0.70 a query. No council does that: they go through a gateway
service provider, which is how every Australian identity product reaches the
DVS. The fee page that would give the end-user price is blocked to automated
readers, including through the link you sent, so I have not been able to quote
you a per-check figure.

**The DVS can check an address, and that is the tenant answer.** Its checkable
list includes driver licences, passports, Medicare cards, visas, citizenship and
birth certificates, and critically **address details from the Australian
Electoral Commission**. A tenant enrolled to vote at the property can have their
address confirmed against the electoral roll in seconds, with no document and no
officer. That is a stronger proof than a utility bill, it is instant, and it is
exactly the gap you identified: the person who leases rather than owns and is
therefore not in the rates record.

**But an ID check and an address check are different things**, and I want to be
precise about it because the distinction decides the design. Verifying a
driver's licence proves somebody is who they say they are. It does not by itself
prove they live at the property. So the design is a **provider registry**,
exactly like the payment gateways: a catalogue of providers, each declaring what
it can prove, with the council entering its own credentials and a simulator as
the default so nothing calls anybody until a council configures it. The council's
own rates and property register stays the first tier, because it is free and
instant and the council already holds it.

The catalogue I propose: the council's own register, then the electoral-roll
address check, then a document check, then a no-contract document-and-selfie
provider for a small council with no identity contract, then the posted code,
which needs no provider at all.

## In the zip

Gate green, 113 suites, 0 failures. The parking suite is at 215 checks, up from
181, covering the module split, the switch really closing the module, the
counter, the amendment, the cancellation, the entitlement coming back, and every
one of the new filters.
