# The writes nobody watched

Build `the-writes-nobody-watched-2026-10-13a`

You asked me to finish the testing. This is the half of the register that could
be finished from here: **A1, the untested writes.** Seven clusters taken on, and
one defect found twenty-one times over.

## The numbers

| | before | after |
|---|---|---|
| Routes named by nothing in `db/` | 157 | **95** |
| Of those, WRITES | 79 | **36** |
| Share of all routes named by something | 91.2% | **94.7%** |

Seven clusters closed: the Driving Range, community and engagement, process
mapping, procurement, documents, developer contributions and assets. Five suites
grew and two were written into: `rangetest` 96 to 154 checks, `communitytest`
352 to 384, `processtest` 171 to 190, `planningtest` 237 to 244, `propertytest`
92 to 99, `assettest` 95 to 98, `procurementtest` 54 to 58, and `councillortest`
65 to 80.

## One defect, twenty-one times

**A write that runs its statement, ignores how many rows it touched, and answers
`{ ok: true }`.** The properties cluster found four of these on 5 October. This
pass found twenty-one more, across five modules:

| Module | Writes |
|---|---|
| Driving Range | 6: household member, coach availability, program session, closure, device, waitlist status |
| Community and engagement | 6: grant history, reminder, key date, library item, survey, participant |
| Process mapping | 4: step record, dependency, link, and the run assignment |
| Documents | 2: the update and the delete |
| Assets | 1: an asset component |
| Finance and procurement | 2: the tender status message, and a rate with no code |

What it costs is always the same shape. An officer clears a duplicate off a
screen somebody else has already tidied, or has the wrong record open, and is
told it worked. They have no reason to look again.

**The most telling case is in process mapping.** `deleteLane` in that same file
already carries this note, written when that one was fixed:

> A delete that matched nothing said "done". Reporting success for a request
> that did nothing is how a screen comes to show a lane the caller believes
> they removed.

The three deletes and the run assignment beside it never got the same treatment.
The reasoning was already written down, in that file, and the siblings missed it
anyway. That is as clear a case of drift rather than decision as this product
has produced, and it is the argument for covering routes rather than reading
code: I have read that comment and still would not have found the four next to
it.

**And it is not a blanket statement about the product.** Developer contributions
came through clean, all three of its removes already reading their row count;
so did procurement's deletes and the asset service levels. That is what makes
the twenty-one a finding rather than a style complaint.

## The four that were more than a missing check

### Deleting a survey destroyed what the community said

`engagement_response.survey_id` is `ON DELETE CASCADE` and
`engagement_answer.response_id` cascades from there. So deleting a consultation
survey deleted **every response residents had ever given it and every answer
inside those responses**, in one statement, with no count, no warning and no way
back. The officer was told `{ ok: true }`.

A consultation's responses are not working data. They are the record of what the
community said, which a council has to be able to produce: the engagement
report, the submissions summary that goes to the Council meeting, and the answer
to "you consulted on this, what did people tell you?" asked a year later.

And the moment somebody reaches for that button is exactly the moment it does
the most damage: the consultation has closed, the screen looks cluttered, and
the survey appears finished with.

It is now refused while responses exist, with the count in the sentence, and the
answer offered is the one the officer actually wanted. Measured on the test
data: **61 responses and 121 answers, all still there afterwards.**

```
"Feedback survey" has 61 responses from the community and cannot be deleted:
deleting it would delete those responses and every answer in them. Close the
survey instead, which stops it accepting submissions and keeps what people
told you.
```

A survey nobody has answered still deletes freely, because that is one built by
mistake.

### Four staff boards carried the councillor register

A councillor request IS a service request whose type carries
`kind='councillor'`. That shared table is the right model and is deliberate. What
it means is that every staff query over it has to say which register it is
answering for, and four did not: **the Kanban board, the breakdown, the
breakdown's drill-down, and the service-standards report.**

So an elected member's request to the organisation sat on the general
service-request board beside the potholes, and in the report a council publishes
its SLA performance from. The staff request LIST has been scoped since the
councillor module shipped, and `dashboard()` already took a `kind` option. These
four were the omission.

All four now take the register as a parameter, defaulting to the service one,
because that is what a staff board means when it says nothing and because
defaulting the other way would silently change what every existing caller
returns. Fifteen new assertions hold it, each in both directions: a refusal
alone would pass against a board that had simply stopped returning anything.

### Adding a contributions rate with no code was a 500

`contribution_rate.code` is `text NOT NULL` with no default, and the insert
passed `dto.code || null` into it. The method's own validation requires only a
description, so the code was plainly meant to be optional, and leaving the box
empty produced **"Something went wrong. Please try again"** from the generic 500
handler.

"Please try again" guarantees an identical second failure, and never names the
empty box. The code is now derived from the description, which is what this
product already does in three other places, and is refused by name only in the
one case where it cannot be: a description with no letters or digits in it.

### A refusal that named the wrong reason

Setting a tender's status used one guarded `UPDATE` with `AND status<>'awarded'`,
so it could not tell an awarded tender from a tender that was not there, and
answered both with "An awarded tender cannot change status." An officer who had
the wrong id went looking for an award that did not exist. Two cases, two
answers now.

## Two guards added on their module's own precedent

The Driving Range's `deleteBay` refuses while anything refers to a bay and names
what. Two of its siblings needed the same thing:

**A dependant with a live enrolment.** `range_enrolment.member_id` is
`ON DELETE SET NULL` and the participant's name is copied at enrolment, so
deleting a household member left nothing LOOKING wrong. What went was the link to
the person, and with it their date of birth, which is the only thing a program's
age band is ever validated against. A junior in an under-12 clinic would then be
un-checkable. Refused while they are enrolled, naming the person and the
program, and cancelling the enrolment releases them.

**A session that has already run.** The sessions of a program are its dated
occurrences: a six-week clinic has six. Deleting a future one is rescheduling,
which is an officer's job. Deleting last Tuesday's is rewriting what the council
ran, on a program parents have been invoiced for. Refused by date.

## And one input that reached Postgres as NaN

An asset's criticality is a 1-to-5 band, clamped with
`Math.max(1, Math.min(5, Math.round(Number(v))))`. "high" is exactly what
somebody types into a criticality box, and `Number('high')` is NaN, which went
through the clamp unchanged and into the database, coming back as a bare 400
with nothing in it. Refused by name now, with the scale in the message.

## What this does and does not tell you

It tells you that 94.7 per cent of this product's routes are now named by
something in `db/`, up from 91.2, and that the share of WRITES nothing watches
has fallen from 79 to 36.

**It does not tell you the remaining 36 are the easy ones.** They are the long
tail: 21 modules with one to three uncovered writes each, which is more
start-up cost per defect found than the seven clusters were. On this pass's
rate, roughly one real defect per three routes, there are probably a dozen more
in there.

**And "named" is still not "tested".** The header of
`db/routecoveragetest.js` says so at length and it is worth repeating here: a
route named by one assertion that calls it and checks for a 200 is counted the
same as one driven in both directions. The numbers above measure how much of the
product something is pointed at, not how hard it was pushed.

## Running it

Nothing changes. `Start.bat` for the API on port 3000 and the staff app on 5173,
`Start-Resident-App.bat` for the resident app on 8081. Close the old server
window fully before restarting, then check that `http://localhost:3000/health`
shows `the-writes-nobody-watched-2026-10-13a`.
