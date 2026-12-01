# Parking permits

Build `parking-2026-10-22a`

You asked for a comprehensive parking permits module: residents applying through
the resident app, modelled on Woollahra's requirements, better than vPermit,
with identity verification so a resident can prove they live at the property,
permits issued through the app, and a staff side where a ranger can confirm an
issued permit is valid for a vehicle. Visitor permits, and room for the other
types a council will want.

This is that module. It is in Permits & Approvals, which is the one thing worth
saying first, because it is also the argument for the whole design.

## The one advantage nothing on the market has

Every standalone parking permit product begins by asking the applicant to prove
they live somewhere, because it has no idea. It has no rates record, no
ownership register and no occupier links. So the resident uploads a driver's
licence and a utility bill, somebody reads them, and a fortnight later a permit
arrives.

A council already holds all of it. In the commonest case by far, an
owner-occupier applying for a permit outside their own house, the answer is in
the database before the resident has finished typing. So LGERP asks its own
register first, in order of strength of evidence:

1. **The rates record** names them as owner or ratepayer, currently. The
   strongest, because a council's rates record is maintained against the Land
   Registry and is the thing it sues on.
2. **The property register** holds them at the address as a tenant or occupier.
   Weaker, because occupier data is patchier, but still the council's own record
   rather than the applicant's assertion.
3. **Documents**, read by an officer. The weakest, and the only one every other
   product has.
4. **A code posted to the property.** The one address check a forged PDF cannot
   beat, because it tests possession of the letterbox rather than possession of
   a file. It costs a letter and a mail run, so it is available per permit type
   rather than being the default.

Woollahra's own page describes doing the first of those by hand: "We will verify
your rates information; no need to attach it." The difference here is that it
happens in about a second, while the resident is still on the form, so they are
never asked for a document the council did not need.

The fourth tier was the one worth the extra work. The code is six digits,
**hashed** and never stored readably, compared in constant time, limited to five
attempts and expiring after twenty-one days. The officer preparing the letter is
shown it once. An old letter found in a drawer is not a permit.

### The role that proves it is a residency check and not a document shuffle

`proveAddress` accepts the register as proof only where the person's role at the
property is owner, ratepayer, tenant, occupier or resident. It does not accept
**agent** — which it did when it was first written, and that would have proved
residency for every property on a real estate agency's books. An agent now falls
through to documents like anybody else.

## What a resident sees

Three screens in the resident app, under Permits.

**Apply.** The answer comes before the form, which is the point. Pick your
property and the kind of permit, and before anything else is typed the council
says whether the address is in a permit area and which one, how many permits the
**household** may hold and how many it already has, what this one would cost at
the right tier, and how the address will be proved. Every refusal carries the
council's own sentence, because "not eligible" is a door and this module's whole
argument is that a council knows enough to give a reason. The three questions a
council's rules may turn on — off-street spaces, lease end date, concession —
are each drawn only where this council's rule for this area makes the answer
matter.

**The digital permit.** The permit code large, the vehicle, the area, the sign
wording, the dates, and one sentence composed from the whole state saying what
to do next. A permit screen that says "pending" and nothing else is a telephone
call. It also says, in as many words, that there is nothing to print: a parking
officer checks the registration number and sees the permit.

**The three things that otherwise mean ringing the council**, all done from the
permit: change the vehicle, send the document the council asked for, type in the
code it posted. For a visitor permit, activate a day.

## The code that is on the permit, and the code that is not

The display code is **public** by design. It is printed large on the resident's
screen, it goes on anything the council posts, it goes on an infringement, and a
resident reads it down the telephone. It identifies the permit and proves
nothing.

The check code is separate, and it never leaves the server. A scheme where the
number printed on the permit is also the secret that validates it can be
defeated by a photograph of a windscreen. The two codes are separate columns in
the schema for that reason, the resident app never receives the second one, and
the release gate asserts that it does not.

## What replaces the scratch card

This is the single biggest improvement available in the whole module, and it is
worth being blunt about why.

A scratch-card visitor permit **cannot be checked by anybody**. A ranger looking
at one through a windscreen can see that a date has been rubbed off, and nothing
else: not whether the card was issued to that property, not whether it has been
photocopied, not whether the same card is on three cars in three streets.
Councils know this and accept it because the alternative used to be nothing.

Here a day is **activated** from the app for a date and a registration, and the
activation is a row. Which means the ranger's plate check answers it like any
other permit; the same pass cannot be on two cars, because activating it names
one; a photocopy is worth nothing, because the paper was never the permit; and
the quota is counted by the database rather than by the resident's memory of how
many they have scratched.

The book is still a purchase, because that is what councils sell (Woollahra:
lots of 5, 10 and 25, with 25 the yearly ceiling), so a book is a permit with a
quota hanging off it and the money runs through the permit's own fee ledger. A
day that has not arrived can be given back to the allowance; a day that has
passed cannot, or the allowance would never run out.

## The ranger, and what the ranger is not shown

One screen, `parking.enforce`, and nothing else. A registration number in a box
the size of a thumb, a state, and the area the officer is standing in. The
answer is one of six, each named rather than collapsed into valid or invalid:
valid, valid on a visitor pass, wrong area, expired, suspended, no permit. A
resident with an expired permit and a resident with no permit are different
conversations at the kerb, and the ticket may be different too.

Naming the area makes the answer stronger rather than weaker: a permit current
for a different zone is reported as the wrong area, not as valid.

**The answer carries no person.** It is built field by field from an explicit
allow-list — permit type, code, area, sign wording, plate, state, make, model,
colour, dates — so there is no name, no address, no household and no other
permit on it. A column added to the permit tables next year cannot reach an
officer's handheld because somebody forgot to exclude it.

The seeded `parking_officer` role holds `parking.enforce` and nothing at all
besides: not the permit register, not the applications, not the residents'
uploaded documents. That is deliberate and it is the opposite of how these
systems are usually sold, where an enforcement contractor is given a council
login and the login can read the ratepayer register.

**Every check is recorded** with the officer, the time, the area and the answer
the system gave — the answer, not the current state. A permit suspended this
morning does not change what an officer was told last week. That record is what
answers a contested infringement, and the register says so on itself.

## Where it lives for staff

Seven screens inside Permits & Approvals, because parking is part of that module
on the server and one module switch governs both. Two switches that could
disagree is how a module comes to be half on.

- **Parking Dashboard.** Six figures, counted by the database. One of them
  exists on no other parking system: *letters to post* counts the verification
  codes that have been raised and never marked as posted. Each one is a resident
  waiting for a letter that does not exist, and nothing on any other screen
  would ever show it.
- **Parking Permits.** The register, filtered the way a parking officer actually
  asks: one box that takes a plate off an infringement, a permit code read down
  the telephone, a name or an address. A plate typed with spaces or dashes finds
  the permit, because the normalising comparison is the only one in the module.
- **Address Verification.** Only the applications the council has to decide
  reach this queue. Each document gets its own outcome, so "the lease was fine
  and the bill named somebody else" survives as two facts rather than one
  refusal nobody can unpick a year later. Verifying requires a basis; refusing
  requires a reason, and the applicant is shown it.
- **Check a Registration**, and **Registration Checks** — the log.
- **Permit Areas & Streets.** Where a council draws its own scheme.
- **Parking Permit Rules.** Area exceptions and fee tiers.

## The parts of the design that are not obvious

**The entitlement belongs to the dwelling, not the person.** Two people at one
address share one household's entitlement. That is the rule in every scheme and
it is unenforceable if the permit is counted against the applicant. A lodged
application counts against it too, because a resident who can lodge four
applications and have them all assessed has defeated a maximum of two, and the
officer assessing the fourth would be the first to find out.

**Which permit of the household this is, is stored and not recomputed**, because
the fee depends on it. Woollahra charges $81 for a household's first permit and
$219 for its second; a permit whose sequence was recalculated later would be a
permit whose price changed.

**A vehicle is a record, not a field.** So "one permit per vehicle" is a
council-wide fact rather than a per-permit one, and the plate is stored twice:
as the resident typed it, and normalised, with a database constraint tying the
two together. "AB-12-CD" and "ab12cd" are one vehicle and must not become two
records with one permit each, which is how one-permit-per-vehicle is defeated by
a keyboard.

**A vehicle change is dated history, not an overwrite.** The ranger's question at
the kerb is "is this plate covered now"; on a contested infringement it becomes
"was it covered at 2.15pm last Tuesday", and only a dated link answers the
second. The second one is the one that goes to court. The change also records
why, because "sold the car" and "fixed a typo" are different events.

**An ambiguous address is reported, not guessed.** A street that belongs to two
permit areas is a thing councils really have. LGERP says so and asks, rather
than placing the resident in whichever area the query happened to return first —
a resident put in the wrong zone holds a permit valid where they do not park and
invalid where they do. The area register counts the street mappings a council
described in words rather than numbers, so unfinished setup is visible as a
number instead of surfacing one application at a time.

**The counter is not a second, laxer scheme.** An officer at the desk can assess,
apply, activate a visitor day, give one back and change a vehicle for somebody
who rang in — and gets exactly the same refusals the app gives. A visitor day
activated at the counter is recorded as a counter activation with the officer on
it. A scheme that only works for people with a smartphone is not a scheme a
council can run.

## Setting a council up

Four new steps in Set Up Your Council, at 7.61 to 7.64: the areas, the streets
in each area, the area exceptions and the fee tiers. The streets are the reason
this exists — a council with four permit areas has every street in its inner
suburbs mapped to one of them, by house-number range and sometimes by side of
the road, and that schedule is attached to its parking policy today. Four
hundred lines is not a thing anybody keys on the one dataset where a wrong row
means a permit valid in the wrong street.

The loaders refuse or report the four things that go wrong:

- a **house-number range with only one end**, which reads as part of a street to
  a person and as the rest of the street to the matcher. Refused, with the
  sentence saying what to do instead;
- a **whole street in two areas**, which makes every address on it ambiguous.
  Loaded, because councils do divide streets, but counted and named;
- an **area with no streets**, which looks like finished configuration on every
  screen in the product and can place no address at all. Reported as a failing
  check;
- an **exception that refuses and says nothing**, because the resident is shown
  that sentence. Refused.

The permit types themselves stay on the staff screen. A council has one to four
of them and each carries fifteen rules that are decisions rather than data,
which is a thing to set on the screen that explains it rather than to describe
in a flat file. The loader file says so, so nobody wonders which step they
missed.

## Privacy

A resident sees only their own permits; every portal read and write is scoped on
the server to the signed-in resident's own customer id, and to a property on
their own account where one is named. The app never sends a customer id and the
server would not read one if it did.

A refusal because the household's entitlement is already used names no other
person: not the other holder, not their vehicle, not their part of the address.
The ranger's answer names nobody at all.

A residency document is filed on the permit's own file, under the permit
register, so it is described, classified and sentenced for retention like every
other document in the product rather than landing in a register no mapping
screen has ever offered. It goes through the one uploader, which refuses the
file types the rest of the product refuses, checksums the plaintext before
anything is written, and is reached by the erasure plan through the evidence row
— so it does not outlive the account that supplied it.

## What is deliberately not here

No integration with Transport for NSW and no registration lookup. The council is
told the plate by the applicant and the make, model and colour are what let an
officer see that a permit belongs to the car it is on.

No automatic infringement. The plate check answers the enforcement question and
records the answer; writing the ticket is the officer's own system and their own
decision.

No windscreen label and no printable permit. That is the design, not an omission,
and the resident's screen says so.
