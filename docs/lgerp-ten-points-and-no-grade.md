# Ten points and no grade

Build `setup-2026-10-26i`

This is the fourth of the eight you asked for: **food and health inspections**,
with the rating scheme that puts a certificate in a shop window. It is on screen
for staff and for the business, it has a loader so a council does not key four
hundred food shops by hand, and it has a suite of its own.

It is the register nobody had. A council's environmental health team inspects
every food shop, every hairdresser and beauty salon, every skin penetration
premises, every public pool and spa, every cooling tower, every mortuary, every
caravan park and every boarding house in its area, on a cycle, for as long as
each one trades. Until now the only thing in LGERP that knew about any of them
was the **permit**: a food business registration, issued, renewed, expired. That
is the right place for the registration and the wrong shape for the inspection,
and the difference between them is the first thing in this delivery.

## The one thing in this delivery I want to put first

**Ten points and a critical failure is no grade. Eleven points and nothing
critical is three stars.**

That inversion is the whole module. A rating is not the sum of what an officer
found: it is the sum, and then a floor. One failure the council treats as
critical sends the premises to **no grade** whatever the total comes to, and a
premises on no grade gets **no certificate at all** rather than one saying it did
badly.

A product that only added points up would have put three stars and a certificate
in the window of a shop with cooked chicken sitting at 24 degrees in a display
cabinet, because ten points is a better total than eleven. So the demonstration
data ships with exactly that pair in it: a takeaway on eleven points with three
stars and a certificate, and a chicken shop on ten points with no grade and no
certificate. You can put the two screens side by side and see what the rule does.

Two further things follow from it, and both are in the module rather than in
anybody's head.

**A rating is never typed.** There is no field anywhere on the staff screen, and
no route anywhere in the API, that takes a star rating. An officer records what
they found, each finding under one of the eight assessment headings with its own
points, and the score and the band fall out of the thresholds your council has
set. A screen with a rating dropdown on it is a screen where the certificate in
the window and the inspection report behind it can say different things, and
where a review of a score has nothing to review.

**The floor applies without anybody ticking a box.** A single finding at or above
your council's critical figure is treated as critical whether or not the officer
marked it, because a figure that only works when it is also ticked is a figure
that stops working on a busy afternoon. The item itself is left exactly as the
officer recorded it, so the record still shows what they said and the rule shows
what it did.

## The six facts the module is built around

**The premises is not the permit.** A registration is annual. A premises is
inspected for twenty years through four proprietors and three trading names. So
everything hangs off the premises, the premises keeps the link to its
registration so the two are one file to open, and every inspection keeps its own
**snapshot** of the trading name and the proprietor, so a report about 2019 names
the business that was there in 2019. Changing the name today does not rewrite the
past, and the screen says so where you change it.

**An inspection starts clean.** Recording a visit creates it with no findings and
therefore a perfect score, and the officer adds what they found. A compliant
inspection has no rows on it at all rather than forty ticks. That is deliberate:
a premises where nothing was wrong is the commonest outcome of the day and should
take one action, and a form that made somebody tick forty compliant boxes is a
form filled in afterwards from memory in the car.

**A rating lasts until the next one.** There is no expiry date to compute and
none is printed, because the certificate is displayed until the next inspection
that produces a rating. So recording one **supersedes** the live rating rather
than expiring it, and a partial unique index in the database refuses two live
ratings rather than the service having to remember. The earlier inspection and
the certificate it produced stay on the record: a council has to be able to say
what was in that window last month.

**A complaint visit does not re-rate the premises.** A routine inspection, a
first inspection of a new business and a paid rating review inspection produce a
rating. A complaint visit and a follow-up do not, and they do not reset the
cycle either. A council that re-rated a premises every time somebody rang up
about it would be rating the complaint rather than the premises.

**Putting a finding right does not move the score.** It is recorded, with the
date, and the rating stays exactly where it was. The score says what was found on
the day; a business that fixes something afterwards has not changed what was
found, and the way to a better rating is the next inspection. A product that
moved the score as items were ticked off would let a business talk its way to
five stars over the telephone.

**The improvement notice and the prohibition order are orders.** They are given
in Orders and Notices, against a provision your council has confirmed against
the Act, with the notice of intention and the period for compliance that process
carries. This module records **which** order followed an inspection and builds no
second path to one. A council with two places to give a notice from would have
two registers and one of them would be the one nobody checked.

## The review of a score, and the separation in it

A business that has been scored can ask the council to look at the score again.
That is free, it is asked for in writing inside a window measured in days, it is
asked on a small fixed number of grounds, and the council answers with reasons.
The rating may be left alone, raised, or **lowered**, and the module says so at
every point where the business is about to ask for one, because a business that
was not told will say it was not told.

**The officer who awarded the score cannot decide the review of it.** There is a
separate permission for deciding one, and the permission on its own is not
enough: at a small council the right permission is held by the one person who did
the inspection. So the module refuses the inspecting officer **by name as well as
by user id**, and the refusal names them. A review decided by its own author is
not a review, and the business would be right to say so.

A decision that changes a score moves it on the inspection rather than by editing
the findings, because the findings are what was found and did not change. The
record has to show that the council overturned its own score and why, rather than
reading as though the inspection always said this. And a fall to no grade clears
the certificate off the inspection, because the one in the window is no longer
valid.

There is a second thing with a similar name and it is a different thing, so the
screen separates them in those words. A **review of the score** is free, on
paper, inside the window, decided by somebody else. A **rating review
inspection** is a fresh visit the business pays for, unannounced, limited per
financial year, and the module refuses to record one against an unpaid charge,
because the business asked for it.

## The program, and the hole a program can have

A premises becomes due a number of months after it was last seen. The months come
from its risk class, or from a frequency of its own that overrides the class, and
the rule is in one place in the database because four different things move that
date and a copy of the rule is the copy that drifts.

The rule has a distinction in it worth stating, because it is the difference
between two silent failures in opposite directions.

A class **with** no months means never due, and that is a decision rather than a
gap: it is what the on-request class ships for. A premises in it never comes up on
the worklist, and because it never comes up it is **never overdue either**, which
makes it the only kind of backlog a dashboard cannot show. So the worklist reports
those premises in a group of their own, the Modules screen counts them, and the
event written on the premises when you add it says so in one sentence.

A premises in **no class at all** falls back to your council's default months and
stays on the program. An unclassified premises is one nobody has got to yet, not
one the council decided to leave alone, and treating the two the same would drop
every newly keyed premises out of the program until somebody happened to classify
it.

Changing the months on a class reschedules every premises in it that has no
frequency of its own, and the save tells you how many. A council that lengthens a
cycle from six months to twelve has just made half its program not due, and it
should hear that from the save rather than from the worklist going quiet.

## What the business sees

A proprietor opens **My premises** in the resident app and gets their own
premises, when it is next due, every inspection, and **every finding with the
points it cost**.

That last part looks generous and is simply what they already have: the officer
leaves the inspection report on the premises. The whole scheme rests on a business
being able to see what cost them the points, and a screen showing "3 stars" and
nothing else would make a telephone call the only route to an answer inside a
window of days. So the findings are there, including which one was the critical
failure, because that is what no grade means.

What is not there is the officer's name, on the same reasoning as an order and a
penalty notice: the finding and the date are what the business needs, and the
name of the person who wrote it is how an argument about a score becomes an
argument about a person. The council's internal file note is not there either.

They can ask for the review in the app while the window is open, on the grounds
the council accepts, and what they write lands on the register as the submission
the council's reasons have to answer. The screen tells them the date the window
closes before they start, and once it has closed it says so with the date and
says what they can still do, rather than offering a box that gets refused when
they press send. And they can pay an inspection fee by card, with the surcharge
shown before the card form rather than on the receipt.

Two things are deliberately not in the resident app. There is **no toggle for the
consent to publish**: whether the council may put a rating on its website is an
agreement given to the council and recorded by an officer, and a switch in an app
would be an opt-out exercised in the week a premises scored badly. The screen
shows them what the council currently holds. And there is **no list of anybody
else's rating**. Every read is scoped on the server to the signed-in proprietor's
own account, and an endpoint that returned every premises in the area would be a
public register wearing a login.

## Prepared, not published. Prepared, not lodged.

Two things a council has to produce out of this register, and LGERP sends neither
of them anywhere.

The **ratings list** is prepared for you to publish through whatever runs your
council's website. Only a premises whose proprietor has agreed to publication is
in it, whatever it scored, and a premises with no grade or no certificate is not
in it at all. The response says in its own words that nothing has been published,
because this product has no public face: it does not host anything and it does
not expose anything online.

The **annual return** figures are counted off your own records so that whoever
fills the form in is not retyping them out of a spreadsheet. Nothing is
transmitted to the NSW Food Authority or to anybody else, and the response says
that too.

## The five seams, each with the reason it is one

**The band thresholds and the critical figure.** They ship with figures, because
a scheme with no thresholds cannot score anything at all, and the figures that
ship are the ones a published NSW council scheme uses. They are yours to change,
on their own permission, because moving the line between four stars and three
re-interprets every score given after it. The save refuses a crossover in a
sentence naming all three figures as they would stand, rather than letting the
database answer with a constraint name.

**The scheme's name and the wording.** The name of a scheme and the sentence a
council prints about publishing a rating are statements the council makes to a
business and to the public. The publishing sentence ships with the honest version
of what this product does and does not do, because a council reading a blank
would assume the product publishes. The rest is yours.

**The risk classes and their frequencies.** Four classes ship so a council has
somewhere to start, one of them deliberately with no frequency. The months are
**yours**: a frequency built into a product is one nobody chose. And the label
beside each class is free text on purpose, because a council working to a
priority classification writes P1 and a council working to a risk rating writes
high, and this product does not tell a council which framework it is in.

**The fees.** Three ship, all in the Environmental Health and Food module that
already existed, and all three ship **with no amount**. A re-inspection fee and a
rating review fee are your council's own adopted fees rather than figures set by
regulation, and an amount built into a product is one nobody adopted. The refusal
when one is unpriced is said in the words an officer who has just come back from
a kitchen needs, naming where the figure goes and who sets it, and the Modules
screen counts how many are ready. If your council does not charge for a
re-inspection at all, enter nil: that is how a council shows the decision was
deliberate rather than forgotten.

**The reporting obligation.** What a council reports about its inspection
program, to whom and how often, is your arrangement. The figures are counted; the
sentence about them ships blank.

## The rest of it, in short

**Where it sits:** its own module switch, `health`, beside Orders and Notices
rather than inside Permits and Approvals. It needs Customers, Property, Finance,
Permits and Orders, and switching it off loses the menu and the routes while what
is already on the register stays in the database.

**The permissions:** four. Reading the register and doing a full day's
inspecting follow the permit permissions, so an existing environmental health role
can work on the day the module is switched on. Deciding a review of a score and
keeping the bands are each granted to **nothing** in the install, because who may
overturn a score and who may move a threshold are decisions a council makes by
name under its own instrument of delegation, and a migration that guessed would
be making them for you.

**Loading it:** there is a loader, and it is the clearest case in the product of
a register that needed one. Your environmental health team holds between two
hundred and a thousand of these as a spreadsheet, it is your **own** register
rather than another agency's, and keying four hundred food shops into a screen is
the fortnight nobody has in the fortnight before go-live.

The **inspection history is not loaded**, for the reason the penalty notices and
the orders are not. An inspection asserts that a named officer walked into a
named kitchen on a named day and found a specific list of things, and the score
follows from that list, so an imported history of totals would produce
certificates this product cannot explain and no review could ever examine. Keep
the old system readable for the history and inspect forward.

But **the date of the last inspection is** loaded, and it is the single most
important column in the file. Load four hundred premises without it and every one
of them falls due on the day you go live: the worklist opens with four hundred
overdue rows, the dashboard is red, and the team concludes within a week that the
program is wrong rather than that the data was. With the dates, the program picks
up exactly where the old one left off. One date per row asserts nothing about
what anybody found; it only says when somebody last went. The load report counts
how many premises fell due at once and says that is what it means.

**Records classification:** the map ships with a placeholder row carrying the
authority and its reading, and no disposal class, which is the rule for every
register in this product. The class is FA450-17.02 "Inspections and
investigations", and the authority names this work more directly than it names
anything else in LGERP: its own scope line is inspections and investigations of
businesses, facilities, buildings, water cooling systems and food premises, and
its record list includes reports, food sampling and analysis, and quarterly water
cooling tower certificates. A minimum of seven years after action completed.

The hard part here is not the class, it is the **clock**, because an inspection
program is a cycle rather than a matter. The action is not completed when an
inspection ends: the next one is already scheduled, the premises is still
trading, and the previous inspection is what the officer reads before walking in.
Nor is it completed when a rating is superseded. The reading this product
supports, by keeping a closing date on the premises, is that the action is
completed when **the premises closes**. A council that instead ran seven years
from each inspection would be destroying the history of a cafe that has traded
for twenty years while it is still open, which is exactly the history the
register exists to hold.

Two classes come first for particular documents. FA450-17.01 "Key records" is
required as State archives and takes the final report on an outbreak or a
compliance problem across the area, or where the council is the lead agency, and
it also takes the legacy registers of licensed premises such as boarding houses,
caravan parks and skin penetration premises, which is most of the non-food half
of this register. And the improvement notice and the prohibition order are not
filed here at all: they are regulatory orders, classified on the order register
with their own clock, which runs from when that matter finished rather than from
when the premises closed. The inspection keeps the link; the order keeps the
document.

**Privacy:** the file belongs to the **premises** and not to whoever owns it this
year, and the erasure plan is built on that. A trading food business with nobody
named on it is a business the council cannot serve a notice on or charge a fee
to, so the premises keeps the proprietor's name while it trades and for seven
years after it closes, and the resident is told that in the decision with the Acts
named. After that the person is cleared off it and the premises, its inspections,
its findings and its scores stay standing: the next officer to walk into that
kitchen reads what the last one found, whoever owns it now. The trading name is
not cleared and is not personal information, because it is what makes a file of
twenty years of inspections readable at all.

Two things get particular treatment. The review a business asked for is kept,
including what it argued and the reasons the council answered with, because a
review that was refused is a decision the business is entitled to have survive;
it is de-identified on the same date as the premises. And **whoever was on shift**
when the report was handed over is usually not the person asking to be erased. A
chef or a casual named in a 2019 inspection of a shop that shut in 2020 has no
reason to be in a council database in 2027, so that name goes with the rest of
the file seven years after the premises closed, and the proprietor's own erasure
is the occasion to notice it. The officer's file notes on the premises and on
each inspection are swept, as they are in every module, because that is where a
third party's name survives an erasure. The findings themselves are not touched:
each one is a breach with points against it that a score rests on and that a
review of the score would have to read.

## A note on how the detail in this was checked

I could not reach the legislation sites or the Food Authority from this
environment. The scheme's shape, the bands, the thresholds, the window to ask for
a review, the days to answer in, the grounds, the limit on paid review
inspections and the eight assessment headings are taken from the material a NSW
council publishes about its own scheme, which is on the public record in terms.
What I could not point at is in your hands rather than asserted: the risk
categories and their frequencies, the fees, the reporting obligation, and the
Act and section numbers, which this module never prints on anything. Where a
citation does go on a document somebody relies on, it comes through Orders and
Notices, against a provision your council has confirmed.

## What is next

Four to go, in the order you listed them: pool barriers and annual fire safety
statements; sundry-debtor dunning; the contributions works schedule; and tenders.
Each one its own delivery.
