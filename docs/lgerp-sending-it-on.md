# Sending it on

Build `send-on-2026-10-21h`

You said each council will be using this, that the whole structure of LGERP is
maintained per council, that it will never farm anything out to another council,
but that a council might want to send a service request on to a different
authority.

The last delivery built the register and a referral that was recorded. This one
builds the sending, and the distinction between the two is worth being exact
about, because it is the difference between a useful feature and a dangerous one.

## What is still not being built

There is no integration with Sydney Water, Ausgrid, Transport for NSW or anybody
else. No API, no exchange of job numbers, no state machine spanning two
organisations, and nothing is ever handed from one council to another. Each
council's LGERP is its own, and it stays its own.

What a council does already have is a mail server and a list of lodgement
addresses. So "send it on" is an **email**, composed from the request, sent
through the council's own mail server, with the copy kept on the request. That is
the thing a council does by hand today, done from inside the system so the record
of it survives.

## Why that is a fifth method value and not a reuse of the fourth

The last delivery shipped four referral methods and all four were things a person
did: the resident was given the details, an officer rang them, an officer emailed
them, an officer lodged it on their portal. There was deliberately no value
meaning forwarded, and the reason was written into the migration: a status that
implied a report had been handed over while nothing left the building would leave
the council believing the job was dealt with.

Now something genuinely does leave the building, so there is a fifth value,
`system_emailed`, and it means **this system sent it and here is the copy**. The
existing `emailed` still means an officer sent it from their own Outlook. The two
are not merged, because they are different claims and only one of them can be
checked.

**It cannot be set by hand.** It is written on exactly one line of the product,
after the mail server has accepted the message, and the refer dialog does not
offer it. An officer who tries to record it manually is refused and pointed at
the button that would actually do it. That refusal is what keeps the value
honest: it cannot be true unless something really went.

## The hard part: a send is a disclosure

Emailing a resident's report to another organisation discloses personal
information to a third party. The product already refuses to tell one resident
another's name on a duplicate report, so handing it to an outside organisation
because a template had a field in it would be strange.

So the email always carries what the authority needs to act, and nothing about
the person unless somebody chooses:

**Always sent.** The council's reference, the kind of problem, the description,
where it is, the coordinates with their provenance, and when it was reported. The
location of a burst main is not personal information and withholding it would
make the whole exercise pointless. The coordinate goes with its origin written out
("read from the reporter's photograph", "the centre of the property in the
council's register"), because somebody else's crew cannot ring the reporter back
to check.

**Off unless ticked.** Their name. Their phone number and email. Their answers to
the council's own intake questions. Each is a separate tick, each off by default,
and each recorded on the row as having been included.

Even when the answers are ticked, only the questions the council **already shows
the resident** are sent. A question a council keeps off a resident's own screen is
not one to send to an outside organisation.

**On by default, and listed.** The photographs, because a picture of a damaged pit
lid is usually the point of sending and is worth more than any description of one.
Every one is listed individually with its size so any can be removed, and the
dialog says plainly that a photograph can show a person, a house or a number
plate. That is the honest trade: the useful thing stays easy and the risk is made
visible rather than hidden.

**Said either way.** When nothing personal is sent, the email says "withheld" and
why, rather than leaving the section out. "Withheld" is information the authority
can act on: it tells them not to expect a contact and not to ask. A missing
section reads as an oversight and invites a reply asking for the name.

## The preview is the email

The only moment a disclosure is visible before it becomes irreversible is the
screen an officer is looking at. So the email is **composed by the server** and
shown there verbatim, and every tick re-asks the server. The thing the officer
reads and the thing that is sent are one string, not two renderings of one
intention that can one day disagree.

The same string is stored on the row, so what was disclosed can be read a year
later rather than reconstructed from a template that has since been edited.

## What the record holds, and why it is a row per send

Not three columns on the request, and the third reason is the one that decides it:

1. A request can be sent twice, because a chase-up a fortnight later is a real
   thing a council does.
2. A request can be sent to two authorities, because the first one can be wrong.
3. **What was disclosed differs from send to send.** The question this answers is
   "what did this council tell Hunter Water about this person, and when", and
   that is a question about one send. Columns on the request could only ever hold
   the most recent answer.

So each row keeps the email verbatim, the three disclosure flags, the number of
photographs, who sent it and when, and the outcome. The flags are flags rather
than prose because "which of our referrals named the reporter" has to be a query,
not a read of four hundred email bodies.

## Three ways it does not go, and all three are recorded

A send can be refused by the outbound gate, refused because the council has not
configured email, or fail at the mail server. **None of them marks the request as
sent on**, and all three write a row saying what happened, because a council that
believes it sent something it did not is in exactly the position this whole
feature exists to avoid.

The refusal comes back as a sentence the officer can read rather than an error,
and it names the alternative: ring them instead and record the referral. A test
environment refusing to email a real water authority is reported differently from
a mail server failure, because the first is the system working.

A double press is not two reports. A second send to the same authority is refused
unless it is explicitly asked for, and the message says when the first one went.
A deliberate chase-up is allowed and recorded as a second send with its own
disclosure record.

## The resident is told what was shared, not just that something was

"We referred it" leaves somebody wondering what the other organisation now knows
about them, and the answer is a fact the council holds and they do not. So the
note on their own request says who it went to, that the description and location
went, how many of their photographs went, and whether their name and contact
details were given. An officer can turn it off for the rare case where telling
them is the wrong call.

## No email addresses are seeded, on purpose

The register ships with fifteen organisations and their published fault and
after-hours phone numbers. It ships with **no email addresses at all**, because a
guessed address is the single worst error this feature could make: a resident's
report, with their photographs, sent to somebody who is not the water authority.
Most of these organisations publish a web form rather than a mailbox anyway.

So a council adds the addresses it actually has, and the register screen names
every authority that has request types pointed at it but no address, so that is
learned from the screen rather than from an officer mid-job with a resident
waiting. A phone number is a perfectly good answer for some of them, which is why
that is a note and not an error.

## Two buttons, not one

"Refer to another authority" records what a person did. "Send this request to
them" actually sends it. They sit side by side with those words, because merging
them into one button is precisely how an officer comes to believe that recording a
referral sent something.

## What the ratchets caught

Two, and the second one found a mistake in my own reasoning from the last
delivery.

**A route that would never have answered.** `GET /api/sr/authorities/sendable`
was declared below `GET /api/sr/authorities/:id`. Nest matches in declaration
order, so the param route answers first with an id of "sendable" and the literal
route is unreachable. Caught while writing it rather than by a suite, and the
reason it is worth recording is that the failure is invisible: the route returns a
404 that looks like missing data.

**The test-refresh script showed that I had exempted the wrong column.** Last
delivery I left `external_authority.email` real in a refreshed test environment
alongside the two phone numbers, on the argument that nothing is ever sent to any
of them. That argument was true when I made it and this delivery made it false:
the send path emails exactly that column. The ratchet asked the same question
about the new table and the inconsistency surfaced.

The principle is now stated once, where the exemptions are: **a column is
scrambled when an exercise in test could send to it.** Nothing in this product
dials a phone, so the published fault lines stay real, which is what a council
rehearsing a two-in-the-morning burst main needs. Both email columns are
scrambled, because the referral send targets them. A council rehearsing a
referral in test sees the outbound gate refuse it, which is the thing worth
rehearsing, and no real water authority is ever in the recipient field while
somebody is practising.

## Privacy: what happens on an erasure

The send row is **swept, not deleted**, and it was the hardest entry in the plan
to settle, because the row is two things at once: a copy of an email that may
contain the resident's name, and the council's own record that it made a
disclosure to a third party.

The email body is swept, so their name, phone and address are cut out of the
sentence. The row and the three disclosure flags survive, because a disclosure
has already happened and cannot be undone by anything this product does, and the
record that it happened is the resident's own protection rather than the
council's convenience. The recipient address is an organisation's mailbox and is
not personal information, so an accountability record that can still say who the
disclosure was to survives being asked to forget the person.

## What was checked

`db/referraltest.js` is now **146 checks, green**, and the new sections are built
around a **mail server the suite itself runs**.

That is the point rather than thoroughness for its own sake. This feature's whole
claim is that something really left the building, and a suite asserting
`{ sent: true }` out of the service would be asserting the service's opinion of
itself. So the suite speaks enough SMTP for the real client to complete a
conversation, keeps every message verbatim, and then asks what the authority
actually received: that the description is in the body, that the reporter's name
is **not** unless it was ticked, that the photograph arrived as a real attachment
rather than as a counted one, and that a double press produced exactly one
message while a deliberate chase-up produced two.

The rest: the preview writes nothing and sends nothing; ticking the name puts it
in and does not drag the phone number in with it; the request says
`system_emailed` and an officer cannot claim that by hand; sending does not close
the request or stop the clock; a failed send is recorded, leaves the request
unmarked, and does not tell the resident something was sent; and every label in
the email has a space after it, which sounds like nothing and was wrong in the
first email this composed.

Four existing suites were re-run against the change and are green. The
route-coverage ratchet held at 91.

The release gate is green across all 108 suites with no failures.

## Still to do, in the order I would do it

**Cancel, and ask for an update.** A lodged report cannot be cancelled or chased,
and a nudge needs to mean something on the staff side rather than being a second
comment.

**A map and a heatmap for staff**, which the coordinates and now the referral
register give two useful axes: where the reports are, and which streets generate
reports that are somebody else's.

**A reply that lands back on the request.** The email asks the authority to reply
with their reference number, and today that reply arrives in whatever mailbox the
council sends from and has to be copied across by hand. Reading it back onto the
request is the obvious next step and it is a bigger piece of work than it looks,
because it means matching an inbound message to a request.

**QR codes on assets. An embeddable report form** for the council's own website.
**A field crew view** of assigned jobs.
