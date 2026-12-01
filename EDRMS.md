# Getting a council's documents out

**Administration → Export for EDRMS.**

> ### The short version
> **LGERP is not an EDRMS and is not trying to be.** If your council already runs one —
> Content Manager, Objective, TechnologyOne, a records layer over SharePoint — that is your
> records system, and LGERP's job is to hand documents to it rather than to compete with it.
>
> If your council does **not** run one, LGERP's built-in repository is a reasonable place to
> keep documents, and this page exists so that choosing it never becomes a trap. The day you
> buy an EDRMS, twenty years of files have to be able to walk out. This is how they walk out.
>
> **What an export is:** a folder on your server holding your documents as ordinary files in
> a readable tree, plus `index.csv` describing every one of them, plus a checksum for every
> file. Nothing about it needs LGERP to read.
>
> **There are two ways out, and they are different jobs.** The **export** is the one-off
> migration — a folder tree and an index somebody loads into your EDRMS once, on a Saturday.
> The **drop folder** is the ongoing integration: a document captured in LGERP on Tuesday is
> written into the folder your EDRMS's ingestion already watches, and when your records system
> answers with its record number, custody passes to it. That half of the page starts at
> *The drop folder*.
>
> **And for OpenText Content Manager, a third: the live connector.** iConciergeCRM creates the
> record in Content Manager itself, through its Service API, with the document and its
> metadata, and has the record number back at once. The drop folder stays as its fallback.
> It has its own guide: **CONTENT-MANAGER.md**. Nothing in iConciergeCRM calls Objective's,
> TechnologyOne's or SharePoint's API; for those, the two folders below are the route.

---

## Why a folder and an index, rather than an adapter

The obvious thing to build is a wire adapter — LGERP talking to Content Manager directly.
We did not build that first, on purpose, and the reason is about your position rather than
about our code.

**Every EDRMS on the market already has a bulk loader that eats a delimited index plus files
on disk.** Content Manager's is called **DataPort**. Objective, TechnologyOne and RecordPoint
each have their own equivalent, and so does every records system we have not heard of yet,
because loading a legacy corpus is what those tools are *for*. They are supported by your
vendor, documented by your vendor, and your records consultant has almost certainly run one
before.

So an export in that shape means:

- **You can migrate to any EDRMS, including one we have never seen**, using your own vendor's
  supported tool. You do not have to wait for us to write an adapter, and you are not stuck
  if you buy the product we did not choose.
- **The work is done by the people who know your thesaurus.** A records consultant mapping
  our classification column onto your disposal authority is doing a job they do well. An
  adapter we wrote against a product we cannot test offline would be doing that job badly and
  invisibly.
- **You get a disaster-recovery artefact for free.** An export is a self-describing copy of
  the corpus. If LGERP is gone, unreachable, or being replaced, the folder is still a folder
  of readable documents with an index and checksums.

A wire adapter may still be worth building later, and it is still not the thing that unblocks a
council. The **drop folder**, further down, is the ongoing half of this — and it is a folder for
the same reasons, with two more that only apply once something runs every day.

---

## What an export contains

```
<destination>/export-20260906-034445-bdaba253/
├── index.csv           one row per document — what it is, what it belongs to, how it is classified
├── files/              the documents themselves
│   └── property/
│       └── P100001/
│           ├── 2019-03-14 Section 10.7 certificate.pdf
│           └── 2021-07-01 Rates notice 2021.pdf
├── checksums.sha256    a SHA-256 for every file, in sha256sum format
├── errors.csv          the rows that need a person, and why
├── manifest.json       counts, totals, when, which build, which council
└── _lgerp-export.json  our own run state — not part of the payload, do not load it
```

**The tree is built from the metadata, not from how LGERP stores things internally.**
`files/<register>/<container>/<date> <title>.<ext>`, where the container is the business
reference — the property number, the assessment number, the customer number. That is the
same thing your EDRMS will use as its container, and it means a records officer can open the
folder in Explorer and recognise their own filing without reading a single line of CSV.

Documents that have no container land under `_Unfiled`, named so they sort to the top. Those
are the ones that need a decision before the migration, not after it.

### `index.csv`

| Column | What it is |
|---|---|
| `File Path` | Where the file is, relative to the export folder — begins `files/` |
| `Record Type` | `property`, `assessment` or `customer` |
| `Record Number` | The business reference it is filed against |
| `Document Title` | What a person calls it |
| `Document Type` | Your own filing category |
| `Document Date` | The date **on** the document, not the date it was scanned |
| `Source System` | Which old system it came out of, if it was migrated in |
| `Register` | Which part of LGERP it was filed in |
| `Author` | The person or party the document came *from* — not the uploader |
| `Record Class` | The function/activity term, in your own thesaurus |
| `Disposal Class` | The retention and disposal authority reference |
| `Security Marking` | `public`, `council`, `confidential` or `closed_session` |
| `External Container` | The container the record belongs to |
| `Custodian` | Always `lgerp` in an export — see *An export is not a capture* |
| `Metadata Source` | `captured`, `derived`, `migrated` or `edited` — **read the next section** |
| `Checksum SHA-256` | Of the file as exported |
| `Byte Size` | Of the file as exported |

The first seven columns are, deliberately and exactly, the columns LGERP's own document
**importer** reads. An export can be fed straight back into LGERP with no mapping step, and
the automated test suite does exactly that on every build — export, re-import, compare
checksums. That round trip is the only honest proof that the shape is right, so it is a test
rather than a promise.

---

## `derived` metadata is a guess, and you need the number before you migrate

`Metadata Source` says how each row came to be described:

- **`captured`** — described at the moment somebody filed it. This is the good one.
- **`migrated`** — it came across on a cutover manifest, so the council supplied it.
- **`edited`** — a person has corrected it since.
- **`derived`** — **reconstructed by the backfill from a file name and a timestamp.** It is a
  guess. The title is probably the file name tidied up; the document date is probably the day
  it was uploaded, which for a migrated document means "the night of the cutover" — true and
  useless.

The dry run reports the count of `derived` rows before you export anything, `manifest.json`
records it, and every row says which it is. That number is not hidden because hiding it would
make the export look better than it is, and you would find out from your EDRMS.

**What to do about it:** review them. A records officer sampling a few hundred `derived` rows
will tell you very quickly whether the guesses are good enough to file or whether that
register needs describing by hand first. Either answer is fine; not knowing which is not.

---

## The export is PLAINTEXT. Treat the folder as a staging area.

If your council has turned attachment encryption on (`ATTACHMENT_ENCRYPTION=on`), documents
are encrypted where LGERP stores them. **They are written to the export folder decrypted, and
they have to be.** An EDRMS ingest reading the folder would otherwise take the ciphertext and
file it as a PDF — and it would look like it had worked.

So, plainly:

- **Anyone who can read the destination folder can read every document in it** — hardship
  applications, HR files, resident photographs, Centrelink statements. The folder is not
  protected by LGERP's permissions, because it is not inside LGERP.
- **The destination is chosen by your administrator, not by whoever runs the export.** It is
  set in the server's environment file as `RECORDS_EXPORT_ROOTS`, and the screen only ever
  offers that list. There is no text box for a path and there must never be one: an export is
  a bulk file *write* on your server, and a path from a browser would let anyone with that
  screen write anywhere the API user can reach.
- **Restrict the folder before you export.** Give it to the records team and nobody else.
- **Delete it when the load is done and verified.** It is a staging area, not a second
  repository. A council that leaves one on a general file share has quietly made an
  unencrypted, unaudited copy of its entire document holding.

Two smaller things that follow from the same reasoning: the export is written by the server,
to the server (or a share the server can reach) — it never passes through a browser — and it
is never published, hosted or exposed online by any part of this product.

---

## Loading it into an EDRMS

We can tell you the shape and we are not going to over-claim about products we have not
tested against.

**Content Manager (OpenText / TRIM).** DataPort is the supported bulk loader. It reads a
delimited file where one column is the path to the document and the others are the record's
properties, and it is normally driven from a saved configuration your records consultant
builds once. Map `File Path` to the document, `Document Title` to the record title,
`Document Date` to *Date Created* (not *Date Registered* — that is the point of the column),
`Record Class` to the classification, `Disposal Class` to the retention schedule, and
`External Container` to the container reference.

**Objective, TechnologyOne, RecordPoint and the others.** Each has an equivalent — the names
and the exact dialect differ; the shape does not. Every one of them accepts a delimited index
plus files on disk, because that is how a legacy corpus arrives.

**What to do in every case:**

1. Run a **dry run** first, from the screen. It tells you how many documents, how many
   gigabytes, where they are going and how many rows are guesses — before a byte moves.
2. Export **one register** first, or a narrow date range. Load that into a test container in
   your EDRMS and look at what arrives. Scope controls exist so that a first attempt costs an
   afternoon rather than a weekend.
3. Reconcile against `manifest.json`. Its `counts.documents` is the number of files in
   `files/`, and `checksums.sha256` verifies every one of them: on any machine with the usual
   tools, `sha256sum -c checksums.sha256` inside the export folder answers "did all of this
   arrive intact" without LGERP being involved at all.
4. Read `errors.csv`. It is a real list, not a formality — see below.
5. Then delete the folder.

---

## When something goes wrong, it goes wrong one row at a time

An export never abandons a run because of a bad document. Each failure is one line in
`errors.csv`, naming the document, and the rest of the corpus carries on. The run finishes as
**"Finished with failures"**, which is a normal outcome on a real corpus and not an error
state.

What you will see there:

- **"This file has no records metadata."** A stored file nobody has described. It has no
  title, no document date and no classification, so it cannot be exported *as a record*. Run
  the records metadata backfill and export again — and read the `derived` section above,
  because the backfill's answers are guesses.
- **"The stored file does not match the checksum the register holds for it."** The bytes on
  disk are not the bytes LGERP recorded. That document is **not** written to the export,
  deliberately: filing a corrupted document into an EDRMS as evidence is worse than not
  filing it. Run the attachment consistency check.
- **"The bytes for this document are not in *n* storage."** The row points at an object that
  is not there — usually a file share that has been reorganised outside LGERP.
- **"The file was written but read back different."** Every exported file is re-read from the
  disk and hashed after it is written. A file that fails that check is removed rather than
  left as a plausible-looking bad copy. A run of these means the destination disk is full or
  failing.

An export **runs on the server**. Close the tab, restart the machine, come back tomorrow: the
run is on the queue, it resumes from where it stopped, and the screen lists every export on
the server with its status. Documents already written are not written twice.

---

## An export is not a capture

Nothing about writing a folder proves an EDRMS ingested anything. So an export changes
**nothing** in LGERP:

- `Custodian` stays `lgerp` on every row, and the index says so.
- LGERP's retention sweep still applies to every document listed.
- A GIPA or privacy erasure request still executes against LGERP, because LGERP still holds
  the records.

This matters more than it sounds. If two systems both believe they own the disposal of the
same record, one of them destroys it while the other keeps it, and that ends up in an audit
finding. Custody transfers only when an EDRMS confirms a record number back, and an export
never asks for one. That is what the drop folder does instead, and it is the next section.

---

# The drop folder

**Administration → EDRMS Drop Folder.**

A hand-run export is a migration. It is not an integration. What a council that already runs
an EDRMS actually needs is that a document captured in LGERP on Tuesday is a record in their
EDRMS on Tuesday — sentenced, in the right container — and that **LGERP then stops behaving as
though it owned it**.

Every EDRMS on the market has an ingestion folder: a watched directory where a document plus
its metadata becomes a record. So LGERP writes each captured document, with a metadata sidecar
beside it, into a folder you nominate. Your own ingestion — the thing your records team already
trusts and already monitors — reads it. Your record number comes back in a return file, and
custody transfers on the strength of that line and nothing else.

---

## Why a folder and not an API

Three reasons, and all three are about your position rather than our convenience.

- **The install is offline by constraint.** LGERP is installed from a zip onto a council PC
  that may have no internet at all, and for the machine that holds the rates register that is
  common rather than unusual. An integration that needs an outbound connection to work is an
  integration that does not work on the machine it is installed on.
- **There is no vendor SDK here.** We cannot ship Content Manager's client libraries, we could
  not license them for you, and we cannot test against a product we do not have. A folder
  needs none of that.
- **An API route would put your records credential in LGERP's database.** To call your EDRMS,
  LGERP would have to hold an account that can write records into it, stored where LGERP
  stores things. A folder needs no credential at all: the ingestion runs as whatever account
  your records team already chose.

---

## What your administrator declares

One setting in the server's environment file, then restart the API:

```
EDRMS_DROP_ROOTS=D:\edrms-in
```

Several folders are separated with `;`, exactly as `RECORDS_EXPORT_ROOTS` is — one spelling, so
an administrator learns it once. Each folder must already exist. LGERP will not create it: the
drop folder is the one your ingestion already watches, and a path that is not there is a typo.
Creating it would make the typo look like it had worked while the real folder stayed empty.

**The path is never typed on a screen, and there must never be a box for it.** The screen lists
the folders the environment file declared and you choose one; it does not accept a path. This
is not tidiness. The writer runs as the server rather than as the person at the screen, it
writes decrypted copies of the council's documents, and it is built to be run unattended — so a
path arriving from a browser would be arbitrary file write on the council's server, available
to anyone who can reach that screen. The same fence is why `RECORDS_EXPORT_ROOTS` works the way
it does, and it matters more here, because this one is meant to keep running after everybody
has stopped watching it.

The system directories and the root of the filesystem are refused whether or not somebody
declares them, and a declared folder that turns out to be a symlink is judged on what it
resolves to rather than on what it says.

**Documents are written into it decrypted, and they have to be.** If the council has turned
attachment encryption on, an ingestion reading ciphertext would file it as a PDF and it would
look like it had worked. So the same rule as the export's staging folder applies here, and it
applies permanently rather than for one weekend: **anyone who can read the drop folder can read
every document that passes through it** — hardship applications, HR files, resident
photographs. Restrict it to the account your ingestion runs as and the records team, and keep
it off the general file share. Unlike an export folder it is not a thing you purge when you are
finished, because it is never finished; what limits what is sitting in it at any moment is how
promptly your ingestion takes documents out of the outbox.

---

## The folder LGERP creates and maintains

```
D:\edrms-in\
├── outbox\            ← POINT YOUR INGESTION HERE
├── staging\           ← EXCLUDE THIS. Half-written files live here.
├── return\            your ingestion writes its result file here
│   └── processed\     every return file LGERP has read, kept
└── _lgerp-drop.json   which LGERP install owns this folder
```

**Point your ingestion at `outbox\`, and exclude `staging\`.** This is the single most
important operational sentence on this page. A watcher pointed at the root of the drop folder
would pick files up out of `staging\` while they were still being written, and ingest a
truncated PDF as a record — a record that says it is the document and is not. That is worse
than no record, and nothing downstream would ever say so.

`_lgerp-drop.json` is LGERP's claim on the folder — see *A test environment cannot write into
production's folder*. It sits at the root of the drop folder rather than in the outbox, so your
ingestion never has to be told to ignore it.

Inside the outbox, documents are **flat** by default — one folder, every document in it, which
is what a watcher wants. You can instead file them by register, or by register and container,
for the sake of somebody checking the folder over a records officer's shoulder. If you do,
point the watcher at the outbox **recursively**; a non-recursive watcher on a folder of folders
sees nothing at all and reports no error.

**LGERP never takes anything back out of the outbox**, because this adapter deletes nothing.
Clearing what it has ingested is your ingestion's job, and most of them move or delete a file
once they have taken it. If yours does not, the outbox grows for ever and somebody has to
decide what to do about that — which is a decision about the council's own file share, and not
one this product should make on its way past.

---

## The order files appear in, and what to trigger on

Nothing is ever written directly into the outbox. Bytes go into `staging\` first, are flushed
to the disk, read back and re-hashed, and only then **renamed** into `outbox\`. A rename within
one filesystem is atomic, so your watcher sees a complete file or no file, never a growing one.

That is because **folder watchers fire on create, not on close**. A watcher that opened a file
the moment it appeared would read a document that was still arriving. The staging folder exists
entirely so that the moment a file appears in the outbox is the moment it is finished.

Within one document, three things land in this order:

1. **The document.** `<token>-<title>.<ext>` — for example `lg-3f9a1c04-7b2e5d81-Rates notice
   2021.pdf`. The token is LGERP's own identifier for this capture.
2. **The sidecar.** The same name with `.json` (or `.xml`) on the end. **This is what most
   ingestions should be configured to trigger on**, because by the time it exists the document
   beside it is complete.
3. **The completion marker**, if you turn it on: a zero-byte `<token>.done`, written after both.
   For an ingestion that wants an explicit signal rather than trusting file order.

The **batch manifest** is written last of all, after every document in the pass has landed:
`_lgerp-manifest-<pass id>.csv`. A manifest naming a file that is not there yet is the same bug
one level up — the loader reads the index, goes looking for row 40's document, and fails the
whole load.

If your ingestion triggers on the *document* instead, it may read the document before its
sidecar exists. Trigger on the sidecar, or on the marker.

---

## What is written beside each document

A document with no metadata is a file, not a record, and an EDRMS that ingests one invents the
metadata from the filename. There is no configuration of this adapter that produces that: you
may switch off the sidecar or the manifest, but not both.

**The sidecar** is one file per document — flat JSON (or XML), a field name to a value, plus a
small envelope saying which LGERP build wrote it and when, and the capture token spelled once
in a place nothing remaps. A field nobody has answered is **omitted** rather than written
empty, because "nobody has told us what this is called" and "it is called Correspondence" are
different statements.

**The manifest** is one row per document for the whole pass, in the same field order. It is a
grid, so it has to leave an unanswered cell empty — which is the one place that distinction is
lost, and the reason the sidecar exists as well. It is written as UTF-8 CSV with a byte-order
mark and CRLF, or as UTF-16LE tab-separated "Unicode Text" with the extension `.txt`, which is
what Excel calls it and what Content Manager's world reads and writes.

The fields, in order:

| Field | What it is |
|---|---|
| `File Path` | Where the document is, relative to the drop folder |
| `LGERP Token` | LGERP's identifier for this capture — **this is what the return file must name** |
| `Document Title` | What a person calls it |
| `Document Date` | The date **on** the document, not the date it was uploaded |
| `Author` | The person or party the document came *from* — not the uploader |
| `Register` | Which part of LGERP it was filed in |
| `Document Type` | Your own filing category |
| `EDRMS Record Type` | What your EDRMS calls this kind of record, where you have said |
| `Record Class` | The function/activity term |
| `Disposal Class` | The retention and disposal authority reference the sentence resolved to |
| `Retention` | The retention as one sentence — "Destroy 7 years after the property is sold" |
| `Disposal Trigger` | What the retention period runs *from*, in the authority's own noun |
| `External Container` | Where your EDRMS should file it |
| `Business Reference` | The council's own reference for the record it hangs off |
| `Access Control` | What **your** EDRMS calls the access this document needs |
| `Security Marking` | LGERP's own marking, carried beside it so the mapping can be checked |
| `File Name` | The original file name |
| `Mime Type` | |
| `Checksum SHA-256` | Of the plaintext bytes that were actually written, read back off the disk |
| `Byte Size` | |
| `Source System` | Which old system it came out of, if it was migrated in |
| `Source Reference` | |

These are deliberately the same headings `index.csv` uses wherever the two carry the same fact.
A council whose consultant has already mapped the export's index has done that work once.

### Where we are guessing at a vendor's field names, we say so

Choosing an **ingestion profile** — Generic, Content Manager, Objective, TechnologyOne —
changes the shape of what is written: the field names, the manifest dialect, whether a
completion marker is expected. It changes nothing else.

- **Content Manager (OpenText / TRIM).** Six names are Content Manager's own, and they are the
  six this product already commits to in *Loading it into an EDRMS* above: the document path,
  `Title`, `Date Created` (not *Date Registered* — that is the whole point of the column),
  `Classification`, `Retention Schedule` and `Container`. **Every other column keeps its
  neutral name on purpose.** We have not run DataPort, and a plausible-looking vendor property
  name is worse than a generic one: a consultant remaps `Business Reference` because it
  obviously needs remapping, and accepts something that looks as though it came out of the
  manual.
- **Objective and TechnologyOne ECM.** Every column keeps the neutral name, and that is a
  decision rather than an omission. We do not have either product to test against and will not
  invent property names that look official. The profile still sets the sidecar and manifest
  shape, which is the part of an ingestion we can be sure about; map the names once in your
  ingestion's own configuration.
- **Generic.** Neutral headings, the same ones the export writes. Every ingestion on the market
  accepts a delimited index plus files on disk.

### A marking with no mapping is not sent

A confidential legal advice, a closed-session report and an ordinary works order are three
different things to your EDRMS's access control and one thing to a folder. Until you say what
your records system calls each of LGERP's security markings, documents carrying that marking
**wait** — they are not written, not failed, and not counted against the retry ceiling.

The alternative is a legal advice arriving in your EDRMS with whatever the ingestion's default
access happens to be, which on most installs is everyone.

The dry run counts them and offers a box beside each marking. One word each and they move on
the next pass. You can switch the requirement off, and should only do so if the council has
decided, in writing, that their ingestion's default access is right for confidential material.

---

## The return file

This is the only way custody passes, so it is the half worth setting up carefully.

**Where.** Your ingestion writes its result file into `return\`. LGERP reads everything sitting
there — not recursively, so `return\processed\` is left alone — and ignores hidden files and
anything with its own `_lgerp-` prefix.

**What LGERP looks for.** A header row, then one line per document:

| Column | Required | What it is |
|---|---|---|
| token | yes | The `LGERP Token` from the sidecar or manifest |
| record number | yes | Your EDRMS's own record number |
| uri | no | A link to the record in your EDRMS |
| checksum | no | The SHA-256 your EDRMS holds — **worth asking for**, see below |
| error | no | Why your ingestion refused this document |

**The column names are configurable, because every ingestion spells them differently and none
of them will change for you.** They are set once in Settings on the screen — the defaults are
`lgerp_token` and `record_number` — and matched case-, space-, underscore- and
hyphen-insensitively, so `LGERP Token`, `lgerp_token` and `lgerp-token` are one column. When a
file does not contain them, LGERP says which two names it wanted and lists the columns the file
actually has, which is a thirty-second fix if you are told what to compare.

**If you map an error column, their refusal wins.** A line with anything in that column is
recorded as a rejection and **no custody is transferred**, even if the same line also carries a
record number. An ingestion that has told you it would not take a document must not have that
overruled by an optimistic reading of the rest of the line.

**UTF-8 and UTF-16 are both read** — either byte order, with or without a byte-order mark — and
the delimiter is sniffed as comma or tab. Content Manager writes UTF-16LE with a tab delimiter
and a council will not know that; a reader that assumed UTF-8 would see every second byte as a
NUL, match nothing, and report a perfectly healthy ingestion as broken.

**A file is read once.** Each return file is hashed, and the hash is what claims it. Dropping
the same file back — because the ingestion wrote it twice, or because somebody copied it in to
retry — applies nothing the second time and says so. The exception is a file LGERP could not
read at all: that one made no decisions, so correcting the column names and dropping it back
does work.

**Every file is moved into `return\processed\`, never deleted**, with the time it was read in
front of its name. A disagreement about what your EDRMS said is then settled by reading what
your EDRMS actually sent.

**If you can get a checksum column, ask for it.** A returned checksum that is not what LGERP
wrote means the bytes in your EDRMS are not the bytes we sent — a conversion, a truncation, or
the wrong file matched to our token. Custody is refused on that line and a person reads it,
which is a better outcome than a clean transfer to the wrong record.

---

## Custody, and what changes the moment it transfers

**"Written" is not custody.** This is the thing most likely to be misread on this page, so it
is stated on its own: writing a file into a folder proves it left. It does not prove it
arrived, that it was accepted, or that it was accepted as the record we described. A document
sitting at *written* is still LGERP's, entirely, and the screen says so in those words.

Custody moves only when a return line names **both** LGERP's token **and** your record number.
Our token with no record number is an acknowledgement, and an acknowledgement is not custody.
The move happens in one place, transactionally, and the database refuses a record marked as
captured that has no record number on it even if the code asking is wrong.

The moment it transfers, four things change:

- **LGERP's disposal run stops proposing that record.** It is excluded by name, with a reason
  that says the EDRMS is the custodian.
- **The retention sweep steps back from it.** Its retention is your EDRMS's business now, and
  that is the point: two systems both believing they own the disposal of one record is how it
  gets destroyed in one and kept in the other.
- **An erasure or GIPA action against it is reported rather than executed.** The certificate
  names how many documents are over there and carries their EDRMS record numbers, for your
  records team to action in the system that holds them. LGERP does not destroy a record it no
  longer holds and does not pretend it did — a certificate that says "done" when the
  authoritative document is sitting untouched in your EDRMS is worse than a refusal, because
  nobody looks again. This does not excuse LGERP's own copy: the cache is still a copy of the
  resident's information and is still erased with everything else.
- **LGERP's own copy becomes a cache.** It still works — the document still opens from the
  service request it is attached to — but it is no longer the record. **Nothing purges it**,
  and there is no screen that does: clearing a cache of documents the EDRMS now holds would be
  a deliberate act of its own, and it is not built. What matters here is the half that is:
  this adapter never removes a local copy on the way past.

The danger this shape exists to prevent is a custody claimed on a document that never arrived.
That would take the council's document out of *both* systems' disposal at once, and nothing
anywhere would ever say so.

---

## When it goes wrong

Every failure below is a row on a list with a sentence on it. Nothing is swallowed, and that is
deliberate: the failure this module is most afraid of is a council discovering at audit that
eighteen months of documents were never captured, because every error was tidied away.

**Written a fortnight ago and never answered for.** The chase-up list, on its own, above the
queue, never collapsed. A document written into the outbox that no return line has ever named
after the chase-after period — fourteen days out of the box, and you can set it — appears here.
*What to do:* nothing has been lost, and LGERP still holds every one of them. The list is
telling you that your ingestion is either not watching the outbox or not writing a return file.
Check that before the list gets any longer.

**Failed.** One document that could not be written: its bytes are not where the row says they
are, its stored file does not match the checksum the register holds for it, or its description
has gone. The pass carries on — one bad document never stops the other hundred and
ninety-nine. *What to do:* read the reason on the row, fix the cause (the attachment
consistency check answers most of them), then **put it back on the queue**. After five attempts
a document stops being retried and waits for a person, because a document that has failed five
times is not failing because of weather, and retrying for ever would mean the same five rows at
the front of every pass for a year.

**Rejected.** Your records system took the line and said no. Their words are on the row. *What
to do:* fix what they objected to and requeue it; a requeue is recorded with who decided it,
because the EDRMS said no once already.

**Unmatched return lines.** Every line of every return file is kept with what became of it,
including the ones that matched nothing:

| Outcome | What it means |
|---|---|
| `unknown_token` | A token LGERP never issued. Usually a second LGERP writing into the same folder, or a return file from another system entirely |
| `not_written` | A record number against a token LGERP has no written document for |
| `already_captured` | Custody had already passed for that token. Nothing was done twice |
| `checksum_mismatch` | Their checksum is not what LGERP wrote. **Custody refused** |
| `rejected` | Their ingestion refused the document, and said why |
| `malformed` | The line could not be read as a token and a record number |

*What to do:* open the file's lines and read them. `unknown_token` is almost always the
interesting one — it means something is returning lines for documents this LGERP never sent.
**None of these transfers custody**, so the documents involved are still LGERP's.

**Held on a missing access mapping.** Described, queued, and waiting on one word from you. *What
to do:* the dry run lists every marking that is holding documents up, with a box beside each.
Fill them in and the documents are written on the next pass.

**A pass that refused.** A refusal is a result, not an error: it appears in the pass history
beside the passes that wrote, with the sentence saying why. A pass refuses — rather than failing
a row — when no folder is declared, when the chosen folder cannot be used, when the outbox
already holds files LGERP did not write, or when the folder belongs to another environment.

---

## A test environment cannot write into production's folder

A test environment is normally refreshed from production, which means it holds a copy of every
document the council has. Pointed at the live ingestion folder, it would push the council's
entire corpus through their EDRMS a second time — every document ingested again, every record
number coming back against a copy, every retention decision duplicated.

So the drop folder carries a **claim file** naming the environment and the database that own
it, and an instance whose environment does not match the claim **refuses the whole run**. Not a
row: the run. Nothing is written, and the refusal is recorded with both environments named, so
the person reading it can tell which of their two problems it is — the wrong folder on this
machine, or the wrong environment setting.

The check is on the folder rather than in the configuration, deliberately. The way this
actually happens is somebody copying the production environment file onto the test machine —
which copies the configuration, the root list and the chosen folder along with it.
Configuration cannot catch a mistake whose mechanism is that the configuration was copied. A
file sitting in the folder can, because the folder is the one thing the two installs genuinely
share.

**A test environment that needs a drop folder needs its own drop folder**: one line in *its*
environment file, pointing somewhere that is not the live ingestion folder.

**There is no override, and that is deliberate.** An environment mismatch is not something an
operator should be able to press past at 4:55 on a Friday.

The same claim is what catches a second LGERP — a different database in the same environment —
writing into one folder. Two systems feeding one ingestion means each of them sees return lines
for documents it never sent, and neither can tell a rejection from somebody else's success.

---

## What this adapter never does

**It deletes nothing.** Not a document, not a capture row, not a return file. Return files are
moved into `return\processed\` and kept. A skipped document keeps its row and the reason it was
skipped, because a skip with nothing beside it is indistinguishable at audit from a document
that was quietly lost. After custody passes, what LGERP still holds is a cache, and it stays:
clearing it would be a deliberate act of its own and there is no such thing here yet. It is
certainly not a tidy-up this adapter performs on the way past.

The one file it removes is a staging temp file whose read-back did not match the document it
was supposed to be. That file has never been visible to anything and is not a copy of anything.

**It does not change what your EDRMS holds.** LGERP writes into a folder and reads a file out
of one. It cannot amend, reclassify or destroy anything in your records system, and it has no
credential that would let it.

---

## What is NOT built

Stated plainly, because a records manager evaluating this needs the boundary, not the sales
pitch.

- **The only wire adapter is to Content Manager** (CONTENT-MANAGER.md). Nothing talks to
  Objective, TechnologyOne or SharePoint over a network. For those, both halves of this page are
  folders: loading the export is your EDRMS's own tool, run by you, and the drop folder is read
  by your own ingestion, configured by you.
- **An export still transfers no custody.** Writing a folder proves nothing was confirmed, so
  an export leaves `Custodian` as `lgerp` on every row. Custody moves only through the drop
  folder's return file, and only on a line that names a record number.
- **Neither half has been run against a real EDRMS ingestion.** We have tested that the export
  round-trips through LGERP's own importer, that files are byte-identical to the originals,
  that checksums verify and that file names survive Windows; and we have tested the drop
  folder's ordering, its claim check, its return parsing and its refusals against a filesystem
  and a database. **We have not run DataPort, Objective or TechnologyOne ECM, and nothing here
  has ever been picked up by a council's real ingestion.** Expect your first pass to find
  things, and expect your records consultant to iterate on the column mapping once.
- **Neither half has a scheduler yet.** An export runs when you run it. A drop pass and a
  return read are both started from the screen — the fences around the writer are built as
  though it ran unattended, because that is what it is for, but today somebody presses the
  button.
- **There is no way to purge the cached copies of captured documents.** Once your EDRMS has
  custody, what LGERP holds is a cache, and nothing clears it. That is deliberate for now —
  destroyed is destroyed, and a tidy-up that ran on its own would be the wrong shape of thing
  to build first — but it means the disk does not get smaller when custody moves.
- **Not every file in LGERP is a record.** Service-request list thumbnails are excluded on
  purpose — they are renderings of the photographs beside them, and forty thousand of them
  filed next to their originals would be forty thousand things for a records officer to
  explain.

---

## For the administrator: turning it on

One setting, in the server's environment file, then restart the API:

```
RECORDS_EXPORT_ROOTS=D:\edrms-staging
```

Several folders are separated with `;`. Each one must already exist — an export writes into a
new folder *inside* one of these, and never creates the destination itself. The whole
filesystem, and the system directories, are refused whether or not somebody declares them.

Choose the folder as carefully as you would choose where to put a database backup, and for
the same reason: **what lands in it is the council's entire document holding, decrypted.**
Put it on a drive with room for the whole corpus, restrict it to the records team, and take
it off the general file share.

The screen needs **`migration.run` and `admin.config` together**. That pair is deliberate:
`migration.run` is the cutover permission, and a cutover officer loading registers for a
fortnight should not, on their own, be able to make a decrypted copy of every document the
council holds. Both are held by the Administrator role.

### And the drop folder

The other setting, in the same file, spelled the same way:

```
EDRMS_DROP_ROOTS=D:\edrms-in
```

It is a **separate** folder from the export's. The export's is a staging area you purge; the
drop folder is your ingestion's own folder and LGERP writes into it for years.

On Windows this is `local-config.ps1` in the LGERP folder, and it is worth knowing that
**Setup.bat rewrites that file from scratch every time it is run** — so a line added by hand
there survives an upgrade (which copies the file) but not a re-run of Setup, which is the same
trap that put the network settings in `local-network.ps1` instead. Setup writes the line
commented out, with a note; uncomment it, put your folder in it, and write the folder down
somewhere that is not only that file.

Restart the API afterwards. Nothing else can point this at a folder.

The EDRMS Drop Folder screen needs the same **`admin.config` and `migration.run`** pair to
change anything, and for a stronger reason than the export does: switching it on decides where
the council's records live, and once a record number comes back LGERP stands back from that
record entirely. Reading the screen — the queue, the chase-up list, what happened to one
document — needs only **`disposal.view`**, which is what a records officer holds. The one work
list that matters must not sit behind the one permission the person who has to work it does not
have.
