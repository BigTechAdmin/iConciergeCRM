# LGERP, the properties cluster and the export a council actually sends

Build `the-properties-cluster-and-the-export-2026-10-05a`, content identity `8428e6839a42`, 1,814 files. Gate green: **88 suites, 0 failures**, verified from a clean extract.

Two items off the register, A1's properties cluster and A7. Between them they turned up ten live defects, and every one of them is something a council would have met in its first weeks.

---

## 1. The properties cluster

Twenty-seven routes that nothing in the test tree so much as named, fourteen of them writes. They now have a suite of their own, `db/propertytest.js`, at 87 checks. The route ratchet moved from **225 to 198**, and on the number that matters, from **112 to 96**.

Seven defects came out of it.

### Cancelling a property was the one act with nobody's name against it

Retiring a property and restoring one both went through the helper that tells the audit trigger who is acting. Cancelling one did not. So the heaviest of the three status changes in the module was recorded with no officer against it, and the property's own audit screen showed it as a change by nobody.

It had been that way since the module shipped, and it was found by writing a test rather than by reading the code. That is the part worth dwelling on, and it is why there is now a ratchet for the whole class (section 3 below).

### Four Delete buttons reported success for a row that was not there

Attributes, building records, valuations and documents all answered `deleted` with a 200 whatever was actually there. An officer clearing a duplicate off a screen somebody else had already tidied was told it worked. The parcel delete beside them has refused this since it was written; these four are now in line with it.

### Deleting the current valuation left the property with no current valuation

Three years of valuations, delete the current one, and the property had two valuations and none of them marked current. A rate is struck on the current valuation. It now promotes the most recent remaining one and says in the response which it promoted, so the screen can say so too.

### A settlement left the rate notice addressed to the seller, or to nobody

Two faults, one cause, and this is the one I would have hated to find after go-live.

A transfer of ownership ended the seller's link and recorded the buyer, but left the **primary owner** flag on the seller and gave it to nobody. The DataWorks extract's PRIMARY_OWNER column, which is what a records system keys its owner on, came out **blank for every property that had ever changed hands**. A settlement is the commonest transaction a property register handles.

And underneath it: **every property created after go-live had a rate notice addressed to a blank**. The rate assessment is created by a database trigger the instant a property is inserted, with no ratepayer, because at that instant nobody owns it. Nothing ever went back and filled it in. The demonstration data hides this completely, because the seed sets ratepayers by hand.

The rule is now written once, in one place: the first current owner of a property is the primary one without anybody ticking a box, ending a link hands the flag to a current owner rather than leaving it on a former one, and the assessment's ratepayer follows the owner.

**With one deliberate exception, which is the part that makes it safe.** The ratepayer is not always the owner: a Crown lessee, a managing agent and a life tenant are all legitimately somebody else. So the ratepayer moves only where it was NULL, or where it was tracking an owner whose link this very transaction just ended. A third party the council typed in deliberately is left exactly where it is, and the suite proves that by naming a managing agent and then transferring the property.

### Renaming a suburb did nothing to the addresses in it

Correcting the suburb somebody misspelled in 1998 is the first thing a council does after a migration. It refreshed the streets and stopped there. The street read "Beardy St, Correctedville" and every address on it still read "Beardy St, Oldname" — on the rate notice, in the certificate snapshot, in every flat-file extract, and in the service-request search index. Renaming a street had the same hole.

Both now recompose the addresses on the affected streets and tell the officer how many moved, because somebody who corrects a spelling and is told "Suburb updated." has no idea whether four hundred rate notices just changed. Done in the request rather than in a job because it is quick enough to be: measured at **4.3 seconds for 20,000 properties**, against a 30-second statement timeout, with the local timeout lifted anyway so a very large suburb cannot half-finish. A save that changes only the state rewrites nothing.

### A latitude of 400 was stored without a word

The property then drew nowhere, which looks like a map fault rather than a data fault, and is the sort of thing a council chases for a week. The range checked is the globe rather than New South Wales, on purpose: a bound that says "not on Earth" is the one nobody has to argue with.

### And one hardening, found rather than suffered

"The assessment for this property" is a GET that mints a rate assessment number on first access, and the table has no unique index on the property. The check and the insert were two statements on two connections, so two callers arriving together would both insert. Two callers arriving together is one officer with the property open in two tabs. It is now one transaction behind an advisory lock keyed on the property, with the fast path still a single lock-free read.

---

## 2. The document migration loader, against a real export

A7 said the loader had only ever been run against fixtures. It now runs against an index with every awkward shape a council's export actually carries, all at once: Windows backslashes and a UNC path in the same column, file names with commas, smart apostrophes, ampersands, hashes and accents, six folders deep with spaces in every one, CRLF, a byte-order mark, a blank line Excel left in the middle, no terminator on the last line, the old system's column names in its own casing, four date formats, padding round every value, files deleted in 2011, a scan past the size cap, a zero-byte page, an executable, a duplicate index row, and the same subdivision plan filed against two properties.

**The loader came through it well.** Eleven lines were refused and every refusal named the line and said what to do about it: "is an absolute path. Manifest paths are relative to the document source folder", "There is no file at … in the document source folder", "is empty (0 bytes). An empty file is a failed scan, not a document", "is not in the register — load Properties before the documents that belong to it". No stack traces, no constraint names, and ten good rows loaded alongside the eleven refusals.

**One thing was wrong.** A doubled separator was refused. `Property/2021//scan.pdf` is the same path as `Property/2021/scan.pdf` under every definition there is, and it is exactly what a twenty-year-old export produces when it joins a folder column that already ends in a slash to a file name column. Refusing it bought nothing — an empty segment cannot escape anything — and cost a hand edit on every affected row of a 400,000-row index. Empty and `.` segments are now collapsed, `..` is still refused, an absolute or UNC path is still refused before this is reached, and the normalised path is what a document is keyed on so the same file written two ways is one document rather than two.

### And the one that was not on the register

Every import screen in the product read its file with `file.text()` or `FileReader.readAsText()`. Both decode as UTF-8, unconditionally, and both substitute a replacement character rather than failing.

Almost no council export is UTF-8. Authority, Civica, TechnologyOne, Pathway, twenty years of Access databases and Excel on an Australian Windows desktop all write **Windows-1252**. So:

| What the council sent | What came across |
|---|---|
| Smith's Farm, Café | Smith?s Farm, Caf? |
| Ó Briain | ? Briain |
| Ratepayer – final notice | Ratepayer ? final notice |

Permanently, with nothing on any screen saying so, in a load that is run once. It is found months later by the ratepayer whose name is wrong on their notice.

The character set is now read off the file rather than assumed: a UTF-8 or UTF-16 byte-order mark is a signature and is read as one, otherwise UTF-8 is tried strictly, and a file that is not valid UTF-8 is read as Windows-1252 — and the screen **says so**, in a sentence that tells the officer to check the accents before loading. All eight screens that open a file go through the one decoder, and the release gate loads that exact module and tests its decision table against real byte sequences.

---

## 3. A new ratchet: a change with nobody's name on it

The cancel defect was found by writing a test, not by reading the code, and it had been wrong since the module shipped. Sixty-five tables carry an audit trigger and the acting user comes from one place, so the question "which writes reach the audit log with no name on them" is answerable rather than a matter of opinion.

`db/attributiontest.js` answers it, lists the twenty-four that remain with the reason beside each, and holds a budget that may fall and may not rise. Some of what is on the list belongs there and says so: a failed-login counter is incremented on behalf of somebody who has not proved who they are, and a resident has a portal account rather than a staff one.

Five administrator-configuration writes were fixed on the spot — the property defaults, the resident-app switches, the GIS address service and the Google Maps key — because a configuration change nobody can be asked about is the first thing an ISO 27001 auditor finds, and `platform.council` carries an audit trigger precisely so that question can be answered.

---

## 4. What was checked

Gate green: **88 suites, 0 failures.** Four of them are new.

- **Property register: 87 checks**, covering all twenty-seven previously unnamed routes.
- **Document migration against a real council export: 40 checks.**
- **Import file encoding: 19 checks**, against real byte sequences.
- **Audit attribution: 8 checks** and a budget of 24.
- Route coverage ratchet lowered to **198 / 96** and the list refreshed.
- Re-run green alongside them: Property 101, Rates 254, Customers 332, Security 427, Streets 14, Document migration 85, EDRMS drop 178, Records metadata 116, API shape, migration, onboarding and cutover 141.

When you unzip it, `http://localhost:3000/health` should say `the-properties-cluster-and-the-export-2026-10-05a`. If it says anything else the old server window is still running: close it fully before restarting.

**Still open on the register**, and honestly so: A1 is down to 198 routes and 96 writes, with finance the next cluster I would take. Everything else that is open needs a Windows machine, a real handset, a third party, or a person who is not me — the screen reader and the assistive technology user above all.
