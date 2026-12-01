# Getting a council's data in

A council buying LGERP has to bring their world with them: their staff, their org chart,
their customers, their ledger, their properties, their rate book, their assets, their
streets. This is how, and what it now guarantees.

**Administration → Set Up Your Council.**

---

## The shape of it

**Thirty datasets, in dependency order.** The wizard will not let you load rate
assessments before properties, or positions before the org units they sit in — each step
says what it needs first and takes you there.

| | Dataset | |
|---|---|---|
| **Foundations** | Chart of Accounts · Opening Trial Balance · Suburbs · Streets · Properties · Land Valuations · Customers · **Property Ownership & Roles** | |
| **The budget** | **Adopted Budget** (one row per account per year, or phased over twelve months) | |
| **The rate roll** | Rate Assessments & Balances · **Aged Rate Arrears** | |
| **Sub-ledgers** | Sundry Debtors (AR) · Creditors (AP) · Fixed-Asset Register | |
| **What you charge** | **Fees & Charges** (one row per fee per financial year — the shape your adopted schedule is already in) | |
| **Treasury** | **Restricted Reserves** · **Investments** · **Borrowings (Loans)** · **Grants** | |
| **The organisation** | Organisation Units · Positions · Employees · Staff Sign-ins | |
| **The customer history** | **Service Request History** · **Service Request Notes** | |
| **The paper** | **Scanned Documents & Files** | |
| **Recordkeeping** | Disposal Authority — published schedule · Disposal Authority — classification scheme · Disposal Authority Classes (your own) · Disposal Class Mapping | |

**None of the five finance datasets posts a journal, and none of them should.** The opening
trial balance already carries the cash, the investments, the loan liabilities, the restricted
equity and the grant income. A reserve load that posted a transfer would restrict the same
money twice and would land in this year's income statement; a loan load that posted a drawdown
would bring in cash the council never received. So each of them is a position carried across.

Two of them are worth reading about before you start:

* **The adopted budget** sets the *adopted* figure, and any revote already approved for that
  account and year is added on top. So re-loading a corrected budget in March does not wipe the
  adjustments council approved in December. The summary states the operating result your file
  comes to, which is the number to check against what council adopted: an expenditure column
  loaded into the income side turns a deficit into a very large surplus and nothing else on the
  screen would look wrong.
* **Borrowings** carry the original amount drawn *and* the balance outstanding from the
  lender's statement. The repayment schedule is rebuilt from your original terms and marked
  paid up to that balance, so the next repayment due is the next real one rather than one from
  the year the loan was drawn. It will not land to the cent on a loan that has had a rate reset
  or an early repayment, and the difference is reported per loan rather than hidden.

The **service request history** is the largest register most councils hold — tens of
thousands of rows, open and closed — and it is the one residents actually ask about. It comes
in two files because a request has many notes and your extract comes out that way. Three
things about it are worth knowing before you start:

* **Your reference is kept exactly as supplied.** It is on the letters you sent and in the
  resident's own email. Where your references are numeric, the counter that issues new ones is
  pushed past the highest you load, so a request raised in three years cannot collide with one
  of these.
* **Open requests arrive as work still to do** — on the register, on the dashboards and in the
  overdue figures — and each is given its request type's workflow so you can finish it here.
  Closed ones are history and are deliberately given no workflow.
* **Notes are internal unless the file says otherwise.** Leaving the *Visible To Resident*
  column blank keeps a note staff-only, and the summary tells you how many you are about to
  publish before you commit.

The four recordkeeping datasets are the exception to everything below about column mapping.
A retention and disposal authority is a **legal instrument** with a published shape, and the
two "published" loaders take the State Archives export **exactly as downloaded** — tab
separated, UTF-16 or UTF-8, fourteen fixed columns. There is nothing to map, and a file whose
columns are not the published ones is refused by name rather than mapped onto something that
fits: pointing *Retain Style* at *Retention (years)* would turn "required as State archives"
into "destroy after one year". LGERP already ships the ten authorities every NSW council runs
with all 1,491 of their classes, so these are for a **revised** authority or one of your own.
See DISPOSAL.md.

Each one: download a CSV template → pick your file → check the column mapping → map any
values that don't match ours → preview → load.

## The step that loads nothing: **Records**

After the last dataset and before the checklist there is one more step, and it is the only one
that uploads nothing. It is a **decision**, not a file.

LGERP ships the ten published authorities with all 1,491 of their classes **and no mapping at
all** — because where this council's records file is a filing decision with a legal instrument
behind it, and it is not ours to make. The consequence is worth being blunt about: until that
decision is made, every document the system stores is **described and not sentenced**. LGERP
knows what each file is and has no retention period for it, so it never falls due, never
appears in a disposal run, and can never be lawfully destroyed. *Everything else in the
disposal module is correct and acts on nothing until this list reaches zero.*

The step:

- **Confirms the authorities.** Which are in force, which have their class lists fully loaded,
  and that FA450 is the functional authority for local government. An authority that is not
  fully loaded is named as **blocking a disposal** here, before any mapping is made — a mapping
  to a class in a half-loaded authority looks finished and authorises nothing. A council that
  runs an authority of its own loads it from the same walked drawer the Disposal Authorities
  screen uses.
- **Lists every register and every record type in one place**, with what each is mapped to and
  what it is not, and **the unmapped count as the number being worked down to zero** — around
  113 record types, plus one decision for each register that has no record type of its own
  (rate assessments, property files, personnel, WHS, venue hire, the knowledge base).
- **Orders the work by weight.** Not mapped first, then the types leaving the most documents
  unsentenced, then the types carrying the most records: mapping the request type with forty
  thousand requests matters more than the one with two.
- **Maps in place** — one type, or several at once with one classification. It is the same
  form, the same classification control and the same save as Administration → Records Mapping,
  which is where the work can be reviewed and changed afterwards. There is one mapping path and
  one gate on it: a change that would keep records for **less** time than they are kept now is
  reported and refused until it is explicitly confirmed.
- **Says what mapping does before it is committed**: which class, what retention in plain
  English, how many already-filed documents would be re-sentenced, and how many documents
  sitting described-and-unsentenced would get a retention period out of the decision.

It sits last because the wizard's order is a dependency order: mapping is only meaningful once
the authorities are loaded, and sentencing only matters once the documents exist.

## What it guarantees

**Your identifiers survive.** If your file supplies an assessment number, a property number
or a customer number, that is the number the system keeps. It only mints a new one when you
haven't given it one — and after the load it pushes every internal counter past your highest
imported value, so the first new record you create can't collide with an old one.

*This is the guarantee that matters most.* Those numbers are printed on rate notices already
in letterboxes, on BPAY references sitting in people's banking apps, and on direct-debit
mandates. Losing them is not a formatting problem.

**Loading twice does not duplicate.** Every dataset has a natural key and every load is an
upsert on it. Fix twelve bad rows in an eighty-thousand-row file and load the whole file
again — you get twelve new rows and 79,988 left alone. This is the normal way to work, not a
recovery procedure.

**Nothing is written until you say so.** Preview validates every row against the real
database and reports exactly what would be added, what would be updated, and what would
fail — with the reason and the raw row, downloadable as a CSV to fix.

**A load runs on the server.** You upload the file and close the tab if you like; the load
keeps going, and when you come back the wizard offers to reattach. **20,000 properties load
in about five seconds.**

**A bad load can be undone.** Every batch records what it created, and Undo removes exactly
that — and refuses if something has since been built on top of it.

**Some files are refused whole.** An opening trial balance that doesn't balance, or a set of
positions that report to each other in a circle, is rejected before a single row is written.
These are not row errors; they are the file being wrong.

**Your ledger is your ledger.** Load your opening trial balance first and it becomes the
authority: the sub-ledger loads then reconcile *to* your control accounts and report any
variance, instead of inventing balances and plugging the difference into Accumulated Surplus.

---

## Your scanned documents

Every dataset above moves **rows**. The last one moves **bytes**, and it works differently
for a reason worth a paragraph.

A council of forty thousand properties has somewhere between fifty gigabytes and a
terabyte of scanned material behind those registers: s10.7 certificates, DA files,
correspondence, property photographs, hardship applications, decades of rate-notice
copies. That is not something a browser is going to carry. At four megabytes a request it
is fifty thousand uploads that all have to succeed while a tab stays open.

So the **files are not uploaded. The index is.**

1. **Put the export where the server can read it.** Usually this is your records share,
   mounted read-only on the LGERP server. Whoever installs LGERP names that folder in the
   configuration file and restarts; the wizard then offers it, and can offer nothing else.
   *You cannot type a path on the screen, and that is deliberate* — running an import must
   never mean being able to read any file on the server.
2. **Upload an index.** One row per file: the path **inside** that folder, the record it
   belongs to, and whatever else you have — a title, your own filing category, the date on
   the document, the system it came out of.
3. **Preview.** This is the step that earns its keep. It checks every file in the index is
   actually there, readable, an ordinary file, of a sensible size and a kind of document —
   and it tells you the total, in gigabytes, and where it is going to be written, *before a
   byte moves*. On a real export, "eleven thousand of your files are not where the index
   says they are" is exactly what you want to find out on the Tuesday.
4. **Load.** The files are read, checksummed and stored — on your file share, in your
   object store, or in the database, whichever this council is configured for, and
   encrypted if you have encryption on. They are then ordinary documents: they appear on
   the property, assessment or customer they belong to, they open under the same permission
   as a document an officer uploaded this morning, and they are erased with the record if a
   resident exercises their rights.

**What a document is attached to.** A property (by property number), a rate assessment (by
assessment number) or a customer (by customer number, or by the legacy reference you loaded
your customers under). A row naming a record that is not in the register is reported with
the dataset to load first — it is not skipped quietly, and it does not stop the load.

**The migration record does not keep your documents.** Every other dataset's ledger holds
a copy of the file it loaded, for thirty days, so a load can be re-run and reviewed. For
documents it holds a catalogue card instead — the path, the record, the date, the size and
the checksum, about four hundred bytes a document whatever the document weighs. A ledger
that kept the files would be a second copy of your entire document history sitting inside
the database.

**Loading twice does not duplicate, and does not re-copy.** A document is matched on the
record it belongs to plus the path it came from. Re-running the index re-reads each file to
see whether the scan has changed; one that has not is left exactly where it is, and one that
has been re-scanned is replaced. So correcting three hundred rows of a four-hundred-thousand
row index is a re-run of the index, not a second copy of the share.

**Undo removes the files as well as the rows** — the ones that batch created, verified one
by one, and nothing else. A document another load brought in, or one an officer uploaded
afterwards, is not touched.

**What is refused, per row, with the reason:** a file that is not there, one that is empty
(a failed scan is not a document), one larger than the single-document limit, one that is
not a kind of document, one the server cannot read — and anything that points **outside**
the folder your administrator declared: an absolute path, a `..`, or a shortcut that leads
out of it. The rest of the index carries on loading.

---

## Are we ready to go live?

The last step is a checklist, and it is the most useful screen in the wizard. It answers
*did we forget anything?* against the live database — around thirty checks, grouped, each
one naming the screen that fixes it:

- This council is still called "Demo Regional Council"
- No financial year covers today
- None of the 41 fees in the catalogue has an adopted amount for the current year
- 4 of 4 rating categories in use have no adopted rate for this year
- 12,004 of 41,203 properties have no current owner
- 8,441 properties are not linked to a street
- Positions that report to each other in a circle
- The shipped administrator account is still enabled
- Contractor addresses are still `@council.example`
- Internal numbering that would collide with what you imported
- 113 of the 115 record types have no records classification, so their documents are described
  and never sentenced
- 14 records registers are not mapped to anything
- An authority that is in force but whose class list is not fully loaded, so nothing can be
  disposed of under it

Nothing is green until it is true. Run it, fix what it names, run it again.

---

## Practical notes

**Excel → File → Save As → CSV UTF-8.** The wizard reads CSV (and tab-separated). It
deliberately does not read `.xlsx` — a spreadsheet parser is a large dependency to ship to a
council PC with no internet, for a conversion Excel already does in two clicks.

**Your column names don't have to match ours.** The wizard matches them for you and lets you
correct anything it got wrong. It also handles the values: if your file says `RES` and we say
`R2`, you map it once on screen rather than find-and-replacing in Excel. Set the date format
once per file — a NSW extract is almost always DD/MM/YYYY.

**Load order matters and is enforced.** Suburbs and streets before properties, properties and
customers before ownership, ownership before assessments, arrears after assessments.

**Ownership is its own dataset.** Properties and customers are two registers; the thing that
joins them — who owns what, in what share, from when — is a third file. Without it there is
nobody to address a rate notice to.

**Aged arrears matter.** One lump opening balance is enough to make the ledger balance and
not enough to age, charge interest on, or recover. Load them by origin year; the wizard
checks they sum, per assessment, to that assessment's opening balance.

**Staff sign-ins are shown once.** The load generates a one-time password per user and shows
you the list a single time — print it or save it then. It is not recoverable afterwards, by
anyone, on purpose.

**The council's code is not a rename.** The code (`DEMO` out of the box) is the tenant key: it
binds encrypted secrets, the resident app's configuration and the database registry. It can be
set while the system is still empty; after that, changing it is a deployment operation, and
the wizard will tell you what it is bound to rather than let you break it quietly.

---

## Still to come

- **`.xlsx` is not read** — CSV only, deliberately (above).
- **Documents arrive with an index, or not at all.** If your old system can export the
  files but cannot produce a list of which file belongs to which record, nothing here can
  work that out for you — a folder of TIFFs named `IMG_04413.tif` is not filed against
  anything. Some councils can generate the index with a report out of the old system;
  otherwise it is a spreadsheet exercise before the cutover, and it is worth starting early.
- **A document can be filed against a property, an assessment or a customer.** Not yet
  against a service request, a DA or a permit — those registers do not have a bulk import
  of their own yet, so there is nothing for the documents to attach to.
- **Archives are not unpacked.** Point the wizard at the folder of files, not at a ZIP of
  them.
- **Service-request history is not importable.** Councils often want two or three years of
  it. It is the obvious next step and the document side is already built for it: a service
  request that could be named by a natural key would be one more row in the manifest's
  Record Type column.
- **Open permits and DA applications** can be loaded through the general Import/Export, but
  have no wizard step of their own.
- **Reserves, investments, borrowings and grants** — needed for the statutory statements, and
  currently entered by hand.
- **Budgets** (`gl_budget`) for the go-live year are not importable.
