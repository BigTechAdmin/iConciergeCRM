# How to test LGERP

There are three ways to check the system, and it's worth doing all three.

- **A. The automated self-test** proves the "plumbing" works — every feature
  saves to the database correctly. One click, ~30 seconds, gives a PASS/FAIL.
- **B. The database check** looks inside *your real* database and shows what's
  stored and the most recent changes — the quickest way to confirm the app is
  actually saving your work to PostgreSQL.
- **C. The manual walkthrough** is you clicking through the screens to confirm
  it looks and behaves the way you expect.

---

## A. Automated self-test (one click)

1. Make sure you've run **Setup.bat** at least once (so the server is built).
2. Double-click **Test.bat**.

It builds a **temporary copy** of your database, loads the sample data, starts
the server against that copy, runs ~34 checks across every feature, then removes
the copy. **Your real data is never touched.**

You'll see a list ending in something like:

```
==================================================
  RESULT:  34 passed,  0 failed
  ✅  Everything is working.
==================================================
```

If anything shows `✗`, note the line and send it to me — it names exactly which
feature and check failed.

**The results are also saved to `selftest-log.txt`** in the folder, so even if
the window scrolls or closes you can open that file (or send it to me).

**If the window "just flashes" and closes:** it hit a problem before it could
show anything. The window now stays open (press Enter to close) and writes
`selftest-log.txt`. If it still flashes, run it from a prompt so you can read the
message: open the `C:\lgerp` folder, click the address bar, type `powershell`,
press Enter, then paste:

```
. .\local-config.ps1 ; cd db ; node selftest.js
```

The most common causes are that **Setup.bat hasn't been run yet** (the server
isn't built), or **Node.js is older than version 18**.

What it verifies: configuration is data-driven; add/edit fields; define
attributes; number formats generate; create/edit a property; the structured
address composes; audit logging; quick-find address; subdivision &
consolidation; bulk attributes; improvements; valuations with history;
ownership & occupier types; street/suburb registers; property/street/title
imports (match-or-generate, comma-safe names, classification); CSV export; and
the GIS address search.

---

## B. Check your real database (is it saving my data?)

The self-test above uses a throwaway copy, so it deliberately never touches your
real data. To confirm the app is writing to **your** database, use this instead.

1. Double-click **Check-Database.bat**. (It only reads — it never changes anything.)

It connects to the same database the app uses and prints three things:

- **Connected to database "LGERP"** — confirms it reached PostgreSQL at all. If
  this fails, PostgreSQL isn't running or the connection changed (re-run Setup).
- **What is in the database** — a count of properties, parcels, owners,
  buildings, valuations, attributes, streets, suburbs, documents, and total
  logged changes. Non-zero counts mean data is stored.
- **Most recent changes** — the newest entries from the audit log (when, which
  table, insert/update/delete, and who). Every save the app makes lands here.

**The definitive test that writing works:**

1. Run **Check-Database.bat** and note the "Properties (active)" number.
2. In the app, add a new property (or edit an existing one and Save).
3. Run **Check-Database.bat** again.

The count goes up (for a new property), and your change appears at the very top
of "Most recent changes" with "Last change was just now." That proves the data
is being written to PostgreSQL — not just shown on screen and lost.

Other ways to see the same thing:

- **In the app:** open any property → the **Audit** tab lists that property's
  own change history (who changed what, when).
- **Directly in PostgreSQL** (if you use pgAdmin or `psql`): the data lives in
  the `LGERP` database under the `property` schema (e.g. `property.property`),
  and every change is in `audit.audit_log`.

---

## C. Manual walkthrough

Run **Start.bat**, open the app, and go through the list. Each item says what to
do and what you should see.

### Navigation & search
- [ ] Left menu shows **Property, Streets, Suburbs, Administration** (Number
  Formats, Property Attributes, GIS Integration) and a "Coming soon" list.
- [ ] **Search Properties** shows the grid with filter boxes above each column.
  Type in the **Address** filter — the list narrows as you type.
- [ ] Type a lot/plan (e.g. `245113`) in the **Title** filter — matching
  properties appear.
- [ ] The **⚙** button on a row opens the cog menu (View, Edit, Subdivide,
  Parcels & Titles, Attributes, …, plus the "coming soon" cross-module links).

### Create a property (structured address)
- [ ] Click **+ New Property**.
- [ ] In **Quick find address**, type `9 Poplar Ave Elizabeth Hills`, pick the
  suggestion → Unit/House/Street fields fill in and the **Composed address**
  shows at the bottom. The Street shows "✓ linked to the register".
- [ ] Scroll down — you should see grouped sections: Address, Planning, Rating,
  Title & Identifiers, Location (Ward, LGA, Parish, County…), Land (Frontage,
  Depth, Land Classification), Occupancy, Additional Information.
- [ ] Click the map to drop a pin. Click **Create property** — it appears in the
  list with the composed address.

### The property drawer (tabs)
Open a property (cog → View). Confirm each tab uses the same clean layout:
- [ ] **Details** — the structured address + fields.
- [ ] **Parcels & Titles** — the title(s); **Edit** changes lot/plan/type.
- [ ] **Attributes** — add one; use **＋ New type** to define a new attribute.
- [ ] **Improvements** — add a building (type, material, year, area).
- [ ] **Valuations** — add a valuation (land value, CIV, site value, date);
  it appears in the history. Add another marked "current" — the previous one
  loses its ✓.
- [ ] **Owners** — add an owner with an ownership type/share; add a tenant or
  commercial tenant; **End** an owner to make them historical.
- [ ] **Documents** — upload a file; it lists.
- [ ] **Audit** — shows the changes you just made (who/when/what).

### Subdivision & consolidation
- [ ] On a property with a title, cog → **Subdivide**. The button stays greyed
  with a note until you enter a plan number; enter one, generate lots, and
  **Execute** — the new lots appear and the parent is retired.
- [ ] Tick two properties → **Consolidate** → the merged parcel is created.

### Bulk attributes
- [ ] Tick several properties → **Apply attributes to N** → add two or three
  attributes with **＋ Add another attribute** → Apply. Open one of them and
  confirm all the attributes are on it.

### Import / export
- [ ] Property → **Import / Export → Import** → upload
  `property-import-template.csv` → confirm the column mapping fills itself →
  Import → it reports how many were added/updated; the properties appear with
  titles.
- [ ] Streets → **Import / Export → Import** →
  `street-import-template.csv` → the mapping offers Street Name, Street Type,
  Suburb, Post Code, State (not just one field) → Import.
- [ ] Property → **Import Titles** → "Generic Title Particulars (CSV)" →
  `title-lpi-import-template.csv` → tick "create unmatched" → run → the parcels
  import with owners and zoning.
- [ ] Any grid → **Excel/Export** downloads a CSV.

### Administration
- [ ] **Number Formats** — change the Property Number prefix/padding; the "Next"
  preview updates live; Save.
- [ ] **Property Attributes** — add / rename / deactivate an attribute.
- [ ] **GIS Integration** — pick a provider, enter a URL, **Save**, then
  **Search** a sample address (with no live GIS it falls back to the register).

### Registers
- [ ] **Streets** and **Suburbs** screens list records with filters; **Create**
  adds one; **Configure Fields** and **Columns** work.

If everything above behaves as described and the self-test shows all green,
the property module is working end-to-end.
