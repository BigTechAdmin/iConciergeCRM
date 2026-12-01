# Sentencing and disposal

**Records → Disposal.**

> ### The short version
> Most NSW councils run an EDRMS. This module is for the ones that do not — and **a council
> without an EDRMS still has every obligation under the State Records Act 1998 that a council
> with one has.** For them LGERP *is* the recordkeeping system, and a recordkeeping system
> that cannot sentence a record and cannot dispose of it lawfully is not one.
>
> **Sentencing** is deciding, per record, which class of which disposal authority applies, and
> therefore how long it is kept and what happens at the end.
>
> **Disposal** is doing that: a due list, a proposal, a second officer's authorisation, and
> then a destruction that is verified, reported and certified.
>
> **Three things worth reading before you use it.** No disposal classes ship with the product,
> and that is deliberate (below). A hold beats a due date, always. And the disposal register
> outlives the records it describes, on purpose — after a destruction it is the only evidence
> that the destruction was lawful.
>
> **What is not built** is at the bottom, and it is the honest half of this page.

---

## What ships, and why it is safe that it does

**Ten published NSW State Archives authorities ship, with all 1,491 of their classes.**

| Authority | Classes | What it covers |
|---|---:|---|
| FA450 | 122 | Local government records |
| GA28 | 1,016 | Administrative records |
| FA367 | 95 | Water supply and wastewater management |
| GA37 | 82 | Retailing of energy and associated products |
| GA40 | 72 | Energy transmission and distribution |
| FA402 | 60 | Cultural, recreational and sporting institutions |
| FA404 | 15 | Provision and regulation of childcare services |
| GDA08 | 13 | Imaged records |
| FA428 | 11 | Cemeteries and crematoria operations |
| GDA17 | 5 | Patient/client records |

A retention and disposal authority is a legal instrument, and a retention period keyed in from
memory that comes out one year short is an unlawful destruction that the system actively
assured somebody was fine. **Destroyed is destroyed** — it is the one error in this product
with no recovery path.

So **nobody typed these in.** They are transcribed verbatim from the exports State Archives
issue, staged in `db/authorities/`, read by one parser
(`apps/api/src/disposal/authority-file.ts`), turned into a seed by a generator anybody can
re-run (`node db/gen-authority-seed.js`), and checked row by row against the source files by
`db/authorityloadtest.js`. The seed refuses to complete if the counts are not the published
counts, so a partly-applied instrument fails the install rather than shipping.

What that transcription had to get right, and what the test proves it does:

- **1,048 classes carry a disposal instruction; 443 are headings** — a function or an activity.
  Nothing may be sentenced to a heading.
- **36 classes carry more than one trigger**, and the **longest** governs. They are the child,
  patient and care-recipient classes. FA450-05.03 is *destroy 25 years after the date of birth*
  **and** *destroy 7 years after the termination date*; collapsing it to the second leg would
  destroy a record about a child up to eighteen years early.
- **Six classes are measured in months**, not years. A months value dropped is a destruction due
  immediately.
- **148 classes are required as State archives**, matching 148 `Archived` triggers exactly. The
  export writes its booleans two ways — `True/False` in eight files and `TRUE/FALSE` in two —
  and reading `TRUE` as false would turn *required as State archives* into *destroy*.
- **1,472 classification entries** — the business classification scheme, the tree an officer
  actually files into. 1,468 of them join to the disposal class that follows from it; the four
  that name none are reported, not hidden.

A council may still amend any of it — they hold the State Records Act delegation, not us — and
an amended class is marked `council_edited` and is never overwritten by an update.

A council whose authority is **revised** by State Archives downloads the new export and uploads
it through *Administration → Disposal Authorities*. It goes through the ordinary migration
loader: dry run, per-row errors, upsert on the class number, revert.

An authority whose classes have **not** been loaded sits at `class_load_state = 'not_loaded'`,
and that state **blocks disposal**. Records sentenced under it appear on the due list under
*Authority not loaded* and can never be put into a run. That is the system working, not a fault.

A **superseded** authority behaves the same way for the same reason: it can no longer authorise
a destruction. Records sentenced under one have to be resentenced under the authority that
replaced it first.

---

## Retention is almost never "*n* years after creation"

This is the single fact the whole module is shaped around, and it is the one a simple
"disposal class" text column cannot express.

A retention period runs from a **trigger**:

| Trigger | Example |
|---|---|
| after action completed | correspondence, once the matter is finished |
| after the file is closed | a development file |
| after the property is sold | property records |
| after the asset is disposed of | asset files |
| 25 years after date of birth | some personnel and child-related records |
| until administrative use ceases | a person decides; no date falls due on its own |

**The trigger date is frequently not known when the document is captured.** A development file
sentenced today may not be triggered for a decade. So a sentenced record with no trigger date
is a normal, long-lived state — the due list calls it *Waiting on a trigger* — and it is not an
error, not a backlog and not something to clear.

### A class can have more than one trigger, and the longest one wins

Thirty-six of the 1,048 classes carry two or three triggers at once. The authority's own words
for what to do about that are **"whichever is the longer"**:

```
FA450-05.03   Provision of direct care and/or services
      destroy 25 years after the Date of Birth
      destroy  7 years after the Termination Date
```

That record is disposable on the **later** of the two dates. Reduced to its seven-year leg it
would be destroyable up to eighteen years early — and the classes with more than one trigger
are, almost without exception, the ones about children, patients and people in care. So the
system stores every leg, folds them with MAX (or MIN, for the rare authority that says
*earliest*), and every screen shows the whole rule rather than one leg of it.

**If any leg's date is unknown, the record is not due.** Not "due on the legs we do know" —
not due at all. An unknown must never resolve to *now*, so a class waiting on a date of birth
stays *Waiting on a trigger* however many decades have passed since the termination date. The
due list names which leg it is waiting for.

Retention periods are held in years **and months** — six classes are 1, 3 or 6 months — and a
zero-year period is a real instruction (dispose at the trigger date itself), kept distinct from
"no period recorded", which is not an instruction at all.

Classes whose retention is a judgement rather than a period ("until administrative or reference
use ceases") are marked as **needing review**. No date ever falls due on one by itself: a
records officer decides, and recording that decision as a due date is what makes the record
disposable. Until then it sits under *Needs review*, however old it is.

---

## The due list

**Records → Disposal → Due list.** Filterable by register, authority, class and date.

It shows what is due, what is coming up, what is waiting on a trigger and what needs a review —
**and every record it will not let you touch, with the reason on the row.** That is the point of
the screen. The dangerous version of a due list shows fourteen records and says nothing about
the two hundred it filtered out, and a records officer reads that as "fourteen things to deal
with" when the truth is "two hundred I am not allowed to touch and here is why".

| Category | What it means |
|---|---|
| **Due now** | The retention period has ended. The only category that can go into a run. |
| **Coming up** | Ends within the horizon (90 days by default). |
| **Held** | A hold is in force over it. A hold beats a due date, always. |
| **Waiting on a trigger** | The event the period runs from has not happened, or has not been recorded. |
| **Needs review** | A class where no date falls due on its own. |
| **EDRMS custody** | Not ours to dispose of — see below. |
| **Not a destruction** | Retained permanently, required as a State archive, or to be transferred. |
| **Authority not loaded** | No classes were loaded, so no period here can be relied on. |
| **Authority superseded** | It can no longer authorise a destruction. Resentence first. |
| **Not described** | No records metadata, so a destruction of it could not be evidenced afterwards. |

### Records the EDRMS holds

If a document's custodian is the EDRMS (it was captured into one and the EDRMS confirmed a
record number back), **LGERP does not dispose of it**. The EDRMS holds the disposal; anything
LGERP still has is a cache, not a record. Two systems independently applying disposal to the
same record is the failure that ends up in an audit finding, so those records are excluded from
the due list with that stated on the row rather than quietly filtered out.

---

## Holds

**Records → Disposal → Holds.**

**A hold beats a due date, always.** A GIPA access application, litigation, an investigation or
an audit freezes disposal of whatever it covers no matter what the authority says. This is the
control that turns *we destroy on schedule* into *we destroy lawfully*, and it is the one most
often missing: a system without it will, eventually and automatically, destroy the exact
records somebody has just applied for.

**Place the hold as soon as you know it exists.** You do not need to know which documents are
caught, because the scope is deliberately coarse:

| Scope | Covers |
|---|---|
| **Everything** | All disposal is suspended. |
| **A register** | Every record in it — service requests, property files, personnel. |
| **A disposal class** | Every record sentenced to that class. |
| **A container** | One property file or one customer file, named by its number. |
| **One record** | Exactly that document. |

A container is matched ignoring case and surrounding spaces, so a hold typed as `p100001`
still catches records filed against `P100001`. When you place a hold the screen tells you
immediately **how many records it caught** — which is how a mistyped container is found now
rather than after the destruction it was supposed to stop.

**Holds are released, never deleted.** A hold that stopped a destruction is evidence: it is the
answer to "why does the council still hold this?" and equally to "why was this destroyed the
week after?". Releasing one requires a written reason, because releasing is the moment records
become destroyable again. A hold may carry an **expiry date**; an expired hold stops holding on
that date, and the row survives.

**A disposal run does not silently skip a held record.** It reports it — the item comes back as
*Held back*, naming the hold and its reason, and it is printed on the certificate. Somebody has
to come back to it when the hold lifts, and that only happens if they can see it.

---

## Propose → authorise → execute

Three steps, and **the middle one is a different person.**

1. **Propose.** Filter the due list, press *Propose a disposal run*. This **snapshots** the
   records into the run: their titles, classes, authorities, due dates, sizes and checksums.
   Records already under a hold are put into the proposal too, marked as held back, so that
   whoever authorises it sees what is being excluded and why.
2. **Authorise.** A **second officer** approves it. LGERP refuses an authorisation by the
   officer who proposed the run, in those words — the whole defence of an automated
   destruction is that a human with the authority to do so looked at the list. One person who
   can both propose and authorise is not a control, it is a button. (The rule is in the
   database as well, so it applies to anything that writes a run, not only to the screen.)
3. **Execute.** The destruction runs in the background, in batches, on the same job queue as
   everything else. Close the tab; it carries on.

### Every record is checked again at the moment of destruction

Between the proposal and the execution the world moves: a hold appears, a record is deleted, a
class is corrected, a trigger date is entered, custody passes to an EDRMS. **Authorising a list
is not authorising whatever that query returns later**, so every item is re-verified against
the same rules the due list uses, and anything that no longer qualifies is skipped and
reported:

- **Held back** — a hold now covers it, including one placed after the authorisation.
- **Changed — skipped** — the record is already gone, its class or its due date changed, its
  custody moved, or its sentence no longer exists. Nothing was destroyed; propose it again.
- **Failed** — the file store could not be reached, or the row could not be removed. Nothing
  was destroyed. **A failed item is not a failed run**: the rest of the run continues, and the
  failed items can be retried under the same authorisation once the problem is fixed.

An **executed run is immutable**. It cannot be authorised again and cannot be cancelled — the
records are gone, and the evidence that they went lawfully does not get to be withdrawn.

### What "destroyed" actually means

For each record:

- **The bytes go, wherever they are.** In the database, on a file share or in an object store —
  LGERP follows what the row says rather than what the current setting says, so a file stored
  before a storage change is still found after it. For an external store the delete is
  **verified**: the object is asked for again afterwards, and an object that is still there is
  a failed item, not a destruction.
- **The row goes.** For six of the seven places LGERP stores files, the row exists in order to
  hold the document. The exception is a venue hire certificate of currency, where the record is
  the certificate and the row is a hall booking: there the file columns are cleared and the
  booking survives, because destroying a booking on the strength of its insurance certificate
  falling due would be a destruction nobody authorised.
- **The description goes.** A record title carries a property address by design — that is what
  makes it a usable record — so leaving it behind in the records register would be a
  destruction that did not destroy: a resident's address sitting in a register the council
  believes it has emptied.
- **The sentence is marked disposed**, so the record does not sit on the due list for ever.

---

## The disposal register, and the certificate

`disposal.item` — the disposal register — **outlives the records it describes.** That is the
whole point of it. After a destruction the bytes are gone and the description is gone; what has
to remain is proof that the destruction was lawful: **what** was destroyed, under **which**
authority and class, **who** authorised it and **when**, and the size and SHA-256 of the file
so the council can answer "was *this* the document?" without holding it.

**It keeps the document's title, which carries a property address.** That is deliberate, and it
is the normal shape of a destruction certificate: a register that cannot say what was destroyed
does not discharge the obligation it exists for. It follows that **the disposal register is
itself a permanent record and should be sentenced as one.** Nothing in LGERP deletes an entry
from it.

The **certificate** is that register for one run, in the two forms a council uses:

- **Printable HTML** — the page you sign, file and attach to a letter.
- **CSV** — the same thing for the council's own records system.

Both list the **destroyed, the held back and the failed**, because a certificate showing only
successes would let a council believe a run destroyed a corpus it did not. At audit, or on a
GIPA application asking for a record that no longer exists, this document is the entire answer.

---

## When a resident's erasure meets a retention

LGERP has a privacy erasure path (see the Privacy & Erasure screen): a resident asks, an officer
verifies their identity, named rules decide what may go, and the files the resident supplied are
destroyed. Sentencing creates a collision with it that has to be answered honestly:

- **The erasure says** destroy it — the resident has asked, and it is theirs.
- **The sentence says** keep it until 2031 — the State Records Act 1998 s.21 makes destroying a
  State record before its authorised retention has ended an offence, and the PPIP Act s.25 says
  an agency is not required to comply with a privacy principle where another Act requires
  otherwise.

LGERP will not silently destroy the record, and it will not silently refuse the resident. The
erasure is **blocked by a named rule** — *Some of this person's records are under a retention
that has not expired* — which states the class, the authority and the date each record clears.
An officer with the privacy assessment permission may **set that rule aside with a written
reason**, which is stored on the request and printed on the erasure certificate. So the council
answers the conflict, in writing, and the answer is evidence either way.

A **hold** is different and is **not** overridable: it is somebody else's live legal process,
and no privacy right cures destroying records that are the subject of one.

**Records → Disposal → Erasure conflicts** lists the open erasure requests that are waiting on a
retention, with the earliest date each one clears — which is what turns "no" into "not yet, and
here is the date". A request whose records have **no date** is waiting on an event that has not
happened yet; tell the resident that plainly rather than giving them a date the council cannot
keep.

**Two things here are council policy rather than product**, and LGERP deliberately does not
decide them for you:

1. **Whether a blocked request is refused or revisited.** Our view is that it should be
   recorded, the resident told which categories survive and until when, and the request honoured
   when the retention ends. The waiting list supports working that way; nothing forces it.
2. **Which classes your council treats as "personal information we chose to keep" versus "a
   State record we are required to keep".** That is decided by your records manager with the
   authority in front of them, when the classes are loaded.

---

## Mapping a record type to a classification and a schedule

This is the screen a council actually spends its afternoon on, and it is the reason the rest of
the module ever reaches a document.

Nobody classifies documents one at a time. A council decides **once** that a kind of record
belongs somewhere —

> a Development Application files at **450.12.01** and is sentenced under **FA450-12.01**;
> an Illegal Dumping request is **450.28.03**

— and then every DA and every dumping report inherits it for ever, with nobody choosing anything.
That single decision is also exactly what a council with **Content Manager** fills in to say
which CM record type to capture into, which is why the EDRMS record type and container sit on the
same form. One screen answers both, and a council that later buys an EDRMS has already done the
work.

**Where it is set.** On the record type's own screen — Service Requests → Manage Request Types →
*Records*, and Planning → Application Types — because that is where the type is already being
configured. **Administration → Records Mapping** is the same decision for every record type in the
system at once, with the **number of unmapped types first on the screen**: that is the number a
records manager works down to zero, and several types can be given the same classification in one
go.

**The three fields, in the order a council decides them.**

| Field | What it is |
|---|---|
| Records classification | Where this kind of record files, from the loaded business classification scheme. Searchable by number (`450.12`) and by name (`development application`), and browsable as the tree it is. |
| Retention schedule | **Follows from the classification** and is shown read-only with the reason. Settable directly only for a council that sentences without a scheme at all. |
| EDRMS record type / container | What the council's existing EDRMS calls this kind of record. Free text — it is that system's vocabulary, not ours to check. |

**What is refused, at the point somebody would choose it.** A **heading** — 429 of the 1,472
classifications resolve to a function or an activity in the authority's tree, which carries no
period and authorises nothing. A **classification with no schedule class** — four of the 1,472
name one the published export does not contain. Both look like ordinary entries and neither can
sentence anything, so choosing one would look like finishing the work.

**Changing a mapping.** It says how many already-filed documents it will re-sentence **before** it
is applied, and it will not shorten a retention silently: a change that keeps records for less
time — or that cannot be *proved* not to — is refused until it is explicitly confirmed, and until
then **nothing at all is written**, neither the mapping nor a single sentence. It is the same rule,
and the same code, as resentencing off a superseded authority.

**How it reaches a document, and how it fits with Records & Classification.**
`disposal.class_for_record` is the one function that answers "what is this file sentenced under":

1. the mapping on the record's **own type**;
2. failing that, **Administration → Records & Classification** — the register + document type map;
3. failing that, **nothing**, and the document is **counted** as unmapped rather than sentenced
   under something nobody chose.

So the type mapping is authoritative for sentencing and the classification map defers to it. The
classification map keeps everything the type mapping does not answer — the council's own
classification wording, the security marking, the container pattern — and remains the fallback
that stops anything landing unsentenced. Each fact has one owner, and the order between them is in
one function.

`db/typemappingtest.js` covers it end to end: a mapped type sentencing a newly captured document,
the precedence between the three levels, the refusals, and the shortening gate.

---

## For the administrator: permissions and settings

Five permissions, and the split is the control itself rather than decoration:

| Permission | What it allows |
|---|---|
| `disposal.view` | The due list, the runs, the holds, the certificates — and **reading** Records Mapping, so a records officer can see what is not mapped yet without holding the keys to the machine. Changing a mapping is `admin.config`, like every other configuration screen it is embedded in. |
| `disposal.hold` | Place and release holds. Releasing one makes records destroyable again, so it is deliberately not the same person who runs disposals. |
| `disposal.propose` | Build a disposal run. |
| `disposal.authorise` | Approve one. Never the officer who proposed it — LGERP refuses. |
| `disposal.execute` | Carry an authorised run out. |

Settings, all optional, in the server's environment file:

```
DISPOSAL_HORIZON_DAYS=90     how far ahead "coming up" looks
DISPOSAL_MAX_ITEMS=5000      the most records one run may carry
DISPOSAL_BATCH=200           records destroyed per background job
```

`DISPOSAL_MAX_ITEMS` is a limit on **what a person can meaningfully authorise**, not a
performance limit. A certificate of 200,000 items is not a list anybody read before signing it.
Narrow the scope and run several.

---

## What is NOT built

Stated plainly, because a records manager evaluating this needs the boundary rather than the
sales pitch.

- **Only the ten published authorities ship.** They are the ones every NSW council runs, and
  between them they cover local government records, administrative records, water, energy,
  cultural institutions, childcare, cemeteries, imaged records and patient records. A council
  with an authority of its **own** loads it — through *Set Up This Council → Disposal Authority*,
  as the published export or as an ordinary mapped CSV — and until it is loaded nothing can be
  disposed of under it.
- **The classes are transcribed, not interpreted.** Where the export leaves something to a
  person — 18 leaf entries carry no disposal instruction at all, some of them superseded by a
  later entry in the same authority — the class is marked as needing review rather than given a
  period we invented. Three of those are marked *required as State archives* by their Retain Style
  and carry no trigger; three other classes are the reverse — Retain Style 0 with an *Archived*
  trigger. All six are loaded exactly as published and reported, not quietly reconciled.
- **Nothing sentences records automatically at scale on its own judgement.** A class map can
  propose a sentence from the register and document type; a person is still the one who decides,
  and a class marked as needing review always requires one.
- **There is no automatic disposal.** Nothing is ever destroyed on a schedule, a timer or a
  tick. Every destruction is a run that a person proposed and a second person authorised.
- **Trigger dates are not detected for you.** LGERP does not watch for a property sale or a file
  closure and stamp the trigger date. Where a trigger date is not entered, the record simply
  waits — which is safe, and which is why *Waiting on a trigger* is a normal state rather than a
  backlog.
- **There is no transfer to State Archives.** Classes marked *required as State archive* or
  *transfer* are recognised, kept out of destruction runs and reported. Producing a transfer
  package is not built.
- **There is no physical-records register.** This module disposes of what LGERP holds. Boxes in
  a basement are not in it.
- **There is no resentencing wizard.** The mapping table between a superseded authority and the
  one that replaced it exists in the schema, with
  the rule that a resentence must never shorten a retention silently. Driving a bulk resentence
  from it is not built.
- **A hold is not a notification.** Placing one stops disposal; it does not tell anybody, and it
  does not stop an officer deleting a document by hand from the screen it lives on. It stops
  *disposal*.
- **We have not run this against a real council's loaded authority.** The rules, the holds, the
  two-person control and the destruction path are covered by `db/disposalruntest.js`, which
  builds its own authorities and classes. Your first load of FA450 will find things about your
  own registers, and your records manager should expect to sentence a sample by hand before
  trusting a map.
