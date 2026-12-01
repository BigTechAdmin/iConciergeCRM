# The permit this address can hold

Build `setup-2026-10-26a`

Five things from your screenshots. Four are done and working. The fifth,
BPoint, is as far as I can honestly take it from here, and the part I cannot
finish is one line of typing rather than any more building. That is the last
section and I have not buried it.

## 1. Two councils in one dropdown

You were being offered "Resident parking permit (Woollahra)" **and** "Resident
parking permit", and asked for the suburb to come out of the name. The suburb
was not the problem, it was the symptom: every permit type in this product
applied **everywhere**, so a resident was shown every type the council had ever
configured, and the only way to tell two identical ones apart was to put a
suburb in the name of one. That reads, to a resident, as a council that does not
know which permit applies to them.

A permit type now says which **areas** it is issued in, and the resident is
offered only the permits their own address could actually hold. At your
Woollahra property you now see three entries; at an Armidale one you see that
scheme's four. With the areas doing the telling apart, the names no longer have
to, so they are gone: it is "Resident parking permit" at both.

Two things about how it is set up, both deliberate:

- **No areas means every area.** A council running one scheme configures
  nothing and keeps working. A council that adds an area later does not silently
  stop issuing permits in it.
- It is **not** the same as an area exception. An exception says the rule is
  different in these streets, which is what Rose Bay is. This says the permit is
  not issued there at all, which is what two schemes in one council is.

The officer sets it on the parking rules screen, in the same drawer as the rest
of the type's rule, as a list of tick boxes.

## 2. Proving who the person is

The feature was built, tested and shipped, and **nothing had switched it on**.
`is_active` was false, which is the correct default for a real council because
an identity check costs money per query. The consequence in a demonstration
install is that the resident app asks "is there a check available here", is told
no, and draws nothing at all. You looked at the apply screen, saw no way to prove
who you are, and reasonably concluded it did not exist.

Three changes:

**It is switched on in the demonstration install**, as the gateway provider that
can check both a document and an enrolled address, in **simulator** mode. Nothing
is sent anywhere, nothing is charged, nothing is proved, and every answer says so
on itself. A real council still installs with it off and turns it on when it has
an arrangement with a provider. The suite now asserts both halves separately, so
neither can drift.

**It is offered on the apply screen**, before anything is lodged, which is the
moment it is worth something. The assessment reads a standing identity check when
it works out how the address will be proved, so a tenant who verifies first is
told "you are done" instead of "upload a lease and wait for an officer". Doing it
afterwards works and saves them nothing. It was only ever offered afterwards.

**A defect it exposed.** The identity tier is the newest of the five ways an
address gets proved, and the resident-facing wording had never learned about it.
A resident proved by an identity check, who needed to upload nothing at all, was
told they would "need to upload **0 documents** showing you live there". The one
tier whose whole value is being finished in seconds was the one that read as
broken.

What the council keeps from a check is unchanged and worth repeating: five
booleans, the provider's reference, the last four characters of the document and
a sentence. Not the number, not the date of birth, not an image.

## 3. Editing and deleting a permit from the register

Both are on the row menu now. Editing was previously only reachable by opening
the permit first, and deleting did not exist anywhere at all.

**Edit** means amend the application, which is what the register is mostly made
of, and it is offered only while the council is still assessing. Once a permit is
issued, the things that can change are the vehicle and the suspension, and each
has its own action inside the permit with its own dated history. The menu hides
what this row cannot do rather than offering a dead entry.

**Delete is not cancel**, and the difference is the whole design:

- Cancelling says the permit existed and has stopped. The record of the
  council's decision survives, the plate check answers correctly, the money stays
  on the file.
- Deleting says it never happened, and there is exactly one case where that is
  the truth: an application keyed against the wrong resident, the wrong property,
  or keyed twice.

So it **refuses** three things, each protecting a fact the council has to be able
to produce, and each refusal says what to do instead: a permit somebody has
**paid for**, a permit an officer has **checked a plate against**, and a permit
that **was issued**. It needs a reason, it sits behind system configuration
rather than ordinary casework, and the deletion is kept in the audit trail with
the whole record, the officer and the time. "Deleted" means gone from every
screen and every count, not gone from the record of what staff did.

## 4. Deleting a registration check

This one needed thinking about rather than just adding. That register's whole
argument is that it holds **what an officer was shown** at the moment they
looked, so a contested infringement is a record rather than an argument. The
person with the strongest motive to tidy it is the officer whose check is being
questioned.

So the row leaves the list an officer reads, and nothing is lost. The deletion
lands in the audit trail with the entire check. The **reason** is written onto
the row immediately before the delete, in the same transaction, so the trail
holds that too: an audit log can say what was removed and by whom, and only this
can say why.

It is behind **system configuration**, not the enforcement permission. An officer
at the kerb creates checks all day and cannot remove one. That separation is what
makes the register worth anything.

### And the trap that attaching an audit trail found

Putting those two registers under the audit trigger broke parking applications
outright, and the way it broke is worth telling you about. The audit function
read the record id out of a column called `id` and nothing else. Every table it
had ever been attached to had one, so the assumption was invisible, until this
one, whose key is `permit_id` because a parking permit **is** a permit rather
than having one.

It did not refuse clearly. It wrote a null, a constraint on the audit table
raised, and what the resident saw was their application failing with "Something
went wrong". An audit trigger that breaks the thing it is auditing is the worst
possible failure for a safety feature, and the next person to attach it to a
table with a different key would have met exactly the same thing. It now falls
back to the table's primary key, and a table with neither says so in one sentence
naming itself.

## 5. BPoint

Here is where I have got to and where I have stopped.

**It was already the default**, and still is: the resident app pays through
whichever gateway is marked default, and that is BPoint. What it had never had
was a merchant number or a username, so "the default gateway" meant the default
simulator.

**The merchant number and the API username are now configured**:
`DEMONSTRATIO2112` and `BPointTest`, with the BPoint endpoint. Neither is secret,
neither can take a cent on its own, and both are exactly the kind of thing that
should already be filled in.

**I have not put the password in.** That is a decision and I want to be straight
about it rather than have you find it. It is the credential that can take money
from a resident's card through the council's merchant facility. Writing it into a
seed file would put it in plaintext inside every copy of this zip, in every
backup of every database that seed ever runs against, and in the console output
of anyone who runs the seed with logging on. This product seals every other
credential it holds with a key kept outside the database, and a seed file cannot
seal anything, because that key is generated per install. You are taking BTC
through ISO 27001 and I do not think you would thank me for it.

So there is **one step left**, and it is one paste: Administration, Payment
gateways, BPoint, Edit, put the password in the Password field, Save. The screen
now names what is still missing on each gateway rather than leaving a
half-configured one looking identical to one nobody has touched.

**What I did verify.** The authorisation string you gave me decodes to exactly
what this product's BPoint adapter builds: `BPointTest|DEMONSTRATIO2112:` and the
password. The pipe between the username and the merchant number is BPoint's own
convention and the commonest thing to get wrong in that integration, and it
matches character for character. That was the single most likely thing to be
broken and it is not.

**What I could not verify.** I could not make a live call to BPoint from here.
The sandbox I build in blocks outbound connections to bpoint.com.au, so I will
not tell you I tested something I did not. Rather than leave you in the same
position, there is now a **Test the connection** button beside every gateway. It
sends no card and moves no money: it signs in, reads nothing of consequence, and
tells you which of four things is true, because they have four different fixes.

- the bank answered and accepted the credential
- the bank answered and refused it, with the note that all three parts of a
  BPoint credential look the same from here
- nothing answered at all, which is a firewall or a proxy rather than a password
- there is nothing to contact, because the gateway is still in simulator mode or
  because this install is not a production one

That last one matters for you. **Outside production this product refuses to open
a connection to a payment gateway at all**, whatever is configured. That is the
guard that stops a copy of a council's database charging real cards. An install
set up without `-Test` is a production install and will connect; a test install
will say so rather than failing with a socket error.

The mode stays **simulator** in the shipped seed, so a demonstration install and
every test run answers payments itself and no card leaves the machine. Switching
it to live is a choice on the screen, next to the button that tells you whether
it will work.

## In the zip

Gate green, 113 suites, 0 failures. Parking is at 347 checks, the payment gateway
suite at 138, route coverage still at nil uncovered routes.

Start as always, with the old server window fully closed first:

- `Start.bat` for the API on :3000 and the staff app on :5173
- `Start-Resident-App.bat` for the resident app on :8081
- `http://localhost:3000/health` should show `setup-2026-10-26a`
