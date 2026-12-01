# The modules nobody could set up

Build `setup-2026-10-22d`

You asked for a sweep with no holes. The sweep found one that was bigger than
anything else outstanding, and it was in exactly the place you pointed at: Set Up
Your Council. This delivery closes it, builds the seven loaders it was missing,
and puts a ratchet in the gate so it cannot come back.

## 1. The hole, stated plainly

Set Up Your Council could only ever tell an operator about a dataset that
happened to have a loader. A module with no loader did not appear on the screen
at all. So there was no difference, anywhere in the product, between:

- a module that needs no file because its configuration is a dozen decisions
  somebody makes on a screen, and
- a module whose council really does hold four hundred rows of it somewhere, for
  which nobody ever wrote the loader.

Both looked like silence. **Five modules were in the second state**: Permits and
Approvals, Waste Bookings, Procurement, Knowledge Base, and Disposal and Holds
(whose four loaders existed but were invisible to the check).

That is also how six modules came to be built in October with forty-eight
loaders between them and not one for any of the sixty-three screens they added.
Nothing was watching, because nothing knew what the full list was supposed to be.

## 2. Every module now says how it is set up

There is one declaration, in the product, covering every switchable module on
both sides. A module is in exactly one of two states and the gate fails the
build if it is in neither:

- **It has loaders.** Derived rather than declared: the loader names its module
  and that is the whole of it.
- **It is set up on a screen**, and is named with **where** and **why**. The why
  is the point. "No loader" is not an answer. "A council has between ten and
  forty of these and every one has to be re-worded and re-approved by whoever
  signs the letters, and a loader would move the words and not the approval" is
  an answer, and it is one an operator can be shown.

Eight modules are honestly in the second state: Concierge, Community Engagement,
Process Mapping, Notifications, Message Templates, Privacy and Erasure, Disposal
sentencing, and Reports and Forms. Each carries its reason on the screen.

**The resident side inherits.** A resident door is a front door onto a staff
module, so there is nothing separate to load for the app and a resident module is
covered when the module behind it is. That is what stops a resident door being
opened onto a register nobody can fill, and it is checked for all fifteen of them.

The screen itself now has a "Show how every module is set up" panel listing all
twenty-nine staff modules and all fifteen resident ones, with the steps on the
left for the ones that load and the screen and the reason for the ones that do
not. An operator never again has to wonder whether a module is missing from this
screen or missing a loader.

## 3. Off meant off everywhere except here

The worse half of the same finding, and a live defect rather than a gap.

A loader names the module it belongs to so that a council which has switched that
module off is not offered its steps and cannot run its load. **Twenty-two loaders
had never named one.** Every loader for the rate roll, the general ledger, the
property register and the employee register was ungated. So a council running
with Rates switched off was still invited to load its assessments, and
`POST /api/migration/load/assessments` still answered: filling a register whose
own screens refuse to open, which is the worst of the three possible outcomes.

All twenty-two are now tagged, and the rule is checkable in both directions: a
dataset either names its module or is declared **spine** with a reason. There is
exactly one spine dataset, the scanned document store, and the reason is that
records management is not optional for a council.

## 4. The seven new loaders

Each one exists because a council certainly holds hundreds of rows of it and
certainly holds them in a form a machine can read.

**Permit Types, and Permit Questions.** A metropolitan council issues between
forty and ninety kinds of permit, each with a fee, a term, whether it is tied to a
property, the Act it is issued under, and between two and a dozen questions of its
own. Keyed by hand that is a fortnight, every minute of it re-typing a table the
council already has. A fee code that is not in the catalogue is refused by name
rather than quietly falling back to a different price. A term of nil months is
refused, because the permit would expire the moment it was issued. A required
question that is not asked in the resident app is refused, which is the refusal
this product has already paid for once: enforced on save and never rendered, it
makes every resident application of that type fail with nothing on the screen to
fix.

**Property Waste Services.** Which bins go to which property and on what day, one
row per rateable property, which for a medium council is twenty to sixty thousand
rows. It is the file the waste contractor is paid from. The report counts the
properties with **no** service, which is the answer to "how many residents will
open the app and be told nothing", and it is the one number in that module worth
reading before go-live. Re-running the file after a boundary change moves a
property rather than giving it two collections.

**Open Purchase Orders, and their Lines.** The orders a council is already
committed to. This one is not a convenience: budget available in this product is
budget less actual less open commitments, so a council that loaded its budget and
its actuals and not its open orders would be told it had money to spend that it
had already spent, on every account it had an open order against, in the first
month after go-live. One open commitment per line, for the line total net of GST,
through the same arithmetic the approval path uses. Re-running the lines file
re-states the reservation rather than doubling it. A closed or fully invoiced
order is refused, because it would reserve budget already spent and double-count
against the invoices loaded at step 4.1.

**Knowledge Base Categories and Articles.** The one register a council certainly
holds in a machine-readable form, because every CRM a council has ever run has
had one behind the counter. A medium council brings two hundred to two thousand
articles. Without a loader the only path was an officer with two browser windows
open, and the predictable outcome of that is a knowledge base with the fifteen
most-used articles in it.

## 5. The part of the knowledge base loader that is about safety

An article has two bodies. The officer answer is what staff read and may name the
escalation path and the person to ring. The resident answer is **published in the
resident app**.

Both are rich text, which is to say both are HTML, which means a loader that wrote
what the file said into the column would be an import route for a script tag onto
a page the council serves to the public. So both bodies go through the **same
sanitiser the staff screen uses**, on the way in, on every row. The suite proves
it by loading an article carrying a script tag in one body and an inline event
handler in the other, and asserting that neither survived while the words a
resident needs did. It is the only loader in the product that moves markup and it
is the only one with that assertion.

An article marked published with no resident answer is refused: the app would list
the title and open a blank page, which is worse than the article being absent. The
refusal says to load it as a draft instead, and the suite proves that works.

## 6. The security writes nothing was driving

The other half of the sweep went at the route-coverage list from a new angle: not
by cluster, but by what the write actually does. Six of the first ten were the
routes that **take a security control off**:

- the list of who holds a second factor
- turning your own second factor off
- replacing the ten recovery codes
- requiring a second factor of everyone holding a role
- breaking a federated single-sign-on link
- deactivating an account

Every one of them worked. **None of them was tested.** That is the worst shape a
hole in a suite this size can take, because nothing would have said a word if one
of them had stopped auditing, started accepting a read-only session, or begun
handing the seed back. All six are now driven, by an administrator and by a
read-only session, with the audit trail asserted. Three findings worth naming from
writing those tests:

- The administrator's list of second factors carries **no seed, no recovery code
  and no password hash**. It is a list of the most sensitive column in the user
  table, and the assertion is now there permanently, because a careless `SELECT *`
  on that route would put every authenticator seed in the council on one screen.
- **Replacing the recovery codes revokes the old sheet.** Proved by taking a code
  from the old set to the sign-in challenge and watching it refused, then one from
  the new set and watching it accepted. A council that printed a sheet, lost it and
  generated another would otherwise have twenty live bypasses and no way to know.
- **Deactivating an account through the route ends the officer's live session at
  once**, not at its expiry. The session layer was already tested, with an UPDATE
  straight to the table. The route the leaver screen actually calls was not, which
  is how a leaver process that calls it and silently does nothing would never have
  been noticed.

Four more writes were covered in the same pass: lodging a draft permit, cancelling
an issued one, taking a condition off a permit, and withdrawing an erasure request.
The withdrawal is worth a sentence of its own: it is the commonest real outcome
after "completed", and the alternative to it is refusing, which puts a refusal on
a resident's file for a request they no longer wanted and which carries a right of
review.

The uncovered route budget comes down from 91 to 81, and the writes from 36 to 27.
Neither number was raised to make anything pass.

## 7. Two defects found on the way

**Migration 0314 could not be run twice.** Adding a UNIQUE constraint builds an
index of the same name, so re-running it raised `duplicate_table` rather than
`duplicate_object`, and the handler caught only the latter. It passed every gate,
because the gate installs from scratch. It would have failed on an install that
somebody had upgraded by hand. Both exceptions are caught now.

**The per-property waste service row could not be reverted.** It was written as a
property-keyed table with no id of its own, which is reasonable for a row a person
edits on a screen. The migration ledger is not that: it records a table and a
record id, and reverting runs a delete by id. A loader for that table would have
loaded forty thousand rows that could never be taken back, which is precisely the
import a council most wants to be able to undo, because a zone mapping extracted
before a boundary change is wrong for a whole suburb and wrong quietly. The table
now has an id and property_id is a unique constraint.

## 8. No regressions

Everything was re-run, not just the parts that changed: the security sweep at 440
checks, the erasure suite at 341, access control at 524, the resident portal at
825, the cutover loaders at 244, the staff navigation walk at 215, the resident app
parity walk, the module switches, the upgrade path, the parking suite at 255, and
the module onboarding suite now at 286. Route coverage, register coverage, API
shape, environment, type mapping and record file checks are all clean.

## In the zip

Gate green, 113 suites, 0 failures.

Start as always, with the old server window fully closed first:

- `Start.bat` for the API on :3000 and the staff app on :5173
- `Start-Resident-App.bat` for the resident app on :8081
- `http://localhost:3000/health` should show `setup-2026-10-22d`
