# Who looks after this

Build `referral-2026-10-21g`

You said the external authorities can be referenced but that the premise of
LGERP is specifically for councils, so it is different in that sense. That
correction changed what I built, and this note starts with the difference
because everything else follows from it.

## What I did not build, and why that is the point

Snap Send Solve's whole job is deciding which of several hundred organisations
should receive a report. To do that it needs a national directory, boundary
data, and the ability to hand a report from one organisation to another.

LGERP is one council's ERP. It has no business holding a national directory, it
cannot know where the boundary between two water authorities runs, and it has no
relationship with Sydney Water down which to pass anything. Building a smaller,
worse copy of a routing network inside a council's own system would have been
the wrong answer dressed up as feature parity.

What a council does have is **knowledge**. The customer service desk knows that a
water main in their area is Sydney Water and a streetlight on a State road is
Transport for NSW, because they deal with them every week. Today that knowledge
lives in officers' heads and on a laminated sheet behind the counter.

So I ruled four things out, deliberately:

- no boundary matching
- no shared directory across installs
- nothing posted to a third party
- no status that means a report was handed over

And built the thing a council actually lacks: a register it maintains itself,
pointed at its own request types, with referrals recorded rather than forwarded.

## The gap this closes

A resident whose water main is leaking opens the app and looks for "water main
leak". They find nothing, because the council does not own water mains, so the
type is not public and is kept out of the list entirely.

The honest reading of an empty search is "this council does not deal with this
and the app is no use to me", and they are half right. The council does not deal
with it. But there is a real answer, the council knows it, and the app was the
one place the knowledge was not. Being told to phone the council is the single
least useful response available, because the council is going to tell them to
phone Sydney Water, and they could have been told that before they joined a
queue.

## Two halves, and the division is the design

**The register** is a list of organisations that exist, with the numbers that
reach them. It ships populated with the fifteen a NSW council actually deals
with, because a council opening an empty screen has to type fourteen
organisations and their after-hours numbers out of a laminated sheet, and will
not. Seeding it is safe because a row in it is invisible to every resident.

**The mapping** is this council saying "a fallen power line here is Ausgrid".
That is a statement only somebody who knows the area can make, so **nothing is
mapped on a real install** and nothing reaches a resident until an officer maps
it. The register is a list of possibilities. The mapping is a decision.

That division is why the register can be shipped and the decisions cannot. A
council in Armidale telling residents to ring Sydney Water would be worse than
telling them nothing, because it would sound authoritative.

## The after-hours number has its own column

Not administrative tidiness. A resident standing in front of a burst main at two
in the morning needs the line that is answered now, and an app that prints a
business-hours switchboard then has failed at the only moment it was needed. It
is a separate column, the resident card shows it first and labels it "urgent,
any hour", and the import step warns about every authority that has none.

Both numbers are tappable, because nobody should be copying ten digits between
two apps in the dark.

## Several authorities per type, with the condition in words

A streetlight is the council's on a local road and Transport for NSW's on a State
road. A rules engine for that would need the road hierarchy, the resident's exact
position and a correct answer at every edge, and it would confidently send
somebody to the wrong organisation about a live hazard.

So each mapping carries a sentence the council writes itself, shown to the
resident **above** the phone number so they can tell which is theirs:

> if the light is on a State road or a motorway

The demo maps a fallen power line to all three NSW electricity distributors, one
per distribution area, which is the honest demonstration: a council is in exactly
one of them, this product cannot know which, and showing the resident the areas
written out is exactly what the customer service officer does on the phone today.
A real council switches the other two off.

## A referral is recorded, never forwarded

`referral_method` has four values and every one of them is a thing a **person
did**: the resident was given the details, an officer rang them, an officer
emailed them, an officer lodged it on their portal.

There is deliberately no value meaning forwarded, transmitted or sent, in the
service layer or in the database constraint. A button that implied a report had
been handed over while nothing left the building would be worse than no button at
all: the council would believe the job was dealt with, the authority would never
hear about it, and the burst main would still be running in the morning. The
dialog says so in a banner **above** the form rather than in small print under
the save button.

**Referring does not close the request.** Two reasons, and the second is the
stronger one. Whether a referred request is finished is the council's decision
and it differs by authority and by type: a pit lid referred to NBN Co is often
done, a burst main the council also has to barricade is not. And the council's
own workflow already owns closure, with its SLA clock, its finalisation reasons
and its resident notification. A second route to closed that skipped all of that
is how a request ends up finalised with no reason and no clock stopped.

## The resident is told, by default

A referral note defaults to **shared**, which is the opposite of an ordinary
comment and deliberately so. "Hunter Water job 4471, they are attending Thursday"
is the single most useful thing a council can say to somebody whose problem it
cannot fix, and a referral the resident is never told about is a request that
looks ignored. It lands as a visible note on their own request as well as a
notification, so what they were told survives being swiped away. An officer can
turn it off for the note that says "spoke to Dave, probably the neighbour's tap".

## A referral type cannot be a dead end

Four refusals, and each one exists because the configuration would otherwise look
correct and do nothing:

- A type with **no authority named** cannot be shown to residents. It would tell
  them the council does not handle this and not who does, which is the original
  complaint with extra steps.
- A **public** type cannot also be a referral. The resident would meet two
  entries for the same thing, one opening a form and one saying the council does
  not take it.
- A **switched-off** authority cannot be mapped. Filtering it out later would
  mean an officer mapping Sydney Water to a type outside greater Sydney, seeing
  it accepted, and nothing ever appearing in the app. The screen would agree with
  them, which is the worst kind of configuration bug.
- An authority something was **referred to** cannot be deleted. That row is the
  answer to "where did this go", and deleting it turns an answered question back
  into an open one. It is switched off instead, and the message says so.

And one report, which is the one a council needs and would otherwise discover
from a complaint. Switching Sydney Water off is what a council outside greater
Sydney **should** do. If a referral type was pointed only at it, that correct
action has just silently removed the answer a resident gets. The register screen
names every type that has been left with nobody to name, and the type drops out
of the resident list rather than opening to a blank card.

## One type at a time, because of what else is in that half of the catalogue

A type shown in the resident list without being lodgeable is a third state, not a
switch that reveals every non-public type. The non-public half of a council's
catalogue also holds its confidential intake categories: Asbestos Complaint,
Illegal Building Work, Illegal Business, Dog Attack. Publishing that list would
enumerate the council's confidential categories to anybody who can make an
account. A council opts a type in deliberately, one at a time, and the security
suite proves the rest stay unenumerable.

## What a resident is handed, and what they are not

The register has two columns that must never reach a resident:

- **Notes** are written by officers for officers.
- **Email** is the lodgement mailbox an officer refers through. Handing one
  officer an address is a different act from printing it in an app a hundred
  thousand residents hold: a mailbox a council uses for correspondence between
  authorities is monitored on that assumption. A council that does want an
  address in front of residents puts it in the reporting-page field as a mailto:
  link, which is a decision somebody made rather than one a shared query made for
  them.

Both are asserted as an **allow-list**, not as a list of things to avoid, in two
suites, against a row that really has both set. Every leak this product has had
came from a shared query growing a column, and only this shape of check fails
when that happens again.

## What the ratchets caught

Four, and all four are the mechanism working rather than paperwork.

**The 000 sentence went missing.** The first version of the instruction the AI
returns read the hazard flag only on the single-authority branch. A hazard type
with three authorities, which the fallen power line is with one per distributor,
therefore lost "call 000 first if anyone is in immediate danger" at the exact
moment the feature made the answer better. Two suites caught it. The urgent half
of a sentence must not be a property of whichever branch somebody wrote first, so
it is now appended to all four wordings and asserted on the three-authority case
specifically.

**A loop was right and its input was wrong.** The resident catalogue now returns
two kinds of row, and a regression loop that lodges every type the catalogue
offers correctly reported three refusals on the power line as a defect. The fix
was to the loop's input, not to its assertion, and it gained a new check in
passing: a referral row must be refused by the **server** even when a client
ignores the flag, because the resident app is a PWA and a stale service worker
can serve yesterday's bundle for days.

**The privacy census demanded a decision.** `property.external_authority` has
`email` and `phone` columns, which the personal-column rule matches, so nothing
could be erased anywhere until the table was classified. It is `third_party`, the
same disposition as the DA referral bodies it is shaped exactly like, with the
reasoning written down: these are organisations' published fault lines, there is
no `customer_id` on the table, and clearing a number would do active harm because
it is the number a resident in front of a burst main is given.

**The test-refresh script asked the same question a second way.** Refreshing a
test environment from a production backup scrambles every contact-shaped column
in the database, so a rehearsal cannot email or text a real person, and the gate
refuses to let a new one through undeclared. These three are left real and the
reason is written beside them: nothing is ever sent to any of them, from test or
from production, because the product has no integration with these organisations
and the numbers are displayed rather than dialled. And the after-hours number is
the one a council most needs to be real in a test system, since rehearsing what a
resident is shown at two in the morning against a scrambled number is rehearsing
nothing.

## It can be imported, and it can be switched off

Two new steps in Set Up Your Council, after the request-type catalogue they
depend on: **Other Authorities** and **Who Residents Are Sent To**. Most councils
will never open the first, because the register arrives populated; the three that
will are a council whose own list is already in a spreadsheet, a council outside
NSW for whom every seeded row is the wrong state, and a council that deals with a
neighbouring council, a county council or each supermarket chain's own trolley
line.

The authority step refuses a row with no phone, no after-hours number, no
website, no reporting page and no email, per row rather than per file, so one
unreachable organisation is reported on its line and the other nineteen load. The
mapping step refuses a public type and a switched-off authority with the same
wording the screen uses, and reports how many of the council's types now answer a
resident rather than how many rows went in.

The whole thing sits inside the Service Requests module, so the existing switch
turns it off with everything else.

## What was checked

A new suite, `db/referraltest.js`, **93 checks, green**, and the load-bearing ones
are the omissions: there is no referral method meaning forwarded, in the service
or in the database constraint; referring does not change the status, stop the
clock or set a finalised date; and the resident projection of an authority is held
to an allow-list against a row that really carries an internal note and a
lodgement mailbox.

The rest, briefly: the register ships with the organisations a NSW council deals
with and several carry a distinct after-hours line; the demo mapping has all three
distributors in a stated order with a condition each; a resident finds the type in
the catalogue marked not lodgeable and carrying who to ring; a type the council
has **not** opted into the list still gets its authority named when a resident
describes it, which proves the distinction the design rests on; a counter-only
type with no authority mapped still gets the honest "phone the council" answer;
re-referring keeps the wrong turn in the history, because "it went to Ausgrid,
then to Essential Energy" is a different story from the second half alone; and the
database refuses a referral date with no authority against it.

Four existing suites were extended rather than left alone. The security suite
gained the new resident route in its coverage table and a section on the authority
projection. The portal and service-request suites now state the promise for both
kinds of catalogue row instead of one. The route-coverage ratchet came **down**,
from 92 to 91.

The release gate is green across all 108 suites with no failures.

## Still to do, in the order I would do it

**Cancel, and ask for an update.** A lodged report cannot be cancelled or chased,
and a "nudge" needs to mean something on the staff side rather than being a second
comment.

**A map and a heatmap for staff.** The coordinates the last delivery captured are
what make a hotspot view possible, which is what a council uses to find the street
that generates forty reports a year. The referral register gives it a second axis
worth having: the streets where the forty reports are somebody else's.

**QR codes on assets**, so scanning a code on a bin, a playground or a streetlight
reports that asset. **An embeddable report form** for the council's own website,
which the payment-frame work has already built the pattern for. **A field crew
view** of assigned jobs.

Two I would still rather discuss than build: a public feed of residents' reports,
which needs AI moderation first and should be off by default and per request type;
and anonymous reporting, which cuts against every privacy guarantee in the portal
being enforceable rather than aspirational. The useful half of the second is
lodging without an account, which is what the embeddable form would give you.
