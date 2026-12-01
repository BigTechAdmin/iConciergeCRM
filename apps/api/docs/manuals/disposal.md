# Disposal and Holds: user manual

Disposal and Holds is how the council keeps records for as long as the law requires and then disposes of them lawfully under the State Records Act. Each record is sentenced against a class in a retention and disposal authority published by NSW State Archives (such as FA450 for local government). When its retention period has run out it falls due, and it is only destroyed on a disposal run that one officer proposed, a second officer authorised, and someone then executed. A hold placed for a GIPA application, legal proceedings, an investigation, an audit or a complaint stops destruction no matter what the authority says. Records managers, records officers and the officers who authorise destruction use it.

## Getting there

There are two screens, both in the **Administration** menu:

- **Disposal Authorities**: the authorities and their classes, resentencing, and records waiting on a review decision. Tabs: **Authorities**, **Disposal classes**, **Resentencing** and **Awaiting a review decision**.
- **Disposal & Holds**: the day-to-day work list. Tabs: **Due list**, **Holds**, **Outcome review**, **Disposal runs** and **Erasure conflicts**.

You will also see a record's classification and "When it falls due" on the record itself, for example on a service request or a development application.

## Everyday tasks

### See what is due for disposal

1. Open **Administration**, then **Disposal & Holds**.
2. Stay on the **Due list** tab.
3. Read **What is due, and what is not**. Click a state chip (for example **Due now** or **Held**) to filter to it.
4. Narrow the list with **Register** and **Authority**.

Each row shows the **Document**, **Register**, **Class**, what it **Runs from**, the date it is **Due**, its **State** and **Why**. Only records in the **Due now** state can be put on a disposal run. A record with no trigger date yet is normal and can stay that way for years.

### Record the date a retention runs from

1. On the **Due list**, find the record.
2. Choose **Record the date…** from its row menu.
3. Enter the date of the event (for example the file being closed) and save.

The record's due date is worked out again straight away.

### Record a review decision

Some classes are only disposed of after a person has looked at the record.

1. On the **Due list**, choose **Record the review decision…** from the row menu. (Or use the **Awaiting a review decision** tab on Disposal Authorities and choose **Record the decision…**.)
2. Record the decision and save.

### Propose a disposal run

1. On the **Due list**, set **Register** and **Authority** if you want a smaller run.
2. Click **Propose a disposal run**.
3. The run is created with its reference and the number of records. It cannot be executed until a second officer authorises it.

### Authorise a disposal run

1. Open the **Disposal runs** tab and click the run (state proposed).
2. Read the scope and the list of records.
3. Click **Authorise this run**.

You cannot authorise a run you proposed. The run shows "Awaiting a second officer" until someone else authorises it.

### Execute a disposal run

1. Open the authorised run from **Disposal runs**.
2. Click the **Execute** button, which names how many records will be destroyed.
3. Read the confirmation and confirm.
4. Watch the counts: listed, destroyed, held back, failed, and still to do.
5. If any items failed, click **Retry N failed** to retry them under the same authorisation.

Every record is checked again at the moment of destruction. A hold placed since the run was proposed stops it, and the run reports that record as held rather than destroying it.

### Print the certificate of disposal

1. Open an executed run from **Disposal runs**.
2. Click **Certificate** for the printable certificate, or **CSV** for the list.

An executed run is permanent. Its certificate and the records it destroyed are the council's evidence that the destruction was done properly.

### Place a hold

1. Open the **Holds** tab.
2. Under **Place a hold**, choose the kind: **GIPA application**, **Legal proceedings**, **Investigation**, **Audit**, **Complaint** or **Other**.
3. Choose what it covers: **One document**, **One property or customer file**, **A whole disposal class**, **A whole register** or **Everything**.
4. For one document or a whole class, first choose a record on the **Due list** and use **Hold just this document…** or **Hold this whole disposal class…**. For a file, enter the property, assessment or customer number. For a register, choose it.
5. Enter a **Reference** (for example the GIPA number) and a **Reason**.
6. Click **Place the hold**.

The screen tells you how many records the hold is stopping from being destroyed.

### Release a hold

1. On the **Holds** tab, choose **Release** from the hold's row menu.
2. Enter why it is being released (for example "The access application has been finalised").
3. Confirm with **Release the hold**.

The records go back onto the due list. The hold stays on file, released, as evidence.

### Answer an outcome question

Some classes depend on how a matter ended, for example whether a development application was significant.

1. Open the **Outcome review** tab.
2. Under **Waiting on a records decision**, read each question.
3. Choose **Yes** or **No** from the row menu.
4. For files held back because their new retention had already ended, choose **Start the retention…** to record the date their period runs from.

### Load an authority from State Archives

1. Open **Disposal Authorities**, tab **Authorities**.
2. Click **Load an authority from State Archives**.
3. Choose the file you downloaded (load **The Schedule** first, then **The Classification**).
4. Click **Show me what this would do**. Read the counts of new classes, classes that change, classes already the same, your corrections left alone, and rows it could not read.
5. Click **Load it into the register** and confirm.

Nothing is written until you say so, and nothing is destroyed by loading.

## Rules the system enforces

- A record is only destroyed on a disposal run that was proposed, then authorised by a different officer, then executed.
- The officer who proposed a run cannot authorise it.
- A run that has not been authorised cannot be executed. An executed run cannot be changed or cancelled.
- A single run is limited in size. If too many records are due under a filter, narrow it and propose several runs.
- A hold always beats a due date. A held record is never destroyed, and a run reports it as held.
- A hold needs a kind, what it covers and a reason. A hold over a register, class, file or document must name it.
- Holds are released, never deleted. Releasing needs a reason.
- An authority with no classes loaded, or only partly loaded, blocks disposal under it. A superseded authority can no longer authorise a destruction.
- A heading in an authority is a place, not a rule. Nothing can be sentenced to it.
- A record whose class runs from more than one date is not due while any of those dates is missing.
- An outcome rule can never make a file destroyable today. The class is applied but the date is not recorded until a person confirms it.
- Editing a class to keep records for less time needs you to tick that you have checked it against the published authority.

## For administrators

**Permissions** are set under **Sentencing & Disposal (State Records Act)** in the role editor. Read access opens Disposal & Holds and Records Mapping. Separate ticks give **Place / release a hold**, **Propose a disposal run**, **Authorise a disposal run** and **Carry out an authorised disposal**. Recording dates and review decisions needs add or edit access. Give proposing and authorising to different people.

**Disposal Authorities** and the outcome rules need **System configuration**. On that screen you can:

- **Add authority** (the header only: number, title, kind, status, superseded by, approved on, in force from and a note). It does not load classes.
- **Add class** or **Edit** a class: authority, class number, function, activity, what it covers, disposal action, how long and what it runs from (one or more periods, with **When they disagree** choosing whether the later or earlier date governs), and the authority's own wording. A class changed here is marked as edited here.
- **Retire** a class.
- Use **Resentencing** to move records from one authority to its replacement. Choose the old authority, click **Preview what would happen**, and confirm with **Resentence them**.
- Click **Sentence them in the background** when the screen offers to sentence described documents from the classification map.

On **Outcome review**, administrators can **Add a rule**, **Edit**, **Confirm**, **Switch off**, **Switch back on** or **Remove** outcome rules. A shipped rule is switched off rather than deleted.

## Frequently asked questions

**Q:** Why is Propose a disposal run greyed out?
A: Nothing is due for disposal under the current filter, or you do not hold the propose permission.

**Q:** I proposed a run. Why can I not authorise it?
A: The officer who proposed a run cannot authorise it. A second authorised officer has to look at the list and approve it.

**Q:** A record has been in the list for years with "no date yet". Is that a problem?
A: No. It is waiting for the event its retention runs from, such as a file being closed or an employee leaving. A development file sentenced today may not be triggered for a decade.

**Q:** We received a GIPA application. What should we do first?
A: Place a hold straight away on the **Holds** tab. A hold can cover a whole register or a whole property file, so you do not need to know exactly which documents are caught.

**Q:** What happens if a hold is placed after a run was authorised?
A: Each record is checked again at the moment of destruction. A held record is reported as held and not destroyed.

**Q:** Can a disposal run be undone?
A: No. Destroyed records are gone. The certificate of disposal is the permanent record of what was destroyed and under what authority.

**Q:** Why does an authority say disposal is blocked?
A: Its class list is not loaded, or only partly loaded. Load it from the State Archives export with **Load an authority from State Archives**.

**Q:** Does loading or editing a class destroy anything?
A: No. It only works out which class records fall under and when their clock starts. Destruction only ever happens on an executed disposal run.

**Q:** What is the Erasure conflicts tab?
A: It lists open privacy erasure requests that meet records under a retention period or a hold, with the earliest date they could clear.

## Related

- [Privacy and Erasure](privacy.md)
- [Process Mapping](process.md)
- [Audit Trail](audit.md)
- [Administration](administration.md)
