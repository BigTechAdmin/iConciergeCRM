# IT Service Management: user manual

IT Service Management is the council's own IT help desk. It keeps incidents (something is broken), service requests (somebody needs something), problems (the cause behind repeated incidents), changes (planned work on IT systems) and releases (a bundle of changes), together with the register of IT assets and how they depend on each other. Every member of staff can ask IT for help from **My Workspace**, and the IT team works the records here.

## Getting there

Open **IT Service Management** in the left-hand menu. It has these entries:

- **IT Dashboard**: the figures IT managers watch. Every figure is a button that opens the list it counts.
- **Incidents**, **Service Requests**, **Problems**, **Changes** and **Releases**: the lists of each kind of record.
- **Change Calendar**: every change with a window, by day, with any overlap flagged.
- **IT Assets**: the configuration items (laptops, servers, applications, licences, services, network and cloud items).
- **Service Catalogue**: what staff can order, the questions each item asks and the approvals it needs.
- **Software Installations**: software ordered for a device and where each installation is up to.
- **IT Settings**: teams, categories, statuses, the priority matrix, service level targets, routing rules, triggers, asset classes and supplier service levels.

Staff who are not in IT use **My Workspace**, then **IT Help**. They do not need any IT permission.

## Everyday tasks

### Report a problem to IT (any member of staff)

1. Open **My Workspace**, then **IT Help**, and press **Report a problem to IT**.
2. Type what is wrong in a line, and more detail if it helps. As you type, articles from the knowledge base that may fix it are shown. If one does, you need not send anything.
3. Say how many people it affects and whether you can keep working. These set the priority.
4. Choose the device, if it is about one of yours, and say where you are.
5. Press **Send to IT**. You are given a reference, such as INC-00012, and the record is listed under IT Help.

### Order from the IT catalogue (any member of staff)

1. In **IT Help**, press **Order from the IT catalogue**.
2. Choose an item, such as **New laptop** or **Software request**. Each card says whether it needs approval first.
3. Answer the item's questions. For software, choose the software and which of your devices it goes on. If every licence is in use you are told before you order.
4. Send the order. The people who must approve it are asked straight away, in turn.

### Approve a request (managers and licence owners)

1. Requests waiting for you are listed at the top of **My Workspace**, **IT Help**, under **Waiting for your approval**.
2. Press **See the details**, then **Approve** or **Reject**. A rejection needs a reason, and the requester is told it.
3. If a colleague has set you as acting for them in **My Workspace**, **Overview**, **Acting details**, their approvals are offered to you while the dates apply, and the record says you approved as acting.

### Work an incident (IT staff)

1. Open **Incidents**. The list shows open incidents first. Filter by status, priority, team or words.
2. Open a record. The top shows the priority, the team, who has it, and when it must be responded to and resolved.
3. Use the buttons under **Move it on** to change the status. Only the moves the workflow allows are offered.
4. Write in **Conversation**. Tick **Internal note** for notes only IT sees, and choose a colleague to mention them. Untick it to reply to the requester.
5. When it is fixed, choose **Resolved** and write how it was resolved. The requester is told.

### Use what is already known

- On an incident, **Knowledge that may help** lists matching articles. **Link** keeps the article on the record; **Use as the solution** copies it into the resolution and counts the use against the article.
- To reuse how a closed incident was fixed, link it and use its solution. The number of times a solution has been reused is kept.

### Handle a major incident

1. Tick **Major incident** on the incident that everyone is reporting.
2. Link each person's own incident to it by setting it as the parent.
3. When the major incident is resolved, each linked incident is resolved with it and each requester is told under their own reference.

### Raise and run a change

1. Open **Changes** and press **New change**. Choose standard, normal or emergency, and the risk, and write the plans.
2. Set the window. If it overlaps another change the form says so, and the **Change Calendar** flags both.
3. A normal or emergency change goes to the CAB. Each member is asked, and the change is approved when all of them, or any one of them, approve (set in **IT Settings**).
4. A change cannot be scheduled without a window, cannot be implemented without a back-out plan, and cannot be closed without the outcome of the review.

### Keep the IT asset register

1. Open **IT Assets** and press **New configuration item**, or choose a fixed asset from the asset register to make one from it.
2. Move an item through its life: on order, in stock, deployed, in repair, retired, disposed.
3. Relate items: an application runs on a server; a service depends on an application. The dependency map shows them, and what would be affected if one failed.
4. To load many at once, press **Import from SCCM, Intune or a CSV**. Preview first: it changes nothing.

## Rules the system enforces

- Anybody signed in can report a problem, order from the catalogue and follow their own records. Nobody can see anybody else's record from **My Workspace**, and internal notes are never shown to a requester.
- Priority comes from the impact and urgency through the priority matrix. Setting it by hand needs a reason, which is kept.
- A record moves only to the statuses the workflow allows. An IT administrator can move it outside them, with a reason, and the history says so.
- The service level clock uses the council's business hours and public holidays. It stops while a record is waiting for the requester or a supplier, and the targets move on by the time it was stopped.
- A missed target is marked once, the team leader is told, and the reason is chosen from the council's one list of breach reasons. Whether a reason is required is the council's one setting.
- Reopening a resolved or closed record needs its own permission and a reason, and every reopen is counted. A closed change is not reopened: raise a new one.
- A resolved record closes itself after the number of days the council sets.
- A request needing approval waits until every step is approved. A step can need any one approver or all of them.
- Fulfilment tasks run in stages: the tasks of a stage run side by side, and the next stage opens when they are done. When every task is done the request is fulfilled.
- Software cannot be ordered when every licence is in use.
- Retiring an item that others run on or depend on asks you to confirm first.
- Importing assets never deletes anything. A row is matched on serial number, so importing the same file again updates rather than duplicates.

## For administrators

- **Permissions.** In **Administration**, **Users & Roles**, the **IT Service Management** row gives view, edit and delete, and its own ticks: raise changes and releases, Change Advisory Board member, manage IT assets, reopen resolved records, and IT settings and overrides.
- **Teams.** IT teams are kept with the council's other teams but listed only here. Each has members, a leader (told about missed targets) and how work is given out: the team queue, round robin, or whoever has the fewest open. People on leave, or with a colleague acting for them, are skipped.
- **Routing.** A new record goes to the first routing rule that matches its type, category, asset class, asset or location; otherwise to its category's team; otherwise to the IT Service Desk.
- **Triggers.** When a field changes (or changes to a value), a trigger can send the record to a team, set its priority, tell the team leader or the watchers, or add a task.
- **Statuses and moves.** Add statuses and the moves between them for each record type. A status can count as resolved, close the record, or stop the clock.
- **Service level targets.** For each record type and priority, how long to respond and to resolve, in business or calendar hours or days, and when to warn.
- **Software installation.** Choose **By hand**, **Through Configuration Manager (SCCM)** or **Through Intune**. By hand, IT gets a task to install the software. For SCCM, give the SMS Provider address, a user name and the password or a token; for each software title give its collection and application name. For Intune, the council's Microsoft Graph app registration from the email settings is used, and each software title needs its Intune app and group. Use **Test the connection** on **Software Installations**. A failed installation is tried again later, and after four tries IT is given a task to install it by hand.
- **The catalogue.** Each item can ask its own questions (a form made in **Form Builder**), needs the approvals you set (a named person, a role, the requester's line manager, the asset owner or the licence owner) and runs the fulfilment tasks you list, in stages.

## Frequently asked questions

**Q: Do staff need a permission to ask IT for help?**
A: No. Every signed-in member of staff can use **My Workspace**, **IT Help**. Only the IT team needs the IT Service Management permissions.

**Q: Why was my incident given a different priority from the one I expected?**
A: Priority comes from how many people it affects and whether you can keep working, through the council's priority matrix. IT can change it with a reason.

**Q: Can a requester see IT's internal notes?**
A: No. Only replies written to the requester are shown to them. Internal notes, the history and the time recorded are for IT only.

**Q: What happens when I am away and an approval comes in?**
A: Set a colleague as acting for you in **My Workspace**, **Overview**, **Acting details**. While the dates apply, your approvals are offered to them, and the record says they approved as acting for you.

**Q: Why does the clock stop when a record is waiting for me?**
A: IT cannot work it while it waits for your answer, so that time does not count against IT's target. When you reply, the record goes back to IT and the clock starts again.

**Q: Why can I not order a piece of software?**
A: Either every licence is in use, or IT has no device recorded as yours. Report a problem to IT and say which device you use.

**Q: How do I bring in the council's existing devices?**
A: Export them from Configuration Manager, from Intune (Devices, All devices, Export), or from your own spreadsheet as a CSV, then use **Import from SCCM, Intune or a CSV** on **IT Assets**. Preview first.

**Q: Does an IT asset replace the fixed asset register?**
A: No. The fixed asset register keeps the cost and depreciation. A configuration item points at its fixed asset, its purchase order and invoice, its supplier and its contract.

**Q: Can two changes be booked for the same time?**
A: They can, but both the change form and the **Change Calendar** flag the overlap, and say when the two touch the same configuration item.

**Q: Where are IT records found in the search?**
A: Staff with the IT view permission find IT records in the search by meaning, alongside service requests and knowledge articles. Nobody else does.
