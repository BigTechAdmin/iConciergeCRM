# One scheme, not two

Build `setup-2026-10-26c`

You were right and I had it the wrong way round. You asked me to emulate a
published council's process, and I set up that council's whole scheme as a
second set of permit types sitting beside the demonstration council's own. The
process was worth copying. The second scheme was not, and it is gone.

## What was actually wrong

Two complete parking schemes were live in one council, so:

- a resident choosing a permit was shown **two resident parking permits**, and
  the only way to tell them apart in a list was to put a council's name in the
  name of one of them;
- the staff catalogue carried two of everything, two sets of permit types, two
  sets of areas, two lists of accepted documents, for one council that runs one
  scheme;
- and the council's name was in the product, in the register, where a council
  evaluating this would read it.

Last build I fixed the symptom by restricting each scheme to its own areas. That
made the dropdown correct and left the real problem in place, which is that the
second scheme should never have been there.

## What is gone, and what is kept

**Gone.** The three parallel permit types, their rules, their fees, their
entitlement exception, their second list of accepted documents, the eighteen
zones, the demonstration addresses that existed to hold them, and the suburbs
and streets that existed to hold those. The council's name does not appear in
any parking seed, migration, service or screen.

**Kept, because this was the part worth having.** Every piece of process the
worked example demonstrated is in the one scheme, and the suite now asserts each
one as a property of that scheme rather than of a second one:

- the **household fee tiers**, four prices for one permit type: a first permit,
  a second at nearly three times the price, and a concession rate for each;
- the **visitor book sizes**, three sizes at three prices, and the **yearly
  ceiling on the property** that is counted separately from them;
- the **conditions**, twelve months from issue, a six-month minimum lease, a
  three-tonne limit and the trailer exclusion;
- the **area where the entitlement is different**, one permit and only with no
  off-street parking, with the council's own sentence shown to the resident;
- the **replacement permit**, the **identity check** and the **area
  restriction**, all of which are features rather than data and all of which
  stay.

## What happens to the install you already have

A new seed runs once and removes it. It is written to be safe on an install that
never had any of it, and on yours it:

- deletes anything applied for or issued under those three types, and anything
  at those demonstration addresses, so nothing is left pointing at a record that
  no longer exists;
- deletes the types, the zones and the second document list;
- removes the addresses **one at a time inside an exception handler**, so if you
  happen to have lodged something else against one of them while looking around,
  that address is kept and the seed carries on rather than failing. A seed that
  dies on its last statement leaves a half-migrated install, which is far worse
  than a leftover address;
- keeps any accepted document kind an officer has actually accepted a document
  under, because the evidence record names the kind and a register that forgets
  what was accepted is worse than a tidy catalogue is worth;
- and takes the area restriction off the shipped permit types, so the one scheme
  is offered everywhere the council has drawn an area. That is the right default
  and it is what a council running one scheme needs: no rows means every area,
  and a council that draws a new area next year does not find its permits
  missing from it.

The restriction itself stays on the parking rules screen for the council that
genuinely has two schemes, out of an amalgamation or a precinct scheme beside a
CBD one.

## One thing I found while doing it

Not parking, and worth telling you about because it is the same mistake further
in. The community module's settings carried that council's name as the **default
from-name on every community email this product sends**. An install that never
opened that screen was sending mail as somebody else. The default is now
`Council`, and the seed corrects an install that took the old one, guarded on
the exact wrong value so a council that has set its own name is not overwritten.

Two demonstration community organisations named after that council's area are
renamed to the demonstration council's own.

## Checking both sides, which is the other half of what you asked

I drove it rather than reasoning about it. The staff app and the resident app,
both against a fresh demonstration install.

**Staff.** The parking dashboard shows five areas and four permit types, one of
each kind. Permit Rules lists one resident permit, one visitor, one carer and
one temporary. Opening the resident permit shows the general rule, the area
exception with its sentence, and **"Issued in: every parking area"** with the
reason underneath. Areas and Streets shows the five demonstration areas and
nothing else. The register shows the application with the row menu carrying
Open, Edit the application, Open the resident, Open the property and Delete.
Payment Gateways is under Administration with BPoint as the default and the line
that says what is still missing. Nothing on any of those screens names a
council, and the browser console was clean.

**Resident.** Signed in, opened Parking, opened Apply. The permit list offers
**one** of each: Health carer, Resident, Resident visitor, Temporary. The screen
offers the identity check before anything is lodged and says on itself that it
is simulated. Choosing the resident permit quotes the fee. Lodging it came back
with the address confirmed from the council's own rates record and nothing to
upload, and the permit appeared in the staff register a moment later.

### Two things the walk found, both fixed

- The register's button read **"+ + New parking permit"**. The grid toolbar adds
  its own plus and this label carried a second. It was the only screen in the
  product doing it.
- A drawer whose subtitle is a plain string ran it straight into the title:
  **"Resident parking permitResident"**. That is in the shared drawer, so it was
  every screen that passes a plain string rather than a styled one. The string
  case now gets its own separator and the styled callers are untouched.

## In the zip

Gate green, 113 suites, 0 failures. The parking suite is at 347 checks, route
coverage still at nil uncovered routes.

Start as always, with the old server window fully closed first:

- `Start.bat` for the API on :3000 and the staff app on :5173
- `Start-Resident-App.bat` for the resident app on :8081
- `http://localhost:3000/health` should show `setup-2026-10-26c`
