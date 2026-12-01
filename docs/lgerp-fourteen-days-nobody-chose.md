# Fourteen days nobody chose

Build `setup-2026-10-26k`

This is the sixth of the eight you asked for: **sundry-debtor collections**, with
invoice and statement delivery by email and PDF. Staff screens, a resident
surface, and a suite of its own.

Some of it was already here, and that matters for reading the rest. LGERP already
raised sundry invoices, took receipts, raised credit notes, wrote off debts, ran
interest, posted standing invoices, aged the debtors, printed an invoice and a
statement, emailed either of them **with a PDF attached**, and ran a dunning
scan. None of that is replaced. What this delivery does is fix what the dunning
scan was, and build the three things around it that were missing.

## The one thing I want to put first

Until this build, when a council pressed **Run dunning**, this product composed
the following sentence and sent it to a debtor over the council's name:

> **FINAL NOTICE.** Unless the overdue amount is paid within 14 days, your
> account may be referred for debt recovery, and recovery costs may be added.

Fourteen days was not your figure. It was not any council's figure. "Recovery
costs may be added" was not any council's policy. Nobody at the council had read
the sentence, and the officer at the counter the following week had to defend it
to the person who received it.

There were four of those banners, one per stage, written into the source. The
stages themselves were written in too: a reminder at one day, a first notice at
thirty, a final notice at sixty, with those names.

All of it is gone. **The recovery ladder is now rows your council keeps**, and
**the words are yours**, and the product will not send anything until you have
written them.

## The recovery ladder

**Where to find it.** Accounts Receivable, then Recovery Ladder.

One row per step. Each says the day it starts at (days past the due date of the
oldest invoice the council is entitled to chase), **how long it allows**, whether
it charges an administration fee, whether it is the end of the ladder, and
**what it says**.

Four steps ship, at seven, twenty-one, forty-two and seventy days, with the last
marked as the referral. That is the shape most published council policies take
and it is a starting point rather than a recommendation: there is **no statutory
ladder** for sundry debt, because it is your own terms of trade adopted by
resolution. Change any of it.

What does **not** ship is the wording. Every sending step is blank, and
**Collections Settings has sending switched off** until they are written.
Switching it on is refused while a step that sends has nothing to say, and the
refusal names the screen and tells you how many steps are blank. Clearing a
step's words later switches sending **back off** and the save says so, because a
notice with nothing in it is worse than no notice.

A step that charges an administration fee charges a **fee**, not a number typed
on the step, so it posts where every other charge in this product posts and
carries the figure your council adopted for the year. Two fee rows ship with no
amount: a notice administration fee and a referral cost.

A referral step **sends nothing**. Handing a debt to a mercantile agent, to your
solicitors or to the Local Court is an act somebody carries out, and this product
cannot do any of those and does not pretend to.

## The three things that were missing

### A debtor paying by arrangement was chased anyway

This is the defect the module exists for. Somebody rings the council, agrees
fifty dollars a fortnight, pays it, and the overdue balance is still overdue, so
the next run sends them a final notice. The council then takes the complaint,
apologises, and the officer who agreed the arrangement has no way to show the
system was told.

An arrangement is now part of the ledger. It carries the instalment, how often,
the date the first one fell due, **the amount it was made over** as its own
figure, and what has been paid against it. While the instalments arrive on time
the debtor is out of the recovery run; the moment one is more than your grace
period late, they are back in it.

Three things about it are deliberate:

- **Recording that somebody asked is ordinary counter work. Agreeing it is
  not.** Taking instalments on a debt is a decision not to collect it now, and it
  is a delegation a council makes by name, so it is its own permission and the
  approval records who gave it. From the moment it is recorded the debtor is out
  of the run, because chasing somebody while their own proposal sits on a desk is
  the council answering it badly.
- **Nothing moves an arrangement forward except money arriving.** A receipt
  taken at the counter, or a card payment in the app, advances it by **whole
  instalments**. A part payment of less than one instalment moves nothing and the
  history says so in those words. An officer who had to remember to tick an
  arrangement after taking a receipt is an officer who will not, and the debtor
  then gets a final notice for a payment they made in person.
- **The amount it was made over is not the ledger balance**, and the screens show
  both. A debtor invoiced again halfway through owes more and has broken nothing.
  A council that treated every new invoice as a breach would break every
  arrangement it ever made.

Breaking one needs a reason, and so does cancelling one, and the two are kept
apart on purpose: **broken** means the debtor did not keep to it, **cancelled**
means it was withdrawn or replaced. A cancelled arrangement can be followed by
another.

### An invoice under query kept ageing

A debtor who writes "we were rained off on the 12th and the 19th and the council
closed the ground both times" has not refused to pay. They have asked a question.
The invoice used to carry on ageing through the stages while the council worked
out the answer, and the demand went out anyway.

A query now stops **that invoice** ageing, and only that one. The debtor's other
invoices carry on through the ladder, because a question about one ground booking
is not a reason to stop collecting a different debt. The demonstration data
carries exactly that pair: a club with a queried ground-hire invoice sixty days
overdue and an unqueried canteen licence ten days overdue, which sits the club on
the **first** step rather than the final notice.

Answering a query **moves no money**. If the council agrees the invoice was
wrong, the money goes back through a credit note on the ledger, where credit
notes have always been; the query records that the question was answered, in the
council's own words, and what came of it. A product that let an answer on a
correspondence screen alter an invoice would have a ledger that could be changed
from the wrong place.

A query the debtor takes back is **withdrawn**, which is kept apart from answered
because the council never gave an answer.

### There was no way to stop writing to somebody

A deceased estate. A company in administration. A hardship case the council is
working through. A dispute that has gone to a solicitor. A debtor can now be put
**on hold**, which stops the letters and nothing else: the debt stays on the
ledger, on the statement and in the aged report.

A hold needs a reason, the name of whoever put it on, and **a review date**. The
date is required rather than offered, because a hold put on in March and
forgotten is a debt the council has stopped collecting without deciding to, and
that is a figure an auditor asks about. The worklist brings it back on the date.

## The chase register

**Where to find it.** Accounts Receivable, then Chase Register.

Every debtor the ladder has an opinion about, with the step they are at and,
where the ladder is going to pass them over, **the reason**. That is the change
worth describing on its own: the old register could only list overdue debtors, so
an officer asked at the counter "did the run go to Mrs Nguyen" had three possible
answers and no way to tell which.

Now every row says either that the debtor will be written to, or one of:

- paying under arrangement ARR000004, next instalment on the 14th, keeping to it
- an arrangement asked for and not yet decided
- on hold, with the council's reason
- already referred for recovery, to whom
- written to nine days ago, and this council allows fourteen between letters
- at the end of the ladder, so the next act is a referral somebody carries out
- below the amount this council chases
- everything they owe is under query

The last of those is a case the first draft of this register got wrong, and I
mention it because the suite is what found it: it asked only "do they owe anything
the council would chase", so a debtor whose every invoice was under query
**disappeared from the screen altogether**. That is a debtor the council has
stopped collecting from and cannot see, which is the same hole a forgotten hold
is. They stay on the register with nothing chaseable and the reason on the row.

Two figures are new and both are the council's own. A **floor**, because a stamp
and ten minutes of an officer's time cost more than a dollar twenty, and what the
council chose not to chase is reported rather than missing. And a **minimum
number of days between letters to one debtor**: the old run deduped by calendar
day, so a council that ran collections on Monday and again on Thursday sent the
same person two demands at two different steps in one week.

## Running it

The preview and the run read **the same answer from the same place**, so the
figure on the screen before you press the button is the figure in the register
afterwards. The preview lists the ones that will be written to and the ones that
will be passed over, with reasons.

Afterwards, every debtor the ladder passed over has an **action row of its own**
saying why. An absence is the one answer an officer cannot explain.

The run also reports how many notices are to be **printed and posted**, for
debtors set up for post or with no email address, rather than recording those as
nothing having happened.

With sending switched off, the run records what it would have done and posts
nothing, and says so.

## The debtor's own screens

A new tile in the resident app: **My invoices**. It answers the four questions a
council's accounts receivable team takes all day.

- **What do I owe.** Every invoice with what is still owing and when it fell due,
  and what any arrangement has left to run, with the next instalment date at the
  top, because that is the question somebody paying by instalments actually has.
- **Can I have a copy.** The invoice line by line, and their statement of account
  as HTML or **PDF**, rendered by the ledger that owns it so the figures cannot
  differ from the one an officer prints.
- **I think this invoice is wrong.** They ask here, the council stops chasing
  that invoice, and the screen tells them their other invoices are unaffected,
  which is the sentence that stops the second telephone call. On by default.
- **I cannot pay it all at once.** They propose instalments and the council
  decides. **Off by default**, because an arrangement is a decision not to
  collect now and some councils want that taken by a person on the telephone.
  Where it is off, the screen says to contact the council rather than offering a
  button that fails.

They can also **pay the account by card, in part or in full**. That is the only
place in this app where a part payment is accepted, and the reason is that a
sundry account is a running balance rather than a fee you have either paid or
not: somebody paying what they can afford today is somebody paying, and refusing
it because it is not the lot is how a council turns a part payment into no
payment. The receipt goes through the ledger, so it posts its journal, allocates
oldest-first, and advances any live arrangement. An invoice **under query is not
offered for payment**, and is listed and marked rather than hidden.

What they do not see: the council's internal file note, the **reason** a hold was
put on (the fact of it is theirs; the council's reasoning about a person is the
council's), the recovery step they are at, the officer's name on anything, and
any other debtor's anything.

## Who can do what

Three permissions beyond the finance ladder, none granted by the install.

- **finance.dunning**: run the ladder, and refer a debt for recovery. One press
  writes to every overdue debtor in the area; it is the act that generates the
  week's complaints and at every council it is done by somebody who was told to
  do it. A revenue officer on the ordinary edit permission still works the
  counter all day: the register, recording an arrangement somebody asked for,
  raising and answering a query, putting a debtor on hold.
- **finance.arrangement**: decide an arrangement: agree one, decline one, or
  treat one as broken.
- **finance.config**: the ladder and the collections settings, which decide what
  happens to every debtor in the area.

## Nothing in collections moves money

An arrangement does not re-date a debt. A query does not reverse one. A stage does
not write a journal. The suite proves it by counting the AR journals and the total
outstanding either side of a recovery run and an approved arrangement. The two
places money moves are a receipt and a credit note, and both of them are where
they were.

## Three defects fixed on the way through

A step given a short "allows" value with nothing else sent with it reached
Postgres as the literal **NaN**, because in a `CASE WHEN flag THEN value` pair
both arguments are evaluated, and the whole save answered with the wrong error
entirely. A saved settings screen **reported the old values**, because the read
back after the write went to the pool rather than to the transaction's own
connection, so it read the state as it stood before the save. And the notice
renderer passed two parameters to a statement that used one, which Postgres
cannot prepare at all; that is the third time this product has been bitten by an
unused bind parameter and the comment at the site now says so.

## What to look at first

1. Open **Accounts Receivable → Chase Register**. The banner at the top says
   sending is off and why.
2. Look at the **Hall Hirer**: a hundred and twenty days overdue, at the end of
   the ladder, and passed over because they are paying a hundred a fortnight and
   keeping to it. That is the case this module exists for.
3. Look at the **Sports Club**: one invoice queried and one not, sitting on the
   first step rather than the final notice.
4. Look at the **Library Borrower**: a dollar twenty, below the floor, reported
   rather than chased.
5. Open **Recovery Ladder** and write the wording for one step. Then open
   **Collections Settings** and try to switch sending on with the others still
   blank.
6. Press **Run the ladder** and read the preview, including the list of who will
   be passed over.
7. Then start the resident app and open **My invoices**.
