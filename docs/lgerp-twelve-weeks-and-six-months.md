# Twelve weeks, and six months

Build `setup-2026-10-26g`

This is the second of the eight you asked for: **companion animals, beyond the
dangerous-dog register**. The register, the registrations, the permits, the
declarations as a process, attacks and nuisance, and the pound. It is on screen
for staff and for residents, and it has a suite of its own.

What was there before was one table hanging off a property file: a dangerous dog
with a name, a breed and a note. Every bit of that is still there and still
reached the same way, from the property action menu, because an officer looking
at a house has to be able to see that a dangerous dog lives there. What it now
does is write the same register the module reads, so the two screens cannot
disagree with each other.

## The five facts the module is built around

**Identification and registration are two different things.** A microchip by
twelve weeks of age, a registration with the council by six months. They are two
obligations with two deadlines, and an owner who is told only "registered: no"
cannot tell which of the two they still have to do. So the register holds them as
two separate facts, the resident app shows them as two separate lines, and the
dashboard counts them separately. A product that treats a missing chip number as
missing data has thrown away the council's answer to the question it is asked
most.

**A lifetime registration is taken once. The permit is the only thing that
expires.** Registration in NSW is for the life of the animal, so a second one is
a council charging twice for the same thing and is refused by name. What recurs
is the annual permit, which a cat that is not desexed and a declared dangerous
dog each need on top of the registration. A renewal starts where the old term
**ended**, not today, so a resident who renews a fortnight late does not get a
fortnight free, and the old term is kept as superseded rather than edited, so the
council can still show what was held when.

**The category decides the fee, and three of the ten are nil.** A working dog on
rural land and an assistance animal are exempt under the Act, and a greyhound
registered for racing is registered with the racing authority rather than with
the council. Each has its own category so the exemption is recorded and
reportable, rather than being a nil amount nobody can account for. An exempt
registration raises **no charge at all**, rather than a charge for nothing that
then sits in a debtors report forever. A category nobody has priced yet is named
as unpriced, which is a different answer from nil and is the distinction a product
usually loses. And a desexed fee on an animal that is not desexed is refused:
that is the error that costs the Companion Animals Fund money quietly, because
the animal pays the lower figure and nothing anywhere looks wrong.

**A declaration is a process, not a checkbox.** A notice of intention stating the
grounds, a real period in which the owner may object, the objection recorded
because the council has to consider it, and only then the declaration. Declaring
inside the objection period is refused, with the reason in the sentence the
officer reads, because a declaration made that way is set aside on appeal with
costs. From the declaration the control requirements run: the enclosure, the
collar, the signage, the date desexing is required by. A notice of intention is
deliberately **not** counted as a declared dog on the property file, because
while the owner can still object there is nothing to warn the next officer about.
An appeal to the Local Court is recorded on the declaration, and a declaration
set aside stops being a declaration while the row itself stays exactly where it
was, at its new stage.

**The holding period is not the council's.** Seven days for an animal that cannot
be identified, fourteen for one that can, because an owner who can be told their
animal is here has to be given the chance to claim it. A council may hold one for
longer, which is its own decision, and may not hold one for less, which is not:
the settings screen refuses a figure under the floor and says which section puts
it there. Identifying an animal after it arrives **lengthens** its clock and can
never shorten it, which is the defect that destroys somebody's dog on day eight.
Nothing irreversible happens before the period runs out, with one exception, and
it is the Act's own: euthanasia on veterinary advice, which requires the vet to be
named. An animal destroyed with nobody named as having authorised it is refused,
because that is the record an audit stops on.

## What a council can do with it

A counter officer adds an animal to the register, records its microchip number,
registers it under the category the Regulation sets and takes the money, renews a
permit, works the renewals-due list, and takes an attack or nuisance report. A
ranger serves a notice of intention, records an objection, makes the declaration
once the period has closed, records what they found at the enclosure, revokes a
declaration with a reason, and records an appeal and what the Court did with it.
At the pound: seizes an animal, scans a chip and has the owner found from the
register with nobody typing a name, notifies the owner, quotes and takes the
reclaim fee, and records exactly one outcome. The annual return is counted off the
records rather than typed, and it carries the sentence about what it is in its own
response.

A resident, in their own app, sees their own animals and nothing else: what each
one is, whether it is identified, whether it is registered, when any annual permit
expires, what is owed, and the council's own wording about the register the
council does not run. They pay a registration by card, in full, and are given a
receipt number. They do not see an attack report, because it names somebody who
was hurt and very often a child, and none of that is the dog owner's to read even
about their own dog. They do not see the pound either: an animal in a pound is a
conversation to have with a person, and a row saying "held until the 14th" with no
telephone number on it is worse than no row at all. So what the detail screen
carries instead is the pound's name and its number.

## Three authorities, not one

Keeping the register, making a declaration and deciding a seized animal's
outcome are three different jobs in a council, and each of the last two is a
delegation rather than a rung on a ladder. `animals.declare` makes and revokes a
declaration, which has an appeal to the Local Court attached. `animals.impound`
seizes an animal and decides its outcome, which includes destroying it.
`animals.config` sets the holding periods the Act puts a floor under. A counter
officer holds view and edit, and can register a dog, renew a permit and take an
attack report without any of the three.

That separation is in the route decorators rather than in a screen that remembers
to hide a button, and the suite proves it against a real role: an account that can
add an animal to the register, which is its job, and is refused the declaration,
the seizure and the settings. The positive half of that assertion is the
load-bearing one, because a test that only proves refusals would pass just as well
against a role that could do nothing at all.

## What is a seam, said plainly

**LGERP does not transmit anything to the NSW Companion Animals Register.** Since
2006 that register has been the Office of Local Government's, and a council
transacts on it rather than holding it. What this product does is **record** a
lodgement: which registration or declaration was entered on the CAR, by which
officer, when, and the reference the OLG's system gave back. There is no
connection, no agency credential and no file in anybody's format.

A change of owner is the single commonest thing that has to reach the Register,
and it is the point at which an officer would otherwise forget, so recording a
transfer flags it in the response. The transfer itself keeps both names in the
animal's history, so the council can still say who held it when.

It says so where it is read: in the animal's own history line, in the service for
the next person who reads the code, in the wording a resident is shown, and in the
annual return's own response, so a figure cannot travel without its caveat. Same
reasoning as the penalty notice seam in the delivery before this one. A status
that reads as compliance with nothing transmitted is a false record unless the
product says which of the two happened.

## The parts that are not the module

**Documents:** the registration certificate, the photograph taken at the pound,
the vet's certificate, the enclosure inspection photographs and the notice of
intention as it was served are filed against the animal with the retention a
records manager has decided, rather than being documents nothing in the council
has sentenced. The pound photograph matters more than it sounds: it is how an
owner identifies their animal before they drive across town.

**Records classification:** the map ships with a placeholder row carrying the
authority and its reading, and no disposal class, which is the rule for every
register in this product. A sentence that arrives in a seed is a sentence nobody
made. The reading names the three authorities this one register falls across, and
the trap between them. FA450-02.03 "Companion animals" is registration and
identification, kept until reference use ceases. FA450-02.02 "Management of
programs" is the pound, and it is the one that is not discretionary: its scope
names the collection, impounding, destruction or sale of stray animals and the
records of searches for owners, at a minimum of five years after action completed.
FA450-02.04 is the daily operational paper. And the dangerous dog enclosure is
somewhere else again: FA450-17.02 "Inspections and investigations" names
certificates of compliance for dangerous and restricted dog enclosures in terms,
at seven years. A council that maps all of this to one of them has quietly decided
something about the rest of it.

**Privacy:** the sentence is that the animal is not the person. A microchip
number is the council's answer to questions about a **dog**: was it registered,
was it ever declared dangerous, was it the one in the pound. None of those is a
question about the owner. So on an erasure the animal, its breed, its microchip
number and its registration survive, and what goes is the link to the person and
the address it was kept at. A declared dangerous dog is the exception and keeps
its owner, because the control requirements on a declaration bind a person. An
attack report is kept and is reported for an officer to decide on record by
record, because it names somebody who was hurt who is usually not the person
asking to be erased, it is reportable to the Office of Local Government, and it is
the evidence a declaration rests on if it is appealed. The pound record keeps the
names on it for the same reason an audit asks for them: who the animal was
released to, who authorised a destruction, and which vet advised it.

**Setting it up:** declared as an import through the generic loader rather than a
one-click one, with the reasoning written out where the onboarding ratchet
requires it. A council's local animal register is a working copy of somebody
else's register, so the right first move at cutover is a current extract from the
OLG brought in through the generic import, mapping microchip number, species,
desexing and owner. A one-click loader would imply the file was the council's own.
The registration figures are entered in Fees and Charges from the current
regulation, per financial year, including the ones that are nil, because entering
a nil figure is how a council shows an exemption was deliberate rather than
forgotten. The pound and the declarations are never loaded at all, for a stronger
reason: an impounding record asserts that this council seized an animal on a day
and did one specific thing with it, and a declaration asserts that it served a
notice, considered an objection and made a statutory decision with an appeal
attached. Neither can be imported and then stood behind.

## What is next

Six to go, in the order you listed them: orders and notices; food and health
inspections; pool barriers and fire safety statements; sundry-debtor dunning; the
contributions works schedule; and tenders. Each one its own delivery.
