# The year it slipped from

Build `setup-2026-10-26l`

This is the seventh of the eight you asked for: **the contributions works
schedule**, and the annual Contributions Statement that sits on top of it. Staff
screens, a developer's own surface in the app, and a suite of its own.

Two other things ride in this delivery because they were finished in the same
stretch: the **resident app is now on Expo SDK 58**, which clears both store
floors for 2026 with room to spare, and you can now **show or hide the bin days
on the app's home screen**. Both are at the end, along with a path leak in the
shipped resident bundle that the packaging check caught on the way out.

## What was already here, and what was missing

Contributions already worked. LGERP held the plans and their rates, levied a
contribution against a consent, **indexed** an unpaid one from the consent date
to the day it was paid, took the payment, waived it, recorded expenditure and
interest, and produced an annual statement with an opening balance,
contributions received, interest, expenditure and a closing balance for each
plan. None of that is replaced.

What was missing was the schedule. `contribution_work` held a description, an
estimated cost, a contribution-funded amount, and the expected year **as free
text**. So the one question a council is actually asked about contributions had
no answer in the product:

> You are holding four point two million dollars of other people's money. What
> are you going to build with it, and when?

A list of works with no programme year, no revision history and nothing
comparing it against the money held cannot answer that. Nor can it answer the
follow-up, which is the one that ends up in the local paper: **that park was in
the 2019 schedule and it is still in the 2026 schedule.**

## The programme year, and why it is checked

**Where to find it.** Contributions, then Works Schedule.

Each work now carries the financial year the adopted plan programmes it for, in
one shape: `2027/28`. It is checked, and a year typed any other way is refused
by name, with the reason. That sounds pedantic until you see what free text
does to a schedule: one council's held "next year", "27/28" and "FY28" in the
same table, and it could not be sorted, could not be totalled by year, and could
not be compared with the schedule the council adopted three years earlier.

A work **may** be saved with no year at all, and the save says so in those
words: it is in no year of the schedule and will not be counted in a year total.
A works schedule is a programme, and a work with no year is a work nobody has
committed to a time for. The worklist carries those.

## A work that slips keeps the year it slipped from

This is the single most asked-about fact in contributions, and a product that
let the year be overwritten lost it.

Re-programming a work is now **its own act**. The original year stays where it
was, the council's current intention sits beside it, and the move needs:

- **a reason**, refused if it is blank, because "deferred, no reason recorded" is
  the answer that ends up in the paper;
- **a name**, recorded automatically from the account doing it, because
  "deferred, by somebody" is not an answer either;
- and it writes **an event**, not just a changed column, so a work moved twice
  has a trail rather than a latest intention.

The demonstration data carries one: trunk drainage and a detention basin,
programmed for 2023/24, now 2027/28, because the basin cannot be built before
the trunk main it discharges to and that main is in the water utility's own
programme. That is a good reason, and it is the council's reason, and it is on
the row where anybody can read it.

## The apportionment and the nexus

Both are new, both are the council's, and both ship **empty on every work that
already existed**, because inventing either would be inventing the basis of
somebody's adopted plan.

A work in a plan is usually not wholly attributable to the development the plan
covers. A road upgrade serves the new estate and the existing town, and the plan
says what share the contributions carry. So each work can hold that percentage,
and the council's own sentence about why the work relates to the development.

The percentage is held between 0 and 100 and refused outside it. Nothing else
about either is asserted: there is **no prescribed apportionment method**, and
this product prints no provision anywhere.

## Where a plan stands

**Where to find it.** On the plan itself, and across every plan on the Works
Schedule screen.

The figure a council is asked for and could not produce, in one place: what was
received, what interest it earned, what has been spent, what is **held**, what
is still **owed on consents**, and what the schedule still **commits** the
council to build.

It is one database function rather than four queries in four files, so the plan
screen, the annual statement, the worklist and the developer's own screen cannot
answer differently.

Two things about the arithmetic are decisions rather than mechanics, and both
are worth stating.

**The shortfall is measured against money held PLUS money still owed.** A plan
with two million in the bank and three million levied on consents that have not
yet been paid is not short: it is waiting. A product that ignored the
outstanding levies would have told a council its plan could not be delivered
when it was merely unpaid. The sentence an officer reads carries all three
figures, says what it is short by, and says that the answer is a decision of the
council: re-programme the works, fund the difference from somewhere else, or
amend the plan. It does **not** call the plan an error, because a schedule
larger than the plan can fund is a real and common position rather than a bug.

**Works in kind are not added to the cash.** No money was received and none was
spent, which is the whole point of them, and a plan holding money that is not
there is worse than a plan holding none.

The warning can be switched off, and when it is, the **figures stay** and only
the sentence goes. The arithmetic is not the opinion.

## Money held with nothing programmed against it

The oldest and most uncomfortable question in contributions, and the product had
nothing to say about it at all.

A plan that holds money and has **no works programmed** is now reported, in
those words: there is nothing for the money to be spent on. So is a plan holding
money received longer ago than this council asks about. The number of years is
**your figure**, not ours: there is no statutory period, and what there is, is a
question a council cannot answer well after five or six years. Five ships;
change it.

The note names the only three answers, because "report it" is not one of them:
programme the work, amend the plan, or refund.

The demonstration data carries that case too, deliberately, because it is the
one a council is asked about and could not explain: an open space plan inherited
at amalgamation, a hundred and eighty-six thousand dollars still held against
it, and not one work ever programmed.

## A contribution may only be spent on what it was collected for

This is the only rule in the whole module that is about the law rather than
about a council's own policy, and it was not enforced.

The expenditure row carries both a plan and a work, and **nothing tied the two
together**. So money collected for drainage in one catchment could be recorded
as spent on a work belonging to the open space plan, and nobody would have
noticed: both figures looked right on their own screens, the plan drew down, and
the work showed a spend against it.

It is now refused, with a sentence that names both plans and both ways out
rather than just saying no.

And a row **already** in that state is reported rather than prevented, which is
the distinction a council migrating its plans in from another system needs. The
backstop is written as a view the worklist reads, not as a trigger, for exactly
that reason: a trigger would simply have stopped the load.

## The work a developer built instead of paying

**Where to find it.** Contributions, then Works in Kind.

A developer who builds the roundabout rather than paying for it is doing what
the plan wanted. The only way to record that before this build was to **waive**
the levy with a free-text reason, which loses the fact that the work was
delivered and makes the council's own figures say it gave the money away.

It is now its own record, and it moves in four steps on purpose.

- **Offered.** Anybody who takes the call records it, and the answer says the
  council has agreed nothing. Accepting works instead of money is a judgement
  about whether the work the developer proposes is the work the plan wanted,
  built to the standard the plan assumed, and worth what they say it is. All
  three are the council's.
- **Agreed**, at the council's own figure, which is almost never the
  developer's. **It cannot be agreed without naming a work in the schedule**: a
  work in kind that delivers nothing on the schedule is a gift, and crediting a
  levy against one reduces the council's income for nothing. The levy is **not**
  credited at this point, because a work agreed and never built would otherwise
  have reduced the council's income for nothing.
- **Declined**, with a reason, which is refused if blank. The developer will act
  on the reason and the council will be asked about it.
- **Accepted**, on delivery, at the value the council **certified**, which can
  differ again from the agreed figure where the work came in under or was built
  to a different standard.

Accepting it does three things at once. The work in the schedule is marked
complete, so the council is not asked to fund it twice. The contribution is
**credited** by the certified value, described on the levy as satisfied in works
and carrying the works-in-kind number. And the levy's **waiver field is left
alone**, because a waiver says the council chose not to collect and this says it
collected in a different form. Where the work was worth less than the
contribution, the balance stays payable.

The annual statement reports works in kind **separately** and does not fold them
into contributions received, for the same reason the cash position does not:
reporting income the council never banked would be a worse answer than reporting
none.

## The developer's own screen

In the app, on their own development application: a new **Developer
contributions** section.

It answers the two questions the contributions officer takes all day.

- **Why is the figure bigger than the one on my consent.** Because an unpaid
  contribution is indexed from the date of the consent to the date it is paid.
  The base, the factor and the amount payable today are all shown, and the
  sentence says it is not a new charge: it is the same contribution in today's
  money. This product has always done the indexation and never explained it.
- **What is my money for.** The works schedule of the plan it was levied under,
  with the year and the contribution-funded share of each work. The plan was
  exhibited publicly before the council adopted it; a council that showed only
  the amount would be asking for money and declining to say what for.

A council that does not publish its schedule in the app can switch that half
off, and then the **figure stays** and the screen says to contact the council
for a copy of the plan rather than showing an empty list. The council's own
words to a developer are a setting too, and blank.

What a developer does **not** see is the plan's **position**: not the shortfall,
not the money held, not the committed programme, and not the officer who
re-programmed a work or the council's reason for re-programming it. Whether the
council can deliver the plan it adopted is the council's to answer for. It is a
judgement about the council's own programme, it moves every time a work is
re-programmed, and handed to a developer through an app it becomes the first
paragraph of an objection to the contribution rather than an answer to a
question they asked.

## Who can do what

Two permissions beyond the planning ladder, neither granted by the install.

- **planning.wik**: agree, decline or accept a work in kind. **Offering is not
  on it**, because recording that a developer rang up is ordinary counter work,
  while agreeing to take a roundabout instead of a million dollars is a
  delegation a council makes by name.
- **planning.config**: the contributions settings, which decide what every plan
  screen in the area says.

## Two defects fixed on the way through, both found by the suite

**Every plan said the council had taken no works in kind.** The position
function answers in the database's own column spelling and nothing between it
and the screen renames the columns, so the service read a name that was never
there and the `?? 0` beside it turned a missing figure into a confident nought.
A council that had accepted a million-dollar roundabout instead of a million
dollars was told, on the plan screen, on the worklist and in the annual
statement, that it had taken nothing in kind. That is the exact figure this
module was built to stop losing. It was found because the suite asserted the
figure rather than the shape of the answer.

**And re-programming a work was refused outright.** The save was answered with
"That link does not point at anything we can open", which is both wrong and
impossible to act on, on every attempt, because in a `CASE WHEN flag THEN value`
pair both arguments are evaluated and both are sent: a save that never mentioned
the work's priority sent Postgres the literal NaN for a whole number. That is
the second time this product has been bitten by that exact pair, and the comment
at the site now says so and points at the first.

## The resident app on Expo SDK 58

The app is now built on **Expo SDK 58** (React Native 0.88, React 19.3), which
is the current release and is ahead of what either store demands.

- **Google Play** requires new apps and updates to target **Android API 36**
  from 31 August 2026. SDK 58 targets 36.
- **Apple** requires builds submitted to App Store Connect to be made with
  **Xcode 26** and the **iOS 26 SDK** from 28 April 2026. SDK 58 builds against
  it.
- **It costs you no phones.** The iOS deployment target stays at **16.4**, which
  is where SDK 56 put it. Going from 56 to 58 does not drop a single device, and
  the web PWA has no floor at all.
- The Hermes memory regression that SDK 56 carried is gone. It was fixed in
  SDK 57, so nothing is outstanding on that any more.

The checks that guard all of this are in the native-app suite rather than in a
note, so they run on every release. Two of them are new and both exist because a
typed figure goes stale:

- **The React Native pairing is asked of the Expo SDK itself** rather than
  written down here. The SDK ships the list its own installer resolves against,
  so the check compares what package.json pins with what the installed SDK is
  built against. A pair that has drifted fails here instead of failing in a
  cloud build twenty minutes later, naming a Gradle file.
- **The iOS floor is on the record and compared with the SDK's own podspec.**
  The day an upgrade raises it, this check fails on purpose. Nothing is broken
  when it does: it is the one moment somebody has to notice that a generation of
  iPhones can no longer install the council's app, write the new number down,
  and say so in a delivery note like this one. It is the only part of an SDK
  upgrade a resident can see, and it was the only part nothing was watching.

## A path from my machine was shipping inside the resident app

Found by the packaging check, on the way out of the door, which is where it was
meant to be found.

The per-council icons are generated into a build folder, and the app config was
handed their **absolute** paths. The config is compiled into the resident app's
JavaScript, so the bundle a council serves to the public carried lines like

```
"icon":"/root/.../apps/mobile/native-build/DEMO/assets/icon.png"
```

which is my build machine's directory layout, in a public file, pointing at
something that cannot exist on the council's PC.

It also refused the build, and that part is worth describing because the check
was wrong in a way worth fixing rather than working around. The packaging step
derives the resident app's required files **from the bundle itself** rather than
from a typed list, because the icon fonts were once missing for an entire
release and nothing noticed. It looked for anything shaped like
`assets/something.png`, and the tail of that absolute path is exactly that
shape. So it demanded three files that the export never writes and the app never
asks for, and stopped the release over them. A check that invents a missing file
costs a delivery just as surely as one that misses a real one.

Both halves are fixed. The config is handed paths relative to the project, so
nothing absolute can reach a bundle. The packaging check now anchors on the
opening quote of the string, so a longer path that merely contains `assets/` is
no longer read as one. And there is a third check now, on the export rather than
on the config, because the export is the thing that ships: **the resident bundle
must name no absolute path from the machine that built it.**

## Showing or hiding the bin days

**Where to find it.** Settings, then Modules, under a new heading: **On the home
screen, but not a module**.

The bin collection day is not a module: it is a line on the home screen drawn
from the property register. So it had no switch, and a council without kerbside
collection, or one whose rounds are run by somebody else, had no way to take it
off. It now has a checkbox of its own, in the same place as every other module
switch, and it is on by default.

## What to look at first

1. Open **Contributions**, then **Works Schedule**. The banner says how many
   works have slipped, how many have no year, and how many plans cannot fund
   their schedules.
2. Look at **CP2019**. Its schedule commits six point seven eight million and
   the plan can fund two point three. Read the sentence underneath it.
3. Open the drainage work, **DR-01**. It was programmed for 2023/24 and it is
   now 2027/28, and the reason is on the screen with the year it slipped from
   beside it.
4. Try to move it again without typing a reason.
5. Open **CP2008**. A hundred and eighty-six thousand dollars held, nothing
   programmed, and the money received eleven years ago.
6. Open **Works in Kind**. The roundabout the developer built: offered at one
   point two five million, agreed at one point one, certified at one point zero
   eight five, and credited against the levy as satisfied in works rather than
   waived.
7. Try to record an expenditure on **CP2008** against a work in **CP2019**.
8. Then open the resident app on a development application with a contribution
   on it, and read the **Developer contributions** section.
