# Proving who you are, and paying for it

Build `parking-2026-10-22c`

The four things the last delivery left out are here, and so is the worked example
you asked for: Woollahra's own addresses, zones, fees and rules, set up in the
system so you can drive the whole thing against a real council's published
scheme rather than against rules invented to suit the code.

## 1. How a resident proves who they are

This is the piece everything else waited on, and the design turns on one
distinction I want to state plainly before describing it:

**An identity check proves who somebody is. It does not prove where they live.**

Verifying a driver licence tells a council that the person holding it is that
person. It says nothing about the address they are applying for. A council that
treated the first as the second would be issuing resident parking permits to
anybody with a licence. So the module keeps the two apart and never lets a
screen blur them.

### A catalogue, not a vendor

Identity is built the way the payment gateways are built: a catalogue of
providers, each declaring in words what it can prove, what it cannot, and what
it costs. The council picks one and enters its own credentials. Nothing calls
anybody until it does.

- **Simulator.** The default on a fresh install, and switched off. A council can
  walk every screen, run a check, see the result and train its counter staff
  before it has a contract with anyone. Every simulated answer says **SIMULATED
  CHECK** on itself, and a simulated check never settles an address, because it
  proved nothing. It also **refuses a name that does not match the record**: a
  simulator that always says yes teaches staff that the check always says yes.
- **Document verification gateway.** The real integration, through a gateway
  service provider, which is how every Australian identity product reaches the
  Commonwealth's Document Verification Service. It can check licences,
  passports, Medicare cards, visas, citizenship and birth certificates, and
  critically it can check **address details against the Australian Electoral
  Commission**. Enrolment is compulsory, so this is the one provider in the
  catalogue permitted to prove residency, and it is the answer to the tenant who
  leases rather than owns and is therefore nowhere in the rates record.
- **Document and selfie.** A no-contract provider for a small council. It proves
  identity and is explicitly marked as unable to check an address.
- **Counter.** An officer reading a document across a desk, recorded the same
  way as an electronic check so the register has one shape.

**A council cannot configure a capability its provider has not got.** Telling
the module that a document-and-selfie check verifies an address is refused by
name, and so is telling it that such a check proves somebody lives at a
property. The database refuses the same combination independently, so a screen
is not the only thing standing in the way of a permit issued on nothing.

Staff set this up in **Parking Permits, Identity Checks**. The credential is
sealed by the same vault that holds the payment gateway credentials, and the
settings screen is never handed it, because the query that builds that screen
does not select the column.

### What the council keeps, and what it does not

This is the most important paragraph in the delivery. A parking register that
also held every applicant's licence number would be the single most attractive
thing in a council's database to steal, and it is exactly what a feature like
this grows into if nobody decides otherwise.

The check record holds: which provider, verified or refused, which kind of
document, the **last four characters** of it, five booleans (did the name match,
the date of birth, the address, which property it settled, who ran it), the
provider's reference, and the provider's own sentence. There is deliberately
**no column at all** for the document number, the date of birth, the name or the
address. The table cannot hold them, so no future change can quietly start
writing them, and the test asserts the absence against the catalogue rather than
against the code. A failed check does not put what the applicant typed into a
log file either.

A **provider that cannot be reached is an error and not a refusal.** The
applicant is told "this is not a refusal and it is nothing you did", because the
alternative is a resident who thinks their licence has been rejected when the
truth is that a gateway was down.

### Where it sits in the ladder

The module already proved residency three ways, in order of what a council
already has: its own **rates record**, its own **tenancy or property register**,
then an **officer reading a document**, then a **code posted to the address**. An
address confirmed by a provider that reads a register of where people live now
slots in as a tier of its own, and only if the council has told the module that
provider's address check proves residency. Everything below it is unchanged, and
a council with no identity contract loses nothing.

A resident erasure reaches the check record: the link to the person and the last
four characters go, the provider's sentence is swept of the name a refusal
usually quotes, and what was proved, when, by whom and under which reference
survives, de-identified, because a permit issued with no officer reading anything
is a decision an auditor may ask about.

## 2. Editing a permit the council has already issued

You were right that this was missing, and the answer is in two halves, because
what a holder may change depends on whether the council has issued it yet.

**Before it is issued**, the application is the resident's. They can edit it in
the app and nothing they saved is dropped, which is the draft rule this product
has had to learn more than once. They can also withdraw it, which frees the
household's entitlement so they can lodge a different one.

**After it is issued**, the permit is the council's record of a decision and
money it took, so the resident does not edit it. What they can do is the thing
you actually described: **they bought a new car.** The app has a "Change the
vehicle on this permit" action. The new plate goes on, the old link is **ended
rather than deleted**, and the permit number, the dates and the fee are
untouched. Ending rather than deleting matters: an infringement contested next
March is a question about what was covered in February, and the register can
still answer it.

Everything else on an issued permit goes through the council, where it belongs:
an officer can amend it, suspend it, unsuspend it or cancel it with a reason the
holder is shown. A resident trying to withdraw an issued permit is refused, and
the refusal says who to ask rather than just saying no.

## 3. Paying for it

The resident's permit card used to say "$81.00 is to pay and the permit is
issued once it is" and offer no way to pay it. That was the gap.

The card now carries a **Pay $81.00 now** button that takes the resident to the
payment screen, through the **same** fee ledger, card handling, surcharge
calculation and receipt as every other thing a resident pays for in this app.
There is no second payment path for parking. A council that has configured
BPOINT, PayWay or NAB Transact is already configured for this.

Two notes on how it works:

- **Before or after issue, whichever the council chose.** Some councils take the
  money up front and issue on payment; others issue and invoice. The permit type
  decides, as it did already, and the button follows the fee rather than the
  status.
- **Paying asks which module the permit belongs to.** Parking has its own switch
  now, so a council running parking with the general permit register switched off
  has residents who can apply, be issued and pay. That was a real hole: the fee
  route was gated on the permit module alone.

A resident still cannot read another resident's permit through the fee route, and
the suite now asserts that specifically, because the route parking borrows is the
permit module's own.

## 4. Visitor permits are not resident permits

You are right, and the module was modelling them as though they were.

A visitor permit is a **book of single-day passes**. The resident buys a book,
and on a day a visitor is coming they activate one pass against a plate, for that
one day. It is not a twelve-month entitlement with a vehicle on it.

What changed:

- **A book has a size, and the size has a price.** Woollahra sells five, ten and
  twenty-five at $21, $41 and $98. The resident picks the size when applying and
  is shown the price for that size, out of the same price list staff maintain.
  The module used to price a visitor book the way it prices a resident permit, by
  which of the household's permits it is, which is the wrong number entirely.
- **A size the council does not sell is refused by name** rather than priced by
  guesswork.
- **The yearly ceiling is separate from the book size.** Woollahra allows
  twenty-five visitor days a year per property **however many books are bought**,
  so those are two different numbers and the module now holds both. The resident's
  balance screen says how many are in the books they hold, how many they have
  used, how many are left, and, when the ceiling is what is stopping them, says
  so in a sentence instead of showing a number that will not move.
- **A pass cannot be activated for a day that has passed**, which would otherwise
  be a way of undoing a parking ticket.

## 5. Told before it runs out

A permit thirty days from expiry gets a notice, through the same notification
path as every other thing this system tells a resident. It is **recorded on the
permit**, so the resident is told once rather than every night until it expires.
A **suspended** permit is not told cheerfully to renew, which would contradict
what the council has just done to it.

It runs off the nightly sweep that already corrects overdue permit statuses, so
a council configures nothing. There is also a staff route to run the pass by
hand, for the council that has just switched the module on mid-year or found its
mail queue had been stopped for a fortnight. It is the one pass either way, so a
permit already told is not told twice.

## 6. Woollahra, set up end to end

For testing, the demo data now contains Woollahra Council's published scheme,
taken from the council's own pages:

- **Nine suburbs and sixteen streets**, with **sixteen properties** numbered
  `WOOL-0001` upward: Iluka Street and Manion Avenue in Rose Bay, Glenmore Road
  in Paddington, New South Head Road in Edgecliff, and so on.
- **The eighteen named permit zones** Woollahra publishes, mapped to those
  streets.
- **Two published ambiguities, left in deliberately.** New South Head Road is
  published in two Edgecliff zones and Glenmore Road in two Paddington zones. An
  application against either is reported as ambiguous and the resident is asked
  which zone, rather than the module guessing. That is the behaviour, and setting
  up a fixture that avoided it would have been testing nothing.
- **The published fees**: resident $81 for a first permit and $219 for a second,
  with pensioner rates of $35 and $40.85; visitor books at $21, $41 and $98; the
  carer permit.
- **The rules**: twelve months from processing, a six-month minimum lease for a
  tenant, vehicles over three tonnes excluded, trailers excluded, twenty-five
  visitor days a year per property.
- **The Rose Bay exception.** In Elanora Road, Iluka Street and Manion Avenue a
  resident permit is only issued where the property has no off-street parking. A
  property there **with** a garage is refused in the council's own words; the same
  property **without** one is eligible for one permit at $81, proved from the
  rates record with no officer involved.
- **Twelve document kinds** Woollahra accepts as proof, with its guidance beside
  each and how recent each has to be.

Two things I could not establish, recorded in the seed itself rather than
smoothed over:

- The visitor and carer fees are published as applying **to 30 June 2026**, so
  they are last financial year's. The current figures will need checking against
  whatever Woollahra has adopted since.
- Whether "twenty-five per year" means a calendar year or a financial year is not
  resolvable from the published pages. The conditions document that would settle
  it refuses automated readers. The module holds it as a named period with a start
  and an end, so either reading is a configuration rather than a code change, and
  the demo data uses the financial year.

## Four defects this work turned up

Worth naming, because none of them was in the brief and two were live.

**The street-to-zone table's uniqueness check never fired.** A whole-street
mapping has three NULL columns, and NULL is not equal to NULL, so the constraint
let the same street be added to the same zone again and again: the demo database
had accumulated **fifty-four duplicate rows**. Collapsed, and the constraint now
treats NULLs as equal, so a council clicking "Add street" twice gets one row
instead of two.

**The fee table's uniqueness check blocked the book prices.** Three book sizes
are all the household's first permit, so they collided on a constraint that
assumed a fee is identified by its sequence. Split into two, one for sequence
fees and one for book sizes.

**A new permit type went to the top of every council's list.** The Woollahra
types were added without an explicit sort order, took the column default of
zero, and sorted ahead of the entire existing list, so the first thing a resident
was offered on the apply screen was another council's resident parking permit.
Worth saying because of how it was caught: it was not caught by anything watching
permit types. It was caught by the resident portal suite, which lodges an
application against whatever the first active type is, and got one that requires
a property. A fixture reaching for "the first row" is how a seeding mistake
becomes a visible defect, and this one was visible.

**The module switch ratchet had a hole in it.** The check that proves every
module in the catalogue can be switched off parses the catalogue, and its parser
could not see an entry that opens with a comment, so parking fell straight
through it. Widened. That was the ratchet failing to ratchet, which is worse than
the thing it was watching for.

## In the zip

Gate green, 113 suites, 0 failures. The parking suite is at 255 checks, up from
215, and the rest of the ratchets were re-run against all of it: route coverage,
the resident security sweep at 440, the erasure suite at 332, the staff
navigation walk, the module switch, the cutover loaders, the resident module
sweep and the record file checks.

Start as always, with the old server window fully closed first:

- `Start.bat` for the API on :3000 and the staff app on :5173
- `Start-Resident-App.bat` for the resident app on :8081
- `http://localhost:3000/health` should show `parking-2026-10-22c`
