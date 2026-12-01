# The notice, and the day it happened

Build `setup-2026-10-26f`

This is the first of the eight you asked for: **infringements and PINs**. It is
built, it is on screen for staff and for residents, and it is covered by a suite
of its own.

The module is not a table of fines. What took the work is that a penalty notice
is a legal instrument with dates that run from its service, a statutory right of
review, an amount set by somebody who is not the council, and an enforcement path
this product does not walk. Each of those is a refusal somewhere in the code,
with the reason in the sentence the officer is shown.

## The four facts the module is built around

**The amount is the one that applied on the day of the offence.** Not today's. A
notice written in July for a June offence carries June's penalty, because that is
the law and because the alternative is a notice that cannot be enforced. The
officer never types an amount: they choose the offence and the date and the screen
asks the server what a notice would be, for the financial year the offence falls
in, and shows the figure and the year it came from before they commit.

**Service starts the clock.** Issuing and serving are two separate acts, because
for half of these notices they are two days: a dumping notice is written on
Friday, the owner is identified from the property register on Monday, and it goes
in the post on Tuesday. The time to pay runs from the posting. One combined
button is how a council gives somebody four days fewer than the Act gives them.

**A review stops the clock.** While a review is undecided nothing is referred for
enforcement and no reminder goes out. That is enforced where those two things are
decided, not by a screen remembering not to press a button. A council that
reminds somebody to pay a notice they have asked it to review has told them their
request went nowhere.

**Issuing and deciding are different authorities.** The officer at the kerb writes
notices and serves them. They do not withdraw their own notice, they do not
decide the review of it, they do not accept a driver nomination and they do not
refer one for enforcement. That separation is every council's own policy and the
first thing an auditor tests, so it is in the route decorators rather than in a
screen that remembers to hide a button, and the suite proves it against a real
role rather than reading it off a screen.

## What a council can do with it

- **An offence catalogue** of twenty offences across the six things a council
  enforces: parking, companion animals, waste and littering, the environment,
  food and health, and its own local approvals. Each one names the Act and the
  provision, because a penalty notice that does not say what it is issued under is
  not a valid notice. A council adds its own local-law offences on the screen.
- **No amounts ship with it**, and that is the most important decision in the
  module. A penalty is set by regulation and changes in the week before 1 July, so
  a figure built into a product is stale the day it ships. The amounts are entered
  against each offence's fee, per financial year, in Fees and Charges, where the
  same finance team already keeps every other "what applies this year". Offences
  with a higher penalty for a corporation carry a second fee, which is the case a
  council gets wrong most often. The module refuses by name to issue a notice
  under an offence with no amount for the year of the offence, and the dashboard
  counts how many are ready.
- **Writing one at the kerb**, against a plate with nobody named yet. That is a
  real notice: the owner is identified afterwards, or nominated by the person who
  receives it. A notice left on a vehicle can be issued with nobody named, which is
  service under the Act; any other way of serving it has to be on a person or a
  company, and the module refuses to issue one otherwise.
- **The statutory review** under Fines Act s.24, on the grounds the Act names
  rather than as free text, so a council can count its own decisions by them. The
  decision is confirm, withdraw, caution or extend the time to pay, and the
  reasons are required because they are sent to the person who asked. An extension
  restarts the clock from the decision, not from the original service: the person
  has been waiting on the answer.
- **Driver nomination.** A company served with a vehicle notice nominates the
  driver, and accepting it withdraws the notice and issues a fresh one to the
  person named, carrying the same offence and the same date, so it carries the
  penalty that applied on the day.
- **Withdrawal with a reason**, which is required. A paid notice cannot simply be
  withdrawn: the refusal names the refund as the thing to do first, because
  withdrawing it now would leave the council holding money for a notice it says it
  never issued. The charge is cancelled with the notice, so the council is not
  still chasing a debt for something it withdrew.
- **A caution instead of a notice**, where the council's own policy allows one,
  which is a setting rather than each officer's judgement.
- **A reminder before the due date**, marked once, so the same person is not
  reminded again every time the screen is opened.
- **The withdrawal rate on the dashboard.** It is the figure a council is asked
  about at estimates and in an access request, and the one nobody volunteers. A
  council that can see it is a council that can explain it.

## The money

A penalty is raised as a fee charge, through the one payments path every other
charge in the council goes through. That is what gives it receipting, part
payment, a receipt number and the resident's own payment screen without a second
ledger for finance to reconcile.

**The notice follows its money, and it has to be the database that says so.** A
payment taken at the counter, by direct debit or in a BPAY file never comes
through this module, because PaymentsService taking money for a penalty is the same act
as taking it for a dog registration. So "the notice is paid" is set by a trigger
on the charge rather than by the module, and the suite proves it by paying one at
the counter. Without that, a notice paid over the counter read `served` for ever,
which is the state the reminder sweep and the enforcement worklist are both
computed from: the council would have chased, reminded and referred a notice it
had already banked. The same date is what the seven-year retention runs from.

## What the resident sees

A screen of their own, because it is the one thing in the app a person opens while
they are annoyed. It says the four facts they came for (what the offence was,
when and where, what is owed, and by when) and then lets them pay it.

- **No card surcharge.** Every other card payment in the app can carry the
  council's card fee. This one cannot: the penalty is fixed by regulation, so a
  council collecting the penalty plus a percentage has collected more than the
  penalty, which it has no power to do. The ledger row is asserted to carry none.
- **Paid in full.** The counter can take part of a fine, because somebody is
  standing there who can explain what is left. The app pays the whole thing.
- **They are never told which officer wrote it.** A penalty notice names the
  council, not the individual, and councils take the officer's name off what a
  resident is shown because of what has happened to rangers who were named. The
  resident projection does not carry the field at all.
- **A draft is never shown.** A notice nobody has issued has not been issued to
  anybody.
- **No review form, deliberately.** Asking for a review is a submission with a
  statutory decision attached, and a product that quietly accepted one into a
  table nobody watches would have taken away the person's right without anybody
  deciding anything. What the screen shows instead is the council's own wording
  for how to ask, which they edit in Infringement Settings.
- Everything is scoped on the server to the signed-in resident's own customer
  record, and naming somebody else's notice answers 404 rather than confirming
  that a notice with that id exists. Both are proved in the suite.

## Enforcement: a seam, and it says so

**LGERP transmits nothing to Revenue NSW.** There is no EPARS connection, no
agency credential and no file in anybody's format. What the module does is show
which notices have gone past the council's own referral window, let a person
decide on them one at a time, and record the agency, the reference it came back
with and who made the referral. Nothing runs at night and nothing is sent.

It says that in those words in four places: on the enforcement screen, in the
notice's own history line, in the settings beside the agency name, and in the
service for the next person who reads the code. That is the lesson of the Single
Touch Payroll entry in MODULE-COVERAGE.md: a status reading `referred` with
nothing transmitted is a false record of compliance unless the product says
plainly which of the two happened.

**Demerit points are not this product's either.** The catalogue records how many
an offence carries, because an officer is asked, and LGERP applies none of them.
They follow the licence and they are Transport for NSW's. Both screens say so.

## Four things found while building it

**The charge was raised for the wrong year, and the notice said so.** This is the
one worth reading, because it is the defect the whole module exists to prevent
arriving by the back door. The quote read one column off the fee schedule while
issuing raised the charge through the fees service, which reads another, and
issuing passed the CURRENT financial year to it rather than the offence's. So a
notice written in July for a June offence carried June's penalty on its face and
asked the person for July's: an unenforceable notice and an overcharged resident,
from one line. Both figures now come off a single quote computed from the date of
the offence, and the suite proves it against a backdated notice, which is the only
case where the two years differ. What found it was walking the five screens in a
browser and reading the drawer: it showed "$120.00 Penalty" directly above
"$320.00 Outstanding". Neither the typechecker nor the suite as it then stood
would ever have said a word, because the suite checked the quote and the amount
field and never the charge.


**A settings save answered with the values as they were a moment before it.** The
save ended by re-reading the row on a new connection, outside its own
transaction, so setting "this council does not issue cautions" handed the screen
back `allowCaution: true` and it drew the tick again. The setting had in fact
saved, which is the worst version of this, because the next person to look would
have found it right. It reads the row back on the connection that wrote it now.

**Saving any setting turned the council's reminders off.** The reminder window is
the one setting where "not given" and "set to nothing" are different answers,
because null is how a council says it sends none, so the update wrote the column
outright. A screen saving some other field without sending that one silently
stopped every reminder for every notice on issue. Whether the key was sent is now
a parameter of its own, and there is an assertion for it.

**A separation-of-duty test passed for the wrong reason.** The officer in it was
created with no role at all, because the user endpoint takes a role id and the
test passed a role code, so every refusal below it was a 403 for want of any
permission rather than for want of the right one. What caught it was the one
positive assertion in the section, that the officer *can* write a notice, which
is the job, and there is now a comment saying why that assertion is there. A
separation test that only checks the refusals cannot tell "not allowed to" from
"not allowed anything".

## Where it is in the product

**Staff:** a new left-menu section, **Infringements**, between Parking Permits and
Building & Planning, with five screens: Dashboard, Penalty Notices, Overdue &
Enforcement, Offences & Penalties, and Settings. Its own module switch, so a
council that contracts its enforcement out can switch it off and keep the
register, and a council with no rangers runs neither.

**Permissions:** read, write, and decide. Nothing in the install grants the second
or the third to any role, on purpose: authority to issue a penalty notice is
delegated by name under the council's instrument of delegation, and authority to
withdraw one is delegated to somebody else again. A migration that handed either
to a role because the role sounded about right would be a product deciding a
council's delegations for it. An administrator gives them out in Users & Roles, to
the people the instrument names. The read goes to every role that can already see
the parking scheme or the permit register.

**Resident:** a **Penalty Notices** tile on the home screen and a row in the menu,
with two screens: the list, and the notice itself, which carries the card form.

**Records:** a penalty notice is an attachable register of its own, so the
officer's photographs, the statutory declaration nominating a driver and whatever
a person posted in with a review are filed against the notice with the retention a
records manager has decided, instead of being documents nothing in the council has
sentenced. The classification map ships with a placeholder row carrying the
authority and its reading, and no disposal class, which is the rule for every
register in this product: a sentence that arrives in a seed is a sentence nobody
made. The reading names FA450-17.02 "Inspections and investigations", which lists
"infringements and penalty notices" in terms, at a minimum of seven years after
action completed, and it names its neighbour FA450-17.01 "Key records", which is
required as State archives with no retention at all, because a council that maps
all of its enforcement as 17.02 has quietly decided that none of it is ever
significant. The note
names the trap, which is that "action completed" is not the day the notice was
issued. A referred notice is being pursued by Revenue NSW and a notice elected to
a court is before a court, and in both cases the matter is live somewhere that is
not this product.

**Privacy:** the notice is kept with the name on it and the resident is told so in
the decision, because it is a legal instrument served on a named person, its
service starts a statutory period, and once referred it is enforced by an agency
that did not take the erasure request and cannot be told to stop from here.
Erasing the name would destroy the council's own answer to "who was served, with
what, on which day" while the fine went on arriving. Seven years after the matter
actually finished the person is cleared off it and the council keeps its record of
the offence, which is also its record of how many notices it withdrew, naming
nobody. The notice, its history, its reviews and its nominations are exempt from
the identifier sweep for the same reason the planning register is, so the
certificate says "this record keeps your name, under this Act" instead of leaving
the notice under "occurrences remaining", where it reads as an erasure that did
not finish.

**Setting it up:** the module is declared as screen-set-up with the reason
written out, which the onboarding ratchet requires. The catalogue ships, the
amounts are entered in Fees and Charges, and the notices themselves are
deliberately not loadable, because importing one asserts that it was served on a named
person on a named day, which starts a statutory clock this council would then be
enforcing on somebody else's evidence. What a council does at cutover is let the
old system run its open notices down and write every new one here.

## What is next

Seven to go, in the order you listed them: companion animals beyond the
dangerous-dog register; orders and notices; food and health inspections; pool
barriers and fire safety statements; sundry-debtor dunning; the contributions
works schedule; and tenders. Each one its own delivery.
