# LGERP, the customer and the properties

Build `the-customer-and-the-properties-2026-10-06c`. The first of three builds working through what you asked for.

You were right about Set Up Your Council, and the customer template was worse than it looked.

---

## 1. A customer file that knew nothing about property

The link between a customer and their property lived **only in a separate file** — step 8, Property Ownership & Roles. So a council that loaded Customers and stopped, which is what "load your customers" sounds like it means, ended up with a register of names and:

- no owner against any property,
- no addressee for a rate notice,
- nothing for the resident portal to match a sign-in to,
- and a property register whose owner column was blank.

The customer template now carries **Properties Owned** and **Ratepayer For**. Property numbers, separated by a semicolon, and they create real roles on the register as the people load. Semicolons rather than commas because the file is a CSV, and a separator that is also the field separator is a trap that only shows up on the row with two properties in it.

The two are separate columns because the owner and the person who pays are not always the same person: an owner who rents the property out, an agent who pays on their behalf, a life tenant. That distinction is the whole reason the role column exists.

**The separate file is still there and still matters.** It is what you need for shares between joint owners, ownership types, start and end dates, land-registry references, purchase prices and ownership history. What has changed is that it now **fills in** the links the customer file made rather than duplicating them, and the guidance on both files says which one to reach for. The suite proves both directions: a customer re-run does not flatten a share the ownership file set, and an ownership load does not duplicate a link the customer file made.

A property number that is not in the register is a row error **naming that number**, on the row that carries it, and that customer is not loaded — so you do not end up with a half-linked ratepayer.

---

## 2. Seven fields that existed and could not be loaded, and one that did not exist at all

These have all been columns on the customer table since 2026 and were reachable only through the general Import/Export screen, never from the wizard. A council following the setup steps in order loaded a customer register with a third of itself missing, and found out later:

**Title, Middle Names, Customer Type, Company Category, Debtor Number, Subsidy Percentage, Postal Address Line 2.**

And the one with nowhere to go: **ABN**. Sundry debtors have an ABN column. Creditors have one. The customer register, which is where every *ratepayer* lives including every company, trust and incorporated association that owns rateable land, had none at all. Migration 0289 adds it, indexed, because an ABN is how somebody holding an invoice finds a business.

It is **not checksum-validated**. A migration that refused a council's own historical data over a check digit would stop a cutover for a number that is already wrong in the system they are leaving. A length that cannot be an ABN is a typo and is refused; a plausible one that fails its check digit is their data.

**Consent to Contact** also loads now, and it only ever goes on, never off, and is stamped with the moment it was given. A re-run of a file whose consent column is blank must not silently withdraw a consent the council recorded in the app in between.

---

## 3. Four more on the ownership file

`residential_status_id` has had a seeded lookup list since 2026 ("I live in and own this property", and the rest) and no way to fill it. `purchase_date`, `sale_price` and `transfer_date` have been on the table just as long. A council migrating an ownership history that includes what each party paid and when it changed hands had nowhere to put any of it. All four load now.

---

## 4. Fees and Charges, which had no setup step at all

A council's adopted Fees and Charges schedule runs to several hundred lines and prices every counter transaction in the product. There was no step for it. The go-live checklist would tell a council their fees were not adopted, and the only way to fix that was to type the schedule in one fee at a time.

One row is a fee and its amount for one year, which is the shape the adopted document is already in. Next year's schedule is the same file with a different year: the fees match on their code and are updated, and each gets a **new price beside the old one**, never over it, so anything already charged keeps the price it was charged at. Re-loading the same year corrects it, for a council that adopted an error.

GST is not guessed. "Inc GST", "no gst", "exempt", "statutory" and the rest of what a council's own spreadsheet actually says in that column all resolve; anything else is refused by name rather than interpreted. A fee that is wrong about GST is wrong on every receipt it ever prints.

A per-unit fee with no unit is refused, because the counter would not know what it is multiplying by.

---

## 5. Two things the wizard was quietly wrong about

**Four steps had no heading.** The disposal-authority steps are ordered 8.05 to 8.2, and the phase-heading map stopped at 7 — so they rendered under "The paper", a heading about scanned documents, which is not what a disposal authority is. A step with the wrong heading over it is a step somebody skips.

**Thirteen of twenty-two datasets could not prove they were loaded.** The wizard ticks a step from a register count, and only nine datasets had one; the rest fell back to this session's batch history. So a council that had loaded their valuations, their ownership or their org structure on an earlier install, or restored a database, was shown an unticked step and invited to load it all again. All of them count their own register now.

---

## 6. What this build does NOT do, said plainly

The survey found about thirty modules with no setup step. This build adds one of them. The rest, in the order I would take them:

**Service request history** is the biggest and the most asked for — it is the register a CRM migration is mostly about, and a document cannot yet be filed against one either. Then **budgets**, **reserves, investments, borrowings and grants** (all four are needed for the statutory statements and are hand-entered today), then **permits and development applications**, **contributions**, and **payroll history, leave balances and rosters**.

Three other gaps found and not closed here: `property.customer_contact` (agent, power of attorney, solicitor, next of kin) has no loader; resident portal accounts have no loader while staff sign-ins do; and notification preferences have none. The portal-account one I have deliberately left alone — bulk-creating resident logins is a security decision I would want you to make rather than one I should make for you.

---

## 7. What was checked

Gate green: **90 suites, 0 failures.**

- **Cutover 163 checks**, up from 143. Twenty new ones: the owner and ratepayer links from the customer file alone, the property screens showing the owner afterwards, all eight new customer fields, the row error that names a missing property, re-runnability both ways, and the whole fee schedule including next year's adoption.
- Onboarding 48 re-run green.
- The lookup audit in cutover section 1 walks every loader including the new one, so the fee type, GST and category dropdowns are held to accepting exactly what they offer.

One defect found while building this: the fee loader matched existing fees case-sensitively against a lower-cased key, so a council whose fee codes are upper case would have matched nothing, inserted, and hit the unique index on the second year's schedule. Caught by the test that loads next year.

When you unzip it, `http://localhost:3000/health` should say `the-customer-and-the-properties-2026-10-06c`.
