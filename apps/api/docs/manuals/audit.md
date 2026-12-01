# Audit Trail: user manual

The Audit Trail records every change to an audited record: who made it, when, and what it was before and after. It cannot be edited or deleted from inside the system, and each change is sealed in order with a chain of fingerprints so that any alteration can be detected. Internal and external auditors, finance managers, payroll managers and system administrators use it to answer "who changed this, and when?" and to produce audit reports.

## Getting there

1. Open **Administration** in the left menu.
2. Click **Audit Trail**.

The screen has four tabs: **Enquiry**, **Reports**, **Integrity** and **Who exported**.

## Everyday tasks

### Find who changed a record

1. Open the **Enquiry** tab.
2. Set any of the filters:
   - **Table**: choose one table, or leave it on **Every table**. The number beside each table is how many changes it holds.
   - **Who**: choose a person, **Anybody**, or **The system (no user)**.
   - **Action**: **Created**, **Changed**, **Deleted** or **Any**.
   - **From** and **To**: the date range.
   - **Record reference**: the record's id.
   - **Containing**: any text in the record.
3. Click **Search**.
4. Read the results, newest first. The line above the grid says how many changes match and which ones are shown.
5. Use **Next 100** and **Previous 100** to page through.

Each row shows **When**, **Who**, **Table**, **Record reference**, **Action**, **What changed** and whether it is **Sealed**.

### Export what you found

1. Set the filters on the **Enquiry** tab.
2. Click **Export to CSV**.

The export is recorded with your name under **Who exported**.

### Run an audit report

1. Open the **Reports** tab.
2. Choose a **Report**:
   - **Accounts payable audit report**
   - **Purchasing approvals audit report**
   - **Journals and general ledger audit report**
   - **Access and permissions audit report**
   - **Payroll audit report**
3. Set **From** and **To** if you want a period.
4. Click **Run**.
5. Read the line above the grid. It says what the report covers and how many changes fall in the period. Where there are more than fit on screen, the newest are shown and the export holds them all.
6. Click **Export to CSV** to download the full report.

### Export sign-in events

1. Open the **Reports** tab and set **From** and **To**.
2. Click **Export sign-in events** for every sign in, sign out and failed sign in between the dates.
3. Or click **Privileged sign-ins** for the sign-ins of accounts holding administration permissions only.

Both exports are recorded under **Who exported**.

### Check the trail has not been altered

1. Open the **Integrity** tab.
2. Click **Check the trail now**.
3. Read the result. A green box says "The trail is intact". A red box says "The trail shows signs of alteration".
4. If there are problems, read **Breaks in the chain** and **Changed content with no erasure behind it**.
5. Note the **Latest fingerprint** shown at the bottom.

The check walks the whole trail and recomputes every fingerprint. It also lists, separately, rows whose personal details were removed under a privacy erasure, which is lawful and expected.

### See who has exported or checked the trail

1. Open the **Who exported** tab.
2. Read the list: **When**, **Who**, **What** (for example "Exported an enquiry", "Exported a report", "Checked integrity", "Sealed on demand" or "Exported sign-in events"), the **Filter or report** used, and the number of **Rows**.

## Rules the system enforces

- The trail cannot be edited or deleted from inside the system.
- Each change is sealed in order, usually within a minute of being made, with a fingerprint that depends on the one before it.
- Bank account and tax file numbers are shown as their last three digits.
- Every export, and every integrity check, is recorded with the name of the person who ran it.
- When a resident's personal details are removed under a privacy erasure, the change row keeps the fact of the change but not the values. It is marked "(personal details removed under a privacy erasure)" and the integrity check reports it separately rather than as tampering.
- Rows removed under the council's retention period leave their fingerprint behind, so the chain can still be checked across them.
- If the search fails, the screen says so. A failed search is not the same as there being no changes.

## For administrators

Access is set in **Administration**, **Users & Roles**, under **Audit trail**. Read access lets someone use all four tabs. The seeded Auditor role holds this without holding anything else in Administration, so an auditor can be given the trail without being able to change the system.

**Seal the audit trail on demand** is a separate tick. Anyone holding it sees a **Seal now** button on the **Integrity** tab, which seals recent changes straight away instead of waiting.

The integrity check protects the trail from anybody short of a database administrator. To protect it from them as well, write down the latest fingerprint from time to time and keep it outside the system. A later check can then be compared against it.

## Frequently asked questions

**Q:** A search returned nothing. Does that mean nobody changed the record?
A: Only if there is no error message. If the trail could not be searched, the screen says so in red, and that is not the same as there being no changes. Also try widening the dates or clearing a filter.

**Q:** Why does a change say "Not yet" in the Sealed column?
A: Changes are sealed in order, usually within a minute. A very recent change may not be sealed yet.

**Q:** Why can I only see the last three digits of a bank account?
A: Bank account and tax file numbers are always masked on this screen.

**Q:** What does "personal details removed under a privacy erasure" mean?
A: The record belonged to a resident whose details were erased under the privacy legislation. The trail keeps the fact of the change but not the personal values.

**Q:** Does exporting leave a record?
A: Yes. Every export from the Enquiry or Reports tab, and every integrity check, is listed under **Who exported** with your name.

**Q:** What is in the Access and permissions audit report?
A: Roles and their permissions, users and the role each holds, temporary access lent to somebody acting in another role, the account ranges a role is limited to, and access reviews.

**Q:** How do I give an external auditor access?
A: Give them a role with read access to **Audit trail** only, such as the seeded Auditor role.

**Q:** The integrity check shows a break. What should I do?
A: Note the sequence numbers and tables listed, and the latest fingerprint, and report it to your system administrator straight away. Compare the fingerprint with any copy kept outside the system.

**Q:** Where are sign-in events for a single user?
A: Use **Export sign-in events** on the Reports tab for the dates you need, or look at **Login & Logout Events** under Users & Roles. See [Administration](administration.md).

## Related

- [Administration](administration.md)
- [Privacy and Erasure](privacy.md)
- [Disposal and Holds](disposal.md)
- [Reports, Forms and the Builders](lowcode.md)
