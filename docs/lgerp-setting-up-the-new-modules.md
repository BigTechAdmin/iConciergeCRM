# Set Up Your Council, for the six newest modules

Build `onboarding-2026-10-19c`

## What was wrong

Between 16 and 19 October six modules were built: water billing, job costing,
plant and fleet, inventory, contract management and the three registers. That
added sixty three screens to the product.

The setup wizard had forty eight loaders and not one of them was for any of it.

A council with six thousand water accounts, twenty years of quarterly readings,
four hundred jobs, a hundred and twenty machines, eleven thousand stock items,
two hundred contracts and a burial register going back to 1884 was invited to
key all of it on a screen. That is not a gap in a feature. It is six modules a
council cannot actually start using.

Twenty seven loaders now close it.

## What is here

The wizard now has seventy five steps. The twenty seven new ones sit in the
band each one belongs to, after whatever it depends on.

**The rate roll band**, because a water account hangs off a rate assessment and
cannot be loaded before the roll:

| Step | What it brings |
|---|---|
| Water Supply Schemes | The schemes, their billing cycle and their fund |
| Water Tariffs | The access charge, allocation and excess rate, per scheme per year |
| Water Accounts | The accounts, on their assessments, with their balances |
| Water Meters | Every meter including the removed ones, with its multiplier |
| Water Meter Readings | The reading history, which is the file water billing cannot start without |

**The works, the plant and the store**, a new band of its own between the
opening balances and the organisation:

| Step | What it brings |
|---|---|
| Job Activity and Element Codes | The two code sets a council costs work against |
| Job Types | The defaults a job of each kind starts with |
| Jobs and Works Orders | The jobs, with their tree |
| Plant Groups | The kinds of machine and what they are charged out by |
| Plant and Fleet Register | Every machine, each with a maintenance job of its own |
| Plant Charge-Out Rates | The dated rates, so last year's recovery is still readable |
| Plant Meter Readings | The hour meters and odometers |
| Stores and Stock Locations | The stores, the tanks and the mobile locations |
| Stock Catalogue | The items, their units and how an issue is priced |
| Opening Stock on Hand | The opening balance, as a movement |

**Contracts**, after the creditors they are let to:

| Step | What it brings |
|---|---|
| Contracts | Every contract, at the value it was awarded at |
| Contract Variations | What changed, what it cost, and whether it was approved |
| Contractor Insurance and Licences | The certificates, so "missing" becomes computable |

**The cemeteries, the leases and the legal register:**

| Step | What it brings |
|---|---|
| Cemeteries | Every cemetery, including the closed ones |
| Cemetery Sections | The sections, portions and walls |
| Cemetery Plots | Every plot, with its capacity |
| Rights of Burial | Who holds the right to each plot |
| Interments | The burial register, back to the first burial |
| Memorials and Monuments | The stones, their inscriptions and their condition |
| Leases and Licences | Everything the council has let somebody occupy |
| Lease Rent and Charges | The rent, as a dated schedule |
| Legal Documents | The deeds, titles, easements and court orders |

Every one of them has a downloadable template whose own worked example loads,
a guidance note above the mapping screen, a dry run that writes nothing, a
re-run that corrects rather than duplicates, and an undo.

## The five decisions that shaped them

### 1. A water bill is the difference between two readings

Load one reading per meter and the first bill after go-live is either
unbillable or billed from zero, and billed from zero means a resident is
invoiced for every litre that has gone through their meter since it was
installed.

So the readings load as a history, and the consumption, the previous reading
and the number of days between readings are all computed from it rather than
taken from the file. They cannot then disagree with the dial figures. The load
reports how far back the history reaches and names any meter with fewer than
two readings, because that meter cannot produce a first bill.

A reading lower than the one before it is loaded, flagged and not billed. A
dial does not run down, so a drop is either a transposed figure or a meter
nobody recorded replacing another. Refusing it would strand a council whose
twenty years of history genuinely contain one. Billing it would raise a credit
the council did not mean to give. So it loads with an exception against it, the
Readings screen lists it, and a billing run leaves it alone until somebody says
which of the two it was.

### 2. Opening stock arrives as a movement, not as a quantity

Stock on hand in this product is a ledger. The quantity and value on the shelf
are a cache of the movement history, and the Valuation screen reconciles the
two against the inventory control account in the general ledger.

A loader that wrote the quantity straight onto the cache would produce a store
whose figures are right on the day of go-live and unexplainable for ever after.
The cache would not rebuild from its own movements, the Valuation screen would
report a drift equal to the entire opening stock, and nobody would be able to
tell that from a real fault.

So the opening stock loads as an opening movement per item per location, priced
at the cost the council supplied, and the cache follows from it the same way it
follows from a receipt. The three way reconciliation is then true on day one,
which is the only day it is ever easy to check. "Opening balance at go-live" is
a kind of movement in its own right, so a storeman asking where 140 tonnes of
road base came from is told that rather than being shown a stocktake adjustment
that never happened.

A quantity with no cost is refused rather than taken as nil. Forty tonnes of
road base worth nothing drags the average cost of everything already on the
shelf down with it.

### 3. A contract loads at the value it was awarded at

The current value of a contract in this product is a calculation: the award
value plus the sum of its approved variations, maintained by the register
itself. That is the whole design. A contract that has grown by $380,000 can say
which variations it grew by and who approved each one.

A loader that wrote the council's revised figure into the award value would
destroy exactly that. The award value would be gone, the variations would add
on top of a figure that already contained them, and the first approved
variation after go-live would double count itself.

So the file's revised value is loaded as a **check** and never as the value.
The contracts load reports, in dollars, what the variations file has to account
for. The variations load reports whether it did. If the difference goes to nil,
every change of value is explained by a variation with a state and a decision
on it. If it does not, the load says so and names the contracts, and the
difference is one of two things worth knowing apart: a variation that was not
in the extract, or one still sitting unapproved.

A cost variation that changes no money is refused, and so is a time variation
that changes no time. A blank column reads as nil, and nil is a lawful value
change, so without that check a four hundred row variation file whose value
column was never mapped would load four hundred variations that explain nothing
and move nothing.

### 4. A plot's status is computed, never loaded

A plot is occupied because somebody is in it and reserved because somebody
holds a right over it. Both are maintained by the register from the rights and
the interments that exist.

A file that said "occupied" on nine thousand plots, loaded as written, would
give a council a map that looks complete before a single interment had been
loaded. Nobody could then tell the difference between a plot that is occupied
and a plot whose interment was never extracted, which is the most likely thing
to go wrong in a cemetery migration and the hardest to notice. The only person
who finds it otherwise is a family at the counter.

So the file's own status is kept as a check and the interments load reports how
many plots the council called occupied that nobody is in. That check **fails**
rather than warns, and it names the plots, because each one is a burial the
council believes happened and the register cannot account for. Once the old
system is off, the only place that burial exists is the paper.

Two statuses are loaded, because they are decisions about the ground rather
than about what is in it: unavailable, and reclaimed. Both survive everything
the rights and interments do afterwards.

The interment load is deliberately looser than the screen in one way. The
screen refuses to add a fifth person to a four person vault, and it is right
to, because that is a decision somebody is making today. The load does not
refuse it, because it is recording what is already in the ground. The ground is
the fact and the capacity is somebody's record of it, and on a register kept on
cards since the 1880s the record is the thing that is wrong. So the history
loads and the load reports the plots holding more than their capacity says.

### 5. A live lease's rent cannot load without "invoiced to"

`Invoiced To` is the last day already billed, and the rent run raises the next
invoice from the day after it. A charge loaded without one is invoiced from its
effective date, so the first rent run after go-live sends the tenant of a 1998
lease an invoice for twenty eight years of rent.

The load refuses it on a live lease and the refusal names the fix: if the old
system has billed to the end of last quarter, that is the date, and if the
council is starting fresh it is the day before go-live.

A reviewed rent is two rows, not one amount overwritten, so what the tenant was
billed before the review is still readable when they query an invoice.

## The one thing this load deliberately cannot do

There is no cause of death column on the interments file, and that is not an
omission.

A cause of death in this product is read through a permission of its own and
written through a route of its own gated on the same permission, because
entering one is the same authority as reading one. A migration load holds the
migration permission. Giving the interments file a column for it would be that
whole protection defeated by a spreadsheet heading: a cutover officer could
write the most sensitive field in the register and then not be allowed to read
it back.

Causes of death are recorded on the interment screen afterwards, by somebody
who holds the permission. The test suite checks that no loader anywhere in the
wizard offers such a column, and that the route which does write one still
refuses a cutover officer.

## Switching a module off now reaches the wizard

You asked whether the new modules can be switched on and off like the others.
They can, and each of the six has had its own switch on Administration, Modules
since the day it was built. But the wizard was not listening to any of them, and
that turned out to be the more interesting half of the answer.

"Off means off, not hidden" is the rule those switches were built on, and it is
enforced in the authorisation guard rather than in the menu, because a menu is
presentation and presentation is not a control. The wizard fell straight through
it. Its own permission module is Financials, because its landing page is a
finance read, so the guard asked whether Financials was on and nothing else.

Three consequences, and the second is the one that mattered:

1. A council that had switched Water Billing off was still shown five water
   steps in Set Up Your Council, and one that had switched the Registers off was
   still shown nine cemetery, lease and legal steps. Forty three of the seventy
   five steps belong to a module a council can switch off, so a third of the
   wizard was advertising work the rest of the product would refuse to do.
2. `POST /api/migration/load/water_accounts` still answered. A council could
   load six thousand water accounts into a register whose own screens refuse to
   open, which is the worst of the available outcomes: the data is in, nothing
   can reach it, and nothing says why.
3. Nothing told the council any of this.

All three are now closed, and the shape of the fix is the same one the rest of
the product uses:

- **Every dataset names the module it belongs to**, in the same key space the
  guard uses. Forty three of the seventy five do; the rest are the spine, which
  is on for every council.
- **The wizard does not offer a step for a module that is off**, and it says so
  in one sentence at the top: how many steps are being held back, which modules
  are holding them, and that switching one back on returns them with nothing
  lost. A step that vanished silently would leave an operator working from a
  written cutover plan wondering whether the wizard had lost something.
- **Every door refuses**, not just the rail: opening a batch, uploading to one,
  starting it, resuming it, reverting it, posting rows inline, and even
  downloading the template or the field list. The refusal names the module and
  says where the switch is, rather than saying Forbidden, which on a screen that
  worked yesterday reads as a broken product rather than as a decision somebody
  made.
- **Nothing is deleted.** Anything loaded before the switch was thrown is still
  exactly where it was, so a council can switch a module off mid-cutover and
  change its mind.

The suite now proves all of it: that every one of the twenty seven declares a
module, that each names the module whose screens it fills rather than another,
that every module it names has a switch a council can actually reach, that
switching two off removes exactly their fourteen steps and takes nothing else,
that six doors into them refuse an administrator by name, and that everything
returns when they are switched back on.

That last ratchet is the part worth having. A new module arriving with loaders
and no declaration would otherwise be invisible, because its steps would simply
work for everybody.

## The defects this found

Every one of these was found by loading a real file through the wizard rather
than by reading the code, and every one of them would have failed on a
council's own data.

**Eleven vocabularies did not match the registers they write to.** A water
scheme's fund, an account's supply kind, a meter's kind, a reading's source, a
job's level and status, a job code's kind, a machine's charging basis and
status, a plant meter reading's source, a stock location's kind and an item's
valuation method. In every case the loader's list was a near miss, and a near
miss is worse than a wrong one: the value passes the loader's own check,
reaches the database, and the constraint fails the **whole chunk**. A thousand
good rows are lost to one column whose wording nobody checked, and the operator
is shown a constraint name. The register now owns each vocabulary and the
loader copies it, and the test suite loads a real file through every one.

**Opening stock had nowhere to go.** The movement kinds the store shipped with
were the eight things that happen to stock in the ordinary running of a depot.
An opening balance is not one of them, and the closest, an adjustment, would
have been a quiet lie with a long tail: an adjustment dated go-live is
indistinguishable from a stocktake adjustment made in year three. It is now a
kind of its own.

**Three money columns were being sent as whole numbers.** `COALESCE($6, 0)`
looks harmless and is not: Postgres reads the type of the parameter from the
`0` beside it, so an excess rate of 2.65 was sent to a numeric column as an
integer and refused. The symptom was a chunk failure with no row errors against
it, which reads exactly like a database fault, and the value that triggered it
was the only one in the file with cents.

**Two columns that cannot be null were being sent nulls.** A job type's default
margin and a machine's standing charge both have a default of nil in the
register, and an explicit null overrides a default rather than falling back to
it. A council whose extract has no margin column would have lost the whole
file.

**Two statements were reading their own writes and finding nothing.** Creating
each machine's maintenance job and then linking it, and joining up the legal
document supersession chain, were each written as one statement with the insert
in a sub-clause. The statement's own read runs against the snapshot it began
with, so it could not see what it had just created. Both now run as two
statements. The plant one is the worse of the two, because it worked on a
re-run, using the jobs the previous attempt had left behind.

**A work order could not be loaded before its own job.** The register requires
a work order to have a parent the moment it is inserted, and a council's extract
is in whatever order the old system indexed it, so a work order three hundred
lines above its own job could not go in at all. Each child is now born at the
top of the tree and moved under its parent once the whole file is in, with the
parent and the level set in the same statement so the row is never in a state
the register refuses.

**One check could not be true.** The water load's report on accounts with no
meter was looking for a supply kind called "metered", which is not one the
register has, so it counted nil however many meterless accounts a council had.
A warning that is always wrong is worse than no warning.

**The wizard was not listening to the module switches.** Six modules each had a
switch from the day they were built, and the wizard offered their forty three
steps to every council regardless, and let loads into them. Described in full
above.

## The security pass

- A cutover officer, holding the wizard permission and nothing else, can open a
  load for all twenty seven. They write registers, which is what that permission
  is for. They are still refused the staff sign-in loader, which writes accounts
  and roles, and still cannot open Administration.
- A cutover officer is refused the route that records a cause of death, and the
  ordinary interment save cannot set one either. Both halves of that gate agree.
- A resident app token opens none of the staff doors. Thirteen were tried,
  including every migration route, the registers, the contracts, the water
  accounts, the store, the plant and the jobs. Every one refused, and refused as
  an authorisation decision rather than as a crash.
- No load posts a journal. The opening trial balance already carries this money,
  and a second posting of it would be the same money counted twice.
- A module a council has switched off refuses every wizard door into it, by
  name, including to an administrator. Loading a module's data is acting inside
  that module, so it answers to that module's switch.
- The resident privacy rules are unchanged and still enforced: a resident only
  ever sees their own information, and nothing in this work touches the portal.

## What the sweep found

Every staff screen was walked in a browser, including the sixty three that had
never been measured there.

- 298 screens measured of 305 destinations in the menu.
- **Nothing clipped.** No content anywhere in the product is rendered and
  unreachable.
- **Nothing unreachable.** Every destination the menu offers opens.
- The resident app sweep and the resident identity sweep both passed in full,
  including the check that nothing belonging to another resident appears on any
  identity screen.

Four of the new screens carried an explanation of four hundred characters or
more above the content. Those have been shortened to one sentence with the
reasoning put away behind a disclosure that names what is inside it, rather than
deleted: the cemetery dashboard, the register of interments, the legal document
register and the contract types screen.

## How to load it

The order is the order the wizard offers. Each step says what it depends on and
will not let you load it first.

1. The rate roll, then the water schemes, tariffs, accounts, meters and
   readings.
2. The opening balances, then the job codes and types, the jobs, the plant
   groups and machines, their rates and meters, then the stores, the catalogue
   and the opening stock.
3. The creditors, then the contracts, their variations and the contractor
   certificates.
4. The cemeteries, their sections and plots, then the rights, the interments and
   the memorials. Then the leases and their rent. Then the legal documents.

Use the preview on each one first. It runs the same checks the commit does,
writes nothing, and reports the same per row errors, so the preview honestly
promises what the commit will do. Read the checks on the summary afterwards:
they are the sentences worth acting on, and several of them are only easy to
check on the day of go-live.
