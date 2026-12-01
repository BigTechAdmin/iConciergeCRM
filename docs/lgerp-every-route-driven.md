# Every route driven

Build `setup-2026-10-24e`

The first of the four things you asked me to finish. The route coverage ratchet
is at **nil**: every one of the 2,182 routes this product registers is now
driven by a suite in `db/`, and the committed list of uncovered routes is empty.
It was 91 two deliveries ago and 47 at the start of this one.

Covering them found **five real defects**, three of which lost or exposed
something. That is the argument for doing this rather than lowering a number.

## 1. What was covered

Seventy-four routes in one pass, across sixteen suites. Twenty-seven of them
were writes, which is the half that matters: an untested write is a write nobody
has watched happen.

**The writes.** The rates posting rules and the sale-of-land withdrawal; the
venue facility and venue type lookups and the copying of a week of opening
hours; the kerbside collection change and taking a bin off a service; a day off
my own timesheet and a goal on my own review; renaming a list value and choosing
which columns a grid shows; retiring an appointment host; describing a retention
class and starting the queued sentencing pass; moving a grant to acquitted; the
map provider and its browser key; the notations on a planning certificate and
emailing it; both Australia Post validations; the paper behind an approval; the
EDRMS backlog; rolling a saved list back a version; lifting a template out of a
Word file and saving it; and taking a note back off a customer's file.

**The reads.** Every register's count route, in one sweep. Twelve rates reads
including the section 603 certificate, the recovery register, the reconciliation
and the bank file. Four disposal reads. The other importer's four. Both org
reads, both service request reads, both waste reads, and the ten singles: the
brand colour preview, the resident app reach, the cost allocation position, the
customer match score, the EDRMS return history, the form preview, the export
manifest, the level types, the statement years and the venue financial years.

## 2. The five defects

**Copying a venue's opening hours could empty a venue's week.** The route
deleted the target venue's hours and then inserted whatever the source had. With
a source that had none, which is a wrong row in a dropdown or a venue nobody has
set up, that is a delete followed by an insert of nothing. The officer silently
lost the week the venue already had, with no undo and nothing on the screen
saying so, and a venue with no opening hours takes no bookings at all. The
source is now read first and the refusal names which of the two things is wrong
and says that nothing has been changed. Found by the one assertion that checked
a bad source leaves the existing week alone.

**A document could be filed against an approval that did not exist.** It was
accepted and stored. Nothing would ever show it, because every screen reads that
table through a record; it could not be deleted through the product; and it was
outside the reach of an erasure, which reaches a document through the record
that owns it. That table is the most sensitive pile of files in this system
after the resident photographs. The owning record is now checked before anything
is written.

**The comments on a deleted service request were still served.** The soft delete
hides a request from the grid, from the open and from the duplicate check, and it
retains the row and its comments on purpose: the record of what the council did
survives the deletion. One route forgot the request could be deleted and served
those retained comments to anybody holding the id. It was the one place a deleted
request stayed readable, and the comments are the part that carries what the
council said about a resident.

**The direct debit file a bank is given was the wrong width.** Every record in an
ABA file is 120 characters. The descriptive record was 110: two fields of the
Cemtex layout were missing, the three-character bank abbreviation and the seven
blanks after it, and the date to be processed was six zeroes rather than a date.
A bank rejects a file with the wrong record width, usually without saying which
record or why, so a council's first direct debit run would have come back as a
failed upload with nothing to act on. Found by the assertion that measured every
record rather than reading the first. There is a new field beside the BSB and the
APCA user id for the bank's three-letter code, because it is the bank the council
banks with and nothing here can infer it.

**A public holiday collection change could not be taken back.** Covered rather
than fixed: the route worked and nothing drove it, which on a delete means
nothing had ever checked that removing a change puts the collection back on the
day the resident has always had. It does, and now something says so.

## 3. Three things worth saying about how it was done

**No budget was raised to make anything pass.** Both numbers came down: 91 to 47
to nil for routes, 36 to 27 to nil for writes. The list file is empty and the
suite now accepts an empty list as the state to hold rather than as a missing
file.

**Each one was driven as the officer drives it, with the refusals.** The point of
covering a route is not that it answers. A permit host who has taken
appointments cannot be deleted and the refusal says how many and what to do
instead; a required question that is not asked in the resident app is refused
because every resident application would fail on save; a grant state the
register does not have is refused rather than written as free text; replacing the
recovery codes revokes the old sheet, proved by taking a code from it to the
sign-in challenge and watching it refused.

**The count routes were covered as one contract rather than eleven times.** They
all answer `{ total, cap }`, and the `cap` is the part that matters: it is what
tells a screen that a total is a true total and not the size of the page it is
showing. One loop holds all eleven, and two assertions beside it hold the thing
the routes exist for: under the cap the count agrees with the list, and the count
follows the filters rather than reporting the whole register while a search is on
screen.

## What is still outstanding, of the four

This delivery is the first. Still to come, and in this order:

- the staff screen consistency budgets: 69 screens that save without a
  confirmation, 33 that still use the browser's own confirm box, 11 missing
  filter chips
- the five resident app slop findings
- loaders for Concierge hosts and message templates
- the two Woollahra fee caveats

## In the zip

Gate green, 113 suites, 0 failures.

Start as always, with the old server window fully closed first:

- `Start.bat` for the API on :3000 and the staff app on :5173
- `Start-Resident-App.bat` for the resident app on :8081
- `http://localhost:3000/health` should show `setup-2026-10-24e`
