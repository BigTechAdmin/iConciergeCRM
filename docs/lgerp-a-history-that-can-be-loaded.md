# A history that can be loaded

Build `a-history-that-can-be-loaded-2026-10-07a`

This is the service request history — the one you called the biggest one left,
and it was. The register itself is the largest a council holds: tens of thousands
of rows, open and closed, and the one residents actually ring about.

## Why it mattered more than its size

With no loader for it the only honest answer to a council was that the history
stays in the old CRM. Which means keeping the old CRM. Which means the cutover
never finishes, and a council spends years looking requests up in one system and
raising them in another, with their staff deciding case by case which one to
trust.

So there are now two datasets rather than one, because a request has many notes
and a council's extract comes out that way:

- **Service Request History** — one row per request.
- **Service Request Notes** — one row per note, loaded against the request
  reference.

Both go through the same wizard, the same mapping screen, the same preview, the
same revert and the same migration ledger as the twenty-three datasets that were
already there.

## The three faults nothing would have found until after go-live

These are the reason this took a schema migration as well as a loader.

**The search would have been blank.** `search_text` on a service request is a
derived column, maintained by a trigger, carrying the reference, the
description, the location, the customer's name, the type's name and the property
address — one column with a trigram index over it, because searching those five
things across four tables with OR could not use an index and was the slowest
thing in the product. That trigger was an ordinary trigger, and the bulk loader
runs with row triggers suppressed, which is how a hundred thousand rows load in
seconds instead of twenty minutes. Every migrated request would therefore have
been written with that column empty. **The register would have listed them. The
search box would have found none of them.** Nobody would have connected the two.
Migration 0292 marks it as one that always fires, alongside the eighteen
derived-column triggers that were already treated that way, and backfills the
rows that were loaded before it.

**The reference counter would have collided.** Request references are minted as
bare numbers starting at 1000. A council whose legacy references are numeric
loads request 48201, and then in two or three years the counter reaches 48201 and
the unique index refuses a resident's brand-new request for no reason anybody
could see. Every supplied reference is now claimed and the generator is advanced
past the highest one in the file. A reference like `CRM-2019-004182` claims
nothing and cannot collide.

**A note had no identity.** The notes table deliberately has no unique
constraint, and that is right for a screen: two officers can leave the same note
on the same day and both are real. It is fatal to a load. Re-running a corrected
notes file is the normal thing to do during a rehearsal, and with no identity
every re-run would add a second copy of every note — three rehearsals and you
reach go-live with four copies of two hundred thousand notes and no way to tell
them apart. A migrated note now carries the key it was loaded under (the
reference, the date, and a digest of the text) with a unique index over it. A
note an officer types has none and is unaffected.

## What is refused, and what is only said

A row is refused only when it **contradicts itself**: closed before it was
received, or open and carrying a date it was closed. Those cannot be read either
way without a report being wrong, and a refused row comes back on the failures
download to be fixed and re-run.

Everything else loads, and is said on the summary:

- **Closed with no date closed.** Counted nowhere — in no month's completions
  and in no average time to resolve. Performance reporting is the main reason to
  load a history at all, so the number of them is reported rather than being
  grounds to reject your file. A council does not get to choose what its old
  system recorded.
- **Due dates we worked out.** Where a row came with no target date, one is
  derived from the date received and the request type's own target, and the
  summary says so in as many words: that is this product's arithmetic, not your
  history, so any on-time report built on it is measured against today's targets
  rather than the ones in force at the time.
- **Requests joined to no resident.** They load against their location. Staff see
  them normally; no resident will, because the portal shows a resident only the
  requests on their own customer record. The summary names the count, because a
  resident who reported one of those will be told the council has no record of
  it.
- **Request types that share a name.** The types resolve by code and by name,
  because a legacy extract carries the words a resident was shown rather than the
  code behind them. Where two of your own types share a display name — usually
  one retired, one live — a row that names its type by name matches one of them
  and nothing says which. That is now reported with the names, so you can map to
  codes for that file or retire the duplicate first.

## The backlog arrives as work, and the history does not

An **open** migrated request is given its request type's workflow, because you
are going to finish it in this product and a request with no workflow cannot be
advanced. The summary states the backlog the load creates, which is the figure a
general manager will ask about in the first week — and if it is not the number
your old system shows as open, the status mapping is the thing to check first.

A **closed** one is deliberately given no workflow. Attaching one to a request
that finished four years ago invites the screens to advance something that is
over, and its SLA clock would be measured against today's targets.

Every migrated request also carries the system it came out of, and opens with one
history entry saying so, dated when the request closed rather than when the load
ran. Without that an officer opening a 2019 complaint sees a record with no
history at all, which reads as though the council created it that morning.

## Scanned documents can now be filed against a request

The document loader always said this would be the next thing it needed, and it
was one line: a photograph a resident sent in 2019 now attaches to the 2019
request, read under the same permission as one an officer uploaded this morning.
The reference is matched without regard to case, because a council's document
index and its request extract come out of the same system and are rarely
consistent with each other.

## Two things I corrected while I was in there

The wizard's step rail ticks a step from a register count, and the two new steps
count **migrated** requests and **migrated** notes rather than all of them —
otherwise the step would tick itself the moment a resident reported a pothole,
and a council that had not loaded its history would be told that it had.

`MIGRATION.md` said twenty-two datasets and listed twenty-two. Fees and Charges,
which went out two builds ago, was not among them. It now says twenty-five and
lists all of them.

## Testing

A new suite, `db/srhistorytest.js`, at **59 checks**. It loads a five-row history
through the real batch door — upload, start, worker, poll — with a closed request
joined to a resident and a property, an open one, a closed one with no date
closed, one belonging to nobody, and one with a numeric reference. Then:

- Every migrated request has its search column composed, and the register search
  an officer uses all day finds one by its old reference.
- The reference counter has moved past 48201, and a brand-new request raised
  afterwards is accepted rather than refused by the unique index.
- The open one has a workflow and a step; the closed one has neither.
- Both contradictions are refused with the sentence that explains what they would
  have done to the reports.
- Re-running the file corrects it instead of duplicating it, including a file
  whose references differ only in case.
- The notes load, including two notes on one request on one day, and re-running
  the notes file adds nothing.
- A note with the visibility column blank is internal; the one marked visible is
  the only one a resident will see, and the summary says so before you commit.
- Reverting a batch takes the requests back out and their history entries with
  them, and leaves the rest of the history where it was.

`db/cutovertest.js` is at 163 and now probes all five of the request header's
lookup fields — more than any other dataset in the file — against the mapping
screen in both directions: everything the screen calls mapped resolves, and
everything it calls unmapped does not. It also holds the shipped template to the
rule every other template is held to: every lookup value in its own worked
example must be one the loader accepts, so the first thing a council does
(download it, fill it in) does not fail on the row we gave them.

`db/srtest.js` 273, `db/docmigtest.js` 85, `db/migrationtest.js` 44,
`db/custtest.js` 332, `db/registercoveragetest.js` 124 and
`db/routecoveragetest.js` 17 all re-run green.

## Running it

Nothing changes. `Start.bat` for the API on port 3000 and the staff app on 5173,
`Start-Resident-App.bat` for the resident app on 8081. Close the old server
window fully before restarting, then check that
`http://localhost:3000/health` shows `a-history-that-can-be-loaded-2026-10-07a`.

## What is next

Budgets, then reserves, investments, borrowings and grants — in the order you
gave. The remaining heavy screens are still on the list for the tab treatment:
Community, Disposal Runs, Encryption at Rest, User Admin, Privacy and Finance are
the measured candidates.
